"""Segmented inference with overlap-add, independent of the model.

The track is cut into windows of `segment` samples that overlap by `overlap` (a fraction).
Each window goes through `process` separately, so memory depends on the window length, not
the song length. Overlapping outputs are blended with triangular weights (largest in the
middle of a window, where the model has context on both sides) and divided by the summed
weights, which is the scheme Demucs uses in `demucs.apply.apply_model`.
"""

from __future__ import annotations

from typing import Callable

import torch

from .base import ProgressFn

# process(batch shaped (B, channels, segment)) -> (B, sources, channels, segment)
ProcessFn = Callable[[torch.Tensor], torch.Tensor]


def chunk_offsets(length: int, segment: int, overlap: float) -> list[int]:
    stride = max(1, int((1 - overlap) * segment))
    offsets = list(range(0, max(length - segment, 0) + 1, stride))
    if offsets[-1] + segment < length:  # make sure the tail is covered
        offsets.append(offsets[-1] + stride)
    return offsets


def triangle_weight(segment: int) -> torch.Tensor:
    half = segment // 2
    w = torch.cat([torch.arange(1, half + 1), torch.arange(segment - half, 0, -1)]).float()
    return w / w.max()


def overlap_add(
    process: ProcessFn,
    mix: torch.Tensor,
    num_sources: int,
    segment: int,
    overlap: float,
    device: torch.device | str,
    batch_size: int = 1,
    progress: ProgressFn | None = None,
    reflect_pad: bool = False,
) -> torch.Tensor:
    """Run `process` over `mix` (channels, length) in overlapping windows.

    Inputs are moved to `device` one batch at a time; the full-length output stays on the
    CPU, so accelerator memory holds only `batch_size` windows. Returns
    (num_sources, channels, length) on the CPU.

    The last window is usually shorter than `segment` and has to be padded. By default it is
    padded with zeros (what Demucs does). With `reflect_pad`, a window that is more than half
    full is padded with its own mirror image instead, which is what the band-split models were
    validated with (ZFTurbo's `demix`): they see music up to the edge rather than a sudden cut
    to silence.
    """
    channels, length = mix.shape
    offsets = chunk_offsets(length, segment, overlap)
    weight = triangle_weight(segment)
    out = torch.zeros(num_sources, channels, length)
    total_weight = torch.zeros(length)

    for start in range(0, len(offsets), batch_size):
        batch_offsets = offsets[start : start + batch_size]
        windows = torch.zeros(len(batch_offsets), channels, segment)
        for i, off in enumerate(batch_offsets):
            piece = mix[:, off : off + segment]
            n = piece.shape[-1]
            if reflect_pad and segment // 2 < n < segment:
                piece = torch.nn.functional.pad(piece, (0, segment - n), mode="reflect")
            windows[i, :, : piece.shape[-1]] = piece  # zero-pad whatever is still missing
        with torch.inference_mode():
            result = process(windows.to(device)).float().cpu()
        for i, off in enumerate(batch_offsets):
            n = min(segment, length - off)
            out[..., off : off + n] += result[i, ..., :n] * weight[:n]
            total_weight[off : off + n] += weight[:n]
        if progress:
            done = min(start + batch_size, len(offsets))
            progress(done / len(offsets), f"chunk {done}/{len(offsets)}")

    return out.div_(total_weight)  # in place: no second full-length copy (0.6 GB per 10 minutes, 6 stems)
