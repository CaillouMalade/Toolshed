"""`lyrics`: lyrics synced to a finished run.

1. When the artist and the title are known, LRCLIB (lrclib.net, a free lyrics database with no
   key) is asked first. Synced lyrics (LRC) are used as they are; LRC times lines only, so
   each word's time is estimated from the vocal stem (wordtimes.py), for the chords over it.
   An LRC that times its words too keeps those times.
2. Otherwise the vocal stem is transcribed with Whisper (faster-whisper, model `small`), with
   a time for every word.
3. When LRCLIB only has plain lyrics (no times), the words Whisper heard give them their times
   (lrc.align_plain), so the text is the published one and the timing the singer's.

This is the only play-along command that uses the network (LRCLIB, and the first download of
the speech model). Lyrics are written to the run folder only, never anywhere else.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import ssl
import sys
import time
import types
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

import numpy as np

from .. import __version__
from ..errors import EngineError
from ..links.errors import LinkError
from ..links.http import http_status_error, network_error
from . import common, sections
from .lrc import MIN_ALIGNED_SHARE, align_plain, lines_from_segments, norm_word, parse_lrc, plain_lines
from .wordtimes import NO_VOICE, Voice, has_times, listen, place_between, time_lines

log = logging.getLogger(__name__)

LRCLIB = "https://lrclib.net"
# LRCLIB asks clients to name themselves; a plain name, no user or machine detail.
USER_AGENT = f"music-encoder-engine/{__version__}"
LRCLIB_TIMEOUT_S = 15
DURATION_TOLERANCE_S = 10.0  # a LRCLIB entry this far from the track's length is another version

WHISPER_MODEL = "small"
WHISPER_REPO = "Systran/faster-whisper-small"
WHISPER_REVISION = "536b0662742c02347bc0e980a01041f333bce120"
WHISPER_FILES = ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"]
WHISPER_DOWNLOAD_MB = 486
WHISPER_SR = 16000


# --- LRCLIB ---------------------------------------------------------------------------

def http_get_json(url: str) -> object:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=LRCLIB_TIMEOUT_S) as resp:
            return json.loads(resp.read(5_000_000).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise http_status_error(exc.code, url) from None
    except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, ssl.SSLError) as exc:
        raise network_error(url, exc) from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise LinkError("lrclib.net sent an answer that is not JSON.", "unavailable") from None


def _same(a: str | None, b: str | None) -> bool:
    na = " ".join(norm_word(w) for w in (a or "").split())
    nb = " ".join(norm_word(w) for w in (b or "").split())
    return bool(na) and (na == nb or na in nb or nb in na)


def pick_entry(entries: list[dict], artist: str, title: str, duration: float) -> dict | None:
    """The best LRCLIB entry: same artist and title, length within DURATION_TOLERANCE_S,
    synced lyrics preferred, then the closest length."""
    fitting = []
    for e in entries:
        if not isinstance(e, dict):
            continue
        if not (_same(e.get("artistName"), artist) and _same(e.get("trackName"), title)):
            continue
        d = e.get("duration")
        diff = abs(float(d) - duration) if isinstance(d, (int, float)) and duration > 0 else 0.0
        if diff > DURATION_TOLERANCE_S:
            continue
        has_lyrics = bool(e.get("syncedLyrics") or e.get("plainLyrics") or e.get("instrumental"))
        if has_lyrics:
            fitting.append((not bool(e.get("syncedLyrics")), diff, e))
    fitting.sort(key=lambda x: (x[0], x[1]))
    return fitting[0][2] if fitting else None


def lookup_lrclib(artist: str, title: str, duration: float,
                  get: Callable[[str], object] = http_get_json) -> dict | None:
    """The LRCLIB entry for this song, or None. Network failures raise LinkError."""
    q = {"artist_name": artist, "track_name": title}
    if duration > 0:
        try:
            exact = get(f"{LRCLIB}/api/get?" + urllib.parse.urlencode(q | {"duration": int(round(duration))}))
            if isinstance(exact, dict):
                found = pick_entry([exact], artist, title, duration)
                if found and found.get("syncedLyrics"):
                    return found
        except LinkError as exc:
            if exc.reason != "not_found":
                raise
    results = get(f"{LRCLIB}/api/search?" + urllib.parse.urlencode(q))
    return pick_entry(results if isinstance(results, list) else [], artist, title, duration)


# --- Whisper --------------------------------------------------------------------------

def whisper_device(requested: str) -> str:
    import ctranslate2

    has_cuda = ctranslate2.get_cuda_device_count() > 0
    if requested == "cuda" and not has_cuda:
        raise EngineError("--device cuda was requested but CUDA is not available", "device", "load_model")
    if requested == "cpu":
        return "cpu"
    return "cuda" if has_cuda else "cpu"


def without_pyav() -> None:
    """Let `import faster_whisper` work without PyAV.

    faster-whisper imports PyAV (`av`) at the top of its audio module, only to decode files.
    The engine always hands it samples, so PyAV is never called, and it is left out of the
    install (`exclude-dependencies` in pyproject.toml): its wheel carries an FFmpeg built with
    the GPL x264 and x265 (THIRD_PARTY_NOTICES.md). A stand-in module satisfies the import;
    anything that would really use it fails with a clear error instead of decoding. The error
    is an AttributeError, as for any missing attribute, so code that only looks (`hasattr`,
    `inspect.getmodule` scanning every module for `__file__`) carries on.
    """
    try:
        import av  # noqa: F401
        return
    except ImportError:
        pass
    stub = types.ModuleType("av")

    def __getattr__(name: str):
        raise AttributeError(f"PyAV is not installed (av.{name}): the engine passes samples to Whisper, never files")

    stub.__getattr__ = __getattr__  # type: ignore[attr-defined]
    sys.modules["av"] = stub


def expose_cuda_libraries() -> None:
    """Let CTranslate2 find PyTorch's CUDA libraries (cuBLAS, cuDNN; the engine has no other copy).

    On Windows they are DLLs in torch/lib: adding that folder to the DLL search path does it in
    a few milliseconds, where importing PyTorch for the same effect took 3.3 s (v0.3.1 audit).
    Elsewhere, or when the folder is not where it should be, PyTorch is imported as before."""
    if sys.platform == "win32":
        try:
            import importlib.util

            spec = importlib.util.find_spec("torch")
            lib = Path(spec.origin).parent / "lib" if spec and spec.origin else None
            if lib is not None and any(lib.glob("cublas64_*.dll")):
                os.add_dll_directory(str(lib))
                # CTranslate2 may load them with the plain search order, which reads PATH.
                os.environ["PATH"] = str(lib) + os.pathsep + os.environ.get("PATH", "")
                return
        except Exception:  # anything odd: the slow way below still works
            pass
    import torch  # noqa: F401


def load_whisper(device: str, progress: Callable[[float, str], None]):
    if device == "cuda":
        expose_cuda_libraries()
    without_pyav()
    from faster_whisper import WhisperModel
    from huggingface_hub import snapshot_download

    progress(0.0, f"Loading the speech model (Whisper {WHISPER_MODEL}; the first time it is "
                  f"downloaded, about {WHISPER_DOWNLOAD_MB} MB)")
    try:
        path = snapshot_download(WHISPER_REPO, revision=WHISPER_REVISION, allow_patterns=WHISPER_FILES)
    except Exception as exc:
        raise EngineError(f"could not download the speech model: {exc}", "model", "load_model") from exc
    compute = "float16" if device == "cuda" else "int8"
    try:
        return WhisperModel(path, device=device, compute_type=compute)
    except Exception as exc:
        raise EngineError(f"could not load the speech model on {device}: {exc}", "model", "load_model") from exc


def transcribe_vocals(model, audio_16k: np.ndarray, duration: float,
                      progress: Callable[[float], None]) -> tuple[list[dict], dict]:
    """Segments [{start, end, text, words: [{start, end, text}]}] and info about the language."""
    segments_iter, info = model.transcribe(
        audio_16k, word_timestamps=True, vad_filter=True, beam_size=5,
        condition_on_previous_text=False,  # stops one misheard line from repeating through the song
    )
    segments = []
    for seg in segments_iter:
        words = [{"start": round(float(w.start), 3), "end": round(float(w.end), 3), "text": w.word.strip()}
                 for w in (seg.words or []) if w.word.strip()]
        segments.append({"start": round(float(seg.start), 3), "end": round(float(seg.end), 3),
                         "text": seg.text.strip(), "words": words})
        if duration > 0:
            progress(min(1.0, float(seg.end) / duration))
    return segments, {"language": info.language, "language_probability": round(float(info.language_probability), 3)}


# --- the command ----------------------------------------------------------------------

def known_song(run: common.Run, artist: str | None, title: str | None) -> tuple[str | None, str | None]:
    """Artist and title from the arguments, else from what `process` recorded for a link
    (the Deezer track it was matched from, when there is one)."""
    link = (run.result.get("input") or {}).get("link") or {}
    deezer = (link.get("matched_from") or {}).get("deezer") or {}
    artist = artist or deezer.get("artist") or link.get("artist")
    title = title or deezer.get("title_short") or deezer.get("title") or link.get("title")
    return (artist.strip() if isinstance(artist, str) and artist.strip() else None,
            title.strip() if isinstance(title, str) and title.strip() else None)


def run_lyrics(run_dir: Path, reporter: common.PlayAlongReporter, artist: str | None = None,
               title: str | None = None, source: str = "auto", device: str = "auto",
               get: Callable[[str], object] = http_get_json) -> Path:
    t0 = time.perf_counter()
    reporter.update("start", 0, "Getting the lyrics")
    run = common.load_run(run_dir)
    duration = run.duration_s
    artist, title = known_song(run, artist, title)
    payload = run.header("lyrics") | {"artist": artist, "title": title, "duration_s": duration,
                                         "instrumental": False, "lrclib": None, "transcriber": None,
                                         "note": None, "word_times": None}
    entry = None
    if source in ("auto", "lrclib") and artist and title:
        reporter.update("fetch", 0, f"Looking for the lyrics of {artist} - {title} on lrclib.net")
        try:
            entry = lookup_lrclib(artist, title, duration, get)
        except LinkError as exc:
            if source == "lrclib":
                raise exc.at("fetch")
            log.warning("LRCLIB lookup failed: %s", exc.message)
            payload["note"] = f"lrclib.net could not be reached ({exc.message}), so the lyrics were transcribed."
        reporter.update("fetch", 1, "Lyrics found on lrclib.net" if entry else "No lyrics found on lrclib.net")
    elif source == "lrclib":
        raise EngineError("the artist and the title are needed to look the lyrics up", "input", "start")

    plain: list[str] | None = None
    if entry:
        payload["lrclib"] = {"id": entry.get("id"), "artist": entry.get("artistName"), "title": entry.get("trackName"),
                             "album": entry.get("albumName"), "duration_s": entry.get("duration"),
                             "synced": bool(entry.get("syncedLyrics"))}
        if entry.get("instrumental"):
            payload |= {"source": "lrclib", "instrumental": True, "lines": []}
            return _write(run, payload, reporter, t0)
        if entry.get("syncedLyrics"):
            lines = parse_lrc(entry["syncedLyrics"], duration)
            estimated = not all(has_times(ln["words"]) for ln in lines)
            voice = NO_VOICE
            if estimated and "vocals" in run.stem_names and run.stem_present("vocals"):
                reporter.update("analyse", 0, "Timing the words with the vocals")
                voice = _hear(run)
            how = "vocals" if len(voice.level) else "syllables"
            payload |= {"source": "lrclib", "lines": time_lines(lines, voice), "word_times": how if estimated else None}
            return _write(run, payload, reporter, t0)
        plain = plain_lines(entry.get("plainLyrics") or "") or None
    elif source == "lrclib":
        raise EngineError(f"lrclib.net has no lyrics for {artist} - {title}", "source", "fetch")

    # Transcription (with or without plain lyrics to time).
    if "vocals" not in run.stem_names:
        raise EngineError("this track has no vocal part to transcribe (its parts: "
                          f"{', '.join(run.stem_names)})", "input", "analyse")
    if not run.stem_present("vocals"):
        raise EngineError("no singing was found in the vocal part, so there are no lyrics to transcribe",
                          "input", "analyse")
    dev = whisper_device(device)
    load = lambda f, m: reporter.update("load_model", f, m)  # noqa: E731
    try:
        model = load_whisper(dev, load)
    except EngineError:
        if device != "auto" or dev != "cuda":
            raise
        load(0.5, "The graphics card could not load the speech model; using the processor")
        dev = "cpu"
        model = load_whisper(dev, load)
    reporter.update("load_model", 1, "Speech model ready")
    reporter.update("analyse", 0, "Listening to the vocals")
    audio = common.load_mono(run, ["vocals"], WHISPER_SR)
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    if peak > 0:
        audio = (audio / peak * 0.9).astype(np.float32)
    progress = lambda f: reporter.update("analyse", 0.95 * f, "Listening to the vocals")  # noqa: E731
    try:
        segments, info = transcribe_vocals(model, audio, duration, progress)
    except RuntimeError as exc:  # a CUDA failure half-way (out of memory, driver)
        if device != "auto" or dev != "cuda":
            raise EngineError(f"the transcription failed: {exc}", "model", "analyse") from exc
        reporter.update("analyse", 0, "The graphics card failed; transcribing on the processor")
        dev = "cpu"
        model = load_whisper(dev, load)
        segments, info = transcribe_vocals(model, audio, duration, progress)
    payload["transcriber"] = {"name": "faster-whisper", "model": WHISPER_MODEL, "device": dev, **info}
    heard = [w for s in segments for w in s["words"]]
    if plain:
        voice = listen(audio, WHISPER_SR)
        lines, share = align_plain(plain, heard, duration, lambda texts, a, b: place_between(texts, a, b, voice))
        payload["aligned_share"] = share
        if share >= MIN_ALIGNED_SHARE:
            payload |= {"source": "lrclib_timed", "lines": lines}
            return _write(run, payload, reporter, t0)
        payload["note"] = ("The lyrics found on lrclib.net did not match the singing (another version?), "
                           "so these are the transcribed words.")
    payload |= {"source": "transcribed", "lines": lines_from_segments(segments)}
    return _write(run, payload, reporter, t0)


def _hear(run: common.Run) -> Voice:
    """What the run's vocal stem says about the singing. A stem that cannot be read costs the
    words' times, not the lyrics."""
    try:
        return listen(common.load_mono(run, ["vocals"], WHISPER_SR), WHISPER_SR)
    except Exception as exc:  # noqa: BLE001
        log.warning("the vocal part could not be read, words are timed by syllables: %s", exc)
        return NO_VOICE


def _write(run: common.Run, payload: dict, reporter: common.PlayAlongReporter, t0: float) -> Path:
    payload["timings"] = {"total_s": round(time.perf_counter() - t0, 2)}
    reporter.update("write", 0, "Writing the lyrics")
    path = common.write_json(run.out_path("lyrics.json"), payload)
    sections.refresh(run.dir)
    reporter.update("write", 1, f"{len(payload.get('lines') or [])} lines of lyrics")
    return path
