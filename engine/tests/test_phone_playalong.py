"""Play along on the phone: the engine's chords, chord-sheet, tab, drums and lyrics commands over
phone_compat give the desktop's answers, and the app's Python bridge (toolshed_android.analysis
"playalong") runs them on a run folder whose parts it cannot decode itself, with the tab's
network run outside Python as the phone's Rust core runs it. All audio is generated here."""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from music_encoder_engine import decode
from music_encoder_engine.playalong import chords as ch
from music_encoder_engine.playalong import common, sheet
from music_encoder_engine.playalong import testsignals as ts

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine" / "android"))
sys.path.insert(0, str(ROOT / "app" / "src-tauri" / "gen" / "android" / "app" / "src" / "main" / "python"))

from phone_compat import librosa as plib  # noqa: E402
from phone_compat import scipy_ndimage as pnd  # noqa: E402
from phone_compat import scipy_signal as psig  # noqa: E402
from phone_compat import soundfile as psf  # noqa: E402
import toolshed_android  # noqa: E402

from music_encoder_engine.playalong import transcribe as tr  # noqa: E402
from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp  # noqa: E402
from music_encoder_engine.separation.weights import is_cached  # noqa: E402

needs_basic_pitch = pytest.mark.skipif(not is_cached(tr.BASIC_PITCH_ONNX),
                                       reason="Basic Pitch weights not downloaded (run `music-encoder-engine tab` once)")


def without_timings(path: Path) -> dict:
    out = json.loads(path.read_text(encoding="utf-8"))
    out.pop("timings", None)
    return out


@pytest.fixture(scope="module")
def song():
    return ts.chord_song(3, duration=16.0)


def test_the_chords_and_a_sheet_over_phone_compat_are_the_desktops(song, tmp_path, monkeypatch):
    desk = ts.write_run(song, tmp_path / "desk", bleed=0.1)
    phone = tmp_path / "phone"
    shutil.copytree(desk, phone)
    text = " ".join(ch.chord_label(c[2], c[3], False) for c in song.chords)
    (tmp_path / "sheet.txt").write_text(text, encoding="utf-8")
    report = lambda: common.make_reporter(open(tmp_path / "events.txt", "w"), True)  # noqa: E731
    want = [ch.run_chords(desk, report()), sheet.run_sheet(desk, tmp_path / "sheet.txt", report())]
    monkeypatch.setitem(sys.modules, "librosa", plib)
    got = [ch.run_chords(phone, report()), sheet.run_sheet(phone, tmp_path / "sheet.txt", report())]
    for w, g in zip(want, got):
        assert without_timings(g) == without_timings(w)
    assert without_timings(phone / "playalong" / "sections.json") == without_timings(desk / "playalong" / "sections.json")


class Progress:
    """Kotlin's job object (ToolshedPlugin.Fetch): what Python reports as the job goes."""

    def __init__(self, stop_job: str | None = None):
        self.lines: list[str] = []
        self.stop_job = stop_job

    def update(self, fraction: float, message: str) -> None:
        self.lines.append(message)
        if self.stop_job:
            toolshed_android.cancel(self.stop_job)


def phone_run(song, path: Path) -> tuple[Path, dict]:
    """A run folder as the phone keeps it: parts the engine cannot read (FLAC on the phone,
    unreadable bytes here), and their samples as raw float32, as the Rust core decodes them."""
    run = ts.write_run(song, path, bleed=0.1)
    result = json.loads((run / "result.json").read_text(encoding="utf-8"))
    decoded, rate = {}, 0
    for stem in result["stems"]:
        audio, rate = sf.read(run / stem["path"], dtype="float32", always_2d=True)
        (run / stem["path"]).unlink()
        stem["path"] = stem["path"].replace(".wav", ".flac")
        (run / stem["path"]).write_bytes(b"not audio")
        raw = path.parent / f"{path.name}-{stem['name']}.f32"
        raw.write_bytes(np.ascontiguousarray(audio, dtype="<f4").tobytes())
        decoded[str(run / stem["path"])] = str(raw)
    (run / "result.json").write_text(json.dumps(result), encoding="utf-8")
    return run, {"decoded": decoded, "sr": rate}


