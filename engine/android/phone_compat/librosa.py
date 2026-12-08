"""The librosa functions the engine calls, ported to numpy for the phone (docs/mobile/PARITY.md).

Chaquopy has numpy and soxr for the phone's Python but not librosa's other dependencies (numba,
SciPy, scikit-learn), so the engine's own files run on the phone over this module instead. Each
function follows librosa 1.0.1 step for step: the same defaults, the same algorithm, the same
dtypes where they change a result (the beat tracker's float32 scores, its float64 dynamic
programme). Two differences, both below a float32 rounding step: numpy's FFT works in double
precision where SciPy's keeps single precision, and the constant-Q filters are kept dense where
librosa keeps them sparse (the same values are zero). engine/tests/test_phone_compat.py compares
every function with librosa itself.

Ported from librosa 1.0.1, Copyright (c) 2013--2023, librosa development team, under the ISC
licence:

    Permission to use, copy, modify, and/or distribute this software for any purpose with or
    without fee is hereby granted, provided that the above copyright notice and this permission
    notice appear in all copies.

    THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
    SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL
    THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY
    DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF
    CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE
    OR PERFORMANCE OF THIS SOFTWARE.
"""

from __future__ import annotations

import re
import types
import warnings

import numpy as np

from . import scipy_ndimage

__version__ = "1.0.1+phone"

# librosa.util.MAX_MEM_BLOCK: how much an FFT block may take at once.
MAX_MEM_BLOCK = 2**8 * 2**10
HANN_BANDWIDTH = 1.50018310546875  # librosa.filters.WINDOW_BANDWIDTHS["hann"]


class ParameterError(Exception):
    pass


# ---------------------------------------------------------------- util

def tiny(x):
    x = np.asarray(x)
    dtype = x.dtype if (np.issubdtype(x.dtype, np.floating) or np.issubdtype(x.dtype, np.complexfloating)) else np.dtype(np.float32)
    return np.finfo(dtype).tiny


def dtype_r2c(d, default=np.complex64):
    dt = np.dtype(d)
    if dt.kind == "c":
        return dt
    return np.dtype({np.dtype(np.float32): np.complex64, np.dtype(np.float64): np.complex128}.get(dt, default))


def dtype_c2r(d, default=np.float32):
    dt = np.dtype(d)
    if dt.kind == "f":
        return dt
    return np.dtype({np.dtype(np.complex64): np.float32, np.dtype(np.complex128): np.float64}.get(dt, default))


def abs2(x, dtype=None):
    if np.iscomplexobj(x):
        if dtype is None:
            dtype = dtype_c2r(np.asarray(x).dtype)
        y = np.empty_like(x, dtype=dtype)
        np.add(np.square(x.real), np.square(x.imag), out=y, casting="unsafe")
        return y
    return np.square(x, dtype=dtype)


def valid_audio(y):
    if not isinstance(y, np.ndarray):
        raise ParameterError("Audio data must be of type numpy.ndarray")
    if not np.issubdtype(y.dtype, np.floating):
        raise ParameterError("Audio data must be floating-point")
    if y.ndim == 0:
        raise ParameterError(f"Audio data must be at least one-dimensional, given y.shape={y.shape}")
    if not np.isfinite(y).all():
        raise ParameterError("Audio buffer is not finite everywhere")
    return True


def frame(x, *, frame_length, hop_length, axis=-1, writeable=False, subok=False):
    x = np.asarray(x)
    if x.shape[axis] < frame_length:
        raise ParameterError(f"Input is too short (n={x.shape[axis]:d}) for frame_length={frame_length:d}")
    if hop_length < 1:
        raise ParameterError(f"Invalid hop_length: {hop_length:d}")
    out_strides = x.strides + tuple([x.strides[axis]])
    shape = list(x.shape)
    shape[axis] -= frame_length - 1
    out_shape = tuple(shape) + tuple([frame_length])
    xw = np.lib.stride_tricks.as_strided(x, strides=out_strides, shape=out_shape, writeable=writeable)
    target_axis = axis - 1 if axis < 0 else axis + 1
    xw = np.moveaxis(xw, -1, target_axis)
    slices = [slice(None)] * xw.ndim
    slices[axis] = slice(0, None, hop_length)
    return xw[tuple(slices)]


