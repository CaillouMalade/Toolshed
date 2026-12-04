"""A weightless DSP separator for development and tests (not for users).

Splits the mix into three parts with classic signal processing, in seconds, with no
download: `drums` = percussive part of a harmonic/percussive split (median filtering,
FitzGerald 2010), `bass` = harmonic part below 150 Hz, `other` = the rest. The three always
sum back to the mix. It exists so the app and the contract tests can run the full pipeline
fast, and to show the Separator interface is not shaped around Demucs.
"""

from __future__ import annotations

import librosa
import numpy as np

from .base import ProgressFn, Separator

BASS_CUTOFF_HZ = 150.0


class HpssBaseline(Separator):
    name = "hpss-baseline"
    description = "Fast signal-processing split for development and tests, not a real separator."
    development_only = True

    @property
    def sources(self) -> list[str]:
        return ["drums", "bass", "other"]

    @property
    def sample_rate(self) -> int:
        return 44100

    @property
    def uses_accelerator(self) -> bool:
        return False

    def load(self, device: str) -> None:
        pass  # nothing to load; runs on the CPU

    def info(self) -> dict:
        return {"segment_s": None, "overlap": None}

    def separate(self, mix: np.ndarray, progress: ProgressFn | None = None) -> dict[str, np.ndarray]:
        n_fft, hop = 2048, 512
        drums, bass = np.zeros_like(mix), np.zeros_like(mix)
        freqs = librosa.fft_frequencies(sr=self.sample_rate, n_fft=n_fft)
        low = (freqs < BASS_CUTOFF_HZ)[:, None]
        for c in range(mix.shape[0]):
            spec = librosa.stft(mix[c], n_fft=n_fft, hop_length=hop)
            harm, perc = librosa.decompose.hpss(spec)
            drums[c] = librosa.istft(perc, hop_length=hop, length=mix.shape[1])
            bass[c] = librosa.istft(harm * low, hop_length=hop, length=mix.shape[1])
            if progress:
                progress((c + 1) / mix.shape[0], f"channel {c + 1}/{mix.shape[0]}")
        other = mix - drums - bass
        return {"drums": drums.astype(np.float32), "bass": bass.astype(np.float32),
                "other": other.astype(np.float32)}
