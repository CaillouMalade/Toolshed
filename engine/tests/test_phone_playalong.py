"""Play along on the phone: the engine's chords and chord-sheet commands over phone_compat give
the desktop's answers, and the app's Python bridge (toolshed_android.analysis "playalong")
runs them on a run folder whose parts it cannot decode itself. All audio is generated here."""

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
from phone_compat import soundfile as psf  # noqa: E402
import toolshed_android  # noqa: E402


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