def pad_center(data, *, size, axis=-1, **kwargs):
    kwargs.setdefault("mode", "constant")
    n = data.shape[axis]
    lpad = int((size - n) // 2)
    lengths = [(0, 0)] * data.ndim
    lengths[axis] = (lpad, int(size - n - lpad))
    if lpad < 0:
        raise ParameterError(f"Target size ({size:d}) must be at least input size ({n:d})")
    return np.pad(data, lengths, **kwargs)


def expand_to(x, *, ndim, axes):
    try:
        axes_tup = tuple(axes)
    except TypeError:
        axes_tup = tuple([axes])
    if len(axes_tup) != x.ndim:
        raise ParameterError(f"Shape mismatch between axes={axes_tup} and input x.shape={x.shape}")
    shape = [1] * ndim
    for i, axi in enumerate(axes_tup):
        shape[axi] = x.shape[i]
    return x.reshape(shape)


def fix_length(data, *, size, axis=-1, **kwargs):
    kwargs.setdefault("mode", "constant")
    n = data.shape[axis]
    if n > size:
        slices = [slice(None)] * data.ndim
        slices[axis] = slice(0, size)
        return data[tuple(slices)]
    if n < size:
        lengths = [(0, 0)] * data.ndim
        lengths[axis] = (0, size - n)
        return np.pad(data, lengths, **kwargs)
    return data


def normalize(S, *, norm=np.inf, axis=0, threshold=None, fill=None):
    if threshold is None:
        threshold = tiny(S)
    elif threshold <= 0:
        raise ParameterError(f"threshold={threshold} must be strictly positive")
    if not np.all(np.isfinite(S)):
        raise ParameterError("Input must be finite")
    mag = np.abs(S).astype(float)
    fill_norm = 1
    if norm is None:
        return S
    if norm == np.inf:
        length = np.max(mag, axis=axis, keepdims=True)
    elif norm == -np.inf:
        length = np.min(mag, axis=axis, keepdims=True)
    elif norm == 0:
        length = np.sum(mag > 0, axis=axis, keepdims=True, dtype=mag.dtype)
    elif np.issubdtype(type(norm), np.number) and norm > 0:
        length = np.sum(mag**norm, axis=axis, keepdims=True) ** (1.0 / norm)
        fill_norm = (mag.size if axis is None else mag.shape[axis]) ** (-1.0 / norm)
    else:
        raise ParameterError(f"Unsupported norm: {norm!r}")
    small_idx = length < threshold
    Snorm = np.empty_like(S)
    if fill is None:
        length[small_idx] = 1.0
        Snorm[:] = S / length
    elif fill:
        length[small_idx] = np.nan
        Snorm[:] = S / length
        Snorm[np.isnan(Snorm)] = fill_norm
    else:
        length[small_idx] = np.inf
        Snorm[:] = S / length
    return Snorm


def localmax(x, *, axis=0):
    """librosa.util.localmax: x[i] > x[i-1] and x[i] >= x[i+1]; the first element is never a
    maximum (numba's stencil leaves the border at 0), the last one is when it beats the one before."""
    xi = np.swapaxes(x, -1, axis)
    out = np.zeros(xi.shape, dtype=bool)
    if xi.shape[-1] >= 3:
        out[..., 1:-1] = (xi[..., 1:-1] > xi[..., :-2]) & (xi[..., 1:-1] >= xi[..., 2:])
    if xi.shape[-1] >= 2:
        out[..., -1] = xi[..., -1] > xi[..., -2]
    return np.swapaxes(out, -1, axis)


def localmin(x, *, axis=0):
    xi = np.swapaxes(x, -1, axis)
    out = np.zeros(xi.shape, dtype=bool)
    if xi.shape[-1] >= 3:
        out[..., 1:-1] = (xi[..., 1:-1] < xi[..., :-2]) & (xi[..., 1:-1] <= xi[..., 2:])
    if xi.shape[-1] >= 2:
        out[..., -1] = xi[..., -1] < xi[..., -2]
    return np.swapaxes(out, -1, axis)


def softmask(X, X_ref, *, power=1, split_zeros=False):
    if X.shape != X_ref.shape:
        raise ParameterError(f"Shape mismatch: {X.shape}!={X_ref.shape}")
    if np.any(X < 0) or np.any(X_ref < 0):
        raise ParameterError("X and X_ref must be non-negative")
    if power <= 0:
        raise ParameterError("power must be strictly positive")
    dtype = X.dtype
    if not np.issubdtype(dtype, np.floating):
        dtype = np.float32
    Z = np.maximum(X, X_ref).astype(dtype)
    bad_idx = Z < np.finfo(dtype).tiny
    Z[bad_idx] = 1
    if np.isfinite(power):
        mask = (X / Z) ** power
        ref_mask = (X_ref / Z) ** power
        good_idx = ~bad_idx
        mask[good_idx] /= mask[good_idx] + ref_mask[good_idx]
        mask[bad_idx] = 0.5 if split_zeros else 0.0
    else:
        mask = X > X_ref
    return mask


def sparsify_rows(x, *, quantile=0.01, dtype=None):
    """As librosa's, but returns the dense array with the same entries zeroed."""
    if x.ndim == 1:
        x = x.reshape((1, -1))
    if dtype is None:
        dtype = x.dtype
    mags = np.abs(x)
    norms = np.sum(mags, axis=1, keepdims=True)
    mag_sort = np.sort(mags, axis=1)
    cumulative_mag = np.cumsum(mag_sort / norms, axis=1)
    threshold_idx = np.argmin(cumulative_mag < quantile, axis=1)
    thresh = mag_sort[np.arange(x.shape[0]), threshold_idx]
    mask = mags >= thresh[:, np.newaxis]
    return (x * mask).astype(np.dtype(dtype), copy=False)


def sync(data, idx, *, aggregate=None, pad=True, axis=-1):
    """Only what onset_strength_multi uses: aggregate over slices."""
    if aggregate is None:
        aggregate = np.mean
    shape = list(data.shape)
    agg_shape = list(shape)
    agg_shape[axis] = len(idx)
    data_agg = np.empty(agg_shape, order="F" if np.isfortran(data) else "C", dtype=data.dtype)
    idx_in = [slice(None)] * data.ndim
    idx_agg = [slice(None)] * data_agg.ndim
    for i, segment in enumerate(idx):
        idx_in[axis] = segment
        idx_agg[axis] = i
        data_agg[tuple(idx_agg)] = aggregate(data[tuple(idx_in)], axis=axis)
    return data_agg


def phasor(angles, *, mag=None):
    z = np.empty_like(angles, dtype=dtype_r2c(np.asarray(angles).dtype))
    z.real = np.cos(angles)
    z.imag = np.sin(angles)
    if mag is not None:
        z *= mag
    return z[()]


def next_fast_len(target, real=False):
    """scipy.fft.next_fast_len: the smallest 5-smooth (real) or 11-smooth (complex) length."""
    primes = (2, 3, 5) if real else (2, 3, 5, 7, 11)
    n = max(1, int(target))
    while True:
        m = n
        for p in primes:
            while m % p == 0:
                m //= p
        if m == 1:
            return n
        n += 1


# ---------------------------------------------------------------- windows

def get_window(window, Nx, *, fftbins=True):
    """scipy.signal.get_window for the windows the engine uses ("hann", "ones"/"boxcar")."""
    if callable(window):
        return window(Nx)
    if isinstance(window, (np.ndarray, list)):
        if len(window) == Nx:
            return np.asarray(window)
        raise ParameterError(f"Window size mismatch: {len(window):d} != {Nx:d}")
    name = window[0] if isinstance(window, tuple) else window
    Nx = int(Nx)
    if name in ("ones", "boxcar", "box", "rect", "rectangular"):
        return np.ones(Nx)
    if name in ("hann", "han", "hanning"):
        # scipy.signal.windows.hann through general_cosine, periodic when fftbins.
        if Nx <= 1:
            return np.ones(Nx)
        M = Nx + 1 if fftbins else Nx
        fac = np.linspace(-np.pi, np.pi, M)
        w = np.zeros(M)
        for k, a in enumerate((0.5, 0.5)):
            w += a * np.cos(k * fac)
        return w[:Nx] if fftbins else w
    raise ParameterError(f"window {window!r} is not available on the phone")


def window_bandwidth(window, n=1000):
    if window in ("hann", "han", "hanning"):
        return HANN_BANDWIDTH
    win = get_window(window, n)
    return n * np.sum(win**2) / (np.sum(win) ** 2 + tiny(win))


# ---------------------------------------------------------------- conversions

def midi_to_hz(notes):
    return 440.0 * (2.0 ** ((np.asanyarray(notes)[()] - 69.0) / 12.0))


def hz_to_midi(frequencies):
    midi = 12 * (np.log2(np.asanyarray(frequencies)) - np.log2(440.0)) + 69
    return midi[()]


_NOTE = re.compile(r"^(?P<note>[A-Ga-g])(?P<accidental>[#♯𝄪b!♭𝄫♮n]*)(?P<octave>[+-]?\d+)?(?P<cents>[+-]\d+)?$")
_PITCH = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
_ACC = {"#": 1, "": 0, "b": -1, "!": -1, "♯": 1, "𝄪": 2, "♭": -1, "𝄫": -2, "♮": 0, "n": 0}


def note_to_midi(note, *, round_midi=True):
    if not isinstance(note, str):
        return np.array([note_to_midi(n, round_midi=round_midi) for n in note])
    match = _NOTE.match(note)
    if not match:
        raise ParameterError(f"Improper note format: {note:s}")
    pitch = match.group("note").upper()
    offset = sum(_ACC[o] for o in match.group("accidental"))
    octave = match.group("octave")
    cents = match.group("cents")
    octave = 0 if not octave else int(octave)
    cents = 0 if not cents else int(cents) * 1e-2
    note_value = 12 * (octave + 1) + _PITCH[pitch] + offset + cents
    return int(np.round(note_value)) if round_midi else note_value


def note_to_hz(note, *, round_midi=False):
    return midi_to_hz(note_to_midi(note, round_midi=round_midi))


def hz_to_octs(frequencies, *, tuning=0.0, bins_per_octave=12):
    A440 = 440.0 * 2.0 ** (tuning / bins_per_octave)
    octs = np.log2(np.asanyarray(frequencies) / (float(A440) / 16))
    return octs[()]


def hz_to_mel(frequencies, *, htk=False):
    frequencies = np.asanyarray(frequencies)[()]
    if htk:
        return 2595.0 * np.log10(1.0 + frequencies / 700.0)
    f_min = 0.0
    f_sp = 200.0 / 3
    mels = (frequencies - f_min) / f_sp
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - f_min) / f_sp
    logstep = np.log(6.4) / 27.0
    if np.ndim(frequencies):
        log_t = frequencies >= min_log_hz
        mels[log_t] = min_log_mel + np.log(frequencies[log_t] / min_log_hz) / logstep
    elif frequencies >= min_log_hz:
        mels = min_log_mel + np.log(frequencies / min_log_hz) / logstep
    return mels


def mel_to_hz(mels, *, htk=False):
    mels = np.asanyarray(mels)[()]
    if htk:
        return 700.0 * (10.0 ** (mels / 2595.0) - 1.0)
    f_min = 0.0
    f_sp = 200.0 / 3
    freqs = f_min + f_sp * mels
    min_log_hz = 1000.0
    min_log_mel = (min_log_hz - f_min) / f_sp
    logstep = np.log(6.4) / 27.0
    if np.ndim(mels):
        log_t = mels >= min_log_mel
        freqs[log_t] = min_log_hz * np.exp(logstep * (mels[log_t] - min_log_mel))
    elif mels >= min_log_mel:
        freqs = min_log_hz * np.exp(logstep * (mels - min_log_mel))
    return freqs


