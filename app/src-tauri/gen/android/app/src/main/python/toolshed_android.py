"""The desktop engine's links code (engine/src/music_encoder_engine/links), called from the
Android app through Chaquopy (ToolshedPlugin.kt). Each function returns the one JSON object the
engine's command line prints (`resolve --json`, `search --json`), so the Rust core reads it with
the desktop's own parser (runner::parse_resolve).

`analysis` runs the engine's analyses themselves (describe.py) on NumPy, with
engine/android/phone_compat standing in for librosa, SciPy, pyloudnorm and soundfile.

YouTube needs a JavaScript runtime: QuickJS-NG, built for Android and shipped as libqjs.so in
the app's native library folder (gen/android/quickjs). `setup` points yt-dlp at it.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path

logging.basicConfig(level=logging.WARNING, format="%(name)s: %(message)s")
log = logging.getLogger("toolshed")

_cancelled: set[str] = set()
_lock = threading.Lock()


def setup(cache_dir: str, quickjs: str) -> None:
    """Once, before anything else: where temporary files and yt-dlp's cache go, and the runtime."""
    os.environ.setdefault("TMPDIR", cache_dir)
    os.environ.setdefault("XDG_CACHE_HOME", cache_dir)
    if Path(quickjs).is_file():
        os.environ["MUSIC_ENCODER_QUICKJS"] = quickjs
    try:
        import certifi

        os.environ.setdefault("SSL_CERT_FILE", certifi.where())
    except ImportError:
        pass


def _answer(fn) -> str:
    """As `cli.run_resolve`: one JSON object, never a traceback."""
    from music_encoder_engine.links import LinkError
    from music_encoder_engine.links.resolve import error_object

    try:
        out = fn()
    except LinkError as exc:
        out = error_object(exc)
    except Exception as exc:
        log.exception("links failed")
        out = {"schema_version": 1, "ok": False, "error_type": "internal", "reason": None, "message": f"internal error: {exc}"}
    return json.dumps(out, ensure_ascii=True)


def resolve(url: str) -> str:
    from music_encoder_engine.links.resolve import resolve as resolve_link

    return _answer(lambda: resolve_link(url, thumbnails=True))


def search(query: str, limit: int = 10) -> str:
    from music_encoder_engine.links.resolve import search as search_songs

    return _answer(lambda: search_songs(query, limit, thumbnails=True))


class _Cancelled(BaseException):
    """Not an Exception, so `_answer` lets it through to `fetch`."""


def fetch(job: str, text: str, dest_dir: str, progress) -> str:
    """Download a link's audio into `dest_dir` (the engine's `fetch` stage). `progress` is a
    Kotlin object with `update(fraction, message)`. Answers {"ok": true, "file", "link"} (the
    `input.link` object of result.json), or the error object; "cancelled" when `cancel(job)`."""
    from music_encoder_engine.links.fetch import fetch as fetch_link

    def report(fraction: float, message: str) -> None:
        with _lock:
            stop = job in _cancelled
        if stop:
            raise _Cancelled()
        progress.update(float(fraction), message)

    def go() -> dict:
        try:
            file, link = fetch_link(text, Path(dest_dir), report)
        except Exception:
            with _lock:
                if job in _cancelled:
                    raise _Cancelled() from None
            raise
        return {"ok": True, "file": str(file), "link": link}

    try:
        return _answer(go)
    except _Cancelled:
        return json.dumps({"ok": False, "error_type": "cancelled", "reason": None, "message": "Stopped."})
    finally:
        with _lock:
            _cancelled.discard(job)


def cancel(job: str) -> None:
    with _lock:
        _cancelled.add(job)


def _raw(path: Path):
    """A work folder's raw part (interleaved little-endian float32 stereo) as the engine's
    (2, n) array, mapped rather than read: a long track's six parts and mix stay on disk."""
    import numpy as np

    return np.memmap(path, dtype="<f4", mode="c").reshape(-1, 2).T


def _describe(args: dict) -> dict:
    """describe.describe on the separation's raw mix and parts, as the desktop pipeline calls it."""
    from music_encoder_engine.describe import describe

    work = Path(args["work"])
    mix = _raw(work / "mix.f32")
    stems = {name: _raw(work / f"{name}.f32") for name in args["names"]}
    description, activity = describe(mix, int(args["sr"]), stems)
    return {"ok": True, "description": description, "stems": activity}


