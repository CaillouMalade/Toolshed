"""The soundfile calls the engine makes (read, info, write), for the phone (docs/mobile/PARITY.md).

WAV is read and written here in numpy. Anything else (the phone's parts are 16-bit FLAC) is
decoded by the app's Rust decoder, which the Android side sets as `native_decoder`; a FLAC
file's header (rate, channels, length) is read here.
"""

from __future__ import annotations

import os
import struct
from dataclasses import dataclass
from typing import Callable

import numpy as np

__version__ = "0.13.1+phone"

# Set by the Android side: path -> (float32 samples shaped (frames, channels), sample rate).
native_decoder: Callable[[str], tuple[np.ndarray, int]] | None = None

_PCM, _FLOAT, _EXTENSIBLE = 1, 3, 0xFFFE


@dataclass
class _Info:
    samplerate: int
    channels: int
    frames: int
    format: str
    subtype: str

    @property
    def duration(self) -> float:
        return self.frames / self.samplerate if self.samplerate else 0.0


def _wav_layout(path: str) -> tuple[int, int, int, int, int, int]:
    """(format tag, channels, rate, bits, data offset, data bytes)."""
    with open(path, "rb") as f:
        head = f.read(12)
        if len(head) < 12 or head[:4] not in (b"RIFF", b"RF64") or head[8:12] != b"WAVE":
            raise RuntimeError(f"Error opening {path!r}: not a WAV file")
        fmt = None
        while True:
            chunk = f.read(8)
            if len(chunk) < 8:
                break
            cid, size = chunk[:4], struct.unpack("<I", chunk[4:])[0]
            if cid == b"fmt ":
                body = f.read(size)
                tag, channels, rate, _, _, bits = struct.unpack("<HHIIHH", body[:16])
                if tag == _EXTENSIBLE and len(body) >= 26:
                    tag = struct.unpack("<H", body[24:26])[0]
                fmt = (tag, channels, rate, bits)
                if size % 2:
                    f.read(1)
            elif cid == b"data":
                if fmt is None:
                    raise RuntimeError(f"Error opening {path!r}: data before format")
                offset = f.tell()
                if size == 0xFFFFFFFF:
                    size = os.path.getsize(path) - offset
                return (*fmt, offset, size)
            else:
                f.seek(size + (size % 2), 1)
    raise RuntimeError(f"Error opening {path!r}: no audio data")


def _flac_info(path: str) -> _Info:
    with open(path, "rb") as f:
        if f.read(4) != b"fLaC":
            raise RuntimeError(f"Error opening {path!r}: not a FLAC file")
        header = f.read(4)
        if header[0] & 0x7F != 0:
            raise RuntimeError(f"Error opening {path!r}: no STREAMINFO")
        si = f.read(34)
    bits = int.from_bytes(si[10:18], "big")
    rate = bits >> 44
    channels = ((bits >> 41) & 0x7) + 1
    bps = ((bits >> 36) & 0x1F) + 1
    frames = bits & ((1 << 36) - 1)
    return _Info(rate, channels, frames, "FLAC", f"PCM_{bps}")


def info(file) -> _Info:
    path = os.fspath(file)
    if path.lower().endswith(".flac"):
        return _flac_info(path)
    tag, channels, rate, bits, _, size = _wav_layout(path)
    subtype = "FLOAT" if tag == _FLOAT and bits == 32 else ("DOUBLE" if tag == _FLOAT else f"PCM_{bits}")
    return _Info(rate, channels, size // (channels * bits // 8), "WAV", subtype)


def _read_wav(path: str) -> tuple[np.ndarray, int]:
    tag, channels, rate, bits, offset, size = _wav_layout(path)
    width = bits // 8
    count = size // width
    with open(path, "rb") as f:
        f.seek(offset)
        raw = f.read(count * width)
    if tag == _FLOAT and bits == 32:
        data = np.frombuffer(raw, dtype="<f4").astype(np.float32)
    elif tag == _FLOAT and bits == 64:
        data = np.frombuffer(raw, dtype="<f8").astype(np.float32)
    elif tag == _PCM and bits == 16:
        data = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif tag == _PCM and bits == 32:
        data = (np.frombuffer(raw, dtype="<i4").astype(np.float64) / 2147483648.0).astype(np.float32)
    elif tag == _PCM and bits == 24:
        b = np.frombuffer(raw[: (len(raw) // 3) * 3], dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        v = b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16)
        v = np.where(v >= 1 << 23, v - (1 << 24), v)
        data = (v.astype(np.float64) / 8388608.0).astype(np.float32)
    elif tag == _PCM and bits == 8:
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise RuntimeError(f"Error opening {path!r}: WAV format {tag} with {bits} bits is not supported")
    frames = len(data) // channels
    return data[: frames * channels].reshape(frames, channels), rate


def read(file, frames=-1, start=0, stop=None, dtype="float64", always_2d=False, **kwargs):
    path = os.fspath(file)
    if path.lower().endswith(".wav"):
        data, rate = _read_wav(path)
    else:
        if native_decoder is None:
            raise RuntimeError(f"Error opening {path!r}: no decoder for this format")
        data, rate = native_decoder(path)
    end = stop if stop is not None else (start + frames if frames >= 0 else None)
    data = data[start:end]
    data = data.astype(dtype, copy=False)
    if not always_2d and data.shape[1] == 1:
        data = data[:, 0]
    return data, rate


def write(file, data, samplerate, subtype=None, endian=None, format=None, closefd=True, **kwargs):
    """A 32-bit float WAV (what the engine writes)."""
    path = os.fspath(file)
    if (format or "WAV").upper() != "WAV" or (subtype or "FLOAT").upper() != "FLOAT":
        raise RuntimeError("the phone writes 32-bit float WAV only")
    x = np.asarray(data, dtype="<f4")
    if x.ndim == 1:
        x = x[:, None]
    channels = x.shape[1]
    payload = np.ascontiguousarray(x).tobytes()
    fmt = struct.pack("<HHIIHH", _FLOAT, channels, int(samplerate), int(samplerate) * channels * 4, channels * 4, 32)
    fact = struct.pack("<I", x.shape[0])
    with open(path, "wb") as f:
        f.write(b"RIFF")
        f.write(struct.pack("<I", 4 + (8 + len(fmt)) + (8 + len(fact)) + (8 + len(payload))))
        f.write(b"WAVE")
        f.write(b"fmt " + struct.pack("<I", len(fmt)) + fmt)
        f.write(b"fact" + struct.pack("<I", len(fact)) + fact)
        f.write(b"data" + struct.pack("<I", len(payload)))
        f.write(payload)
