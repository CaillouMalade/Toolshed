"""Generated songs with known notes and chords, for the tests and the accuracy evaluation of
the tab and chord pipelines. Never real songs.

Instruments are simple physical or additive models, so that the transcription and the chord
recogniser hear something closer to a band than pure sine waves:
- guitar and bass: Karplus-Strong plucked strings (a delay line with a damped average),
- pad: additive tones with six harmonics,
- drums: the crude kick, snare and hi-hat of `synth.py`; `drum_groove` has its own kit, a
  different one for every seed (tuned shells, filtered noise), with every hit known,
- voice: a vibrato tone with harmonics, singing chord tones and passing notes.

`write_run` turns the parts into a run folder like `process` writes (stems + result.json),
so the play-along commands can be run on it unchanged.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy.signal import butter, lfilter, sosfilt

from ..decode import write_wav
from ..synth import kick, midi_to_hz, noise_burst, place, tone

SR = 44100
PITCH_CLASSES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
MAJOR = (0, 2, 4, 5, 7, 9, 11)
NATURAL_MINOR = (0, 2, 3, 5, 7, 8, 10)
TRIADS = {"maj": (0, 4, 7), "min": (0, 3, 7), "7": (0, 4, 7, 10), "min7": (0, 3, 7, 10), "maj7": (0, 4, 7, 11)}
# Seventh chords count as their triad under the major/minor vocabulary (MIREX "majmin").
MAJMIN = {"maj": "maj", "min": "min", "7": "maj", "min7": "min", "maj7": "maj"}


def pluck(freq: float, duration: float, sr: int = SR, brightness: float = 0.7, decay: float = 0.996,
          rng: np.random.Generator | None = None) -> np.ndarray:
    """A plucked string (Karplus-Strong). `brightness` low-passes the noise burst (1 = raw)."""
    rng = rng or np.random.default_rng(0)
    n = int(round(duration * sr))
    # The two-point average adds half a sample of delay: N + 0.5 samples per period.
    period = max(2, int(round(sr / freq - 0.5)))
    burst = rng.uniform(-1, 1, period)
    if brightness < 1:
        burst = lfilter([1 - brightness], [1, -brightness], burst)
    x = np.zeros(n)
    x[: min(period, n)] = burst[: min(period, n)]
    a = np.zeros(period + 2)
    a[0] = 1
    a[period] = -decay / 2
    a[period + 1] = -decay / 2
    y = lfilter([1.0], a, x)
    fade = min(n // 2, int(0.01 * sr))
    if fade:
        y[-fade:] *= np.linspace(1, 0, fade)
    peak = np.max(np.abs(y)) or 1.0
    return (y / peak).astype(np.float32)


@dataclass
class Song:
    duration: float
    bpm: float
    key: tuple[str, str]  # tonic, mode
    parts: dict[str, np.ndarray] = field(default_factory=dict)
    notes: dict[str, list[tuple[float, float, int]]] = field(default_factory=dict)  # part -> (start, end, midi)
    chords: list[tuple[float, float, int, str]] = field(default_factory=list)  # start, end, root, quality
    hits: list[tuple[float, str, float]] = field(default_factory=list)  # time, drum, velocity 0..1
    # The chords as Harte labels ("C:maj7", "A:min/b3"), with every note played (rich_song).
    harte: list[tuple[float, float, str]] = field(default_factory=list)
    beats: list[float] = field(default_factory=list)
    downbeats: list[float] = field(default_factory=list)


def _empty(duration: float) -> np.ndarray:
    return np.zeros(int(round(duration * SR)), np.float32)


def _drums(duration: float, bpm: float, rng: np.random.Generator) -> np.ndarray:
    out = _empty(duration)
    k, snare, hat = kick(SR), noise_burst(SR, 0.18, 25, rng), noise_burst(SR, 0.05, 80, rng)
    beat = 60 / bpm
    t, i = 0.0, 0
    while t < duration:
        place(out, k if i % 2 == 0 else snare, t, SR, 0.9 if i % 2 == 0 else 0.4)
        place(out, hat, t + beat / 2, SR, 0.12)
        t += beat
        i += 1
    return out


def chord_song(seed: int, duration: float = 32.0, sevenths: bool = False, beats_per_chord: int = 4,
               voice: bool = True) -> Song:
    """A band playing a random diatonic progression in a random key: bass on the roots, a
    strummed guitar (random inversions), a pad, drums and (optionally) a voice."""
    rng = np.random.default_rng(seed)
    tonic = int(rng.integers(12))
    mode = "major" if rng.random() < 0.5 else "minor"
    bpm = float(rng.uniform(84, 140))
    beat = 60 / bpm
    scale = MAJOR if mode == "major" else NATURAL_MINOR
    # Diatonic triads (no diminished): degree -> quality.
    degrees = [(0, "maj"), (2, "min"), (4, "min"), (5, "maj"), (7, "maj"), (9, "min")] if mode == "major" else \
        [(0, "min"), (3, "maj"), (5, "min"), (7, "min"), (8, "maj"), (10, "maj")]
    song = Song(duration, bpm, (PITCH_CLASSES[tonic], mode))
    bass, guitar, pad, vocal = _empty(duration), _empty(duration), _empty(duration), _empty(duration)
    song.notes = {"bass": [], "guitar": []}
    chord_len = beats_per_chord * beat
    t, prev = 0.0, None
    first = True
    while t < duration - 0.5:
        if first:
            deg, q = degrees[0]
            first = False
        else:
            choices = [d for d in degrees if d != prev]
            deg, q = choices[int(rng.integers(len(choices)))]
        prev = (deg, q)
        if sevenths and rng.random() < 0.5:
            q = {"maj": "7" if deg == 7 else "maj7", "min": "min7"}[q]
        root = (tonic + deg) % 12
        end = min(t + chord_len, duration)
        song.chords.append((t, end, root, MAJMIN[q]))
        tones = TRIADS[q]
        # Bass: root on every beat (octave 1-2).
        bass_midi = 28 + (root - 4) % 12
        for b in range(beats_per_chord):
            s = t + b * beat
            if s < duration - 0.1:
                place(bass, pluck(midi_to_hz(bass_midi), beat * 0.95, brightness=0.3, decay=0.998, rng=rng), s, SR, 0.5)
                song.notes["bass"].append((round(s, 4), round(min(s + beat * 0.95, duration), 4), bass_midi))
        # Guitar: a strum on beats 1 and 3, random inversion around E3..E4.
        inversion = int(rng.integers(len(tones)))
        base = 52 + (root - 4) % 12
        voicing = sorted(base + iv + (12 if i < inversion else 0) for i, iv in enumerate(tones))
        for b in range(0, beats_per_chord, 2):
            s = t + b * beat
            if s >= duration - 0.1:
                break
            for j, m in enumerate(voicing):
                place(guitar, pluck(midi_to_hz(m), 2 * beat, brightness=0.6, rng=rng), s + 0.012 * j, SR, 0.25)
                song.notes["guitar"].append((round(s + 0.012 * j, 4), round(min(s + 2 * beat, duration), 4), m))
        # Pad: the chord held, one octave up, quiet.
        pad_tones = [60 + (root % 12) + iv for iv in tones]
        place(pad, sum(tone(midi_to_hz(m), end - t, SR, harmonics=6) for m in pad_tones) / len(pad_tones), t, SR, 0.12)
        # Voice: a chord tone on each beat, sometimes a scale step (a passing note).
        if voice:
            for b in range(beats_per_chord):
                s = t + b * beat
                if s >= duration:
                    break
                if rng.random() < 0.3:
                    pc = (tonic + scale[int(rng.integers(7))]) % 12
                else:
                    pc = (root + tones[int(rng.integers(len(tones)))]) % 12
                m = 64 + (pc - 4) % 12
                n = int(beat * 0.9 * SR)
                tt = np.arange(n) / SR
                f = midi_to_hz(m) * (1 + 0.006 * np.sin(2 * np.pi * 5.5 * tt))
                ph = 2 * np.pi * np.cumsum(f) / SR
                v = sum(np.sin(k * ph) / k for k in range(1, 5)) * np.minimum(1, tt / 0.05) * np.minimum(1, (tt[-1] - tt) / 0.05)
                place(vocal, v.astype(np.float32), s, SR, 0.18)
        t += chord_len
    song.parts = {"drums": _drums(duration, bpm, rng), "bass": bass, "guitar": guitar, "piano": pad}
    if voice:
        song.parts["vocals"] = vocal
    return song


# Chords of rich_song: Harte shorthand -> intervals above the root.
RICH = {"maj": (0, 4, 7), "min": (0, 3, 7), "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "min7": (0, 3, 7, 10),
        "sus4": (0, 5, 7), "sus2": (0, 2, 7)}
HARTE_INTERVAL = {0: "1", 2: "2", 3: "b3", 4: "3", 5: "4", 7: "5", 10: "b7", 11: "7"}


def rich_song(seed: int, duration: float = 40.0, detune_cents: float = 0.0, voice: bool = True) -> Song:
    """A band (bass, strummed guitar, electric piano, drums, a voice) playing a diatonic
    progression with what real chord sheets have and chord_song does not: sevenths, sus chords,
    slash chords (the bass on the third or the fifth), changes pushed an eighth note early, and
    1-, 2- or 4-beat chords. `detune_cents` tunes the whole band away from A440 (drums aside).
    The truth is `harte` (every note played), with `beats` and `downbeats`."""
    rng = np.random.default_rng(seed)
    ratio = 2 ** (detune_cents / 1200)

    def hz(m: float) -> float:
        return midi_to_hz(m) * ratio

    tonic = int(rng.integers(12))
    mode = "major" if rng.random() < 0.5 else "minor"
    bpm = float(rng.uniform(80, 140))
    beat = 60 / bpm
    degrees = [(0, "maj"), (2, "min"), (4, "min"), (5, "maj"), (7, "maj"), (9, "min")] if mode == "major" else         [(0, "min"), (3, "maj"), (5, "min"), (7, "min"), (7, "maj"), (8, "maj"), (10, "maj")]
    song = Song(duration, bpm, (PITCH_CLASSES[tonic], mode))
    bass, guitar, keys, vocal = _empty(duration), _empty(duration), _empty(duration), _empty(duration)
    song.notes = {"bass": [], "guitar": []}
    n_beats = int(duration / beat)
    song.beats = [round(i * beat, 4) for i in range(n_beats)]
    song.downbeats = song.beats[::4]
    b, prev = 0, None
    while b < n_beats - 1:
        length = int(rng.choice([4, 4, 4, 2, 2, 8, 1])) if b % 2 == 0 else 2 - b % 2
        length = min(length, n_beats - b)
        deg, q = degrees[0] if prev is None else [d for d in degrees if d != prev][int(rng.integers(len(degrees) - 1))]
        prev = (deg, q)
        root = (tonic + deg) % 12
        r = rng.random()
        if q == "maj" and r < 0.25:
            q = "7" if deg == 7 else "maj7"
        elif q == "min" and r < 0.25:
            q = "min7"
        elif q == "maj" and r < 0.40:
            q = "sus4" if rng.random() < 0.6 else "sus2"
        tones = RICH[q]
        bass_iv = 0
        if q in ("maj", "min") and rng.random() < 0.2:
            bass_iv = int(rng.choice([tones[1], 7]))  # first or second inversion
        start = b * beat
        # A change pushed an eighth note early (not the first chord, not 1-beat chords).
        if b > 0 and length >= 2 and rng.random() < 0.25:
            start -= beat / 2
            if song.harte:
                s0, _, lab0 = song.harte[-1]
                song.harte[-1] = (s0, round(start, 4), lab0)
        end = min((b + length) * beat, duration)
        label = f"{PITCH_CLASSES[root]}:{q}" + (f"/{HARTE_INTERVAL[bass_iv]}" if bass_iv else "")
        song.harte.append((round(start, 4), round(end, 4), label))
        song.chords.append((round(start, 4), round(end, 4), root, MAJMIN.get(q, q)))
        bass_midi = 28 + (root + bass_iv - 4) % 12
        for k in range(length):
            s = start + k * beat if k else start
            if s < duration - 0.1:
                place(bass, pluck(hz(bass_midi), beat * 0.9, brightness=0.3, decay=0.998, rng=rng), s, SR, 0.5)
        inversion = int(rng.integers(len(tones)))
        base = 52 + (root - 4) % 12
        voicing = sorted(base + iv + (12 if i < inversion else 0) for i, iv in enumerate(tones))
        for k in range(0, length, 2):
            s = start + k * beat
            if s >= duration - 0.1:
                break
            for j, m in enumerate(voicing):
                place(guitar, pluck(hz(m), 2 * beat, brightness=0.6, rng=rng), s + 0.012 * j, SR, 0.25)
        key_tones = [60 + root + iv for iv in tones]
        place(keys, sum(tone(hz(m), end - start, SR, harmonics=5, decay=1.5) for m in key_tones) / len(key_tones),
              start, SR, 0.15)
        if voice:
            for k in range(length):
                s = start + k * beat
                if s >= duration - 0.2:
                    break
                pc = (root + tones[int(rng.integers(len(tones)))]) % 12 if rng.random() < 0.7 else                     (tonic + (MAJOR if mode == "major" else NATURAL_MINOR)[int(rng.integers(7))]) % 12
                m = 64 + (pc - 4) % 12
                n = int(beat * 0.9 * SR)
                tt = np.arange(n) / SR
                f = hz(m) * (1 + 0.006 * np.sin(2 * np.pi * 5.5 * tt))
                ph = 2 * np.pi * np.cumsum(f) / SR
                v = sum(np.sin(h * ph) / h for h in range(1, 5)) * np.minimum(1, tt / 0.05) * np.minimum(1, (tt[-1] - tt) / 0.05)
                place(vocal, v.astype(np.float32), s, SR, 0.18)
        b += length
    song.parts = {"drums": _drums(duration, bpm, rng), "bass": bass, "guitar": guitar, "piano": keys}
    if voice:
        song.parts["vocals"] = vocal
    return song


def power_song(seed: int, duration: float = 32.0, beats_per_chord: int = 4) -> Song:
    """A distorted rock band: power chords (root, fifth, octave) chugged in eighths through a
    tanh distortion on the diatonic roots of a random key, the bass on the roots, drums with
    a cymbal wash. The truth is the root with the quality "5" (no third is played)."""
    rng = np.random.default_rng(seed)
    tonic = int(rng.integers(12))
    mode = "major" if rng.random() < 0.5 else "minor"
    bpm = float(rng.uniform(100, 170))
    beat = 60 / bpm
    degrees = [0, 2, 4, 5, 7, 9] if mode == "major" else [0, 3, 5, 7, 8, 10]
    song = Song(duration, bpm, (PITCH_CLASSES[tonic], mode))
    guitar, bass = _empty(duration), _empty(duration)
    song.notes = {"bass": [], "guitar": []}
    chord_len = beats_per_chord * beat
    t, prev, first = 0.0, None, True
    while t < duration - 0.5:
        deg = degrees[0] if first else [d for d in degrees if d != prev][int(rng.integers(len(degrees) - 1))]
        first, prev = False, deg
        root = (tonic + deg) % 12
        end = min(t + chord_len, duration)
        song.chords.append((t, end, root, "5"))
        low = 40 + (root - 4) % 12  # E2..D#3
        for q in range(2 * beats_per_chord):
            s = t + q * beat / 2
            if s >= duration - 0.05:
                break
            n = int(beat / 2 * 0.95 * SR)
            tt = np.arange(n) / SR
            sig = sum(np.sin(2 * np.pi * midi_to_hz(m) * h * tt) / h for m in (low, low + 7, low + 12) for h in range(1, 5))
            place(guitar, (np.tanh(5 * sig * np.exp(-tt * 2)) * 0.3).astype(np.float32), s, SR)
            place(bass, pluck(midi_to_hz(low - 12), beat / 2 * 0.9, brightness=0.3, decay=0.998, rng=rng), s, SR, 0.5)
        t += chord_len
    drums = _drums(duration, bpm, rng)
    drums += (0.08 * rng.standard_normal(len(drums))).astype(np.float32)
    song.parts = {"drums": drums, "bass": bass, "guitar": guitar}
    return song


# --- a bass that moves ------------------------------------------------------------------------

BASS_STYLES = ("walk", "runs", "arp", "fifths", "pedal")
BASS_LOW, BASS_HIGH = 28, 52  # E1 to E3


def _near(pc: int, around: float) -> int:
    """The MIDI note of pitch class `pc` nearest to `around`, inside the bass range."""
    m = int(round((around - pc) / 12)) * 12 + pc
    while m < BASS_LOW:
        m += 12
    while m > BASS_HIGH:
        m -= 12
    return m


def moving_bass(chords: list[tuple[int, tuple[int, ...]] | None], style: str, rng: np.random.Generator,
                positions: list[int] | None = None, tonic: int | None = None) -> list[tuple[float, float, int]]:
    """A bass line that does what real bass players do and `chord_song` does not: it leaves the
    root. `chords` is the chord of every beat, (root, intervals) or None; `positions` the beat's
    place in its bar (1 = downbeat). Returns notes as (beat, length in beats, midi).

    - `walk`: quarter notes; the root when a chord starts, then chord tones and steps, and an
      approach note a semitone or a tone from the next root on the last beat before a change.
    - `runs`: eighth notes on the root, with a stepwise run into the next chord.
    - `arp`: the chord spelled out, root third fifth third.
    - `fifths`: root and fifth alternating.
    - `pedal`: one note (the key's tonic or fifth) held under the changing chords for 8 or 16
      beats, then the roots for as long.
    """
    n = len(chords)
    positions = positions or [i % 4 + 1 for i in range(n)]
    notes: list[tuple[float, float, int]] = []
    cur = 36.0 + float(rng.integers(-4, 5))
    since = 0  # beats since the chord started
    pedal_left, pedal_pc, roots_left = 0, None, 0
    arp_base, arp_pattern = 36, (0, 4, 7, 4)
    for i, ch in enumerate(chords):
        if ch is None:
            since = 0
            continue
        root, ivs = ch
        since = since + 1 if i and chords[i - 1] == ch else 0
        nxt = next((c for c in chords[i + 1:i + 2] if c is not None), None)
        last = nxt is not None and nxt != ch  # the last beat before a change
        third = ivs[1] if len(ivs) > 1 else 7
        tones = [iv for iv in ivs if iv]
        if style == "walk":
            if since == 0 or (positions[i] == 1 and rng.random() < 0.7):
                m = _near(root, cur)
            elif last:
                step = int(rng.choice([-1, 1, -2, 2, 7], p=[0.35, 0.25, 0.15, 0.1, 0.15]))
                m = _near((nxt[0] + step) % 12, cur)
            elif rng.random() < 0.7:
                m = _near((root + int(rng.choice(tones))) % 12, cur)
            else:
                m = _near(int(cur + rng.choice([-2, 2])) % 12, cur)
            if notes and m == notes[-1][2] and since:
                m = _near((root + int(rng.choice(tones))) % 12, cur + rng.choice([-5, 5]))
            notes.append((float(i), 0.92, m))
        elif style == "runs":
            if last and since >= 1:
                target = _near(nxt[0], cur)
                side = int(rng.choice([-1, 1]))
                first, second = (target + 3 * side, target + side) if rng.random() < 0.5 else (target + 4 * side, target + 2 * side)
                notes += [(float(i), 0.46, first), (i + 0.5, 0.46, second)]
                m = second
            else:
                m = _near(root, cur)
                up = m + 12 if m + 12 <= BASS_HIGH + 5 and rng.random() < 0.2 else m
                notes += [(float(i), 0.46, m), (i + 0.5, 0.46, up)]
        elif style == "arp":
            if since == 0:
                arp_base = min(_near(root, cur), BASS_HIGH - 12)
                arp_pattern = (0, third, 7, third) if rng.random() < 0.8 else (0, 7, 12, 7)
            notes.append((float(i), 0.92, arp_base + arp_pattern[since % 4]))
            cur = float(arp_base)
            continue
        elif style == "fifths":
            if last and since >= 1 and rng.random() < 0.3:
                m = _near((nxt[0] + int(rng.choice([-1, -2, 2]))) % 12, cur)
            elif since % 2 == 0:
                m = _near(root, cur)
            else:
                m = _near((root + 7) % 12, cur - 3)
            notes.append((float(i), 0.92, m))
        elif style == "pedal":
            if pedal_left == 0 and roots_left == 0 and positions[i] == 1:
                if rng.random() < 0.6:
                    pedal_left = int(rng.choice([8, 16]))
                    pedal_pc = ((tonic if tonic is not None else root) + int(rng.choice([0, 7]))) % 12
                else:
                    roots_left = 8
            if pedal_left:
                m, pedal_left = _near(pedal_pc, 36), pedal_left - 1
            else:
                m, roots_left = _near(root, cur), max(roots_left - 1, 0)
            notes.append((float(i), 0.92, m))
        else:
            raise ValueError(f"unknown bass style {style!r}")
        cur = float(np.clip(m, BASS_LOW + 3, BASS_HIGH - 3))
    return notes


def bass_note(midi: int, seconds: float, kind: str, rng: np.random.Generator, ratio: float = 1.0) -> np.ndarray:
    """One bass note: `pluck` (an electric bass, Karplus-Strong) or `upright` (a few partials
    dying away fast, with a thump)."""
    f = midi_to_hz(midi) * ratio
    if kind == "pluck":
        return pluck(f, seconds, brightness=0.3, decay=0.998, rng=rng)
    y = tone(f, seconds, SR, harmonics=5, decay=3.5)
    n = min(len(y), int(0.03 * SR))
    y[:n] += 0.4 * rng.standard_normal(n).astype(np.float32) * np.exp(-np.arange(n) / (0.006 * SR))
    return (y / (np.max(np.abs(y)) or 1.0)).astype(np.float32)


JAZZ_MAJOR = [(0, "maj7"), (2, "min7"), (4, "min7"), (5, "maj7"), (7, "7"), (9, "min7")]
JAZZ_MINOR = [(0, "min7"), (3, "maj7"), (5, "min7"), (7, "7"), (8, "maj7"), (10, "7")]


def walking_song(seed: int, duration: float = 40.0, style: str | None = None, voice: bool = True) -> Song:
    """A band whose bass moves (`moving_bass`, style picked from the seed when not given) under
    chords that last two, four or eight beats. With `walk` the band plays jazz: seventh chords,
    secondary dominants, and a guitar that often leaves the root to the bass (a rootless
    voicing, so D minor 7 over a D in the bass is F A C on the guitar). The truth is `harte`,
    with `beats`, `downbeats` and the bass notes in `notes["bass"]`."""
    rng = np.random.default_rng(seed)
    style = style or BASS_STYLES[seed % len(BASS_STYLES)]
    jazz = style == "walk"
    tonic = int(rng.integers(12))
    mode = "major" if rng.random() < 0.5 else "minor"
    bpm = float(rng.uniform(110, 180) if jazz else rng.uniform(84, 140))
    beat = 60 / bpm
    if jazz:
        degrees = JAZZ_MAJOR if mode == "major" else JAZZ_MINOR
    else:
        degrees = [(0, "maj"), (2, "min"), (4, "min"), (5, "maj"), (7, "maj"), (9, "min")] if mode == "major" else \
            [(0, "min"), (3, "maj"), (5, "min"), (7, "min"), (7, "maj"), (8, "maj"), (10, "maj")]
    song = Song(duration, bpm, (PITCH_CLASSES[tonic], mode))
    n_beats = int(duration / beat)
    song.beats = [round(i * beat, 4) for i in range(n_beats)]
    song.downbeats = song.beats[::4]
    # The chord of every beat, bar by bar.
    per_beat: list[tuple[int, str]] = []
    prev = None
    while len(per_beat) < n_beats:
        lengths = [(4,), (4,), (4,), (2, 2), (2, 2), (8,)][int(rng.integers(6))]
        for length in lengths:
            choices = [d for d in degrees if d[0] != prev]
            deg, q = degrees[0] if prev is None else choices[int(rng.integers(len(choices)))]
            if not jazz and rng.random() < 0.25:
                q = {"maj": "7" if deg == 7 else "maj7", "min": "min7"}[q]
            root = (tonic + deg) % 12
            if prev is not None and length >= 4 and rng.random() < (0.3 if jazz else 0.1):
                # A secondary dominant first: the seventh chord a fifth above, for half the time.
                per_beat += [((root + 7) % 12, "7")] * (length // 2)
                length -= length // 2
            per_beat += [(root, q)] * length
            prev = deg
    per_beat = per_beat[:n_beats]
    bass, guitar, keys, vocal = _empty(duration), _empty(duration), _empty(duration), _empty(duration)
    kind = "upright" if (jazz and rng.random() < 0.7) or rng.random() < 0.3 else "pluck"
    line = moving_bass([(r, RICH[q]) for r, q in per_beat], style, rng, tonic=tonic)
    song.notes = {"bass": [], "guitar": []}
    for at, length, m in line:
        s = at * beat
        if s < duration - 0.1:
            place(bass, bass_note(m, length * beat, kind, rng), s, SR, 0.5)
            song.notes["bass"].append((round(s, 4), round(min(s + length * beat, duration), 4), m))
    keys_full = rng.random() < 0.5  # the keys play the whole chord, root included
    b = 0
    while b < n_beats:
        root, q = per_beat[b]
        length = 1
        while b + length < n_beats and per_beat[b + length] == (root, q):
            length += 1
        start, end = b * beat, min((b + length) * beat, duration)
        song.harte.append((round(start, 4), round(end, 4), f"{PITCH_CLASSES[root]}:{q}"))
        song.chords.append((round(start, 4), round(end, 4), root, MAJMIN.get(q, q)))
        tones = RICH[q]
        rootless = jazz and len(tones) == 4 and rng.random() < 0.4
        played = tones[1:] + ((14,) if rng.random() < 0.3 else ()) if rootless else tones
        inversion = int(rng.integers(len(played)))
        base = 52 + (root - 4) % 12
        voicing = sorted(base + iv % 12 + (12 if i < inversion else 0) for i, iv in enumerate(played))
        for k in range(length):
            s = start + k * beat
            if s >= duration - 0.1:
                break
            if jazz:  # short chords on most beats
                if rng.random() < 0.75:
                    for j, m in enumerate(voicing):
                        place(guitar, pluck(midi_to_hz(m), 0.6 * beat, brightness=0.6, rng=rng), s + 0.008 * j, SR, 0.22)
            elif k % 2 == 0:  # a strum every two beats, and sometimes the off-beat after it
                for j, m in enumerate(voicing):
                    place(guitar, pluck(midi_to_hz(m), 2 * beat, brightness=0.6, rng=rng), s + 0.012 * j, SR, 0.25)
                if rng.random() < 0.4 and s + 1.5 * beat < duration - 0.1:
                    for j, m in enumerate(reversed(voicing)):
                        place(guitar, pluck(midi_to_hz(m), 0.5 * beat, brightness=0.7, rng=rng), s + 1.5 * beat + 0.008 * j, SR, 0.15)
        key_tones = [60 + root + iv for iv in (tones if keys_full or not rootless else played)]
        place(keys, sum(tone(midi_to_hz(m), end - start, SR, harmonics=5, decay=1.5) for m in key_tones) / len(key_tones),
              start, SR, 0.15)
        if voice:
            scale = MAJOR if mode == "major" else NATURAL_MINOR
            for k in range(length):
                s = start + k * beat
                if s >= duration - 0.2:
                    break
                pc = (root + tones[int(rng.integers(len(tones)))]) % 12 if rng.random() < 0.7 else \
                    (tonic + scale[int(rng.integers(7))]) % 12
                m = 64 + (pc - 4) % 12
                n = int(beat * 0.9 * SR)
                tt = np.arange(n) / SR
                f = midi_to_hz(m) * (1 + 0.006 * np.sin(2 * np.pi * 5.5 * tt))
                ph = 2 * np.pi * np.cumsum(f) / SR
                v = sum(np.sin(h * ph) / h for h in range(1, 5)) * np.minimum(1, tt / 0.05) * np.minimum(1, (tt[-1] - tt) / 0.05)
                place(vocal, v.astype(np.float32), s, SR, 0.18)
        b += length
    song.parts = {"drums": _drums(duration, bpm, rng), "bass": bass, "guitar": guitar, "piano": keys}
    if voice:
        song.parts["vocals"] = vocal
    return song


def riff_song(seed: int, duration: float = 24.0, part: str = "guitar", polyphonic: bool = False) -> Song:
    """A monophonic riff (or, with `polyphonic`, two- and three-note chords) on a plucked
    guitar or bass, with known notes. The other parts are left out: this measures the
    transcription and the fretting, not the separation."""
    rng = np.random.default_rng(seed)
    tonic = int(rng.integers(12))
    mode = "major" if rng.random() < 0.5 else "minor"
    scale = MAJOR if mode == "major" else NATURAL_MINOR
    bpm = float(rng.uniform(80, 130))
    step = 60 / bpm / 2  # eighth notes
    lo, hi = (40, 76) if part == "guitar" else (28, 55)
    pool = [m for m in range(lo, hi + 1) if (m - tonic) % 12 in scale]
    song = Song(duration, bpm, (PITCH_CLASSES[tonic], mode))
    out = _empty(duration)
    notes = []
    idx = int(rng.integers(len(pool) // 3, 2 * len(pool) // 3))
    t = 0.25
    while t < duration - 1.0:
        length = step * (1 if rng.random() < 0.6 else 2)
        if rng.random() < 0.12:  # a rest
            t += length
            continue
        idx = int(np.clip(idx + rng.integers(-3, 4), 0, len(pool) - 1))
        chord = [pool[idx]]
        if polyphonic and rng.random() < 0.5:
            for extra in (2, 4)[: int(rng.integers(1, 3))]:
                if idx + extra < len(pool):
                    chord.append(pool[idx + extra])
        for m in chord:
            bright, dec = (0.6, 0.996) if part == "guitar" else (0.3, 0.998)
            place(out, pluck(midi_to_hz(m), length * 0.95, brightness=bright, decay=dec, rng=rng), t, SR, 0.4)
            notes.append((round(t, 4), round(t + length * 0.95, 4), m))
        t += length
    song.parts = {part: out}
    song.notes = {part: notes}
    return song


_WORDS = ("love", "the", "river", "running", "home", "tonight", "and", "I", "remember", "every",
          "open", "window", "a", "summer", "evening", "we", "were", "dancing", "under", "lights")


def timed_lyrics(run_dir: Path, audio: np.ndarray, synced: str) -> dict:
    """Exercise the desktop lyrics command on a generated stem, with a local LRC response."""
    import io

    from .. import storage
    from . import checks, common, lyrics

    duration = len(audio) / SR
    part = run_dir / "test.flac"
    gain = 0.625  # read back a scaled part, as in a desktop run with peaks above full scale
    clipped = storage.write_part(part, np.stack([audio, audio]), SR, storage.FLAC, gain)
    assert not clipped
    result = {"schema_version": 1, "audio": {"duration_s": duration}, "separator": {"stem_gain": gain, "format": "flac"},
              "stems": [{"name": "vocals", "path": part.name, "present": True}]}
    (run_dir / "result.json").write_text(json.dumps(result), encoding="utf-8")
    entry = {"artistName": "Test", "trackName": "Pulses", "duration": duration, "syncedLyrics": synced}
    path = lyrics.run_lyrics(run_dir, common.make_reporter(io.StringIO(), True), "Test", "Pulses",
                             source="lrclib", get=lambda _: entry)
    doc = json.loads(path.read_text(encoding="utf-8"))
    assert checks.check_lyrics(doc) == []
    return doc


SINGING = ("plain", "held", "melisma", "legato", "breaths")


def sung_lines(seed: int, n_lines: int = 8, sr: int = SR, style: str = "plain") -> tuple[np.ndarray, list[dict]]:
    """A voice singing lines of words, each syllable a vowel-like tone (a pitch with harmonics
    and a soft attack), short breaths between words, and 1.5 to 4 s of silence (the band's
    turn) between lines. Returns (audio, the true lines [{start, end, text, words}]); the LRC a
    site publishes would carry each line's start only.

    `style` makes the words harder to place: `held` holds one word of each line and its last for
    0.6 to 2 s more, `melisma` sings 2 to 4 more notes on its last vowel, `legato` runs the words together (soft attacks, no breath), `breaths` stops
    for 0.4 to 1.1 s in the middle of a line."""
    from .wordtimes import syllables

    rng = np.random.default_rng(seed)
    lines: list[dict] = []
    t = 1.0
    chunks: list[tuple[float, np.ndarray]] = []
    for _ in range(n_lines):
        words = [str(w) for w in rng.choice(_WORDS, size=int(rng.integers(4, 9)))]
        line_words = []
        line_start = t
        special = int(rng.integers(1, len(words) - 1)) if style != "plain" else -1
        for wi, w in enumerate(words):
            w_start = t
            n_syl = syllables(w)
            notes = n_syl + (int(rng.integers(2, 5)) if style == "melisma" and wi == special else 0)
            for syl in range(notes):
                dur = float(rng.uniform(0.18, 0.4))
                if style == "held" and syl == n_syl - 1 and wi in (special, len(words) - 1):
                    dur += float(rng.uniform(0.6, 2.0))
                n = int(dur * sr)
                tt = np.arange(n) / sr
                f0 = midi_to_hz(int(rng.integers(57, 69)))
                attack, release = (0.05, 0.05) if style == "legato" else (0.02, 0.04)
                env = np.minimum(1, tt / attack) * np.minimum(1, (dur - tt) / release)
                sig = sum(np.sin(2 * np.pi * f0 * h * tt) / h for h in range(1, 6)) * env * 0.25
                chunks.append((t, sig.astype(np.float32)))
                # Legato: each vowel starts while the last one fades.
                t += dur + (float(rng.uniform(0.01, 0.05)) if style != "legato" else -0.03)
            line_words.append({"start": round(w_start, 3), "end": round(t, 3), "text": w})
            if style != "legato":
                t += float(rng.uniform(0.03, 0.15))
            if style == "breaths" and wi == special:
                t += float(rng.uniform(0.4, 1.1))
        lines.append({"start": round(line_start, 3), "end": round(t, 3), "text": " ".join(words), "words": line_words})
        t += float(rng.uniform(1.5, 4.0))
    audio = np.zeros(int((t + 1) * sr), dtype=np.float32)
    for start, sig in chunks:
        place(audio, sig, start, sr)
    audio += (0.002 * rng.standard_normal(len(audio))).astype(np.float32)
    return audio, lines


STRUCTURES = (
    ("Intro", "Verse", "Chorus", "Verse", "Chorus", "Bridge", "Chorus", "Outro"),
    ("Intro", "Verse", "Verse", "Chorus", "Verse", "Chorus", "Instrumental", "Chorus", "Outro"),
    ("Verse", "Chorus", "Verse", "Chorus", "Chorus", "Outro"),
)
SECTION_BARS = {"Intro": 4, "Verse": 8, "Chorus": 8, "Bridge": 8, "Instrumental": 8, "Outro": 4}
SUNG = ("Verse", "Chorus", "Bridge")


def structured_song(seed: int, voice: bool = True, same_chords: bool = False) -> tuple[Song, list[tuple[float, float, str]], list[dict]]:
    """A song with a known structure (one of STRUCTURES): each kind of section on its own 4-chord
    progression (or, `same_chords`, all on the verse's), the chorus louder (full drums, the
    guitar strumming every beat, the pad), the verse quieter, an instrumental with a lead
    guitar. The voice sings a line every 2 bars, the chorus the same 4 lines each time, every
    verse and the bridge lines of their own. Returns (song, true sections [(start, end, label)],
    the sung lines [{start, end, text}] as synced lyrics would time them)."""
    rng = np.random.default_rng(seed)
    structure = STRUCTURES[seed % len(STRUCTURES)]
    tonic = int(rng.integers(12))
    bpm = float(rng.uniform(90, 130))
    beat = 60 / bpm
    bar = 4 * beat
    degrees = [(0, "maj"), (2, "min"), (4, "min"), (5, "maj"), (7, "maj"), (9, "min")]

    def progression() -> list[tuple[int, str]]:
        idx = rng.permutation(len(degrees))[:4]
        return [degrees[i] for i in idx]

    progs = {"Verse": progression(), "Chorus": progression(), "Bridge": progression(), "Instrumental": progression()}
    progs["Intro"] = progs["Outro"] = progs["Verse"]
    if same_chords:
        progs = {k: progs["Verse"] for k in progs}
    words = list(_WORDS)

    def line() -> str:
        return " ".join(str(w) for w in rng.choice(words, size=int(rng.integers(4, 7))))

    chorus_lines = [line() for _ in range(4)]
    duration = sum(SECTION_BARS[k] for k in structure) * bar + 1.0
    song = Song(duration, bpm, (PITCH_CLASSES[tonic], "major"))
    parts = {k: _empty(duration) for k in ("drums", "bass", "guitar", "piano")}
    if voice:
        parts["vocals"] = _empty(duration)
    k_, sn, hat = kick(SR), noise_burst(SR, 0.18, 25, rng), noise_burst(SR, 0.05, 80, rng)
    sections: list[tuple[float, float, str]] = []
    lines: list[dict] = []
    t = 0.0
    for kind in structure:
        n_bars = SECTION_BARS[kind]
        start = t
        loud = kind in ("Chorus", "Instrumental")
        sung_lines_here = chorus_lines if kind == "Chorus" else [line() for _ in range(n_bars // 2)]
        for b in range(n_bars):
            deg, q = progs[kind][b % 4]
            root = (tonic + deg) % 12
            tones = TRIADS[q]
            bt = t + b * bar
            song.chords.append((bt, bt + bar, root, q))
            for i in range(4):
                s = bt + i * beat
                place(parts["drums"], k_ if i % 2 == 0 else sn, s, SR, (0.9 if i % 2 == 0 else 0.5) * (1.0 if loud else 0.45))
                if loud:
                    place(parts["drums"], hat, s + beat / 2, SR, 0.15)
                place(parts["bass"], pluck(midi_to_hz(28 + (root - 4) % 12), beat * 0.9, brightness=0.3, decay=0.998, rng=rng), s, SR,
                      0.55 if loud else 0.3)
                if loud or i % 2 == 0:
                    for j, iv in enumerate(tones):
                        m = 52 + (root - 4) % 12 + iv
                        place(parts["guitar"], pluck(midi_to_hz(m), 2 * beat, brightness=0.6, rng=rng), s + 0.012 * j, SR,
                              0.28 if loud else 0.16)
            if loud:
                pad = sum(tone(midi_to_hz(60 + root + iv), bar, SR, harmonics=6) for iv in tones) / 3
                place(parts["piano"], pad, bt, SR, 0.14)
            if kind == "Instrumental":
                for i in range(8):
                    m = 64 + (root + tones[int(rng.integers(3))]) % 12 + 12
                    place(parts["guitar"], pluck(midi_to_hz(m), beat / 2, brightness=0.9, rng=rng), bt + i * beat / 2, SR, 0.3)
        if voice and kind in SUNG:
            for li, text in enumerate(sung_lines_here):
                ls = t + li * 2 * bar + 0.05
                at = ls
                for w in text.split():
                    if at - ls > 6.5 * beat:  # a line fits its 2 bars, with a breath after
                        break
                    for _syl in range(max(1, len(re.findall(r"[aeiouy]+", w)))):
                        dur = beat * float(rng.uniform(0.6, 0.9))
                        n = int(dur * SR)
                        tt = np.arange(n) / SR
                        f0 = midi_to_hz(60 + (tonic + MAJOR[int(rng.integers(7))]) % 12)
                        env = np.minimum(1, tt / 0.02) * np.minimum(1, (dur - tt) / 0.04)
                        sig = sum(np.sin(2 * np.pi * f0 * h * tt) / h for h in range(1, 6)) * env * 0.3
                        place(parts["vocals"], sig.astype(np.float32), at, SR)
                        at += beat
                lines.append({"start": round(ls, 3), "end": round(at, 3), "text": text})
        t += n_bars * bar
        sections.append((round(start, 3), round(t, 3), kind))
    song.parts = parts
    return song, sections, lines


def write_run(song: Song, run_dir: Path, bleed: float = 0.0, seed: int = 0, known_key: bool = True) -> Path:
    """Write the song's parts as stems of a run folder, with a result.json like `process`
    writes (the fields the play-along commands read). `bleed` adds that fraction of the
    other parts (and a little noise) into each stem, to imitate an imperfect separation.
    `known_key=False` writes no key, as a run whose key was not found."""
    run_dir = Path(run_dir)
    (run_dir / "stems").mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)
    names = list(song.parts)
    n = max(len(p) for p in song.parts.values())
    full = {k: np.pad(v, (0, n - len(v))) for k, v in song.parts.items()}
    mix = sum(full.values())
    peak = float(np.max(np.abs(mix))) or 1.0
    gain = 0.9 / peak
    stems = []
    for name in names:
        x = full[name]
        if bleed:
            x = x + bleed * (mix - x) + 0.002 * rng.standard_normal(n).astype(np.float32)
        x = (x * gain).astype(np.float32)
        write_wav(run_dir / "stems" / f"{name}.wav", np.stack([x, x]), SR)
        stems.append({"name": name, "path": f"stems/{name}.wav", "present": bool(np.any(np.abs(x) > 1e-4)),
                      "energy_share": 0.0, "rms_dbfs": -20.0, "active_seconds": song.duration,
                      "active_ranges": [[0.0, song.duration]]})
    tonic, mode = song.key
    result = {
        "schema_version": 1,
        "engine": {"name": "music-encoder-engine", "version": "test"},
        "input": {"path": "generated"},
        "audio": {"sample_rate": SR, "channels": 2, "sample_format": "float32", "duration_s": n / SR,
                  "num_samples": n},
        "separator": {"name": "generated", "device": "cpu", "sources": names},
        "stems": stems,
        "description": {"duration_s": n / SR, "sample_rate": SR, "tempo_bpm": round(song.bpm, 1),
                        "beat_count": 0, "key": {"tonic": tonic, "mode": mode, "label": f"{tonic} {mode}",
                                                 "correlation": 0.9, "confidence": 0.1, "runner_up": None}
                        if known_key else None,
                        "key_source": "pitched_parts" if known_key else None},
    }
    (run_dir / "result.json").write_text(json.dumps(result), encoding="utf-8")
    return run_dir


# --- drums with known hits ------------------------------------------------------------------

DRUM_STYLES = ("rock", "sixteenths", "four", "halftime", "ghost", "fill", "waltz")
# Sixteenth steps of one bar, per style: (kick, snare, hi-hat). "waltz" has 12 steps (3/4).
_GROOVES = {
    "rock": ((0, 8), (4, 12), tuple(range(0, 16, 2))),
    "sixteenths": ((0, 7, 8, 10), (4, 12), tuple(range(16))),
    "four": ((0, 4, 8, 12), (4, 12), (2, 6, 10, 14)),
    "halftime": ((0, 3, 10), (8,), tuple(range(0, 16, 2))),
    "ghost": ((0, 8), (4, 12), tuple(range(0, 16, 2))),
    "fill": ((0, 8), (4, 12), tuple(range(0, 16, 2))),
    "waltz": ((0,), (4, 8), tuple(range(0, 12, 2))),
}


def _band_noise(n: int, sr: int, lo: float | None, hi: float | None, rng: np.random.Generator) -> np.ndarray:
    x = rng.standard_normal(n)
    if lo and hi:
        sos = butter(4, [lo, hi], btype="bandpass", fs=sr, output="sos")
    elif lo:
        sos = butter(4, lo, btype="highpass", fs=sr, output="sos")
    else:
        return x
    return sosfilt(sos, x)


def drum_kit(rng: np.random.Generator, sr: int = SR) -> dict[str, np.ndarray]:
    """A kick, a snare, a closed and an open hi-hat, each drawn at random: the shells' pitch
    and decay, the snare wires' band, the hi-hat's brightness. Peak 1 each."""
    def env(n, decay):
        return np.exp(-np.arange(n) / sr * decay)

    n = int(0.4 * sr)
    t = np.arange(n) / sr
    f0, f1, sweep = rng.uniform(42, 60), rng.uniform(100, 160), rng.uniform(25, 40)
    freq = f0 + (f1 - f0) * np.exp(-t * sweep)
    kick_ = np.sin(2 * np.pi * np.cumsum(freq) / sr) * env(n, rng.uniform(8, 14))
    click = _band_noise(n, sr, 2000, None, rng) * env(n, 400) * rng.uniform(0.1, 0.3)
    n_s = int(0.3 * sr)
    body = np.sin(2 * np.pi * rng.uniform(170, 240) * np.arange(n_s) / sr) * env(n_s, rng.uniform(20, 35))
    wires = _band_noise(n_s, sr, rng.uniform(800, 2000), rng.uniform(6000, 10000), rng) * env(n_s, rng.uniform(15, 30))
    mix = rng.uniform(0.3, 0.6)
    snare_ = mix * body / np.max(np.abs(body)) + (1 - mix) * wires / np.max(np.abs(wires))
    cut = rng.uniform(6000, 9000)
    n_h = int(0.1 * sr)
    closed = _band_noise(n_h, sr, cut, None, rng) * env(n_h, rng.uniform(50, 90))
    n_o = int(0.4 * sr)
    opened = _band_noise(n_o, sr, cut, None, rng) * env(n_o, rng.uniform(8, 14))
    kit = {"kick": kick_ + click, "snare": snare_, "hihat": closed, "open_hihat": opened}
    return {k: (v / (np.max(np.abs(v)) or 1)).astype(np.float32) for k, v in kit.items()}


def drum_groove(seed: int, duration: float = 20.0, style: str | None = None, bleed: float = 0.0) -> Song:
    """A drummer playing one of DRUM_STYLES on a random kit at a random tempo, slightly off the
    grid (a few ms), with velocities, every hit known (`Song.hits`). The "ghost" groove adds
    quiet snare notes, "fill" a sixteenth-note snare fill every fourth bar, "four" plays its
    hi-hat open. `bleed` adds a bass line at that level, as a separated drum stem keeps some."""
    rng = np.random.default_rng(seed)
    style = style or DRUM_STYLES[seed % len(DRUM_STYLES)]
    kick_s, snare_s, hat_s = _GROOVES[style]
    steps = 12 if style == "waltz" else 16
    bpm = float(rng.uniform(80, 150))
    step = 60 / bpm / 4
    kit = drum_kit(rng)
    song = Song(duration, bpm, ("A", "minor"))
    out = _empty(duration)
    hits: list[tuple[float, str, float]] = []
    gains = {"kick": 0.9, "snare": 0.7, "hihat": 0.25}

    def hit(t: float, drum: str, vel: float, sound: str | None = None) -> None:
        t = max(0.0, t + float(rng.normal(0, 0.003)))
        if t >= duration - 0.3:
            return
        place(out, kit[sound or drum], t, SR, gains[drum] * vel)
        hits.append((round(t, 4), drum, round(vel, 3)))

    start = 0.5
    bar = 0
    while start + steps * step < duration:
        fill = style == "fill" and bar % 4 == 3
        for s in range(steps):
            t = start + s * step
            if s in kick_s and not (fill and s >= 8):
                hit(t, "kick", float(rng.uniform(0.8, 1.0)))
            if fill and s >= 8:
                hit(t, "snare", float(rng.uniform(0.6, 1.0)))
            elif s in snare_s:
                hit(t, "snare", float(rng.uniform(0.8, 1.0)))
            elif style == "ghost" and s % 2 == 1 and rng.random() < 0.3:
                hit(t, "snare", float(rng.uniform(0.25, 0.35)))
            if s in hat_s and not (fill and s >= 8):
                accent = 1.0 if s % 4 == 0 else 0.7
                hit(t, "hihat", accent * float(rng.uniform(0.85, 1.0)), "open_hihat" if style == "four" else None)
        start += steps * step
        bar += 1
    parts = {"drums": out}
    if bleed:
        bass = _empty(duration)
        for i, t in enumerate(np.arange(0.5, duration - 1, 2 * 60 / bpm)):
            m = 33 + (0, 5, 7, 3)[i % 4]
            place(bass, pluck(midi_to_hz(m), 2 * 60 / bpm * 0.9, brightness=0.3, decay=0.998, rng=rng), float(t), SR, bleed)
        parts["drums"] = out + bass + 0.002 * rng.standard_normal(len(out)).astype(np.float32)
    song.parts = parts
    song.hits = sorted(hits)
    return song
