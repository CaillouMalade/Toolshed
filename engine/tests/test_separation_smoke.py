"""Real htdemucs_6s inference on a short synthetic mix. Skipped when the weights are not in the
local Hugging Face cache, so the test suite never downloads a model by itself.
Download them once with: uv run python -c "from demucs.pretrained import get_model; get_model('htdemucs_6s')"
"""

import json
import subprocess
import sys

import numpy as np
import pytest

from music_encoder_engine import synth
from music_encoder_engine.contract import check_events, check_result
from music_encoder_engine.separation.demucs_separator import DemucsSeparator, weights_cached

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(not weights_cached("htdemucs_6s"), reason="htdemucs_6s weights not downloaded"),
]


def test_htdemucs_6s_separates_synthetic_band():
    import torch

    sr = 44100
    band = synth.band_mix(12.0, sr)
    mix = synth.to_stereo(sum(band.values()))
    sep = DemucsSeparator("htdemucs_6s")
    sep.load("cuda" if torch.cuda.is_available() else "cpu")
    stems = sep.separate(mix)

    assert list(stems) == ["drums", "bass", "other", "vocals", "guitar", "piano"]
    for audio in stems.values():
        assert audio.shape == mix.shape and audio.dtype == np.float32
    # The stems add back to the mix (model residual is small).
    residual = sum(stems.values()) - mix
    assert 10 * np.log10(np.mean(residual**2) / np.mean(mix**2)) < -20
    # Energy lands in plausible stems: drums and bass carry their parts, no fake vocals.
    def power(x):
        return float(np.mean(x**2))
    assert power(stems["drums"]) > 0.5 * power(synth.to_stereo(band["drums"]))
    assert power(stems["bass"]) > 0.5 * power(synth.to_stereo(band["bass"]))
    assert power(stems["vocals"]) < 1e-3 * power(mix)


def test_cli_on_the_cpu_without_a_model_runs_htdemucs_6s(tmp_path):
    """The no-GPU default, through the real CLI: `--device cpu` and no `--model`."""
    import soundfile as sf

    wav = tmp_path / "band.wav"
    sf.write(str(wav), synth.to_stereo(sum(synth.band_mix(8.0, 44100).values())).T, 44100, subtype="FLOAT")
    out = tmp_path / "out"
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "process", str(wav), "--out", str(out),
                           "--device", "cpu", "--json"], capture_output=True, text=True, encoding="utf-8", timeout=600)
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert check_events(lines) == [] and check_result(out / "result.json") == []
    assert any("using htdemucs_6s" in json.loads(line)["message"] for line in lines)
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert result["separator"]["name"] == "htdemucs_6s" and result["separator"]["device"] == "cpu"
    assert [s["name"] for s in result["stems"]] == ["drums", "bass", "other", "vocals", "guitar", "piano"]
