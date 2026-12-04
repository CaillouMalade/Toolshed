"""CLI contract tests. They use the weightless `hpss-baseline` separator so they run in seconds
without downloading a model; the pipeline and JSON contract are the same for every model."""

import json
import subprocess
import sys

from music_encoder_engine import synth
from music_encoder_engine.contract import check_events, check_result

from .conftest import make_mp4, needs_ffmpeg, write_wav

pytestmark = needs_ffmpeg


def run_cli(*args):
    return subprocess.run([sys.executable, "-m", "music_encoder_engine", *map(str, args)],
                          capture_output=True, text=True, encoding="utf-8", timeout=600)


def test_json_mode_follows_contract(tmp_path):
    band = synth.band_mix(10.0, 44100)
    wav = write_wav(tmp_path / "band.wav", synth.to_stereo(sum(band.values())))
    mp4 = make_mp4(wav, tmp_path / "band.mp4", 10.0)
    out = tmp_path / "out dir with spaces"
    proc = run_cli("process", mp4, "--out", out, "--model", "hpss-baseline", "--json")
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert check_events(lines) == []
    final = json.loads(lines[-1])
    assert final["event"] == "done"
    result_path = out / "result.json"
    assert final["result_path"] == str(result_path.resolve())
    assert check_result(result_path) == []
    result = json.loads(result_path.read_text(encoding="utf-8"))
    assert result["separator"]["device"] == "cpu"
    assert result["input"]["audio_codec"] == "aac"
    assert {s["name"] for s in result["stems"]} == {"drums", "bass", "other"}


def test_human_mode_prints_lines(tmp_path):
    wav = write_wav(tmp_path / "tone.wav", synth.tone(220.0, 3.0, 44100) * 0.3)
    proc = run_cli("process", wav, "--out", tmp_path / "o", "--model", "hpss-baseline")
    assert proc.returncode == 0, proc.stderr
    assert "%] describe:" in proc.stdout and not proc.stdout.lstrip().startswith("{")


def test_missing_input_ends_with_error_event(tmp_path):
    proc = run_cli("process", tmp_path / "missing.mp4", "--out", tmp_path / "o", "--json")
    assert proc.returncode == 1
    lines = proc.stdout.splitlines()
    assert check_events(lines) == []
    final = json.loads(lines[-1])
    assert final["event"] == "error" and final["error_type"] == "input" and final["stage"] == "decode"


def test_bad_usage_exits_2(tmp_path):
    proc = run_cli("process", tmp_path / "x.wav")  # --out missing
    assert proc.returncode == 2
