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


@pytest.mark.parametrize("length", [400, 501, 999, 1000, 1600, 4321])
def test_reflect_pad_still_reconstructs_exactly(length):
    """Mirror-padding the last window changes what the model sees, not what is kept."""
    torch.manual_seed(0)
    mix = torch.randn(2, length)
    out = overlap_add(fake_model, mix, num_sources=2, segment=1000, overlap=0.5, device="cpu",
                      reflect_pad=True)
    torch.testing.assert_close(out.sum(0), mix)


def test_reflect_pad_fills_the_last_window_with_a_mirror_image():
    seen = []

    def spy(batch: torch.Tensor) -> torch.Tensor:
        seen.append(batch.clone())
        return batch.unsqueeze(1)

    mix = torch.arange(1, 701, dtype=torch.float32).repeat(2, 1)  # 700 samples, segment 1000
    overlap_add(spy, mix, num_sources=1, segment=1000, overlap=0.5, device="cpu", reflect_pad=True)
    window = seen[0][0, 0]
    assert window[699] == 700 and window[700] == 699 and window[999] == 400  # mirrored, not zeros
    seen.clear()
    overlap_add(spy, mix, num_sources=1, segment=1000, overlap=0.5, device="cpu")
    assert seen[0][0, 0, 700:].abs().sum() == 0  # default stays zero padding