def test_the_bridge_runs_the_engines_command_on_the_decoded_parts(song, tmp_path, monkeypatch):
    # Here soundfile is the real one, which does not know the phone's decoded parts.
    monkeypatch.setattr(decode, "sf", psf)
    run, args = phone_run(song, tmp_path / "run")
    progress = Progress()
    out = json.loads(toolshed_android.analysis("playalong", json.dumps({**args, "argv": ["chords", str(run)]}), "job-1", progress))
    assert out["ok"] is True and out["error"] is None
    assert out["done"]["event"] == "done" and Path(out["done"]["result_path"]) == (run / "playalong" / "chords.json").resolve()
    events = [json.loads(line) for line in progress.lines]
    assert [e["event"] for e in events][-1] == "done"
    assert all(e["event"] == "progress" for e in events[:-1]) and len(events) > 3
    assert psf.native_decoder is None
    # The same chords as from the parts' own files.
    ref = ts.write_run(song, tmp_path / "ref", bleed=0.1)
    assert without_timings(run / "playalong" / "chords.json")["chords"] == without_timings(ch.run_chords(ref, common.make_reporter(open(tmp_path / "e.txt", "w"), True)))["chords"]


def test_the_bridge_says_what_failed_and_stops_when_asked(song, tmp_path, monkeypatch):
    monkeypatch.setattr(decode, "sf", psf)
    run, args = phone_run(song, tmp_path / "run")
    out = json.loads(toolshed_android.analysis("playalong", json.dumps({**args, "argv": ["chords", str(tmp_path)]}), "job-2", Progress()))
    assert out["ok"] is False and out["error"]["error_type"] == "input"
    out = json.loads(toolshed_android.analysis("playalong", json.dumps({**args, "argv": ["chords", str(run)]}), "job-3", Progress(stop_job="job-3")))
    assert out == {"ok": False, "cancelled": True}
    assert not (run / "playalong" / "chords.json").exists()


def phone_libraries(monkeypatch) -> None:
    """The phone's stand-ins in place of librosa and SciPy, also where the vendored Basic Pitch
    bound them when it was imported."""
    monkeypatch.setitem(sys.modules, "librosa", plib)
    monkeypatch.setitem(sys.modules, "scipy.ndimage", pnd)
    monkeypatch.setitem(sys.modules, "scipy.signal", psig)
    monkeypatch.setattr(bp, "librosa", plib)
    monkeypatch.setattr(bp, "scipy", type(sys)("scipy"))
    bp.scipy.signal = psig


def test_the_drum_sheet_over_phone_compat_is_the_desktops(tmp_path, monkeypatch):
    from music_encoder_engine.playalong.drums import run_drums

    song = ts.drum_groove(0, duration=16.0, style="rock")
    song.parts["bass"] = np.zeros_like(song.parts["drums"])
    desk = ts.write_run(song, tmp_path / "desk")
    phone = tmp_path / "phone"
    shutil.copytree(desk, phone)
    report = lambda: common.make_reporter(open(tmp_path / "events.txt", "w"), True)  # noqa: E731
    want = without_timings(run_drums(desk, report()))
    phone_libraries(monkeypatch)
    assert without_timings(run_drums(phone, report())) == want
    assert want["hits"]


def rust_core(windows_path: str, model: dict, out_dir: Path) -> dict:
    """What sep/src/basicpitch.rs does with the windows `_tab_input` wrote: the network over
    them, eight at a time, each output appended to its own raw float32 file."""
    session = tr.load_session()
    x = np.fromfile(windows_path, dtype="<f4").reshape(-1, model["samples"], 1)
    files = {key: open(out_dir / f"tab-{key}.f32", "wb") for key in ("note", "onset", "contour")}
    for at in range(0, len(x), 8):
        for key, values in zip(files, session.run(list(bp.ONNX_OUTPUTS), {bp.ONNX_INPUT: x[at:at + 8]})):
            np.ascontiguousarray(values, dtype="<f4").tofile(files[key])
    for f in files.values():
        f.close()
    return {"windows": len(x)} | {key: str(out_dir / f"tab-{key}.f32") for key in files}


@needs_basic_pitch
def test_the_tab_through_the_bridge_is_the_desktops(tmp_path, monkeypatch):
    from music_encoder_engine.playalong.tab import run_tab

    song = ts.riff_song(11, duration=10.0, part="guitar")
    desk = ts.write_run(song, tmp_path / "desk", bleed=0.1)  # as phone_run writes it
    want = without_timings(run_tab(desk, "guitar", common.make_reporter(open(tmp_path / "e.txt", "w"), True)))
    monkeypatch.setattr(decode, "sf", psf)
    phone_libraries(monkeypatch)
    run, args = phone_run(song, tmp_path / "run")
    windows = tmp_path / "windows.f32"
    ask = {**args, "run_dir": str(run), "out": str(windows)}
    first = json.loads(toolshed_android.analysis("tab_input", json.dumps(ask | {"part": "guitar"})))
    assert first["ok"] is True and first["windows"] > 0
    assert first["weights"] == {"url": tr.BASIC_PITCH_ONNX.url, "file": tr.BASIC_PITCH_ONNX.filename,
                                "size": tr.BASIC_PITCH_ONNX.size, "sha256": tr.BASIC_PITCH_ONNX.sha256}
    # No bass in this run: the engine's own command will say so, the network is not needed.
    assert json.loads(toolshed_android.analysis("tab_input", json.dumps(ask | {"part": "bass"}))) == {"ok": True, "skip": True}
    model = rust_core(str(windows), first, tmp_path)
    progress = Progress()
    out = json.loads(toolshed_android.analysis(
        "playalong", json.dumps({**args, "argv": ["tab", str(run), "--part", "guitar"], "tab_model": model}), "job-4", progress))
    assert out["ok"] is True, out
    got = without_timings(run / "playalong" / "tab-guitar.json")
    assert got == want and got["notes"]
    # The replay is undone: the engine loads its own session again afterwards.
    from music_encoder_engine.playalong import tab

    assert tab.load_session is tr.load_session