def fft_frequencies(*, sr=22050, n_fft=2048, dtype=np.float64):
    return np.arange(0, 1 + n_fft // 2, dtype=dtype) * (sr / n_fft)


def mel_frequencies(n_mels=128, *, fmin=0.0, fmax=11025.0, htk=False, dtype=np.float64):
    min_mel = hz_to_mel(fmin, htk=htk)
    max_mel = hz_to_mel(fmax, htk=htk)
    mels = np.linspace(min_mel, max_mel, n_mels, dtype=dtype)
    return mel_to_hz(mels, htk=htk)


def tempo_frequencies(n_bins, *, hop_length=512, sr=22050, dtype=np.float64):
    bin_frequencies = np.zeros(int(n_bins), dtype=dtype)
    bin_frequencies[0] = np.inf
    bin_frequencies[1:] = 60.0 * sr / (hop_length * np.arange(1.0, n_bins))
    return bin_frequencies


def frames_to_samples(frames, *, hop_length=512, n_fft=None):
    offset = 0 if n_fft is None else int(n_fft // 2)
    return (np.asanyarray(frames) * hop_length + offset).astype(int)[()]


def samples_to_frames(samples, *, hop_length=512, n_fft=None):
    offset = 0 if n_fft is None else int(n_fft // 2)
    samples = np.asanyarray(samples)
    return np.asarray(np.floor((samples - offset) // hop_length), dtype=int)[()]


def samples_to_time(samples, *, sr=22050):
    return np.asanyarray(samples) / float(sr)


def time_to_samples(times, *, sr=22050):
    return (np.asanyarray(times) * sr).astype(int)[()]


def frames_to_time(frames, *, sr=22050, hop_length=512, n_fft=None):
    return samples_to_time(frames_to_samples(frames, hop_length=hop_length, n_fft=n_fft), sr=sr)


def time_to_frames(times, *, sr=22050, hop_length=512, n_fft=None):
    return samples_to_frames(time_to_samples(times, sr=sr), hop_length=hop_length, n_fft=n_fft)


def times_like(X, *, sr=22050, hop_length=512, n_fft=None, axis=-1):
    n = X if np.isscalar(X) else X.shape[axis]
    return frames_to_time(np.arange(n), sr=sr, hop_length=hop_length, n_fft=n_fft)


# ---------------------------------------------------------------- audio

def resample(y, *, orig_sr, target_sr, res_type="soxr_hq", fix=True, scale=False, axis=-1, **kwargs):
    """librosa.resample with its default resampler, soxr at high quality."""
    import soxr

    valid_audio(y)
    if orig_sr == target_sr:
        return y
    if not res_type.startswith("soxr"):
        raise ParameterError(f"res_type={res_type} is not available on the phone")
    ratio = float(target_sr) / orig_sr
    n_samples = int(np.ceil(y.shape[axis] * ratio))
    quality = {"soxr_vhq": "VHQ", "soxr_hq": "HQ", "soxr_mq": "MQ", "soxr_lq": "LQ", "soxr_qq": "QQ"}[res_type]
    y_hat = np.apply_along_axis(soxr.resample, axis=axis, arr=y, in_rate=orig_sr, out_rate=target_sr, quality=quality)
    if fix:
        y_hat = fix_length(y_hat, size=n_samples, axis=axis, **kwargs)
    if scale:
        y_hat /= np.sqrt(ratio)
    return np.asarray(y_hat, dtype=y.dtype)


def autocorrelate(y, *, max_size=None, axis=-1):
    if max_size is None:
        max_size = y.shape[axis]
    max_size = int(min(max_size, y.shape[axis]))
    real = not np.iscomplexobj(y)
    n_pad = next_fast_len(2 * y.shape[axis] - 1, real=real)
    if real:
        powspec = abs2(np.fft.rfft(y, n=n_pad, axis=axis))
        autocorr = np.fft.irfft(powspec, n=n_pad, axis=axis)
    else:
        powspec = abs2(np.fft.fft(y, n=n_pad, axis=axis))
        autocorr = np.fft.ifft(powspec, n=n_pad, axis=axis)
    sub = [slice(None)] * autocorr.ndim
    sub[axis] = slice(max_size)
    out = autocorr[tuple(sub)]
    # scipy.fft keeps single precision; numpy's works in double.
    return out.astype(dtype_c2r(y.dtype) if real else dtype_r2c(y.dtype), copy=False)


# ---------------------------------------------------------------- spectra

def stft(y, *, n_fft=2048, hop_length=None, win_length=None, window="hann", center=True, dtype=None, pad_mode="constant", out=None):
    """librosa.stft. librosa frames the padded ends apart to save memory; the values are those
    of framing the padded signal, which is what this does, a block of frames at a time."""
    if win_length is None:
        win_length = n_fft
    if hop_length is None:
        hop_length = int(win_length // 4)
    valid_audio(y)
    fft_window = get_window(window, win_length, fftbins=True)
    fft_window = pad_center(fft_window, size=n_fft)
    if center:
        if n_fft > y.shape[-1]:
            warnings.warn(f"n_fft={n_fft} is too large for input signal of length={y.shape[-1]}", stacklevel=2)
        padding = [(0, 0) for _ in range(y.ndim)]
        padding[-1] = (n_fft // 2, n_fft // 2)
        y = np.pad(y, padding, mode=pad_mode)
    elif n_fft > y.shape[-1]:
        raise ParameterError(f"n_fft={n_fft} is too large for uncentered analysis of input signal of length={y.shape[-1]}")
    if dtype is None:
        dtype = dtype_r2c(y.dtype)
    y_frames = frame(y, frame_length=n_fft, hop_length=hop_length)
    shape = list(y_frames.shape)
    shape[-2] = 1 + n_fft // 2
    stft_matrix = np.zeros(shape, dtype=dtype, order="F")
    win = expand_to(fft_window, ndim=y_frames.ndim, axes=-2).astype(y.dtype, copy=False)
    n_columns = max(int(MAX_MEM_BLOCK // (np.prod(y_frames.shape[:-1]) * y_frames.itemsize)), 1)
    for bl_s in range(0, y_frames.shape[-1], n_columns):
        bl_t = min(bl_s + n_columns, y_frames.shape[-1])
        stft_matrix[..., bl_s:bl_t] = np.fft.rfft(win * y_frames[..., bl_s:bl_t], axis=-2)
    return stft_matrix


def istft(stft_matrix, *, hop_length=None, win_length=None, n_fft=None, window="hann", center=True, dtype=None, length=None, out=None):
    """librosa.istft: inverse FFT of each frame, windowed overlap-add, divided by the summed
    squared window where it is not tiny."""
    if n_fft is None:
        n_fft = 2 * (stft_matrix.shape[-2] - 1)
    if win_length is None:
        win_length = n_fft
    if hop_length is None:
        hop_length = int(win_length // 4)
    ifft_window = get_window(window, win_length, fftbins=True)
    ifft_window = pad_center(ifft_window, size=n_fft)
    ifft_window = expand_to(ifft_window, ndim=stft_matrix.ndim, axes=-2)
    if length:
        padded_length = length + 2 * (n_fft // 2) if center else length
        n_frames = min(stft_matrix.shape[-1], int(np.ceil(padded_length / hop_length)))
    else:
        n_frames = stft_matrix.shape[-1]
    if dtype is None:
        dtype = dtype_c2r(stft_matrix.dtype)
    shape = list(stft_matrix.shape[:-2])
    expected = n_fft + hop_length * (n_frames - 1)
    if length:
        expected_signal_len = length
    elif center:
        expected_signal_len = expected - 2 * (n_fft // 2)
    else:
        expected_signal_len = expected
    shape.append(expected_signal_len)
    y = np.zeros(shape, dtype=dtype)
    y_full = np.zeros(list(stft_matrix.shape[:-2]) + [expected], dtype=dtype)
    n_columns = max(int(MAX_MEM_BLOCK // (np.prod(stft_matrix.shape[:-1]) * stft_matrix.itemsize)), 1)
    frame_n = 0
    for bl_s in range(0, n_frames, n_columns):
        bl_t = min(bl_s + n_columns, n_frames)
        ytmp = (ifft_window * np.fft.irfft(stft_matrix[..., bl_s:bl_t], n=n_fft, axis=-2)).astype(dtype, copy=False)
        for i in range(ytmp.shape[-1]):
            sample = (frame_n + i) * hop_length
            y_full[..., sample:sample + n_fft] += ytmp[..., i]
        frame_n += ytmp.shape[-1]
    ifft_window_sum = window_sumsquare(window=window, n_frames=n_frames, win_length=win_length, n_fft=n_fft, hop_length=hop_length, dtype=dtype)
    start = n_fft // 2 if center else 0
    ifft_window_sum = fix_length(ifft_window_sum[..., start:], size=y.shape[-1])
    y_full = y_full[..., start:]
    y[...] = fix_length(y_full, size=y.shape[-1])
    approx_nonzero_indices = ifft_window_sum > tiny(ifft_window_sum)
    y[..., approx_nonzero_indices] /= ifft_window_sum[approx_nonzero_indices]
    return y


def window_sumsquare(*, window, n_frames, hop_length=512, win_length=None, n_fft=2048, dtype=np.float32, norm=None):
    if win_length is None:
        win_length = n_fft
    n = n_fft + hop_length * (n_frames - 1)
    x = np.zeros(n, dtype=dtype)
    win_sq = get_window(window, win_length)
    win_sq = normalize(win_sq, norm=norm) ** 2
    win_sq = pad_center(win_sq, size=n_fft)
    for i in range(n_frames):
        sample = i * hop_length
        x[sample:min(n, sample + n_fft)] += win_sq[:max(0, min(n_fft, n - sample))]
    return x


def magphase(D, *, power=1):
    mag = np.abs(D)
    zeros_to_ones = mag == 0
    mag_nonzero = mag + zeros_to_ones
    phase = np.empty_like(D, dtype=dtype_r2c(D.dtype))
    phase.real = D.real / mag_nonzero + zeros_to_ones
    phase.imag = D.imag / mag_nonzero
    mag **= power
    return mag, phase


def _spectrogram(*, y=None, S=None, n_fft=2048, hop_length=512, power=1, win_length=None, window="hann", center=True, pad_mode="constant"):
    if S is not None:
        if n_fft is None or n_fft // 2 + 1 != S.shape[-2]:
            n_fft = 2 * (S.shape[-2] - 1)
    else:
        S = np.abs(stft(y, n_fft=n_fft, hop_length=hop_length, win_length=win_length, center=center, window=window, pad_mode=pad_mode))
        if power == 2:
            np.square(S, out=S)
        elif power != 1:
            S **= power
    return S, n_fft


def power_to_db(S, *, ref=1.0, amin=1e-10, top_db=80.0, axes="auto"):
    S = np.asarray(S)
    if amin <= 0:
        raise ParameterError("amin must be strictly positive")
    magnitude = np.abs(S) if np.issubdtype(S.dtype, np.complexfloating) else S
    if axes == "auto":
        axes = (-2, -1) if magnitude.ndim >= 2 else ((-1,) if magnitude.ndim == 1 else None)
    if callable(ref):
        ref_value = ref(magnitude, axis=axes, keepdims=True)
    else:
        ref_value = np.abs(ref)
    log_spec = np.asarray(np.maximum(amin, magnitude))
    np.log10(log_spec, out=log_spec)
    log_spec *= 10.0
    log_spec -= 10.0 * np.log10(np.maximum(amin, ref_value))
    if top_db is not None:
        if top_db < 0:
            raise ParameterError("top_db must be non-negative")
        np.maximum(log_spec, log_spec.max(axis=axes, keepdims=True) - top_db, out=log_spec)
    return log_spec[()]


def amplitude_to_db(S, *, ref=1.0, amin=1e-5, top_db=80.0, axes="auto"):
    S = np.asarray(S)
    magnitude = np.abs(S)
    if axes == "auto":
        axes = (-2, -1) if magnitude.ndim >= 2 else ((-1,) if magnitude.ndim == 1 else None)
    ref_value = ref(magnitude, axis=axes, keepdims=True) if callable(ref) else np.abs(ref)
    power = np.square(magnitude, out=magnitude if isinstance(magnitude, np.ndarray) else None)
    return power_to_db(power, ref=ref_value**2, amin=amin**2, top_db=top_db, axes=axes)[()]


# ---------------------------------------------------------------- filters

def mel_filters(*, sr, n_fft, n_mels=128, fmin=0.0, fmax=None, htk=False, norm="slaney", dtype=np.float32):
    if fmax is None:
        fmax = float(sr) / 2
    n_mels = int(n_mels)
    weights = np.zeros((n_mels, int(1 + n_fft // 2)), dtype=dtype)
    fftfreqs = fft_frequencies(sr=sr, n_fft=n_fft)
    mel_f = mel_frequencies(n_mels + 2, fmin=fmin, fmax=fmax, htk=htk)
    fdiff = np.diff(mel_f)
    ramps = np.subtract.outer(mel_f, fftfreqs)
    for i in range(n_mels):
        lower = -ramps[i] / fdiff[i]
        upper = ramps[i + 2] / fdiff[i + 1]
        weights[i] = np.maximum(0, np.minimum(lower, upper))
    if isinstance(norm, str):
        if norm != "slaney":
            raise ParameterError(f"Unsupported norm={norm}")
        enorm = 2.0 / (mel_f[2: n_mels + 2] - mel_f[:n_mels])
        weights *= enorm[:, np.newaxis]
    else:
        weights = normalize(weights, norm=norm, axis=-1)
    return weights


def chroma_filters(*, sr, n_fft, n_chroma=12, tuning=0.0, ctroct=5.0, octwidth=2, norm=2, base_c=True, dtype=np.float32):
    frequencies = np.linspace(0, sr, n_fft, endpoint=False)[1:]
    frqbins = n_chroma * hz_to_octs(frequencies, tuning=tuning, bins_per_octave=n_chroma)
    frqbins = np.concatenate(([frqbins[0] - 1.5 * n_chroma], frqbins))
    binwidthbins = np.concatenate((np.maximum(frqbins[1:] - frqbins[:-1], 1.0), [1]))
    D = np.subtract.outer(frqbins, np.arange(0, n_chroma, dtype="d")).T
    n_chroma2 = np.round(float(n_chroma) / 2)
    D = np.remainder(D + n_chroma2 + 10 * n_chroma, n_chroma) - n_chroma2
    wts = np.exp(-0.5 * (2 * D / np.tile(binwidthbins, (n_chroma, 1))) ** 2)
    wts = normalize(wts, norm=norm, axis=0)
    if octwidth is not None:
        wts *= np.exp(-0.5 * (((frqbins / n_chroma - ctroct) / octwidth) ** 2))[np.newaxis, :]
    if base_c:
        wts = np.roll(wts, -3 * (n_chroma // 12), axis=0)
    return np.ascontiguousarray(wts[:, : int(1 + n_fft / 2)], dtype=dtype)


def cq_to_chroma(n_input, *, bins_per_octave=12, n_chroma=12, fmin=None, window=None, base_c=True, dtype=np.float32):
    n_merge = float(bins_per_octave) / n_chroma
    fmin_ = note_to_hz("C1") if fmin is None else fmin
    if np.mod(n_merge, 1) != 0:
        raise ParameterError("Incompatible CQ merge: input bins must be an integer multiple of output bins.")
    cq_to_ch = np.repeat(np.eye(n_chroma), int(n_merge), axis=1)
    cq_to_ch = np.roll(cq_to_ch, -int(n_merge // 2), axis=1)
    n_octaves = np.ceil(float(n_input) / bins_per_octave)
    cq_to_ch = np.tile(cq_to_ch, int(n_octaves))[:, :n_input]
    midi_0 = np.mod(hz_to_midi(fmin_), 12)
    roll = midi_0 if base_c else midi_0 - 9
    roll = int(np.round(roll * (n_chroma / 12.0)))
    cq_to_ch = np.roll(cq_to_ch, roll, axis=0).astype(dtype)
    if window is not None:
        raise ParameterError("a chroma window is not available on the phone")
    return cq_to_ch


def _relative_bandwidth(*, freqs):
    if len(freqs) <= 1:
        raise ParameterError("2 or more frequencies are required to compute bandwidths.")
    bpo = np.empty_like(freqs)
    logf = np.log2(freqs)
    bpo[0] = 1 / (logf[1] - logf[0])
    bpo[-1] = 1 / (logf[-1] - logf[-2])
    bpo[1:-1] = 2 / (logf[2:] - logf[:-2])
    return (2.0 ** (2 / bpo) - 1) / (2.0 ** (2 / bpo) + 1)


def wavelet_lengths(*, freqs, sr=22050, window="hann", filter_scale=1, gamma=0, alpha=None):
    freqs = np.asarray(freqs)
    if alpha is None:
        alpha = _relative_bandwidth(freqs=freqs)
    else:
        alpha = np.asarray(alpha)
    gamma_ = alpha * 24.7 / 0.108 if gamma is None else gamma
    Q = float(filter_scale) / alpha
    f_cutoff = max(freqs * (1 + 0.5 * window_bandwidth(window) / Q) + 0.5 * gamma_)
    lengths = Q * sr / (freqs + gamma_ / alpha)
    return lengths, f_cutoff


def _float_window(window_spec, n):
    n_min, n_max = int(np.floor(n)), int(np.ceil(n))
    window = get_window(window_spec, n_min)
    if len(window) < n_max:
        window = np.pad(window, [(0, n_max - len(window))], mode="constant")
    window[n_min:] = 0.0
    return window


def wavelet(*, freqs, sr=22050, window="hann", filter_scale=1, pad_fft=True, norm=1, dtype=np.complex64, gamma=0, alpha=None):
    lengths, _ = wavelet_lengths(freqs=freqs, sr=sr, window=window, filter_scale=filter_scale, gamma=gamma, alpha=alpha)
    filters = []
    for ilen, freq in zip(lengths, freqs):
        sig = phasor(np.arange(-ilen // 2, ilen // 2, dtype=float) * 2 * np.pi * freq / sr)
        sig *= _float_window(window, len(sig))
        sig = normalize(sig, norm=norm)
        filters.append(sig)
    max_len = max(lengths)
    max_len = int(2.0 ** (np.ceil(np.log2(max_len)))) if pad_fft else int(np.ceil(max_len))
    return np.asarray([pad_center(f, size=max_len) for f in filters], dtype=dtype), lengths


# ---------------------------------------------------------------- constant-Q

def _vqt_filter_fft(sr, freqs, filter_scale, norm, sparsity, window="hann", gamma=0.0, dtype=np.complex64, alpha=None):
    basis, lengths = wavelet(freqs=freqs, sr=sr, filter_scale=filter_scale, norm=norm, pad_fft=True, window=window, gamma=gamma, alpha=alpha)
    n_fft = basis.shape[1]
    basis *= lengths[:, np.newaxis] / float(n_fft)
    # scipy.fft keeps complex64 input in single precision: round like it before sparsifying.
    fft_basis = np.fft.fft(basis, n=n_fft, axis=1)[:, : (n_fft // 2) + 1].astype(basis.dtype)
    return sparsify_rows(fft_basis, quantile=sparsity, dtype=dtype), n_fft, lengths


def _cqt_response(y, n_fft, hop_length, fft_basis, mode, window="ones", dtype=None):
    D = stft(y, n_fft=n_fft, hop_length=hop_length, window=window, pad_mode=mode, dtype=dtype)
    Dr = D.reshape((-1, D.shape[-2], D.shape[-1]))
    output_flat = np.empty((Dr.shape[0], fft_basis.shape[0], Dr.shape[-1]), dtype=D.dtype)
    for i in range(Dr.shape[0]):
        output_flat[i] = fft_basis.dot(Dr[i])
    shape = list(D.shape)
    shape[-2] = fft_basis.shape[0]
    return output_flat.reshape(shape)


def _num_two_factors(x):
    if x <= 0:
        return 0
    num_twos = 0
    while x % 2 == 0:
        num_twos += 1
        x //= 2
    return num_twos


def _early_downsample(y, sr, hop_length, res_type, n_octaves, nyquist, filter_cutoff, scale):
    count1 = max(0, int(np.ceil(np.log2(nyquist / filter_cutoff)) - 1) - 1)
    count2 = max(0, _num_two_factors(hop_length) - n_octaves + 1)
    downsample_count = min(count1, count2)
    if downsample_count > 0:
        factor = 2 ** downsample_count
        hop_length //= factor
        if y.shape[-1] < factor:
            raise ParameterError(f"Input signal length={len(y):d} is too short for {n_octaves:d}-octave CQT")
        new_sr = sr / float(factor)
        y = resample(y, orig_sr=factor, target_sr=1, res_type=res_type, scale=True)
        if not scale:
            y *= np.sqrt(factor)
        sr = new_sr
    return y, sr, hop_length


def _trim_stack(cqt_resp, n_bins, dtype):
    max_col = min(c.shape[-1] for c in cqt_resp)
    shape = list(cqt_resp[0].shape)
    shape[-2] = n_bins
    shape[-1] = max_col
    cqt_out = np.empty(shape, dtype=dtype, order="F")
    end = n_bins
    for c in cqt_resp:
        n_oct = c.shape[-2]
        if end < n_oct:
            cqt_out[..., :end, :] = c[..., -end:, :max_col]
        else:
            cqt_out[..., end - n_oct: end, :] = c[..., :max_col]
        end -= n_oct
    return cqt_out


def interval_frequencies(n_bins, *, fmin, intervals="equal", bins_per_octave=12, tuning=0.0, sort=True):
    if intervals != "equal":
        raise ParameterError("only equal intervals are available on the phone")
    ratios = 2.0 ** ((tuning + np.arange(0, bins_per_octave, dtype=float)) / bins_per_octave)
    n_octaves = np.ceil(n_bins / bins_per_octave)
    all_ratios = np.multiply.outer(2.0 ** np.arange(n_octaves), ratios).flatten()[:n_bins]
    if sort:
        all_ratios = np.sort(all_ratios)
    return all_ratios * fmin


def cqt(y, *, sr=22050, hop_length=512, fmin=None, n_bins=84, bins_per_octave=12, tuning=0.0, filter_scale=1, norm=1, sparsity=0.01, window="hann", scale=True, pad_mode="constant", res_type="soxr_hq", dtype=None):
    """librosa.cqt (vqt with equal intervals and gamma 0)."""
    if fmin is None:
        fmin = note_to_hz("C1")
    if tuning is None:
        tuning = estimate_tuning(y=y, sr=sr, bins_per_octave=bins_per_octave)
    if dtype is None:
        dtype = dtype_r2c(y.dtype)
    fmin = fmin * 2.0 ** (tuning / bins_per_octave)
    if fmin >= sr / 2:
        raise ParameterError(f"fmin={fmin} must be less than sr/2={sr/2}")
    gamma = 0
    freqs = interval_frequencies(n_bins=n_bins, fmin=fmin, intervals="equal", bins_per_octave=bins_per_octave, sort=True)
    alpha = _relative_bandwidth(freqs=freqs) if n_bins > 1 else np.atleast_1d(((2 ** (1 / bins_per_octave)) ** 2 - 1) / ((2 ** (1 / bins_per_octave)) ** 2 + 1))
    lengths, filter_cutoff = wavelet_lengths(freqs=freqs, sr=sr, window=window, filter_scale=filter_scale, gamma=gamma, alpha=alpha)
    nyquist = sr / 2.0
    if filter_cutoff > nyquist:
        raise ParameterError(f"Wavelet basis with max frequency={np.max(freqs[-bins_per_octave:])} would exceed the Nyquist frequency={nyquist}.")
    n_octaves = int(np.ceil(float(n_bins) / bins_per_octave))
    n_filters = min(bins_per_octave, n_bins)
    y, sr, hop_length = _early_downsample(y, sr, hop_length, res_type, n_octaves, nyquist, filter_cutoff, scale)
    vqt_resp = []
    my_y, my_sr, my_hop = y, sr, hop_length
    for i in range(n_octaves):
        sl = slice(-n_filters, None) if i == 0 else slice(-n_filters * (i + 1), -n_filters * i)
        fft_basis, n_fft, _ = _vqt_filter_fft(my_sr, freqs[sl], filter_scale, norm, sparsity, window=window, gamma=gamma, dtype=dtype, alpha=alpha[sl])
        fft_basis[:] *= np.sqrt(sr / my_sr)
        vqt_resp.append(_cqt_response(my_y, n_fft, my_hop, fft_basis, pad_mode, dtype=dtype))
        if i < n_octaves - 1:
            f_max_next = freqs[sl.start - 1]
            if my_hop % 2 == 0 and f_max_next <= my_sr / 5:
                my_hop //= 2
                my_sr /= 2.0
                my_y = resample(my_y, orig_sr=2, target_sr=1, res_type=res_type, scale=True)
    V = _trim_stack(vqt_resp, n_bins, dtype)
    if scale:
        lengths, _ = wavelet_lengths(freqs=freqs, sr=sr, window=window, filter_scale=filter_scale, gamma=gamma, alpha=alpha)
        V /= np.sqrt(expand_to(lengths, ndim=V.ndim, axes=-2))
    return V


# ---------------------------------------------------------------- pitch and tuning

def piptrack(*, y=None, sr=22050, S=None, n_fft=2048, hop_length=None, fmin=150.0, fmax=4000.0, threshold=0.1, win_length=None, window="hann", center=True, pad_mode="constant", ref=None):
    S, n_fft = _spectrogram(y=y, S=S, n_fft=n_fft, hop_length=hop_length, win_length=win_length, window=window, center=center, pad_mode=pad_mode)
    if np.iscomplexobj(S) or S.min() < 0:
        S = np.abs(S)
    fmin = np.maximum(fmin, 0)
    fmax = np.minimum(fmax, float(sr) / 2)
    fft_freqs = fft_frequencies(sr=sr, n_fft=n_fft)
    freq_mask = (fmin <= fft_freqs) & (fft_freqs < fmax)
    if not np.any(freq_mask):
        return np.zeros_like(S), np.zeros_like(S)
    freq_mask = expand_to(freq_mask, ndim=S.ndim, axes=-2)
    peaks = localmax(S, axis=-2)
    peaks &= freq_mask
    idx_cand = np.nonzero(peaks)
    if len(idx_cand[0]) == 0:
        return np.zeros_like(S), np.zeros_like(S)
    if ref is None:
        ref = np.max
    if callable(ref):
        ref_value = np.expand_dims(threshold * ref(S, axis=-2), -2)
    else:
        ref_value = np.abs(ref)
    ref_bc = np.broadcast_to(ref_value, S.shape)
    keep = S[idx_cand] > ref_bc[idx_cand]
    if not np.any(keep):
        return np.zeros_like(S), np.zeros_like(S)
    idx = tuple(i[keep] for i in idx_cand)
    k = idx[-2]
    idx_plus = list(idx)
    idx_plus[-2] = k + 1
    idx_minus = list(idx)
    idx_minus[-2] = k - 1
    val_center = S[idx]
    val_plus = S[tuple(idx_plus)]
    val_minus = S[tuple(idx_minus)]
    a = val_plus + val_minus - 2.0 * val_center
    b = 0.5 * (val_plus - val_minus)
    valid = np.abs(b) < np.abs(a)
    shift_peak = np.zeros_like(b)
    np.divide(-b, a, out=shift_peak, where=valid)
    dskew_peak = 0.5 * b * shift_peak
    pitches = np.zeros_like(S)
    mags = np.zeros_like(S)
    pitches[idx] = (k + shift_peak) * float(sr) / n_fft
    mags[idx] = val_center + dskew_peak
    return pitches, mags


def pitch_tuning(frequencies, *, resolution=0.01, bins_per_octave=12):
    frequencies = np.atleast_1d(frequencies)
    frequencies = frequencies[frequencies > 0]
    if not np.any(frequencies):
        warnings.warn("Trying to estimate tuning from empty frequency set.", stacklevel=2)
        return 0.0
    residual = np.mod(bins_per_octave * hz_to_octs(frequencies), 1.0)
    residual[residual >= 0.5] -= 1.0
    bins = np.linspace(-0.5, 0.5, int(np.ceil(1.0 / resolution)) + 1)
    counts, tuning = np.histogram(residual, bins)
    return tuning[np.argmax(counts)]


def estimate_tuning(*, y=None, sr=22050, S=None, n_fft=2048, resolution=0.01, bins_per_octave=12, **kwargs):
    pitch, mag = piptrack(y=y, sr=sr, S=S, n_fft=n_fft, **kwargs)
    pitch_mask = pitch > 0
    threshold = np.median(mag[pitch_mask]) if pitch_mask.any() else 0.0
    return pitch_tuning(pitch[(mag >= threshold) & pitch_mask], resolution=resolution, bins_per_octave=bins_per_octave)


# ---------------------------------------------------------------- features

def melspectrogram(*, y=None, sr=22050, S=None, n_fft=2048, hop_length=512, win_length=None, window="hann", center=True, pad_mode="constant", power=2.0, **kwargs):
    S, n_fft = _spectrogram(y=y, S=S, n_fft=n_fft, hop_length=hop_length, power=power, win_length=win_length, window=window, center=center, pad_mode=pad_mode)
    mel_basis = mel_filters(sr=sr, n_fft=n_fft, **kwargs)
    return np.einsum("...ft,mf->...mt", S, mel_basis, optimize=True)


def chroma_stft(*, y=None, sr=22050, S=None, norm=np.inf, n_fft=2048, hop_length=512, win_length=None, window="hann", center=True, pad_mode="constant", tuning=None, n_chroma=12, **kwargs):
    S, n_fft = _spectrogram(y=y, S=S, n_fft=n_fft, hop_length=hop_length, power=2, win_length=win_length, window=window, center=center, pad_mode=pad_mode)
    if tuning is None:
        tuning = estimate_tuning(S=S, sr=sr, bins_per_octave=n_chroma)
    chromafb = chroma_filters(sr=sr, n_fft=n_fft, tuning=tuning, n_chroma=n_chroma, **kwargs)
    raw_chroma = np.einsum("cf,...ft->...ct", chromafb, S, optimize=True)
    return normalize(raw_chroma, norm=norm, axis=-2)


def chroma_cqt(*, y=None, sr=22050, C=None, hop_length=512, fmin=None, norm=np.inf, threshold=0.0, tuning=None, n_chroma=12, n_octaves=7, window=None, bins_per_octave=36, cqt_mode="full"):
    if bins_per_octave is None:
        bins_per_octave = n_chroma
    elif np.remainder(bins_per_octave, n_chroma) != 0:
        raise ParameterError(f"bins_per_octave={bins_per_octave} must be an integer multiple of n_chroma={n_chroma}")
    if C is None:
        if cqt_mode != "full":
            raise ParameterError("only the full CQT is available on the phone")
        C = np.abs(cqt(y, sr=sr, hop_length=hop_length, fmin=fmin, n_bins=n_octaves * bins_per_octave, bins_per_octave=bins_per_octave, tuning=tuning))
    cq_to_chr = cq_to_chroma(C.shape[-2], bins_per_octave=bins_per_octave, n_chroma=n_chroma, fmin=fmin, window=window)
    chroma = np.einsum("cf,...ft->...ct", cq_to_chr, C, optimize=True)
    if threshold is not None:
        chroma[chroma < threshold] = 0.0
    return normalize(chroma, norm=norm, axis=-2)


def rms(*, y=None, S=None, frame_length=2048, hop_length=512, center=True, pad_mode="constant", dtype=np.float32):
    if y is not None:
        valid_audio(y)
        if center:
            padding = [(0, 0) for _ in range(y.ndim)]
            padding[-1] = (int(frame_length // 2), int(frame_length // 2))
            y = np.pad(y, padding, mode=pad_mode)
        x = frame(y, frame_length=frame_length, hop_length=hop_length)
        power = np.mean(abs2(x, dtype=dtype), axis=-2, keepdims=True)
    elif S is not None:
        x = abs2(S, dtype=dtype)
        x[..., 0, :] *= 0.5
        if frame_length % 2 == 0:
            x[..., -1, :] *= 0.5
        power = 2 * np.sum(x, axis=-2, keepdims=True) / frame_length**2
    else:
        raise ParameterError("Either `y` or `S` must be input.")
    return np.sqrt(power)


# ---------------------------------------------------------------- onsets

def onset_strength_multi(*, y=None, sr=22050, S=None, n_fft=2048, hop_length=512, lag=1, max_size=1, ref=None, detrend=False, center=True, feature=None, aggregate=None, channels=None, top_db=80.0, **kwargs):
    if feature is None:
        feature = melspectrogram
        kwargs.setdefault("fmax", 0.5 * sr)
    if aggregate is None:
        aggregate = np.mean
    if S is None:
        S = np.abs(feature(y=y, sr=sr, n_fft=n_fft, hop_length=hop_length, **kwargs))
        S = power_to_db(S, top_db=top_db)
    S = np.atleast_2d(S)
    if ref is None:
        ref = S if max_size == 1 else scipy_ndimage.maximum_filter1d(S, max_size, axis=-2)
    elif ref.shape != S.shape:
        raise ParameterError(f"Reference spectrum shape {ref.shape} must match input spectrum {S.shape}")
    onset_env = S[..., lag:] - ref[..., :-lag]
    onset_env = np.maximum(0.0, onset_env)
    pad = True
    if channels is None:
        channels = [slice(None)]
    else:
        pad = False
    if callable(aggregate):
        onset_env = sync(onset_env, channels, aggregate=aggregate, pad=pad, axis=-2)
    pad_width = lag
    if center:
        pad_width += n_fft // (2 * hop_length)
    padding = [(0, 0) for _ in onset_env.shape]
    padding[-1] = (int(pad_width), 0)
    onset_env = np.pad(onset_env, padding, mode="constant")
    if detrend:
        from . import scipy_signal

        onset_env = scipy_signal.lfilter([1.0, -1.0], [1.0, -0.99], onset_env, axis=-1)
    if center:
        onset_env = onset_env[..., : S.shape[-1]]
    return onset_env


def onset_strength(*, y=None, sr=22050, S=None, lag=1, max_size=1, ref=None, detrend=False, center=True, feature=None, aggregate=None, top_db=80.0, **kwargs):
    if aggregate is False:
        raise ParameterError("aggregate parameter cannot be False when computing full-spectrum onset strength.")
    odf_all = onset_strength_multi(y=y, sr=sr, S=S, lag=lag, max_size=max_size, ref=ref, detrend=detrend, center=center, feature=feature, aggregate=aggregate, channels=None, top_db=top_db, **kwargs)
    return odf_all[..., 0, :]


def peak_pick(x, *, pre_max, post_max, pre_avg, post_avg, delta, wait, sparse=True, method="greedy", axis=-1):
    """librosa.util.peak_pick, greedy, for one-dimensional input (what onset_detect gives it)."""
    if x.ndim != 1 or method != "greedy":
        raise ParameterError("peak_pick on the phone is greedy and takes one-dimensional input")
    pre_max, post_max, pre_avg, post_avg, wait = (int(np.ceil(v)) for v in (pre_max, post_max, pre_avg, post_avg, wait))
    n_x = x.shape[0]
    peaks = np.zeros_like(x, dtype=bool)
    # librosa's __peak_pick_greedy (numba), the same loop.
    peaks[0] = x[0] >= np.max(x[: min(post_max, n_x)])
    peaks[0] &= x[0] >= np.mean(x[: min(post_avg, n_x)]) + delta
    n = wait + 1 if peaks[0] else 1
    while n < n_x:
        maxn = np.max(x[max(0, n - pre_max): min(n + post_max, n_x)])
        peaks[n] = x[n] == maxn
        if not peaks[n]:
            n += 1
            continue
        avgn = np.mean(x[max(0, n - pre_avg): min(n + post_avg, n_x)])
        peaks[n] &= x[n] >= avgn + delta
        if not peaks[n]:
            n += 1
            continue
        n += wait + 1
    return np.flatnonzero(peaks) if sparse else peaks


def fix_frames(frames, *, x_min=0, x_max=None, pad=True):
    frames = np.asarray(frames)
    if np.any(frames < 0):
        raise ParameterError("Negative frame index detected")
    if pad and (x_min is not None or x_max is not None):
        frames = np.clip(frames, x_min, x_max)
    if pad:
        pad_data = []
        if x_min is not None:
            pad_data.append(x_min)
        if x_max is not None:
            pad_data.append(x_max)
        frames = np.concatenate((np.asarray(pad_data), frames))
    if x_min is not None:
        frames = frames[frames >= x_min]
    if x_max is not None:
        frames = frames[frames <= x_max]
    return np.unique(frames).astype(int)


def match_events(events_from, events_to, left=True, right=True):
    """librosa.util.match_events: for each event, the index of the nearest target, optionally
    never to the left or right of it (its numba loop, written out)."""
    events_from = np.asarray(events_from)
    events_to = np.asarray(events_to)
    if len(events_from) == 0 or len(events_to) == 0:
        raise ParameterError("Attempting to match empty event list")
    if not (left or right) and not np.all(np.isin(events_from, events_to)):
        raise ParameterError("Cannot match events with left=right=False and events_from is not contained in events_to")
    if (not left) and max(events_to) < max(events_from):
        raise ParameterError(f"Cannot match events with left=False and max(events_to)={max(events_to)} < max(events_from)={max(events_from)}")
    if (not right) and min(events_to) > min(events_from):
        raise ParameterError(f"Cannot match events with right=False and min(events_to)={min(events_to)} > min(events_from)={min(events_from)}")
    output = np.empty_like(events_from, dtype=int)
    from_idx = np.argsort(events_from)
    sorted_from = events_from[from_idx]
    to_idx = np.argsort(events_to)
    sorted_to = events_to[to_idx]
    matching_indices = np.searchsorted(sorted_to, sorted_from)
    for ind, middle_ind in enumerate(matching_indices):
        left_flag = False
        right_flag = False
        left_ind = -1
        right_ind = len(matching_indices)
        left_diff = 0
        right_diff = 0
        mid_diff = 0
        middle_ind = int(middle_ind)
        if middle_ind == len(sorted_to):
            middle_ind -= 1
        if left and middle_ind > 0:
            left_ind = middle_ind - 1
            left_flag = True
        if right and middle_ind < len(sorted_to) - 1:
            right_ind = middle_ind + 1
            right_flag = True
        mid_diff = abs(sorted_to[middle_ind] - sorted_from[ind])
        if left and left_flag:
            left_diff = abs(sorted_to[left_ind] - sorted_from[ind])
        if right and right_flag:
            right_diff = abs(sorted_to[right_ind] - sorted_from[ind])
        if left_flag and (not right and (sorted_to[middle_ind] > sorted_from[ind]) or (not right_flag and left_diff < mid_diff) or (left_diff < right_diff and left_diff < mid_diff)):
            output[ind] = to_idx[left_ind]
        elif right_flag and (right_diff < mid_diff):
            output[ind] = to_idx[right_ind]
        else:
            output[ind] = to_idx[middle_ind]
    out = np.empty_like(output)
    out[from_idx] = output
    return out


def onset_backtrack(events, energy):
    minima = np.flatnonzero((energy[1:-1] <= energy[:-2]) & (energy[1:-1] < energy[2:]))
    minima = fix_frames(1 + minima, x_min=0)
    return minima[match_events(events, minima, right=False)]


def onset_detect(*, y=None, sr=22050, onset_envelope=None, hop_length=512, backtrack=False, energy=None, units="frames", normalize=True, sparse=True, **kwargs):
    if onset_envelope is None:
        if y is None:
            raise ParameterError("y or onset_envelope must be provided")
        onset_envelope = onset_strength(y=y, sr=sr, hop_length=hop_length)
    if normalize:
        onset_envelope = onset_envelope - np.min(onset_envelope, keepdims=True, axis=-1)
        onset_envelope /= np.max(onset_envelope, keepdims=True, axis=-1) + tiny(onset_envelope)
    if not onset_envelope.any() or not np.all(np.isfinite(onset_envelope)):
        onsets = np.array([], dtype=int) if sparse else np.zeros_like(onset_envelope, dtype=bool)
    else:
        kwargs.setdefault("pre_max", 0.03 * sr // hop_length)
        kwargs.setdefault("post_max", 0.00 * sr // hop_length + 1)
        kwargs.setdefault("pre_avg", 0.10 * sr // hop_length)
        kwargs.setdefault("post_avg", 0.10 * sr // hop_length + 1)
        kwargs.setdefault("wait", 0.03 * sr // hop_length)
        kwargs.setdefault("delta", 0.07)
        onsets = peak_pick(onset_envelope, sparse=sparse, axis=-1, **kwargs)
        if backtrack:
            if not sparse:
                raise ParameterError("onset backtracking is only supported if sparse=True")
            onsets = onset_backtrack(onsets, onset_envelope if energy is None else energy)
    if sparse:
        if units == "samples":
            onsets = frames_to_samples(onsets, hop_length=hop_length)
        elif units == "time":
            onsets = frames_to_time(onsets, hop_length=hop_length, sr=sr)
        elif units != "frames":
            raise ParameterError(f"Invalid unit type: {units}")
    return onsets


# ---------------------------------------------------------------- tempo and beats

def tempo(*, y=None, sr=22050, onset_envelope=None, tg=None, hop_length=512, start_bpm=120, std_bpm=1.0, ac_size=8.0, max_tempo=320.0, aggregate=np.mean, prior=None):
    """librosa.feature.tempo, for one envelope and the mean over time (what beat_track asks).
    The tempogram is built a block of frames at a time and only its mean is kept: the same
    sum, without holding win_length x frames values at once."""
    if start_bpm <= 0:
        raise ParameterError("start_bpm must be strictly positive")
    if prior is not None or tg is not None or aggregate is not np.mean:
        raise ParameterError("tempo on the phone takes an onset envelope, the mean and no prior")
    if onset_envelope is None:
        onset_envelope = onset_strength(y=y, sr=sr, hop_length=hop_length)
    win_length = time_to_frames(ac_size, sr=sr, hop_length=hop_length).item()
    ac_window = get_window("hann", win_length, fftbins=True)
    n = onset_envelope.shape[-1]
    padded = np.pad(onset_envelope, [(int(win_length // 2),) * 2], mode="linear_ramp", end_values=[0, 0])
    frames = frame(padded, frame_length=win_length, hop_length=1)[..., :n]
    total = np.zeros(win_length, dtype=np.float64)
    block = 1024
    for s in range(0, n, block):
        part = frames[:, s: s + block] * ac_window[:, np.newaxis]
        # float32 envelope times a float64 window: librosa's tempogram is float64 too.
        ac = normalize(autocorrelate(part, axis=-2), norm=np.inf, axis=-2)
        total += ac.sum(axis=-1)
    tg = (total / n)[:, np.newaxis]
    bpms = tempo_frequencies(win_length, hop_length=hop_length, sr=sr)
    logprior = -0.5 * ((np.log2(bpms) - np.log2(start_bpm)) / std_bpm) ** 2
    if max_tempo is not None:
        max_idx = int(np.argmax(bpms < max_tempo))
        logprior[:max_idx] = -np.inf
    logprior = expand_to(logprior, ndim=tg.ndim, axes=-2)
    best_period = np.argmax(np.log1p(1e6 * tg) + logprior, axis=-2)
    return np.take(bpms, best_period)


def _beat_local_score(onset_envelope, frames_per_beat):
    """librosa's __beat_local_score (numba): a same-mode convolution with a Gaussian of one beat
    either side, accumulated term by term into float32 as numba does; onset_envelope[0] never
    contributes (the loop's upper bound stops one short)."""
    fpb = frames_per_beat[0]
    window = np.exp(-0.5 * (np.arange(-fpb, fpb + 1) * 32.0 / fpb) ** 2)
    K = len(window)
    N = len(onset_envelope)
    localscore = np.zeros(N, dtype=onset_envelope.dtype)
    i = np.arange(N)
    env64 = onset_envelope.astype(np.float64)
    for k in range(K):
        j = i + K // 2 - k  # the envelope index this term reads, for each i
        ok = (j >= 1) & (j <= N - 1)
        if not ok.any():
            continue
        sel = i[ok]
        localscore[sel] = (localscore[sel].astype(np.float64) + window[k] * env64[j[ok]]).astype(localscore.dtype)
    return localscore


def _beat_track_dp(localscore, frames_per_beat, tightness):
    """librosa's __beat_track_dp, which numba runs in float64 (its float64 loop is the one that
    takes a float32 score with a float64 tempo)."""
    ls = localscore.astype(np.float64)
    N = len(ls)
    fpb = float(frames_per_beat[0])
    tightness = float(np.float32(tightness))
    score_thresh = 0.01 * ls.max()
    backlink = np.empty(N, dtype=np.int32)
    cumscore = np.empty(N, dtype=np.float64)
    first_beat = True
    backlink[0] = -1
    cumscore[0] = ls[0]
    log_fpb = np.log(fpb)
    near = round(fpb / 2)
    far = 2 * fpb + 1
    for i in range(N):
        score_i = ls[i]
        start = i - near
        stop = int(i - far)  # exclusive, going down
        lo = max(stop + 1, 0)
        best_score = -np.inf
        beat_location = -1
        if start >= lo:
            locs = np.arange(start, lo - 1, -1)  # the order numba searches in
            scores = cumscore[locs] - tightness * (np.log(i - locs) - log_fpb) ** 2
            k = int(np.argmax(scores))  # first maximum: the latest predecessor wins ties
            best_score = scores[k]
            beat_location = int(locs[k])
        cumscore[i] = score_i + best_score if beat_location >= 0 else score_i
        if first_beat and score_i < score_thresh:
            backlink[i] = -1
        else:
            backlink[i] = beat_location
            first_beat = False
    return backlink, cumscore


def _last_beat(cumscore):
    mask = ~localmax(cumscore, axis=-1)
    masked = np.ma.masked_array(data=cumscore, mask=mask)
    threshold = 0.5 * np.ma.getdata(np.ma.median(masked, axis=-1))
    n = len(cumscore) - 1
    out = n
    while n >= 0:
        if not mask[n] and cumscore[n] >= threshold:
            out = n
            break
        n -= 1
    return out


def _trim_beats(localscore, beats, trim):
    beats_trimmed = beats.copy()
    w = np.hanning(5)
    smooth_boe = np.convolve(localscore[beats], w)[len(w) // 2: len(localscore) + len(w) // 2]
    threshold = 0.5 * ((smooth_boe**2).mean() ** 0.5) if trim else 0.0
    n = 0
    while n < len(localscore) and localscore[n] <= threshold:
        beats_trimmed[n] = False
        n += 1
    n = len(localscore) - 1
    while n >= 0 and localscore[n] <= threshold:
        beats_trimmed[n] = False
        n -= 1
    return beats_trimmed


def _beat_tracker(onset_envelope, bpm, frame_rate, tightness, trim):
    if np.any(bpm <= 0):
        raise ParameterError(f"bpm={bpm} must be strictly positive")
    if bpm.shape[-1] != 1:
        raise ParameterError("a tempo that changes over time is not available on the phone")
    frames_per_beat = np.round(frame_rate * 60.0 / bpm)
    norm = onset_envelope.std(ddof=1, axis=-1, keepdims=True)
    onsets = onset_envelope / (norm + tiny(onset_envelope))
    localscore = _beat_local_score(onsets, frames_per_beat)
    backlink, cumscore = _beat_track_dp(localscore, frames_per_beat, tightness)
    tail = _last_beat(cumscore)
    beats = np.zeros_like(onset_envelope, dtype=bool)
    n = tail
    while n >= 0:
        beats[n] = True
        n = backlink[n]
    return _trim_beats(localscore, beats, trim)


def beat_track(*, y=None, sr=22050, onset_envelope=None, hop_length=512, start_bpm=120.0, tightness=100, trim=True, bpm=None, prior=None, units="frames", sparse=True):
    if onset_envelope is None:
        if y is None:
            raise ParameterError("y or onset_envelope must be provided")
        onset_envelope = onset_strength(y=y, sr=sr, hop_length=hop_length, aggregate=np.median)
    if onset_envelope.ndim != 1 or not sparse:
        raise ParameterError("beat_track on the phone takes one envelope and gives sparse beats")
    if not onset_envelope.any():
        return (0.0, np.array([], dtype=int))
    if bpm is None:
        bpm = tempo(onset_envelope=onset_envelope, sr=sr, hop_length=hop_length, start_bpm=start_bpm, prior=prior)
    _bpm = np.atleast_1d(bpm)
    beats = np.flatnonzero(_beat_tracker(onset_envelope, _bpm, float(sr) / hop_length, tightness, trim))
    if units == "frames":
        return (bpm, beats)
    if units == "samples":
        return (bpm, frames_to_samples(beats, hop_length=hop_length))
    if units == "time":
        return (bpm, frames_to_time(beats, hop_length=hop_length, sr=sr))
    raise ParameterError(f"Invalid unit type: {units}")


# ---------------------------------------------------------------- decomposition

def hpss(S, *, kernel_size=31, power=2.0, mask=False, margin=1.0):
    if np.iscomplexobj(S):
        S, phase = magphase(S)
    else:
        phase = 1
    win_harm, win_perc = (kernel_size[0], kernel_size[1]) if isinstance(kernel_size, (tuple, list)) else (kernel_size, kernel_size)
    margin_harm, margin_perc = (margin[0], margin[1]) if isinstance(margin, (tuple, list)) else (margin, margin)
    if margin_harm < 1 or margin_perc < 1:
        raise ParameterError("Margins must be >= 1.0. A typical range is between 1 and 10.")
    harm_shape = [1] * S.ndim
    harm_shape[-1] = int(win_harm)
    perc_shape = [1] * S.ndim
    perc_shape[-2] = int(win_perc)
    harm = np.empty_like(S)
    scipy_ndimage.median_filter(S, size=harm_shape, mode="reflect", output=harm)
    perc = np.empty_like(S)
    scipy_ndimage.median_filter(S, size=perc_shape, mode="reflect", output=perc)
    split_zeros = margin_harm == 1 and margin_perc == 1
    ref_perc = perc if margin_harm == 1 else perc * margin_harm
    mask_harm = softmask(harm, ref_perc, power=power, split_zeros=split_zeros)
    if split_zeros and np.isfinite(power):
        mask_perc = 1.0 - mask_harm
    else:
        ref_harm = harm if margin_perc == 1 else harm * margin_perc
        mask_perc = softmask(perc, ref_harm, power=power, split_zeros=split_zeros)
    if mask:
        return mask_harm, mask_perc
    return ((S * mask_harm) * phase, (S * mask_perc) * phase)


# ---------------------------------------------------------------- librosa's namespaces

def _namespace(name: str, **members) -> types.ModuleType:
    mod = types.ModuleType(f"librosa.{name}")
    mod.__dict__.update(members)
    return mod


util = _namespace("util", tiny=tiny, frame=frame, pad_center=pad_center, expand_to=expand_to, fix_length=fix_length,
                  normalize=normalize, localmax=localmax, localmin=localmin, softmask=softmask, sync=sync,
                  peak_pick=peak_pick, fix_frames=fix_frames, match_events=match_events, abs2=abs2, phasor=phasor, valid_audio=valid_audio, sparsify_rows=sparsify_rows,
                  MAX_MEM_BLOCK=MAX_MEM_BLOCK)
filters = _namespace("filters", mel=mel_filters, chroma=chroma_filters, cq_to_chroma=cq_to_chroma, get_window=get_window,
                     wavelet=wavelet, wavelet_lengths=wavelet_lengths, window_bandwidth=window_bandwidth,
                     window_sumsquare=window_sumsquare)
onset = _namespace("onset", onset_strength=onset_strength, onset_strength_multi=onset_strength_multi, onset_detect=onset_detect, onset_backtrack=onset_backtrack)
beat = _namespace("beat", beat_track=beat_track)
feature = _namespace("feature", melspectrogram=melspectrogram, chroma_stft=chroma_stft, chroma_cqt=chroma_cqt, rms=rms, tempo=tempo)
decompose = _namespace("decompose", hpss=hpss)
core = _namespace("core", stft=stft, istft=istft, cqt=cqt, resample=resample, frames_to_time=frames_to_time,
                  time_to_frames=time_to_frames, frames_to_samples=frames_to_samples, samples_to_frames=samples_to_frames,
                  power_to_db=power_to_db, amplitude_to_db=amplitude_to_db, magphase=magphase, note_to_hz=note_to_hz,
                  midi_to_hz=midi_to_hz, hz_to_midi=hz_to_midi, estimate_tuning=estimate_tuning, piptrack=piptrack,
                  fft_frequencies=fft_frequencies, mel_frequencies=mel_frequencies, autocorrelate=autocorrelate)
SUBMODULES = {"util": util, "filters": filters, "onset": onset, "beat": beat, "feature": feature, "decompose": decompose, "core": core}
