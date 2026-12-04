import pytest
import torch

from music_encoder_engine.separation.chunking import chunk_offsets, overlap_add


def fake_model(batch: torch.Tensor) -> torch.Tensor:
    """Two 'sources': 0.25 x input and 0.75 x input. Sums back to the input."""
    return torch.stack([0.25 * batch, 0.75 * batch], dim=1)


@pytest.mark.parametrize("length", [1, 999, 1000, 1001, 4321, 10_000])
@pytest.mark.parametrize("batch_size", [1, 3])
def test_overlap_add_reconstructs_exactly(length, batch_size):
    torch.manual_seed(0)
    mix = torch.randn(2, length)
    calls = []
    out = overlap_add(fake_model, mix, num_sources=2, segment=1000, overlap=0.25, device="cpu",
                      batch_size=batch_size, progress=lambda f, m: calls.append(f))
    assert out.shape == (2, 2, length)
    torch.testing.assert_close(out[0], 0.25 * mix)
    torch.testing.assert_close(out.sum(0), mix)
    assert calls[-1] == 1.0 and calls == sorted(calls)


def test_offsets_cover_the_whole_track():
    for length in (1, 500, 1000, 1750, 1751, 9999):
        offs = chunk_offsets(length, 1000, 0.25)
        assert offs[0] == 0 and offs[-1] + 1000 >= length
        assert all(b - a == 750 for a, b in zip(offs, offs[1:]))
