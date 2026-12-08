"""scipy.ndimage's median, maximum and uniform filters along one axis, in numpy, for the phone
(docs/mobile/PARITY.md). They follow SciPy's definitions (window placement for origin 0, the
"reflect", "constant" and "nearest" edges) and give the same values; the median picks the
same element of the window, so it is exact. engine/tests/test_phone_compat.py compares them
with SciPy.
"""

from __future__ import annotations

import numpy as np

# Rows of windows held at once: keeps a 31-wide median on a long spectrogram to tens of MB.
_BLOCK_ELEMENTS = 1 << 22

_PAD_MODES = {"reflect": "symmetric", "mirror": "reflect", "nearest": "edge", "wrap": "wrap", "constant": "constant"}


def _pad_axis(x: np.ndarray, before: int, after: int, mode: str, cval: float) -> np.ndarray:
    widths = [(0, 0)] * x.ndim
    widths[-1] = (before, after)
    np_mode = _PAD_MODES[mode]
    if np_mode == "constant":
        return np.pad(x, widths, mode="constant", constant_values=cval)
    return np.pad(x, widths, mode=np_mode)


def _filter1d(x: np.ndarray, size: int, axis: int, mode: str, cval: float, origin: int, reduce, output=None):
    x = np.asarray(x)
    size = int(size)
    if size < 1:
        raise RuntimeError("incorrect filter size")
    # SciPy: the window at i spans i - size//2 - origin ... + size - 1.
    before = size // 2 + origin
    after = size - 1 - before
    moved = np.moveaxis(x, axis, -1)
    out = np.empty(moved.shape, dtype=output.dtype if isinstance(output, np.ndarray) else x.dtype)
    flat_in = moved.reshape(-1, moved.shape[-1])
    flat_out = out.reshape(-1, moved.shape[-1])
    rows = max(1, _BLOCK_ELEMENTS // max(1, moved.shape[-1] * size))
    for r in range(0, flat_in.shape[0], rows):
        block = _pad_axis(flat_in[r:r + rows], before, after, mode, cval)
        windows = np.lib.stride_tricks.sliding_window_view(block, size, axis=-1)
        flat_out[r:r + rows] = reduce(windows)
    result = np.moveaxis(out, -1, axis)
    if isinstance(output, np.ndarray):
        output[...] = result
        return output
    if output is not None:
        return result.astype(output)
    return result


def median_filter(input, size=None, footprint=None, output=None, mode="reflect", cval=0.0, origin=0, axes=None):
    """scipy.ndimage.median_filter for a window longer than 1 along one axis only (what the
    engine and librosa's hpss ask)."""
    if footprint is not None or axes is not None:
        raise NotImplementedError("median_filter on the phone takes a size, not a footprint")
    x = np.asarray(input)
    sizes = [size] * x.ndim if np.isscalar(size) else list(size)
    long_axes = [i for i, s in enumerate(sizes) if int(s) > 1]
    if not long_axes:
        result = x.copy()
        if isinstance(output, np.ndarray):
            output[...] = result
            return output
        return result
    if len(long_axes) > 1:
        raise NotImplementedError("median_filter on the phone filters along one axis")
    axis = long_axes[0]
    k = int(sizes[axis])
    org = origin if np.isscalar(origin) else origin[axis]

    def middle(windows):
        # The k//2-th smallest: what SciPy's rank filter returns for a median.
        return np.partition(windows, k // 2, axis=-1)[..., k // 2]

    return _filter1d(x, k, axis, mode, cval, int(org), middle, output)


def maximum_filter1d(input, size, axis=-1, output=None, mode="reflect", cval=0.0, origin=0):
    return _filter1d(input, size, axis, mode, cval, origin, lambda w: w.max(axis=-1), output)


def minimum_filter1d(input, size, axis=-1, output=None, mode="reflect", cval=0.0, origin=0):
    return _filter1d(input, size, axis, mode, cval, origin, lambda w: w.min(axis=-1), output)


def uniform_filter1d(input, size, axis=-1, output=None, mode="reflect", cval=0.0, origin=0):
    """The mean over the window; SciPy sums in double precision and keeps the input's type."""
    x = np.asarray(input)
    dtype = x.dtype if np.issubdtype(x.dtype, np.floating) else np.float64
    return _filter1d(x, size, axis, mode, cval, origin, lambda w: w.mean(axis=-1, dtype=np.float64).astype(dtype), output)
