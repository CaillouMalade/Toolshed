"""Synthetic test signals. Used by the tests and the end-to-end script, never real songs.

Every function returns float32 arrays shaped (samples,) for mono or (channels, samples).
"""

from __future__ import annotations

import numpy as np

NOTE_NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")


def midi_to_hz(midi: float) -> float:
    return 440.0 * 2.0 ** ((midi - 69) / 12)


def tone(freq: float, duration: float, sr: int, harmonics: int = 1, decay: float = 0.0) -> np.ndarray:
    """A tone with `harmonics` partials of amplitude 1/k, optional exponential decay (1/s)."""
    t = np.arange(int(round(duration * sr))) / sr
    y = np.zeros_like(t)
    for k in range(1, harmonics + 1):
        if freq * k < sr / 2:
            y += np.sin(2 * np.pi * freq * k * t) / k
    if decay:
        y *= np.exp(-decay * t)
    # 5 ms fades so notes do not click.
    fade = min(len(y) // 2, int(0.005 * sr))
    if fade:
        ramp = np.linspace(0, 1, fade)
        y[:fade] *= ramp
        y[-fade:] *= ramp[::-1]
    return y.astype(np.float32)


def chord(midis: list[int], duration: float, sr: int, harmonics: int = 1) -> np.ndarray:
    y = sum(tone(midi_to_hz(m), duration, sr, harmonics) for m in midis)
    return (y / len(midis)).astype(np.float32)


def click_track(bpm: float, duration: float, sr: int, click_len: float = 0.01) -> np.ndarray:
    """Short 1 kHz clicks with a fast decay, one per beat, first beat at t=0.1 s."""
    y = np.zeros(int(round(duration * sr)), dtype=np.float32)
    click = tone(1000.0, click_len, sr, decay=300.0)
    t = 0.1
    while t + click_len < duration:
        i = int(round(t * sr))
        y[i : i + len(click)] += click
        t += 60.0 / bpm
    return y


def kick(sr: int) -> np.ndarray:
    """Pitch-dropping sine (120 Hz to 45 Hz) with a fast decay: a crude bass drum."""
    t = np.arange(int(0.25 * sr)) / sr
    freq = 45 + 75 * np.exp(-t * 30)
    phase = 2 * np.pi * np.cumsum(freq) / sr
    return (np.sin(phase) * np.exp(-t * 12)).astype(np.float32)


def noise_burst(sr: int, length: float, decay: float, rng: np.random.Generator) -> np.ndarray:
    t = np.arange(int(length * sr)) / sr
    return (rng.standard_normal(len(t)) * np.exp(-t * decay)).astype(np.float32)


def place(target: np.ndarray, event: np.ndarray, start_s: float, sr: int, gain: float = 1.0) -> None:
    i = int(round(start_s * sr))
    if i >= len(target):
        return
    n = min(len(event), len(target) - i)
    target[i : i + n] += gain * event[:n]


def band_mix(duration: float, sr: int = 44100, bpm: float = 120.0, seed: int = 0) -> dict[str, np.ndarray]:
    """A synthetic 'band' at `bpm`: drums, bass and a chord pad, each mono.

    Chords loop Am F C G, one per bar. That progression uses exactly the notes of C major /
    A minor, so either key is a fair answer (profile-based key finding picks C major).

    Layout, so stem activity can be checked:
      drums  : whole track
      bass   : from 25 % of the duration to the end
      chords : first 75 % of the duration
    """
    rng = np.random.default_rng(seed)
    n = int(round(duration * sr))
    beat = 60.0 / bpm
    drums = np.zeros(n, np.float32)
    bass = np.zeros(n, np.float32)
    chords = np.zeros(n, np.float32)

    k, snare, hat = kick(sr), noise_burst(sr, 0.18, 25, rng), noise_burst(sr, 0.05, 80, rng)
    t, i = 0.0, 0
    while t < duration:
        if i % 2 == 0:
            place(drums, k, t, sr, 0.9)
        else:
            place(drums, snare, t, sr, 0.35)
        place(drums, hat, t + beat / 2, sr, 0.12)
        t += beat
        i += 1

    # A minor progression: Am F C G, one chord per bar (4 beats).
    progression = [(57, [57, 60, 64]), (53, [53, 57, 60]), (48, [48, 52, 55]), (55, [55, 59, 62])]
    bar = 4 * beat
    t, b = 0.0, 0
    while t < duration:
        root, triad = progression[b % 4]
        if t >= 0.25 * duration:
            for q in range(4):
                place(bass, tone(midi_to_hz(root - 24), beat * 0.9, sr, harmonics=4, decay=2.0), t + q * beat, sr, 0.5)
        if t < 0.75 * duration:
            place(chords, chord(triad, bar, sr, harmonics=6), t, sr, 0.35)
        t += bar
        b += 1
    # Scale all parts together so the mix peaks at -1 dBFS (no clipping once encoded).
    gain = 10 ** (-1 / 20) / max(float(np.max(np.abs(drums + bass + chords))), 1e-9)
    return {"drums": drums * gain, "bass": bass * gain, "chords": chords * gain}


def meter_band(duration: float, beats_per_bar: int, sr: int = 44100, bpm: float = 120.0, seed: int = 0,
               lead_in_beats: int = 0) -> dict[str, np.ndarray]:
    """A synthetic band in 4/4 or 3/4, to check the time signature: drums, bass and chords.

      4/4: kick on 1 and 3, snare on 2 and 4, a hi-hat on every eighth note;
      3/4: kick on 1, a lighter snare on 2 and 3 (oom-pah-pah), the same hi-hat;
      bass: the chord's root on beat 1 of every bar;
      chords: Am F C G, one per bar.
    `lead_in_beats` hi-hat-only beats come first, so the first bar does not start on the
    first sound (the meter's phase must be found, not assumed).
    """
    rng = np.random.default_rng(seed)
    n = int(round(duration * sr))
    beat = 60.0 / bpm
    drums = np.zeros(n, np.float32)
    bass = np.zeros(n, np.float32)
    chords = np.zeros(n, np.float32)
    k, snare, hat = kick(sr), noise_burst(sr, 0.18, 25, rng), noise_burst(sr, 0.05, 80, rng)
    progression = [(57, [57, 60, 64]), (53, [53, 57, 60]), (48, [48, 52, 55]), (55, [55, 59, 62])]
    t, i = 0.1, 0
    while t < duration:
        place(drums, hat, t, sr, 0.12)
        place(drums, hat, t + beat / 2, sr, 0.08)
        if i >= lead_in_beats:
            pos = (i - lead_in_beats) % beats_per_bar
            bar = (i - lead_in_beats) // beats_per_bar
            if pos == 0 or (beats_per_bar == 4 and pos == 2):
                place(drums, k, t, sr, 0.9)
            else:
                place(drums, snare, t, sr, 0.35 if beats_per_bar == 4 else 0.22)
            if pos == 0:
                root, triad = progression[bar % 4]
                place(bass, tone(midi_to_hz(root - 24), beat * 0.9, sr, harmonics=4, decay=2.0), t, sr, 0.5)
                place(chords, chord(triad, beats_per_bar * beat, sr, harmonics=6), t, sr, 0.3)
        t += beat
        i += 1
    gain = 10 ** (-1 / 20) / max(float(np.max(np.abs(drums + bass + chords))), 1e-9)
    return {"drums": drums * gain, "bass": bass * gain, "chords": chords * gain}


def _harmonic_tone(freq: float, duration: float, sr: int, harmonics: int) -> np.ndarray:
    t = np.arange(int(round(duration * sr))) / sr
    return sum(np.sin(2 * np.pi * freq * k * t) / k for k in range(1, harmonics + 1) if freq * k < sr / 2)


def dense_distorted_band(duration: float, sr: int = 44100, bpm: float = 150.0, seed: int = 0) -> dict[str, np.ndarray]:
    """A dense, distorted 'rock band' in E minor, each part mono: the kind of mix whose key
    the whole mix hides (docs/justification/engine.md, section 22).

      guitar : power chords (root, fifth, octave) chugged in eighths through a tanh distortion,
               E5 G5 D5 A5 E5 C5 D5 B5, one per bar
      bass   : the roots, in eighths
      drums  : kick and snare, and a cymbal wash ringing all through (broadband noise)
      vocals : a shouted line on the E minor scale: a distorted tone plus noise
    """
    rng = np.random.default_rng(seed)
    n = int(round(duration * sr))
    beat = 60.0 / bpm
    guitar, bass, drums, vocals = (np.zeros(n, np.float32) for _ in range(4))
    progression = [40, 43, 38, 45, 40, 36, 38, 35]
    t, i = 0.0, 0
    while t < duration:
        root = progression[i % len(progression)]
        for q in range(8):
            s = t + q * beat / 2
            sig = sum(_harmonic_tone(midi_to_hz(m), beat / 2 * 0.95, sr, 4) for m in (root + 12, root + 19, root + 24))
            env = np.exp(-np.arange(len(sig)) / sr * 2)
            place(guitar, np.tanh(6 * sig * env).astype(np.float32), s, sr, 0.4)
            place(bass, _harmonic_tone(midi_to_hz(root), beat / 2 * 0.9, sr, 3).astype(np.float32), s, sr, 0.4)
        t += 4 * beat
        i += 1
    k, snare = kick(sr), noise_burst(sr, 0.2, 15, rng)
    t, j = 0.0, 0
    while t < duration:
        place(drums, k if j % 2 == 0 else snare, t, sr, 1.0 if j % 2 == 0 else 0.8)
        t += beat
        j += 1
    drums += (1.4 * rng.standard_normal(n)).astype(np.float32)
    scale = [64, 66, 67, 69, 71, 72, 74]
    t = 0.0
    while t < duration:
        m = scale[int(rng.integers(len(scale)))]
        tt = np.arange(int(beat * sr)) / sr
        v = np.tanh(4 * sum(np.sin(2 * np.pi * midi_to_hz(m) * h * tt) / h for h in range(1, 8)))
        v = v + 0.5 * rng.standard_normal(len(tt))
        place(vocals, (0.3 * v).astype(np.float32), t, sr)
        t += beat
    return {"drums": drums, "bass": bass, "guitar": guitar, "vocals": vocals}


def to_stereo(mono: np.ndarray) -> np.ndarray:
    return np.stack([mono, mono]).astype(np.float32)
