"""Shared helpers. All audio here is synthesised in the test; no recordings are used."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

SR = 44100

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
                                  reason="ffmpeg/ffprobe not on PATH")


def write_wav(path: Path, audio: np.ndarray, sr: int = SR) -> Path:
    """audio: (samples,) or (channels, samples) float."""
    data = audio.T if audio.ndim == 2 else audio
    sf.write(str(path), data, sr, subtype="FLOAT")
    return path


def make_mp4(wav: Path, mp4: Path, seconds: float) -> Path:
    """Wrap a WAV in an MP4 with a black video track and AAC audio, like a screen recording."""
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", f"color=c=black:s=160x120:r=10:d={seconds}",
                    "-i", str(wav), "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", str(mp4)], check=True)
    return mp4


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """The test suite never opens a connection: links tests use fakes for yt-dlp and HTTP.
    Anything that tries to reach the network fails loudly instead."""
    import socket

    def refuse(*args, **kwargs):
        raise OSError("network access is disabled in the test suite")

    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)
