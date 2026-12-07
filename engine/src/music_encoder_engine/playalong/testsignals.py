"""Generated songs with known notes and chords, for the tests and the accuracy evaluation of
the tab and chord pipelines. Never real songs.

Instruments are simple physical or additive models, so that the transcription and the chord
recogniser hear something closer to a band than pure sine waves:
- guitar and bass: Karplus-Strong plucked strings (a delay line with a damped average),
- pad: additive tones with six harmonics,
- drums: the crude kick, snare and hi-hat of `synth.py`,
- voice: a vibrato tone with harmonics, singing chord tones and passing notes.

`write_run` turns the parts into a run folder like `process` writes (stems + result.json),
so the play-along commands can be run on it unchanged.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy.signal import lfilter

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


def sung_lines(seed: int, n_lines: int = 8, sr: int = SR) -> tuple[np.ndarray, list[dict]]:
    """A voice singing lines of words, each syllable a vowel-like tone (a pitch with harmonics
    and a soft attack), short breaths between words, and 1.5 to 4 s of silence (the band's
    turn) between lines. Returns (audio, the true lines [{start, end, text, words}]); the LRC a
    site publishes would carry each line's start only."""
    from .wordtimes import syllables

    rng = np.random.default_rng(seed)
    lines: list[dict] = []
    t = 1.0
    chunks: list[tuple[float, np.ndarray]] = []
    for _ in range(n_lines):
        words = [str(w) for w in rng.choice(_WORDS, size=int(rng.integers(4, 9)))]
        line_words = []
        line_start = t
        for w in words:
            w_start = t
            for _syl in range(syllables(w)):
                dur = float(rng.uniform(0.18, 0.4))
                n = int(dur * sr)
                tt = np.arange(n) / sr
                f0 = midi_to_hz(int(rng.integers(57, 69)))
                env = np.minimum(1, tt / 0.02) * np.minimum(1, (dur - tt) / 0.04)
                sig = sum(np.sin(2 * np.pi * f0 * h * tt) / h for h in range(1, 6)) * env * 0.25
                chunks.append((t, sig.astype(np.float32)))
                t += dur + float(rng.uniform(0.01, 0.05))
            line_words.append({"start": round(w_start, 3), "end": round(t, 3), "text": w})
            t += float(rng.uniform(0.03, 0.15))
        lines.append({"start": round(line_start, 3), "end": round(t, 3), "text": " ".join(words), "words": line_words})
        t += float(rng.uniform(1.5, 4.0))
    audio = np.zeros(int((t + 1) * sr), dtype=np.float32)
    for start, sig in chunks:
        place(audio, sig, start, sr)
    audio += (0.002 * rng.standard_normal(len(audio))).astype(np.float32)
    return audio, lines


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