def lrc(lines: list[dict]) -> str:
    return "\n".join(f"[{int(l['start'] // 60):02d}:{l['start'] % 60:05.2f}]{l['text']}" for l in lines)


def test_the_lyrics_through_the_bridge_are_the_desktops(tmp_path, monkeypatch):
    """Synced lyrics from lrclib.net, their words timed on the vocal part over phone_compat: the
    desktop's lyrics.json. Only plain lyrics: the phone says the speech model is needed."""
    from music_encoder_engine.playalong import lyrics as ly

    song, _, lines = ts.structured_song(2)
    entry = {"id": 9, "artistName": "The Band", "trackName": "Song", "albumName": None, "duration": song.duration,
             "instrumental": False, "plainLyrics": "\n".join(l["text"] for l in lines), "syncedLyrics": lrc(lines)}
    monkeypatch.setattr(ly, "lookup_lrclib", lambda *a, **k: entry)
    desk = ts.write_run(song, tmp_path / "desk", bleed=0.1)  # as phone_run writes it
    want = without_timings(ly.run_lyrics(desk, common.make_reporter(open(tmp_path / "e.txt", "w"), True), "The Band", "Song"))
    assert want["word_times"] == "vocals" and want["lines"]
    monkeypatch.setattr(decode, "sf", psf)
    phone_libraries(monkeypatch)
    run, args = phone_run(song, tmp_path / "run")
    argv = ["lyrics", str(run), "--artist", "The Band", "--title", "Song", "--source", "lrclib"]
    out = json.loads(toolshed_android.analysis("playalong", json.dumps({**args, "argv": argv}), "job-5", Progress()))
    assert out["ok"] is True, out
    assert without_timings(run / "playalong" / "lyrics.json") == want
    assert not (desk / "playalong" / "sections.json").exists()  # no chords: no sections, on either side
    assert not (run / "playalong" / "sections.json").exists()

    entry["syncedLyrics"] = None
    out = json.loads(toolshed_android.analysis("playalong", json.dumps({**args, "argv": argv}), "job-6", Progress()))
    assert out["ok"] is False and out["error"]["error_type"] == "input"
    assert out["error"]["message"] == toolshed_android.NO_SPEECH_MODEL
    assert ly.load_whisper.__name__ == "load_whisper"  # the desktop's again


# The gain a phone run's FLAC parts are stored at (sep/pipeline.rs); the Rust core undoes it when
# it decodes them, so the engine must not divide it out again (storage.read_part on the phone).
PHONE_GAIN = 0.8


def phone_copy(run: Path, path: Path) -> tuple[Path, dict]:
    """`run` copied as the phone keeps it: its parts and its original as FLAC the engine cannot
    read here (`separator.format` "flac" at a `stem_gain`, as sep/pipeline.rs writes), and their
    samples as raw float32 at the track's level, as the Rust core decodes them."""
    shutil.copytree(run, path)
    result = json.loads((path / "result.json").read_text(encoding="utf-8"))
    result["separator"].update({"format": "flac", "stem_gain": PHONE_GAIN})
    result["audio"]["sample_format"] = "int16"
    decoded = {}
    for entry in [*result["stems"], result["mix"]]:
        audio, rate = sf.read(path / entry["path"], dtype="float32", always_2d=True)
        (path / entry["path"]).unlink()
        entry["path"] = entry["path"].replace(".wav", ".flac")
        (path / entry["path"]).write_bytes(b"not audio")
        raw = path.parent / f"{path.name}-{Path(entry['path']).stem}.f32"
        raw.write_bytes(np.ascontiguousarray(audio, dtype="<f4").tobytes())
        decoded[str(path / entry["path"])] = str(raw)
    (path / "result.json").write_text(json.dumps(result), encoding="utf-8")
    return path, {"decoded": decoded, "sr": rate}