class _Events:
    """The event stream of a play-along command (cli.run_playalong writes one JSON object per
    line): each line goes to Kotlin as the job's message, for the Rust core to parse as the
    desktop parses the engine's stdout; `done` and `error` are kept for the answer. A line
    written after `cancel(job)` stops the command."""

    def __init__(self, job: str, progress):
        self.job, self.progress = job, progress
        self.done: dict | None = None
        self.error: dict | None = None

    def write(self, text: str) -> int:
        for line in text.splitlines():
            if not line.strip():
                continue
            event = json.loads(line)
            if event.get("event") == "done":
                self.done = event
            elif event.get("event") == "error":
                self.error = event
            else:
                with _lock:
                    stop = self.job in _cancelled
                if stop:
                    raise _Cancelled()
            if self.progress is not None:
                self.progress.update(float(event.get("percent", 0)) / 100, line)
        return len(text)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        pass


class _Decoded:
    """While a job runs: the phone's parts are FLAC, which nothing here decodes. `decoded` maps
    each one to its samples, decoded by the Rust core into raw interleaved float32 stereo at the
    track's level, which soundfile reads in their place."""

    def __init__(self, args: dict):
        self.decoded = {os.path.normcase(os.path.abspath(k)): v for k, v in args["decoded"].items()}
        self.rate = int(args["sr"])

    def read(self, path: str):
        import numpy as np

        raw = self.decoded.get(os.path.normcase(os.path.abspath(path)))
        if raw is None:
            raise RuntimeError(f"Error opening {path!r}: not decoded for this job")
        return np.memmap(raw, dtype="<f4", mode="r").reshape(-1, 2), self.rate

    def __enter__(self):
        import phone_compat.soundfile as psf

        psf.native_decoder = self.read
        return self

    def __exit__(self, *exc):
        import phone_compat.soundfile as psf

        psf.native_decoder = None


def _chord_model_input(args: dict, job: str, progress) -> dict:
    """The chord model's input (chordmodel.model_input) from every part summed, as
    chordmodel.model_scores reads them, written as raw float32 (frames x bins) for the Rust core,
    which runs the network (ONNX Runtime) on it."""
    import numpy as np
    from music_encoder_engine.playalong import chordmodel, common
    from music_encoder_engine.playalong.vendor import chordnet_spec as cn

    with _Decoded(args):
        run = common.load_run(Path(args["run_dir"]))
        y = common.load_mono(run, run.stem_names, sr=cn.SAMPLE_RATE)
    x = chordmodel.model_input(y, float(args["mean"]), float(args["std"])) if len(y) else np.zeros((0, cn.N_BINS), np.float32)
    np.ascontiguousarray(x, dtype="<f4").tofile(args["out"])
    return {"ok": True, "frames": int(len(x))}


class _Recorder:
    """In place of the onnxruntime session while the engine cuts a part into Basic Pitch's
    windows: each batch of windows is appended to `out` (raw float32) for the Rust core, which
    runs the network on them (sep/src/basicpitch.rs); the answers are zeros of the model's
    shapes, which decode to no notes."""

    def __init__(self, out: str):
        self.file = open(out, "wb")
        self.windows = 0

    def run(self, names, feed):
        import numpy as np
        from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp

        x = np.ascontiguousarray(next(iter(feed.values())), dtype="<f4")
        x.tofile(self.file)
        self.windows += len(x)
        shape = (len(x), bp.ANNOT_N_FRAMES)
        return [np.zeros(shape + (bins,), np.float32) for bins in (88, 88, 264)]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.file.close()


class _Replay:
    """In place of the onnxruntime session when the engine makes the tab: the network's outputs
    for the windows `_Recorder` kept, worked out by the Rust core, handed back batch by batch in
    the same order."""

    def __init__(self, model: dict):
        import numpy as np
        from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp

        n = int(model["windows"])
        self.windows, self.at = n, 0
        self.outputs = {name: np.fromfile(model[key], dtype="<f4").reshape(n, bp.ANNOT_N_FRAMES, -1) if n else None
                        for name, key in zip(bp.ONNX_OUTPUTS, ("note", "onset", "contour"))}

    def run(self, names, feed):
        b = len(next(iter(feed.values())))
        if self.at + b > self.windows:
            raise RuntimeError("the note transcription model's outputs do not match the part")
        s = slice(self.at, self.at + b)
        self.at += b
        return [self.outputs[name][s] for name in names]


