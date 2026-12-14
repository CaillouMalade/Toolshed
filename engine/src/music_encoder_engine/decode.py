"""Decode any ffmpeg-readable file to a 44.1 kHz stereo 32-bit float WAV, and read it back."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf

from .errors import EngineError

SAMPLE_RATE = 44100
CHANNELS = 2


def _tool(name: str) -> str:
    """ffmpeg/ffprobe path: MUSIC_ENCODER_FFMPEG / MUSIC_ENCODER_FFPROBE override, else PATH."""
    override = os.environ.get(f"MUSIC_ENCODER_{name.upper()}")
    if override:
        return override
    found = shutil.which(name)
    if not found:
        raise EngineError(f"{name} not found on PATH (set MUSIC_ENCODER_{name.upper()})", "decode", "decode")
    return found


@dataclass
class ProbeInfo:
    container: str | None
    audio_codec: str | None
    sample_rate: int | None
    channels: int | None
    duration_s: float | None
    tags: dict[str, str] | None = None


def probe(path: Path) -> ProbeInfo:
    """Read container and first-audio-stream metadata with ffprobe."""
    if not path.is_file():
        raise EngineError(f"input file not found: {path}", "input", "decode")
    cmd = [_tool("ffprobe"), "-v", "error", "-print_format", "json", "-show_format",
           "-show_streams", "-select_streams", "a:0", str(path)]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        raise EngineError(f"ffprobe could not read the input: {proc.stderr.strip()[:300]}", "decode", "decode")
    data = json.loads(proc.stdout or "{}")
    streams = data.get("streams") or []
    if not streams:
        raise EngineError("ffmpeg found no audio stream in input", "decode", "decode")
    stream, fmt = streams[0], data.get("format") or {}

    def num(value, cast):
        try:
            return cast(value)
        except (TypeError, ValueError):
            return None

    tags = {k.lower(): v.strip()[:512] for meta in (stream, fmt) for k, v in (meta.get("tags") or {}).items()
            if k.lower() in ("artist", "title") and isinstance(v, str) and v.strip()}
    return ProbeInfo(
        tags=tags or None,
        container=fmt.get("format_name"),
        audio_codec=stream.get("codec_name"),
        sample_rate=num(stream.get("sample_rate"), int),
        channels=num(stream.get("channels"), int),
        duration_s=num(stream.get("duration") or fmt.get("duration"), float),
    )


def decode_to_wav(path: Path, wav_path: Path, sample_rate: int = SAMPLE_RATE, channels: int = CHANNELS,
                  source_channels: int | None = None) -> None:
    """ffmpeg: first audio stream -> `channels` x `sample_rate` Hz, 32-bit float WAV. Video is dropped.

    Mono input is copied to both channels at full level. ffmpeg's default upmix would put it
    at -3 dB per channel (measured: RMS ratio 0.706), which changes the level of the file.
    More than two channels use ffmpeg's standard downmix matrix.
    """
    if source_channels is None:
        source_channels = probe(path).channels
    upmix = ["-af", "pan=stereo|c0=c0|c1=c0"] if source_channels == 1 and channels == 2 else []
    cmd = [_tool("ffmpeg"), "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
           "-i", str(path), "-map", "0:a:0", "-vn", "-sn", "-dn", *upmix,
           "-ac", str(channels), "-ar", str(sample_rate), "-c:a", "pcm_f32le", "-f", "wav", str(wav_path)]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0 or not wav_path.is_file():
        raise EngineError(f"ffmpeg failed to decode the input: {proc.stderr.strip()[:300]}", "decode", "decode")


def load_wav(path: Path) -> tuple[np.ndarray, int]:
    """Return (audio shaped (channels, samples) float32, sample rate)."""
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    return np.ascontiguousarray(data.T), int(sr)


def write_wav(path: Path, audio: np.ndarray, sample_rate: int) -> None:
    """Write (channels, samples) float32 as a 32-bit IEEE float WAV."""
    sf.write(str(path), np.ascontiguousarray(audio.T), sample_rate, subtype="FLOAT", format="WAV")