def rust_commit(run: Path, out: dict, args: dict) -> dict:
    """What the Rust core does with the bridge's answer (mobile/rework.rs): each changed part
    to its FLAC file (here its raw samples, readable through `decoded`), then result.json."""
    for w in out["written"]:
        (run / w["file"]).write_bytes(b"not audio")
        args["decoded"][str(run / w["file"])] = w["raw"]
    shutil.copy(args["pending"], run / "result.json")
    return json.loads((run / "result.json").read_text(encoding="utf-8"))


def comparable(result: dict) -> dict:
    """result.json without what differs between two runs of the same change: the time it took,
    and the files' format (the phone's FLAC at its gain, the desktop test run's float WAV)."""
    text = json.dumps(result).replace(".wav", ".flac")
    out = json.loads(text)
    for key in ("format", "stem_gain"):
        out["separator"].pop(key, None)
    out["audio"].pop("sample_format", None)
    assert len(out.pop("stem_revision")) == 32  # independently minted on each device
    for e in out.get("edits", []):
        e["seconds"] = None
    return out


def test_less_bleed_undo_and_reset_through_the_bridge_are_the_desktops(song, tmp_path, monkeypatch):
    from music_encoder_engine import rework
    from music_encoder_engine.progress import Reporter

    monkeypatch.setattr(decode, "sf", psf)
    # The phone computes less bleed in smaller blocks (the same sums: rework.cellwise): the
    # desktop's here uses the same blocks, so only the two STFTs' rounding tells them apart.
    monkeypatch.setattr(rework, "BLOCK", toolshed_android._BLEED_BLOCK)
    desk = ts.write_run(song, tmp_path / "desk", bleed=0.1)
    result = json.loads((desk / "result.json").read_text(encoding="utf-8"))
    parts = [decode.load_wav(desk / s["path"])[0] for s in result["stems"]]
    decode.write_wav(desk / "mix.wav", sum(parts) * np.float32(0.98), result["audio"]["sample_rate"])
    result["mix"] = {"path": "mix.wav"}
    result["description"]["loudness_lufs"] = None  # what describe() adds and the summary reads
    (desk / "result.json").write_text(json.dumps(result), encoding="utf-8")
    phone, decoded = phone_copy(desk, tmp_path / "phone")
    part = result["stems"][0]["name"]

    def bridge(action: str, job: str, **kw) -> dict:
        cache = tmp_path / f"cache-{job}"
        cache.mkdir()
        args = {**decoded, "run_dir": str(phone), "action": action, **kw, "out": str(cache), "pending": str(cache / "result.json")}
        progress = Progress()
        out = json.loads(toolshed_android.analysis("rework", json.dumps(args), job, progress))
        assert out["ok"] is True and out["error"] is None, out
        assert json.loads(progress.lines[-1])["event"] == "done"
        return rust_commit(phone, out, {**args, "decoded": decoded["decoded"]}) | {"_written": out["written"]}

    def desktop(action: str, **kw) -> dict:
        rework.rework(desk, action, Reporter(open(tmp_path / "events.txt", "w"), True), **kw)
        return json.loads((desk / "result.json").read_text(encoding="utf-8"))

    want = desktop("bleed", part=part, amount=-0.5)
    got = bridge("bleed", "job-r1", part=part, amount=-0.5)
    first = got["stem_revision"]
    written = got.pop("_written")
    assert comparable(got) == comparable(want)
    assert {w["file"] for w in written} == {f.replace(".wav", ".flac") for f in want["edits"][0]["files"]}
    assert "torch" not in sys.modules or sys.modules["torch"].__name__ == "torch"
    for w in written:
        name = Path(w["file"]).name.replace(".flac", ".wav")
        audio = np.fromfile(w["raw"], dtype="<f4").reshape(-1, 2).T
        assert np.max(np.abs(audio - decode.load_wav(desk / "stems" / name)[0])) < 1e-5, name

    # Undo and reset only point result.json back: nothing decoded, nothing written.
    for action in ("undo", "reset"):
        if action == "reset":
            desktop("bleed", part=part, amount=-0.3)
            bridge("bleed", "job-r2", part=part, amount=-0.3)
        want = desktop(action)
        got = bridge(action, f"job-{action}")
        assert got.pop("_written") == []
        assert got["stem_revision"] != first
        first = got["stem_revision"]
        assert comparable(got) == comparable(want)
        assert [s["path"] for s in got["stems"]] == [s["path"].replace(".wav", ".flac") for s in result["stems"]]
