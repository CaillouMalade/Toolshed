"""The scipy.signal functions the engine calls, in numpy, for the phone (docs/mobile/PARITY.md).

`lfilter` is a stable IIR filter (pyloudnorm's K-weighting): its impulse response is worked out
until it has died away below double-precision rounding, then applied by FFT convolution. That is
the same output as SciPy's recursion to within a few units of the last digit, and fast in numpy,
where a sample-by-sample loop in Python would take minutes on a phone.
"""

from __future__ import annotations

import numpy as np

_IMPULSE_MAX = 1 << 20  # samples: far beyond any filter the engine uses
_IMPULSE_TAIL = 1e-20  # relative size at which the response counts as over
_FFT_BLOCK = 1 << 18


def _impulse_response(b: np.ndarray, a: np.ndarray, n_max: int) -> np.ndarray:
    """The filter's response to a unit impulse, until a 1024-sample stretch is below the tail."""
    b = np.asarray(b, dtype=np.float64)
    a = np.asarray(a, dtype=np.float64)
    b, a = b / a[0], a / a[0]
    order = max(len(a), len(b)) - 1
    if order == 0 or len(a) == 1:
        return b.copy()
    out: list[float] = []
    x_hist = [0.0] * (len(b))
    y_hist = [0.0] * (len(a) - 1)
    peak = 0.0
    quiet = 0
    for n in range(n_max):
        x_hist = [1.0 if n == 0 else 0.0] + x_hist[:-1]
        y = sum(bk * xk for bk, xk in zip(b, x_hist)) - sum(ak * yk for ak, yk in zip(a[1:], y_hist))
        y_hist = [y] + y_hist[:-1]
        out.append(y)
        peak = max(peak, abs(y))
        quiet = quiet + 1 if abs(y) <= _IMPULSE_TAIL * peak else 0
        if quiet >= 1024 and n > 4 * order:
            break
    return np.asarray(out)


def _fft_convolve_causal(x: np.ndarray, h: np.ndarray) -> np.ndarray:
    """(x * h)[:len(x)] along the last axis, by overlap-add."""
    n = x.shape[-1]
    m = len(h)
    nfft = 1
    while nfft < _FFT_BLOCK + m - 1:
        nfft *= 2
    step = nfft - m + 1
    H = np.fft.rfft(h, nfft)
    y = np.zeros(x.shape[:-1] + (n + m - 1,), dtype=np.float64)
    for s in range(0, n, step):
        seg = x[..., s:s + step]
        conv = np.fft.irfft(np.fft.rfft(seg, nfft, axis=-1) * H, nfft, axis=-1)[..., : seg.shape[-1] + m - 1]
        y[..., s:s + conv.shape[-1]] += conv
    return y[..., :n]


def lfilter(b, a, x, axis=-1, zi=None):
    """scipy.signal.lfilter with zero initial state, for stable filters."""
    if zi is not None:
        raise NotImplementedError("lfilter on the phone starts from rest")
    x = np.asarray(x)
    h = _impulse_response(np.atleast_1d(b), np.atleast_1d(a), min(_IMPULSE_MAX, max(16, x.shape[axis])))
    moved = np.moveaxis(x.astype(np.float64, copy=False), axis, -1)
    y = _fft_convolve_causal(moved, h)
    out_dtype = np.result_type(x.dtype, np.float64) if not np.issubdtype(x.dtype, np.floating) else np.result_type(x.dtype, np.asarray(b).dtype, np.asarray(a).dtype)
    return np.moveaxis(y, -1, axis).astype(out_dtype, copy=False)


def _boolrelextrema(data, comparator, axis=0, order=1, mode="clip"):
    if int(order) != order or order < 1:
        raise ValueError("Order must be an int >= 1")
    datalen = data.shape[axis]
    locs = np.arange(0, datalen)
    results = np.ones(data.shape, dtype=bool)
    main = data.take(locs, axis=axis, mode=mode)
    for shift in range(1, order + 1):
        plus = data.take(locs + shift, axis=axis, mode=mode)
        minus = data.take(locs - shift, axis=axis, mode=mode)
        results &= comparator(main, plus)
        results &= comparator(main, minus)
        if not results.any():
            return results
    return results


def argrelmax(data, axis=0, order=1, mode="clip"):
    """scipy.signal.argrelmax: strictly greater than `order` neighbours on each side."""
    return np.nonzero(_boolrelextrema(np.asarray(data), np.greater, axis, order, mode))


def argrelmin(data, axis=0, order=1, mode="clip"):
    return np.nonzero(_boolrelextrema(np.asarray(data), np.less, axis, order, mode))
