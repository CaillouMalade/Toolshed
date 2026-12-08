"""The fast BS-RoFormer path (separation/fast_roformer.py) is the vendored network's own
arithmetic, regrouped: in fp32 it must give the same output, and in fp16 on CUDA the same within
half precision. Small random networks with the real band layout, so no weights are needed."""

import pytest
import torch

from music_encoder_engine.separation.fast_roformer import FastBSRoformer, _runs, supports
from music_encoder_engine.separation.msst_specs import _BS_BANDS, SPECS
from music_encoder_engine.separation.vendor.msst.bs_roformer import BSRoformer


def small_model(seed=0, num_stems=3):
    torch.manual_seed(seed)
    model = BSRoformer(dim=32, depth=2, stereo=True, num_stems=num_stems, time_transformer_depth=1,
                       freq_transformer_depth=1, freqs_per_bands=_BS_BANDS, dim_head=16, heads=2,
                       flash_attn=True, dim_freqs_in=1025, stft_n_fft=2048, stft_hop_length=512,
                       stft_win_length=2048, mask_estimator_depth=2, mlp_expansion_factor=2).eval()
    # Non-trivial norms and biases, so a band or a part taken out of order would show.
    with torch.no_grad():
        for name, p in model.named_parameters():
            if name.endswith("gamma") or name.endswith("bias"):
                p.add_(0.3 * torch.randn_like(p))
    return model


def test_runs_of_equal_band_widths():
    widths = tuple(4 * f for f in _BS_BANDS)
    assert _runs(widths) == [(0, 24, 8), (24, 12, 16), (36, 8, 48), (44, 8, 96), (52, 8, 192), (60, 1, 512), (61, 1, 516)]
    assert _runs((1, 1, 2, 1)) == [(0, 2, 1), (2, 1, 2), (3, 1, 1)]


def test_the_shipped_configuration_is_supported():
    spec = SPECS["bs_roformer_sw"]
    assert spec.fast_fp16 and spec.arch == "bs_roformer"
    assert supports(small_model())
    assert not supports(torch.nn.Linear(2, 2))


def test_fp32_fast_path_equals_the_network():
    reference = small_model()
    audio = 0.3 * torch.randn(2, 2, 44100)
    with torch.inference_mode():
        expected = reference(audio)
    fast = FastBSRoformer(small_model(), dtype=torch.float32)
    got = fast(audio)
    assert got.shape == expected.shape == (2, 3, 2, 44100)
    assert torch.allclose(got, expected, atol=2e-5, rtol=1e-4), (got - expected).abs().max()


def test_the_rotation_equals_the_library_far_into_the_sequence():
    from rotary_embedding_torch import RotaryEmbedding

    from music_encoder_engine.separation.fast_roformer import _Rotary

    torch.manual_seed(3)
    lib = RotaryEmbedding(dim=16)
    q = torch.randn(2, 4, 1200, 16)
    expected = lib.rotate_queries_or_keys(q)
    got = _Rotary(lib).rotate_queries_or_keys(q)
    assert torch.allclose(got, expected, atol=1e-4), (got - expected).abs().max()


def test_silence_stays_silent_and_finite():
    fast = FastBSRoformer(small_model(), dtype=torch.float32)
    got = fast(torch.zeros(1, 2, 22050))
    assert torch.isfinite(got).all() and got.abs().max() == 0


@pytest.mark.skipif(not torch.cuda.is_available(), reason="needs CUDA")
def test_fp16_fast_path_matches_autocast_on_cuda():
    reference = small_model(seed=1).cuda()
    audio = 0.3 * torch.randn(1, 2, 88200, device="cuda")
    with torch.inference_mode(), torch.autocast("cuda", dtype=torch.float16):
        expected = reference(audio).float()
    fast = FastBSRoformer(small_model(seed=1)).cuda()
    got = fast(audio)
    assert got.dtype == torch.float32
    # Rotary angles kept in fp32 (a fp16 angle at position 1,000 is off by up to a radian).
    rotary = [m for m in fast.layers.modules() if type(m).__name__ == "_Rotary"]
    assert rotary and all(m.freqs.dtype == torch.float32 for m in rotary)
    err = (got - expected).abs().max() / expected.abs().max()
    assert err < 2e-2, err
