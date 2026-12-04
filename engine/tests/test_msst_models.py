"""The vendored band-split networks and their wrapper.

The first tests build tiny randomly initialised networks, so they need no weights and check
only that the code runs and shapes line up. The last one runs the real checkpoints and is
skipped for every model whose weights are not already in the cache (the test suite never
downloads a model by itself; any run of the CLI with `--model <name>` fetches it).
"""

import re

import numpy as np
import pytest
import torch

from music_encoder_engine import synth
from music_encoder_engine.separation import msst_separator
from music_encoder_engine.separation.msst_separator import SPECS, MsstSeparator, MsstSpec
from music_encoder_engine.separation.weights import WeightFile

NO_WEIGHTS = WeightFile("none", "file:///none", "0" * 64, 0)
ROFORMER = dict(dim=16, depth=1, stereo=True, time_transformer_depth=1, freq_transformer_depth=1,
                dim_head=8, heads=2, flash_attn=False, mask_estimator_depth=1)


def tiny(arch: str, outputs: tuple[str, ...], residual=None, **kwargs) -> MsstSeparator:
    spec = MsstSpec(name="tiny", arch=arch, weight=NO_WEIGHTS, model_kwargs=kwargs, outputs=outputs,
                    chunk_size=22050, residual=residual)
    sep = MsstSeparator(spec)
    torch.manual_seed(0)
    sep.model = msst_separator._build(spec).eval()
    return sep


@pytest.mark.parametrize("length", [10_000, 22_050, 50_000])
def test_tiny_bs_roformer_gives_named_stems_in_canonical_order(length):
    sep = tiny("bs_roformer", ("bass", "drums", "other", "vocals", "guitar", "piano"), num_stems=6, **ROFORMER)
    mix = np.random.default_rng(0).standard_normal((2, length)).astype(np.float32) * 0.1
    stems = sep.separate(mix)
    assert list(stems) == sep.sources == ["drums", "bass", "other", "vocals", "guitar", "piano"]
    for audio in stems.values():
        assert audio.shape == mix.shape and audio.dtype == np.float32 and np.isfinite(audio).all()
    assert sep.info()["precision"] == "fp32" and sep.info()["segment_s"] == 0.5


def test_tiny_mel_band_roformer_single_target_adds_the_residual():
    sep = tiny("mel_band_roformer", ("guitar",), residual="other", num_stems=1, num_bands=8,
               stft_hop_length=441, **ROFORMER)
    mix = np.random.default_rng(1).standard_normal((2, 30_000)).astype(np.float32) * 0.1
    stems = sep.separate(mix)
    assert list(stems) == ["guitar", "other"]
    np.testing.assert_allclose(stems["guitar"] + stems["other"], mix, atol=1e-6)


def test_tiny_scnet_runs():
    sep = tiny("scnet", ("drums", "bass", "other", "vocals"), sources=["drums", "bass", "other", "vocals"],
               dims=[4, 8, 16, 32], num_dplayer=2)  # layers alternate FFT / inverse FFT: even count
    mix = np.random.default_rng(2).standard_normal((2, 30_000)).astype(np.float32) * 0.1
    stems = sep.separate(mix)
    assert list(stems) == ["drums", "bass", "other", "vocals"]
    assert all(a.shape == mix.shape and np.isfinite(a).all() for a in stems.values())


def test_every_weight_file_is_pinned():
    for spec in SPECS.values():
        w = spec.weight
        assert re.fullmatch(r"[0-9a-f]{64}", w.sha256), spec.name
        assert w.size > 1_000_000 and w.url.startswith("https://")
        # an immutable address: a Hugging Face commit or a GitHub release asset
        assert re.search(r"/resolve/[0-9a-f]{40}/", w.url) or "/releases/download/" in w.url, w.url
        assert set(spec.outputs) <= set(msst_separator.CANONICAL_ORDER)


@pytest.mark.slow
@pytest.mark.parametrize("name", sorted(SPECS))
def test_real_checkpoint_separates_synthetic_band(name):
    if not msst_separator.weights_cached(name):
        pytest.skip(f"{name} weights not downloaded")
    band = synth.band_mix(16.0, 44100)  # longer than one window for every model
    mix = synth.to_stereo(sum(band.values()))
    sep = MsstSeparator(name)
    sep.load("cuda" if torch.cuda.is_available() else "cpu")
    stems = sep.separate(mix)
    sep.model.to("cpu")
    assert list(stems) == sep.sources
    for audio in stems.values():
        assert audio.shape == mix.shape and audio.dtype == np.float32 and np.isfinite(audio).all()

    def power(x):
        return float(np.mean(x**2))
    if "drums" in stems:  # multi-stem models: drums and bass land in their stems, no fake vocals
        assert power(stems["drums"]) > 0.5 * power(synth.to_stereo(band["drums"]))
        assert power(stems["bass"]) > 0.5 * power(synth.to_stereo(band["bass"]))
        assert power(stems["vocals"]) < 1e-2 * power(mix)
    else:  # single-target models: target + rest is exactly the mix
        np.testing.assert_allclose(sum(stems.values()), mix, atol=1e-5)