def _tab_input(args: dict, job: str, progress) -> dict:
    """Basic Pitch's windows of the part (`part`) the tab is made from, cut by the engine's own
    transcribe() as on the desktop, written to `out` for the Rust core; and the model's pinned
    download. `skip` when the engine will refuse the job itself (no such part)."""
    from music_encoder_engine.errors import EngineError
    from music_encoder_engine.playalong import common, tab
    from music_encoder_engine.playalong import transcribe as tr
    from music_encoder_engine.playalong.fretting import INSTRUMENTS
    from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp

    part = args["part"]
    if part not in INSTRUMENTS:
        return {"ok": True, "skip": True}
    inst = INSTRUMENTS[part]
    try:
        with _Decoded(args):
            run = common.load_run(Path(args["run_dir"]))
            audio = common.load_mono(run, [tab.stem_for(run, part)], tr.SAMPLE_RATE)
    except EngineError:
        return {"ok": True, "skip": True}
    with _Recorder(args["out"]) as rec:
        tr.transcribe(audio, rec, inst.lowest, inst.highest)
    w = tr.BASIC_PITCH_ONNX
    return {"ok": True, "windows": rec.windows, "samples": bp.AUDIO_N_SAMPLES,
            "weights": {"url": w.url, "file": w.filename, "size": w.size, "sha256": w.sha256}}


# What the phone says where the desktop would load faster-whisper, which has no Android build.
NO_SPEECH_MODEL = ("lrclib.net has these lyrics only without their times, and timing them needs the speech "
                   "model, which does not run on the phone")


def _playalong(args: dict, job: str, progress) -> dict:
    """The engine's own play-along command (`chords`, `chords --sheet`, `tab`, `drums`), run as
    the desktop runs `music-encoder-engine <argv> --json`, on a run folder of the phone's library
    (`_Decoded`). With the chord model, `chord_model` names the network's summed outputs, which
    the Rust core worked out from `_chord_model_input` (sep/src/chordnet.rs): the engine's
    chordmodel turns them into probabilities as on the desktop. For a tab, `tab_model` names
    Basic Pitch's outputs for the windows of `_tab_input` (sep/src/basicpitch.rs). The lyrics
    are the engine's lookup and word timing; where it would load the speech model, the phone
    says it cannot (NO_SPEECH_MODEL)."""
    import numpy as np
    from music_encoder_engine import cli

    events = _Events(job, progress)
    parsed = cli.build_parser(with_models=False).parse_args([*args["argv"], "--json"])
    reserve = cli._reserve_stdout_for_events
    cli._reserve_stdout_for_events = lambda: events
    restore = []
    model = args.get("chord_model")
    if model:
        from music_encoder_engine.playalong import chordmodel

        classes = int(model["classes"])

        def outputs(y, net, mean, std):
            acc = np.fromfile(model["acc"], dtype="<f4").reshape(-1, classes)
            count = np.fromfile(model["count"], dtype="<f4")
            return chordmodel.probabilities(acc, count)

        restore = [(chordmodel, "load", chordmodel.load), (chordmodel, "frame_probabilities", chordmodel.frame_probabilities)]
        chordmodel.load = lambda progress=None: (None, float(model["mean"]), float(model["std"]))
        chordmodel.frame_probabilities = outputs
    if parsed.command == "lyrics":
        from music_encoder_engine.errors import EngineError
        from music_encoder_engine.playalong import lyrics

        def no_speech_model(device, progress):
            raise EngineError(NO_SPEECH_MODEL, "input", "load_model")

        restore += [(lyrics, "whisper_device", lyrics.whisper_device), (lyrics, "load_whisper", lyrics.load_whisper)]
        lyrics.whisper_device = lambda requested: "cpu"
        lyrics.load_whisper = no_speech_model
    notes = args.get("tab_model")
    if notes:
        from music_encoder_engine.playalong import tab

        replay = _Replay(notes)
        restore.append((tab, "load_session", tab.load_session))
        tab.load_session = lambda progress=None: replay
    try:
        with _Decoded(args):
            code = cli.run_playalong(parsed)
    except _Cancelled:
        return {"ok": False, "cancelled": True}
    finally:
        cli._reserve_stdout_for_events = reserve
        for owner, name, value in restore:
            setattr(owner, name, value)
        with _lock:
            _cancelled.discard(job)
    return {"ok": code == 0, "done": events.done, "error": events.error}


_ANALYSES = {"describe": lambda args, job, progress: _describe(args), "playalong": _playalong,
             "chord_model_input": _chord_model_input, "tab_input": _tab_input}


def analysis(op: str, args_json: str, job: str = "", progress=None) -> str:
    """Run one of the engine's analyses; one JSON object back, {"ok": false, "message"} when it fails."""
    import phone_compat

    phone_compat.install()
    try:
        out = _ANALYSES[op](json.loads(args_json), job, progress)
    except Exception as exc:
        log.exception("%s failed", op)
        out = {"ok": False, "message": f"{type(exc).__name__}: {exc}"}
    return json.dumps(out, ensure_ascii=True, allow_nan=False)
