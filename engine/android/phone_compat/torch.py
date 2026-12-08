"""The few PyTorch calls rework.py's bleed setting makes (`cellwise`, `bleed_deltas`,
`redistribute`), on NumPy: a spectrogram, cell-by-cell arithmetic on it, and the way back.

Unlike the other modules here, `install()` does not register it: the phone's rework job puts it
in place of `torch` for that job only, so nothing else takes the phone for a PyTorch install.

`stft` and `istft` follow torch.stft / torch.istft with the arguments rework.py passes:
centred frames, reflect padding, one-sided, no normalisation, complex64 out; the inverse divides
the overlap-added frames by the summed squared window, then drops the centring.
"""

from __future__ import annotations

import numpy as np

float32 = np.float32
complex64 = np.complex64


class Tensor(np.ndarray):
    """An ndarray that also answers to the tensor methods rework.py uses."""

    def sum(self, dim=None, keepdim=False, **kw):
        if dim is not None:
            kw["axis"] = dim
        if keepdim:
            kw["keepdims"] = True
        return np.ndarray.sum(self, **kw)

    def abs(self):
        return np.abs(self)

    def clamp_min(self, value):
        return np.maximum(self, value)

    def numpy(self):
        return self.view(np.ndarray)


def _t(x) -> Tensor:
    return np.asarray(x).view(Tensor)


def from_numpy(x: np.ndarray) -> Tensor:
    return _t(x)


def zeros_like(x) -> Tensor:
    return _t(np.zeros_like(x))


def full_like(x, value) -> Tensor:
    return _t(np.full_like(x, value))


def where(condition, x, y) -> Tensor:
    return _t(np.where(condition, x, y))


def cat(tensors, dim=0) -> Tensor:
    return _t(np.concatenate([np.asarray(t) for t in tensors], axis=dim))


def hann_window(n: int) -> Tensor:
    """torch.hann_window(n): periodic, float32."""
    return _t((0.5 - 0.5 * np.cos(2 * np.pi * np.arange(n) / n)).astype(np.float32))


def stft(x, n_fft: int, hop_length: int, window=None, return_complex: bool = True, center: bool = True) -> Tensor:
    """(signals, samples) -> (signals, n_fft // 2 + 1, frames), complex64."""
    x = np.asarray(x, dtype=np.float32)
    single = x.ndim == 1
    x = np.atleast_2d(x)
    w = np.ones(n_fft, np.float32) if window is None else np.asarray(window, np.float32)
    if center:
        x = np.pad(x, ((0, 0), (n_fft // 2, n_fft // 2)), mode="reflect")
    frames = 1 + (x.shape[1] - n_fft) // hop_length
    out = np.empty((x.shape[0], n_fft // 2 + 1, frames), np.complex64)
    for i, row in enumerate(x):  # one signal at a time: a 4-minute track's block stays small
        view = np.lib.stride_tricks.sliding_window_view(row, n_fft)[::hop_length][:frames]
        out[i] = np.fft.rfft(view * w, axis=1).T
    return _t(out[0] if single else out)


def istft(spec, n_fft: int, hop_length: int, window=None, length: int | None = None, center: bool = True) -> Tensor:
    """(signals, n_fft // 2 + 1, frames) -> (signals, length), float32."""
    spec = np.asarray(spec)
    single = spec.ndim == 2
    spec = spec.reshape(-1, *spec.shape[-2:])
    w = np.ones(n_fft, np.float32) if window is None else np.asarray(window, np.float32)
    frames = spec.shape[-1]
    total = n_fft + hop_length * (frames - 1)
    envelope = _overlap_add(np.broadcast_to(w * w, (frames, n_fft)), hop_length, total)
    start = n_fft // 2 if center else 0
    stop = total - (n_fft // 2 if center else 0) if length is None else start + length
    envelope = envelope[start:stop]
    nonzero = envelope > 1e-11
    out = np.zeros((spec.shape[0], stop - start), np.float32)
    for i, s in enumerate(spec):
        frames_t = np.fft.irfft(s.T, n=n_fft, axis=1).astype(np.float32) * w
        y = _overlap_add(frames_t, hop_length, total)[start:stop]
        n = min(len(y), out.shape[1])
        out[i, :n] = np.where(nonzero[:n], y[:n] / np.where(nonzero[:n], envelope[:n], 1), 0)
    return _t(out[0] if single else out)


def _overlap_add(frames: np.ndarray, hop: int, total: int) -> np.ndarray:
    """Sum `frames` (count, n_fft) placed every `hop` samples."""
    count, n_fft = frames.shape
    y = np.zeros(max(total, n_fft + hop * (count - 1)), np.float32)
    if n_fft % hop == 0:
        for k in range(n_fft // hop):  # each quarter (for a quarter hop) of every frame at once
            piece = np.ascontiguousarray(frames[:, k * hop:(k + 1) * hop]).reshape(-1)
            y[k * hop: k * hop + len(piece)] += piece
    else:
        for t in range(count):
            y[t * hop: t * hop + n_fft] += frames[t]
    return y
