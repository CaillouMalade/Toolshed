"""Offline regression checks. Optional integration takes an authorized guitar WAV."""

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from music_encoder_engine.playalong import acoustic, fretting, tab


def test_empty():
    assert acoustic.place([], np.zeros(0)) == []
    assert acoustic.adjust(np.zeros(0), []) == []


def test_rest():
    rest = {"start": 0, "end": 1, "root": None, "quality": None, "label": "N"}
    assert acoustic.adjust(np.zeros(1), [rest]) == [rest]


def test_fret_limits():
    for pitch in range(fretting.GUITAR.lowest, fretting.GUITAR.highest + 1):
        note = fretting.Note(0, 0.1, pitch, 0.7)
        notes, stats = tab.build_tab(
            [note], fretting.GUITAR, "guitar", acoustic_audio=np.zeros(0)
        )
        assert stats["dropped"] == 0
        n = notes[0]
        assert acoustic.OPEN[n["string"]] + n["fret"] == pitch
        assert 0 <= n["fret"] <= 22 and n["velocity"] == 0.7


@pytest.mark.skipif(
    not os.getenv("LOCAL_GUITAR_WAV"),
    reason="requires authorized recording and cached Basic Pitch",
)
def test_cli(tmp_path):
    wav = Path(os.environ["LOCAL_GUITAR_WAV"]).resolve()
    duration = sf.info(wav).duration
    result = {
        "schema_version": 1,
        "audio": {"duration_s": duration},
        "stems": [{"name": "guitar", "path": str(wav), "present": True}],
        "description": {},
    }
    (tmp_path / "result.json").write_text(json.dumps(result))

    def run(command, *args, enabled=True):
        subprocess.run(
            [
                sys.executable,
                "-m",
                "music_encoder_engine",
                command,
                *args,
                str(tmp_path),
            ],
            check=True,
            env={**os.environ, "TOOLSHED_ACOUSTIC": "1" if enabled else "0"},
            timeout=120,
        )
        name = "tab-guitar" if command == "tab" else "chords"
        return json.loads(
            (tmp_path / "playalong" / (name + ".json")).read_text(encoding="utf-8")
        )

    tabs = run("tab", "--part", "guitar")
    assert tabs["stats"]["placement"] == "acoustic-v1" and tabs["notes"]
    for n in tabs["notes"]:
        assert acoustic.OPEN[n["string"]] + n["fret"] == n["midi"]
    chords = run("chords")
    assert chords["method"].endswith("+acoustic-v1") and chords["chords"]
    assert chords["vocabulary"] == "major-minor-seventh"
    for seg in chords["chords"]:
        assert 0 <= seg["start"] < seg["end"] <= duration + 0.001
    assert "acoustic" not in run("chords", "--no-v3")["method"]
    assert "placement" not in run("tab", "--part", "guitar", enabled=False)["stats"]


def test_corrupt_cached_model(monkeypatch, tmp_path):
    from music_encoder_engine.playalong import ranking

    model = tmp_path / "incorrect.npz"
    model.write_bytes(bytes(ranking.MODEL.size))
    monkeypatch.setattr(ranking, "fetch", lambda *a, **kw: model)
    assert ranking._load.__wrapped__() is None


def test_acoustic_model_offline(monkeypatch):
    from music_encoder_engine.playalong import ranking

    def offline(*args, **kwargs):
        raise OSError("offline")

    monkeypatch.setattr(ranking, "fetch", offline)
    assert ranking._load.__wrapped__() is None


def test_numpy_fallback(monkeypatch):
    monkeypatch.setitem(sys.modules, "scipy.optimize", None)
    assert np.allclose(
        acoustic.activations(np.eye(3), np.array([0.3, -0.5, 1.0])), [0.3, 0, 1]
    )


@pytest.mark.skipif(
    not os.getenv("LOCAL_GUITAR_WAV"), reason="requires verified model cache"
)
def test_trained_inference(monkeypatch):
    from music_encoder_engine.playalong import ranking

    monkeypatch.setenv("TOOLSHED_ACOUSTIC", "1")
    for task, width, count in (("tabs", 43, 6), ("chords", 39, 24)):
        x = np.zeros((2, width))
        if task == "tabs":
            x[:, 0] = 60
        result = ranking.rank(task, x)
        assert result.shape == (2, count)
        assert np.isfinite(result).all() and np.ptp(result[0]) > 0
