"""`chords`: the chords of a finished run, one per beat at most, with chroma templates and an HMM.

1. The harmonic parts (every stem but drums and vocals) are summed: drums smear the pitch
   picture and a sung melody adds notes that are not in the chord. With chords v3 (`v3`, a
   prototype, on by default since 0.5.0-beta.1; `chords --no-v3` or MUSIC_ENCODER_CHORDS_V3=0
   turn it off, and off the output is v2's byte for byte) the chord
   is heard WITHOUT the bass when the run has a bass stem and another harmonic part: a bass
   that walks, runs or spells out the chord put a new note in the picture on every beat, and
   the chords followed it (engine.md section 25). The bass is then used for the root only, as
   much as it can be trusted (3.).
2. The tuning is measured (a band tuned 40 cents sharp put every note between two pitch
   classes) and the constant-Q transform is taken on that tuning; its magnitudes are
   log-compressed (a loud bass note or a held melody note no longer drowns the rest of the
   chord), folded into 12 pitch classes and averaged over each beat. The beats come from the
   whole mix, carried on at the same tempo to the start and end of the track when the beat
   tracker left out a quiet intro or ending (v3).
3. Each beat is scored against 24 templates (12 major, 12 minor triads, with the overtones a
   real note adds) by cosine similarity, plus a bonus when the bass plays the root (and a
   smaller one when it plays the third or fifth). How far the bass is trusted depends on how
   much it moves: a bass that holds the root under each chord gets the full weight, one that
   changes note on nearly every beat (a walking line) a fifth of it (`bass_trust`). Chords of
   the key get a small bonus too; the key is the run's when it was read from the pitched parts,
   else the chord line's own (chosen once without a key, then again with it).
4. A hidden Markov model (Viterbi) picks the sequence: changing chord costs a fixed penalty,
   so a chord is kept unless the evidence for another is clearly better.
5. Beats where the harmonic parts are near silent are "N" (no chord).
   With `--model chordnet` (optional, downloaded when the user asks: playalong/chordmodel.py),
   a learned model's probability for each chord, from the whole mix, is added to these scores.
6. A major chord heard above a bass that starts it on the note a minor third below, and
   stays there, is that note's minor seventh (C over A is Am7): pianists and guitarists often
   leave the root to the bass (v3, `relative_minor_sevenths`).
7. Each chord found is then named as a seventh (C7, Cmaj7, Am7) when the seventh's template
   fits its whole stretch clearly better than the triad's (SEVENTH_MARGIN).

v0.3's power chords ("E5", decided from a quiet third) are no longer named: on real recordings
the test took played triads for power chords and cost 15 points of major/minor accuracy
(engine.md section 24). A power chord comes out as the triad on its root. Every weight is a
named constant measured on the chord benchmark (eval/eval_chords.py, engine.md section 24).
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from ..describe import PITCH_CLASSES
from ..errors import EngineError
from . import common, sections

METHOD = "chroma-templates-hmm/2"  # the default, chords v2
METHOD_V3 = "chroma-templates-hmm/3"  # with `v3` (prototype, on by default since 0.5.0-beta.1)
VOCABULARY = "major-minor-seventh"
HOP = 512
BINS_PER_OCTAVE = 36
N_OCTAVES = 7
BASS_OCTAVES = 3
HARMONIC_DECAY = 0.6  # weight of the k-th harmonic is HARMONIC_DECAY ** (k - 1)
N_HARMONICS = 4
COMPRESSION = 30.0  # chroma from log(1 + COMPRESSION * |CQT| / its maximum)
BASS_WEIGHT = 0.25  # bonus per unit of normalised bass chroma on the chord's root (v2, and the sheet)
# v3, when the chord is heard without the bass (engine.md section 25):
HARMONY_BASS_WEIGHT = 0.4  # bonus per unit of normalised bass chroma, times the trust below
BASS_TONES = (1.0, 0.2, 0.3)  # share of that bonus for a chord whose root, third, fifth the bass plays
BASS_F0_OCTAVES = 4  # C1 to B4 of the bass stem, to read the note it plays
BASS_F0_BINS = 2 * BINS_PER_OCTAVE + 24  # fundamentals looked for from C1 to G#3
MOBILITY_LOW, MOBILITY_HIGH = 0.25, 0.8  # share of beats whose bass note changes: holding .. walking
MIN_TRUST = 0.2  # the bass bonus of a walking bass, as a share of the full one
RELATIVE_SHARE = 0.3  # share of a chord's bass on the note below for C to become Am7
V3_ENV = "MUSIC_ENCODER_CHORDS_V3"


def v3_by_default(env: dict | None = None) -> bool:
    """Chords v3 unless MUSIC_ENCODER_CHORDS_V3=0 (on since 0.5.0-beta.1; it was a prototype
    behind `chords --v3`). `chords --v3` and `--no-v3` decide for one run."""
    value = (os.environ if env is None else env).get(V3_ENV, "1")
    return value.strip().lower() not in ("0", "off", "false", "no")


HEAR_WITHOUT_BASS = v3_by_default()  # off gives v2 byte for byte
KEY_BONUS = 0.03  # added to the score of a chord diatonic to the key (0.06 in v0.3)
CHANGE_PENALTY = 0.12  # cost of changing chord between two beats, in score units
SEVENTH_MARGIN = 0.08  # a seventh's template must beat the triad's by this much over the chord
SILENT_REL_DB = -30.0  # a beat this far below the track's median harmonic level has no chord
FALLBACK_FRAME_S = 0.5  # frame length when no beat was found
TUNING_MIN = 0.05  # semitones: a smaller measured offset is taken as A440 (noise)

QUALITIES = ("maj", "min")  # the chord line is chosen with these; sevenths are named after
# Every quality a chord can have in chords.json (from the recogniser, the chord model or a
# pasted sheet), its notes above the root, and how it is written.
INTERVALS = {"maj": (0, 4, 7), "min": (0, 3, 7), "5": (0, 7), "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11),
             "min7": (0, 3, 7, 10), "sus2": (0, 2, 7), "sus4": (0, 5, 7), "dim": (0, 3, 6), "aug": (0, 4, 8),
             "maj6": (0, 4, 7, 9), "min6": (0, 3, 7, 9), "dim7": (0, 3, 6, 9), "hdim7": (0, 3, 6, 10),
             "minmaj7": (0, 3, 7, 11)}
SUFFIX = {"maj": "", "min": "m", "5": "5", "7": "7", "maj7": "maj7", "min7": "m7", "sus2": "sus2",
          "sus4": "sus4", "dim": "dim", "aug": "aug", "maj6": "6", "min6": "m6", "dim7": "dim7",
          "hdim7": "m7b5", "minmaj7": "m(maj7)"}
# The major or minor triad a chord counts as (MIREX "majmin"), for the key and the chord shapes.
TRIAD = {"maj": "maj", "min": "min", "5": "5", "7": "maj", "maj7": "maj", "min7": "min", "sus2": "maj",
         "sus4": "maj", "dim": "min", "aug": "maj", "maj6": "maj", "min6": "min", "dim7": "min", "hdim7": "min",
         "minmaj7": "min"}
SEVENTHS = {"maj": ("7", "maj7"), "min": ("min7",)}
FLAT_NAMES = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")
# Keys written with flats (the rest, C major / A minor included, use sharps).
FLAT_KEYS = {("F", "major"), ("A#", "major"), ("D#", "major"), ("G#", "major"), ("C#", "major"),
             ("D", "minor"), ("G", "minor"), ("C", "minor"), ("F", "minor"), ("A#", "minor"), ("D#", "minor")}
MAJOR_SCALE_CHORDS = ((0, "maj"), (2, "min"), (4, "min"), (5, "maj"), (7, "maj"), (9, "min"))
MINOR_SCALE_CHORDS = ((0, "min"), (3, "maj"), (5, "min"), (7, "min"), (7, "maj"), (8, "maj"), (10, "maj"))
MAJOR_SCALE = (0, 2, 4, 5, 7, 9, 11)
MINOR_SCALE = (0, 2, 3, 5, 7, 8, 10, 11)  # natural minor and the raised seventh of the major V


def uses_flats(key: dict | None) -> bool:
    return bool(key) and (key.get("tonic"), key.get("mode")) in FLAT_KEYS


def chord_label(root: int, quality: str, flats: bool, bass: int | None = None) -> str:
    """"Bb", "F#m7", "C/E": the root spelled for the key, the quality's suffix, a bass note
    other than the root after a slash."""
    names = FLAT_NAMES if flats else PITCH_CLASSES
    label = names[root % 12] + SUFFIX[quality]
    if bass is not None and bass % 12 != root % 12:
        label += "/" + names[bass % 12]
    return label


def template(root: int, intervals: tuple[int, ...]) -> np.ndarray:
    t = np.zeros(12)
    for iv in intervals:
        for k in range(1, N_HARMONICS + 1):
            # k-th harmonic of a note: k times its frequency, 12*log2(k) semitones up.
            t[(root + iv + int(round(12 * np.log2(k)))) % 12] += HARMONIC_DECAY ** (k - 1)
    return t / np.linalg.norm(t)


def templates(qualities: tuple[str, ...] = QUALITIES) -> tuple[np.ndarray, list[tuple[int, str]]]:
    """Unit-length chroma templates (rows) and their (root, quality): 24 triads by default."""
    rows, labels = [], []
    for quality in qualities:
        for root in range(12):
            rows.append(template(root, INTERVALS[quality]))
            labels.append((root, quality))
    return np.array(rows), labels


def diatonic(key: dict | None) -> set[tuple[int, str]]:
    """The chords of the key: its major and minor triads, and the power chords whose root and
    fifth are both in its scale."""
    if not key or key.get("tonic") not in PITCH_CLASSES:
        return set()
    tonic = PITCH_CLASSES.index(key["tonic"])
    major = key.get("mode") == "major"
    table = MAJOR_SCALE_CHORDS if major else MINOR_SCALE_CHORDS
    scale = {(tonic + iv) % 12 for iv in (MAJOR_SCALE if major else MINOR_SCALE)}
    power = {(r, "5") for r in scale if (r + 7) % 12 in scale}
    return {((tonic + iv) % 12, q) for iv, q in table} | power


def scores(chroma: np.ndarray, bass: np.ndarray | None, key: dict | None,
           extra: np.ndarray | None = None, bass_weight: float = BASS_WEIGHT,
           bass_tones: tuple[float, float, float] = (1.0, 0.0, 0.0)) -> tuple[np.ndarray, list[tuple[int, str]]]:
    """Score of every template on every frame: chroma is (12, frames). `extra` (24, frames),
    in the order of `templates()`, is added as it is (the chord model's scores). The bass adds
    `bass_weight` times its share on the chord's root, third and fifth, weighted by `bass_tones`."""
    t, labels = templates()
    norm = chroma / np.maximum(np.linalg.norm(chroma, axis=0, keepdims=True), 1e-9)
    s = t @ norm  # (24, frames)
    if extra is not None:
        s = s + extra
    if bass is not None:
        b = bass / np.maximum(bass.max(axis=0, keepdims=True), 1e-9)
        w_root, w_third, w_fifth = bass_tones
        for i, (root, quality) in enumerate(labels):
            third = (root + (3 if quality == "min" else 4)) % 12
            s[i] += bass_weight * (w_root * b[root] + w_third * b[third] + w_fifth * b[(root + 7) % 12])
    favoured = diatonic(key)
    for i, lab in enumerate(labels):
        if lab in favoured:
            s[i] += KEY_BONUS
    return s, labels


def viterbi(s: np.ndarray, silent: np.ndarray, penalty: np.ndarray | float = None) -> list[int]:
    """Best state per frame; the last state (len(s)) is N (no chord), forced on silent frames
    and impossible elsewhere. `penalty` is the cost of a change into each frame (CHANGE_PENALTY)."""
    n_states, n = s.shape[0] + 1, s.shape[1]
    pen = np.broadcast_to(np.asarray(CHANGE_PENALTY if penalty is None else penalty, dtype=float), (n,))
    big = 1e6
    emit = np.vstack([s, np.zeros((1, n))])
    emit[:-1, silent] = -big
    emit[-1, ~silent] = -big
    emit[-1, silent] = 0
    best = emit[:, 0].copy()
    back = np.zeros((n_states, n), dtype=int)
    for f in range(1, n):
        # Stay: best[j]; change: max over all states minus the penalty.
        k = int(np.argmax(best))
        change = best[k] - pen[f]
        stay_better = best >= change
        back[:, f] = np.where(stay_better, np.arange(n_states), k)
        best = np.where(stay_better, best, change) + emit[:, f]
    path = [int(np.argmax(best))]
    for f in range(n - 1, 0, -1):
        path.append(int(back[path[-1], f]))
    return path[::-1]


def frame_edges(beats: list[float], duration: float) -> np.ndarray:
    """Edges of the analysis frames in seconds: the beats (plus 0 and the end), or a fixed
    grid when no beat was found."""
    if len(beats) >= 2:
        inner = [b for b in beats if 0 < b < duration]
        return np.array([0.0] + inner + [duration])
    return np.append(np.arange(0.0, duration, FALLBACK_FRAME_S), duration)


# --- features ---------------------------------------------------------------------------------

@dataclass
class Features:
    """Frame-level pitch-class pictures of a run (frames of HOP samples at ANALYSIS_SR)."""

    chroma: np.ndarray  # (12, n) log-compressed, of the harmonic parts
    level: np.ndarray  # (n,) RMS of the harmonic parts
    bass: np.ndarray | None  # (12, n) of the bass stem, or None
    tuning: float  # semitones away from A440 (applied)
    beats: list[float] = field(default_factory=list)
    duration: float = 0.0
    harmony: np.ndarray | None = None  # (12, n) of the harmonic parts without the bass (v3), or None
    bass_notes: np.ndarray | None = None  # (12, n) the note the bass plays, weighted by its strength
    bass_level: np.ndarray | None = None  # (n,) RMS of the bass stem

    def per_frame(self, edges: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray | None]:
        """(chroma, level, bass) averaged over each frame between `edges` (seconds)."""
        level = np.sqrt(average(self.level[None, :] ** 2, edges)[0])
        bass = average(self.bass, edges) if self.bass is not None else None
        return average(self.chroma, edges), level, bass


def average(x: np.ndarray, edges: np.ndarray, part: tuple[float, float] = (0.0, 1.0)) -> np.ndarray:
    """(rows, len(edges) - 1): x's frames averaged between the edges; `part` keeps that share
    of each frame ((0, 0.5): its first half)."""
    times = np.arange(x.shape[1]) * HOP / common.ANALYSIS_SR
    n = len(edges) - 1
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n - 1)
    weights = np.ones(len(times))
    if part != (0.0, 1.0):
        pos = (times - edges[idx]) / np.maximum(edges[idx + 1] - edges[idx], 1e-6)
        weights = ((pos >= part[0]) & (pos < part[1])).astype(float)
    counts = np.maximum(np.bincount(idx, weights=weights, minlength=n), 1e-9)
    return np.stack([np.bincount(idx, weights=row * weights, minlength=n) for row in x]) / counts


def extended_beats(beats: list[float], duration: float) -> list[float]:
    """The beats carried on to both ends of the track at the tempo of the eight nearest: the
    beat tracker leaves out the beats of a quiet intro or ending, and the chords then had one
    frame for that whole stretch (v3)."""
    b = np.array([x for x in beats if 0 < x < duration], dtype=float)
    if len(b) < 4:
        return list(beats)
    first, last = float(np.median(np.diff(b[:9]))), float(np.median(np.diff(b[-9:])))
    before = b[0] - first * np.arange(int(b[0] / first), 0, -1)
    after = b[-1] + last * np.arange(1, int((duration - b[-1]) / last) + 1)
    out = np.concatenate([before, b, after])
    return [float(x) for x in out[(out > 0.25 * first) & (out < duration - 0.25 * last)]]


def bass_note_picture(C: np.ndarray) -> np.ndarray:
    """(12, frames) from the bass stem's CQT (BASS_F0_OCTAVES from C1): per frame, the pitch
    class of the strongest fundamental (each bin counted with its second and third
    harmonics), weighted by its strength. A chroma of the bass also lights the fifth (the
    third harmonic); this reads the note played."""
    n = C.shape[0]
    sal = C.copy()
    for k, w in ((2, 0.6), (3, 0.4)):
        shift = int(round(BINS_PER_OCTAVE * np.log2(k)))
        sal[: n - shift] += w * C[shift:]
    sal = sal[:BASS_F0_BINS]
    top = sal.argmax(axis=0)
    out = np.zeros((12, C.shape[1]), np.float32)
    out[((top + 1) // (BINS_PER_OCTAVE // 12)) % 12, np.arange(C.shape[1])] = sal.max(axis=0)
    return out


def bass_mobility(notes: np.ndarray, level: np.ndarray) -> float:
    """Share of the beats with a bass note whose main note differs from the beat before:
    about 0.25 for a bass on the root of chords that last four beats, 0.8 to 1 for a walking
    line. `notes` (12, beats) and `level` (beats,) are averaged per beat."""
    if not np.any(level > 0):
        return 0.0
    on = level > 0.1 * max(float(np.median(level[level > 0])), 1e-9)
    main = notes.argmax(axis=0)
    pairs = on[1:] & on[:-1]
    return float(np.mean(main[1:][pairs] != main[:-1][pairs])) if pairs.sum() >= 8 else 0.0


def bass_trust(mobility: float) -> float:
    """1 for a bass that holds its notes, down to MIN_TRUST for one that walks."""
    span = (mobility - MOBILITY_LOW) / (MOBILITY_HIGH - MOBILITY_LOW)
    return float(np.clip(1 - span * (1 - MIN_TRUST), MIN_TRUST, 1.0))


def estimate_tuning(y: np.ndarray, sr: int) -> float:
    """The band's offset from A440 in semitones (-0.5 to 0.5); 0 when under TUNING_MIN."""
    import librosa

    if len(y) < HOP * 4 or not np.any(np.abs(y) > 1e-6):
        return 0.0
    t = float(librosa.estimate_tuning(y=y, sr=sr, bins_per_octave=12))
    return t if abs(t) >= TUNING_MIN else 0.0


def cqt_of(y: np.ndarray, sr: int, tuning: float, octaves: int) -> np.ndarray:
    """|CQT| from C1, BINS_PER_OCTAVE, on the given tuning (zeros for a silent signal)."""
    import librosa

    if len(y) < HOP * 2 or not np.any(np.abs(y) > 1e-7):
        return np.zeros((octaves * BINS_PER_OCTAVE, max(1, 1 + len(y) // HOP)))
    return np.abs(librosa.cqt(y, sr=sr, hop_length=HOP, fmin=librosa.note_to_hz("C1"),
                              n_bins=octaves * BINS_PER_OCTAVE, bins_per_octave=BINS_PER_OCTAVE,
                              tuning=tuning * BINS_PER_OCTAVE / 12))


def fold_chroma(cqt: np.ndarray) -> np.ndarray:
    """(12, frames): a |CQT| from C1 log-compressed against its maximum, folded into pitch classes."""
    import librosa

    cqt = np.log1p(COMPRESSION * cqt / max(float(cqt.max()), 1e-9))
    fold = librosa.filters.cq_to_chroma(n_input=cqt.shape[0], bins_per_octave=BINS_PER_OCTAVE, n_chroma=12,
                                        fmin=librosa.note_to_hz("C1"))
    return fold @ cqt


def chroma_of(y: np.ndarray, sr: int, tuning: float, octaves: int = N_OCTAVES) -> np.ndarray:
    """(12, frames) log-compressed constant-Q chroma from C1, on the given tuning."""
    return fold_chroma(cqt_of(y, sr, tuning, octaves))


def extract(run: common.Run, stems: list[str], beats: list[float], duration: float,
            without_bass: bool = False) -> Features:
    """The pictures of `stems` summed. `without_bass` (v3) also reads the harmony without the
    bass stem and the note the bass plays, when the bass is one of `stems` with another."""
    import librosa

    y = common.load_mono(run, stems)
    sr = common.ANALYSIS_SR
    tuning = estimate_tuning(y, sr)
    chroma = chroma_of(y, sr, tuning)
    level = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0] if len(y) else np.zeros(1)
    n = min(chroma.shape[1], len(level))
    bass = harmony = notes = bass_level = None
    if "bass" in run.stem_names and run.stem_present("bass"):
        yb = common.load_mono(run, ["bass"])
        others = [s for s in stems if s != "bass"]
        if without_bass and others and "bass" in stems:
            Cb = cqt_of(yb, sr, tuning, BASS_F0_OCTAVES)
            bass = fold_chroma(Cb[: BASS_OCTAVES * BINS_PER_OCTAVE])
            notes = bass_note_picture(Cb)
            bass_level = librosa.feature.rms(y=yb, frame_length=2048, hop_length=HOP)[0]
            harmony = chroma_of(common.load_mono(run, others), sr, tuning)
            n = min(n, harmony.shape[1], notes.shape[1], len(bass_level))
            harmony, notes, bass_level = harmony[:, :n], notes[:, :n], bass_level[:n]
        else:
            bass = chroma_of(yb, sr, tuning, BASS_OCTAVES)
        n = min(n, bass.shape[1])
        bass = bass[:, :n]
    return Features(chroma[:, :n], level[:n], bass, tuning, beats, duration, harmony, notes, bass_level)


# --- recognition ------------------------------------------------------------------------------

def silent_frames(level: np.ndarray) -> np.ndarray:
    if not np.any(level > 0):
        return np.ones(len(level), dtype=bool)
    ref = np.median(level[level > 0])
    return 20 * np.log10(np.maximum(level, 1e-12) / ref) < SILENT_REL_DB


def name_sevenths(segments: list[dict], chroma: np.ndarray, frames: list[list[int]]) -> None:
    """A triad becomes its seventh (C7, Cmaj7, Am7) when that template fits the chord's mean
    chroma better than the triad's by SEVENTH_MARGIN (engine.md section 24)."""
    for seg, idx in zip(segments, frames):
        if seg["root"] is None or seg["quality"] not in SEVENTHS:
            continue
        c = chroma[:, idx].mean(axis=1)
        c = c / max(float(np.linalg.norm(c)), 1e-9)
        best = float(template(seg["root"], INTERVALS[seg["quality"]]) @ c)
        for q in SEVENTHS[seg["quality"]]:
            v = float(template(seg["root"], INTERVALS[q]) @ c) - SEVENTH_MARGIN
            if v > best:
                best, seg["quality"] = v, q


def relative_minor_sevenths(segments: list[dict], frames: list[list[int]], starts: np.ndarray,
                            notes: np.ndarray) -> None:
    """A major chord whose bass starts on the note a minor third below its root and plays it
    more than the root, for at least RELATIVE_SHARE of the chord, is that note's minor seventh:
    C (C E G) over A is Am7 (A C E G), voiced without its root. `starts` and `notes` are the bass
    note pictures per frame, of the first half of each frame and of all of it."""
    for seg, idx in zip(segments, frames):
        if seg["root"] is None or seg["quality"] != "maj":
            continue
        first = starts[:, idx[0]]
        if first.max() <= 0:
            continue
        b = notes[:, idx].sum(axis=1)
        r = (seg["root"] + 9) % 12
        if int(first.argmax()) == r and b[r] / max(float(b.sum()), 1e-9) >= RELATIVE_SHARE and b[r] > b[seg["root"]]:
            seg["root"], seg["quality"], seg["relative"] = r, "min7", True


def recognise(chroma: np.ndarray, level: np.ndarray, edges: np.ndarray, bass: np.ndarray | None,
              key: dict | None, sevenths: bool = True, extra: np.ndarray | None = None,
              bass_weight: float = BASS_WEIGHT, bass_tones: tuple[float, float, float] = (1.0, 0.0, 0.0),
              bass_notes: tuple[np.ndarray, np.ndarray] | None = None) -> list[dict]:
    """Chord segments [{start, end, root, quality, label}] from per-frame features.
    `bass_notes` (v3): the bass note pictures per frame (first half, whole), for
    `relative_minor_sevenths`."""
    if chroma.shape[1] == 0:
        return []
    s, labels = scores(chroma, bass, key, extra, bass_weight, bass_tones)
    path = viterbi(s, silent_frames(level))
    flats = uses_flats(key)
    segments: list[dict] = []
    frames: list[list[int]] = []
    for f, state in enumerate(path):
        start, end = float(edges[f]), float(edges[f + 1])
        root, quality = labels[state] if state < len(labels) else (None, None)
        if segments and segments[-1]["root"] == root and segments[-1]["quality"] == quality:
            segments[-1]["end"] = end
            frames[-1].append(f)
        else:
            segments.append({"start": start, "end": end, "root": root, "quality": quality})
            frames.append([f])
    if bass_notes is not None:
        relative_minor_sevenths(segments, frames, *bass_notes)
    if sevenths:
        plain = [(seg, idx) for seg, idx in zip(segments, frames) if not seg.pop("relative", False)]
        name_sevenths([seg for seg, _ in plain], chroma, [idx for _, idx in plain])
    for seg in segments:
        seg.pop("relative", None)
    return finish(segments, flats)


def finish(segments: list[dict], flats: bool) -> list[dict]:
    """Rounded times, labels spelled for the key, neighbours with the same chord merged."""
    out: list[dict] = []
    for seg in segments:
        root, quality, bass = seg["root"], seg["quality"], seg.get("bass")
        label = "N" if root is None else chord_label(root, quality, flats, bass)
        if out and out[-1]["label"] == label:
            out[-1]["end"] = round(seg["end"], 3)
            continue
        item = {"start": round(seg["start"], 3), "end": round(seg["end"], 3), "root": root, "quality": quality,
                "label": label}
        if bass is not None and root is not None and bass % 12 != root % 12:
            item["bass"] = bass % 12
        out.append(item)
    return out


def chord_line_key(segments: list[dict]) -> dict | None:
    """The key the chord line itself is in: the key whose chords take up most of the song,
    the tonic chord counted once more (songs come home to it), ties to the first chord's root.
    For a run with no key from the audio (the app shows it instead of "Key unclear")."""
    time_of: dict[tuple[int, str], float] = {}
    for seg in segments:
        if seg["root"] is not None:
            k = (seg["root"], TRIAD.get(seg["quality"], seg["quality"]))
            time_of[k] = time_of.get(k, 0.0) + seg["end"] - seg["start"]
    total = sum(time_of.values())
    if total <= 0:
        return None
    first = next(s["root"] for s in segments if s["root"] is not None)
    best = None
    for tonic in range(12):
        for mode in ("major", "minor"):
            key = {"tonic": PITCH_CLASSES[tonic], "mode": mode}
            fits = diatonic(key)
            home = {(tonic, "maj" if mode == "major" else "min"), (tonic, "5")}
            score = sum(t for c, t in time_of.items() if c in fits) + sum(t for c, t in time_of.items() if c in home)
            score += 0.01 * total * (tonic == first)
            if best is None or score > best[0] + 1e-9:
                best = (score, tonic, mode)
    _, tonic, mode = best
    return {"tonic": PITCH_CLASSES[tonic], "mode": mode, "label": f"{PITCH_CLASSES[tonic]} {mode}"}


def harmonic_stems(run: common.Run) -> list[str]:
    names = run.stem_names
    chosen = [n for n in names if n not in ("drums", "vocals")]
    return chosen or [n for n in names if n != "drums"] or names


def choose_key(run: common.Run, recognise_with) -> tuple[list[dict], dict | None, str | None]:
    """(segments, key, key_source). The key that favours its chords: the run's when it was read
    from the pitched parts (engine 0.3.0 on); else the key of the chord line itself, found
    without a key and then used to choose again (an older run's key came from the whole mix,
    wrong or missing on dense songs); else the run's (engine.md section 22)."""
    if run.key and run.key_source == "pitched_parts":
        return recognise_with(run.key), run.key, "track"
    segments = recognise_with(None)
    key, source = chord_line_key(segments), "chords"
    if key is None and run.key:
        key, source = run.key, "track"
    if key is None:
        return segments, None, None
    return recognise_with(key), key, source


MODELS = ("none", "chordnet")


def run_chords(run_dir: Path, reporter: common.PlayAlongReporter, model: str = "none",
               v3: bool | None = None) -> Path:
    """chords.json for a finished run. `model` "chordnet" adds the optional learned model
    (downloaded on first use; chordmodel.py). `v3` hears the chord without the bass (chords v3,
    a prototype; `None` takes HEAR_WITHOUT_BASS, on unless MUSIC_ENCODER_CHORDS_V3=0): off, the
    file is v2's byte for byte."""
    v3 = HEAR_WITHOUT_BASS if v3 is None else bool(v3)
    t0 = time.perf_counter()
    reporter.update("start", 0, "Finding the chords")
    if model not in MODELS:
        raise EngineError(f"unknown chord model {model!r}", "input", "start")
    run = common.load_run(run_dir)
    loaded = None
    if model == "chordnet":
        from . import chordmodel

        reporter.update("load_model", 0, "Loading the chord model")
        loaded = chordmodel.load(lambda f, msg: reporter.update("load_model", f, msg))
    stems = harmonic_stems(run)
    reporter.update("analyse", 0, "Finding the beat")
    beats = common.run_beats(run)
    duration = run.duration_s or len(common.load_mono(run, run.stem_names)) / common.ANALYSIS_SR
    if not np.isfinite(duration) or duration <= 0:
        raise EngineError("the track has no length", "input", "analyse")
    reporter.update("analyse", 0.25, f"Listening to the harmony ({', '.join(stems)})")
    feats = extract(run, stems, beats, duration, without_bass=v3)
    edges = frame_edges(extended_beats(beats, duration) if v3 else beats, duration)
    chroma, level, bass = feats.per_frame(edges)
    bass_weight, bass_tones, notes, trust = BASS_WEIGHT, (1.0, 0.0, 0.0), None, None
    if feats.harmony is not None:
        # v3: the chord from the parts without the bass; the bass for the root, trusted as far as
        # it holds its notes (engine.md section 25).
        chroma = average(feats.harmony, edges)
        notes = (average(feats.bass_notes, edges, (0.0, 0.5)), average(feats.bass_notes, edges))
        trust = bass_trust(bass_mobility(notes[1], average(feats.bass_level[None, :], edges)[0]))
        bass_weight, bass_tones = HARMONY_BASS_WEIGHT * trust, BASS_TONES
    extra, model_info = None, None
    if loaded is not None:
        from . import chordmodel

        reporter.update("analyse", 0.92, "Listening with the chord model")
        extra = chordmodel.model_scores(run, edges, templates()[1], loaded)
        model_info = {"name": chordmodel.NAME, "licence": chordmodel.LICENCE, "weight": chordmodel.WEIGHT}
    reporter.update("analyse", 0.9, "Choosing the chords")
    segments, key, key_source = choose_key(run, lambda k: recognise(chroma, level, edges, bass, k, extra=extra,
                                                                    bass_weight=bass_weight, bass_tones=bass_tones,
                                                                    bass_notes=notes))
    acoustic = (v3 and loaded is None and any(s in stems for s in ("guitar", "other"))
                and os.getenv("TOOLSHED_ACOUSTIC") == "1")
    if acoustic:
        from .acoustic import SR, adjust
        harmony = [s for s in stems if s != "bass"]
        segments = adjust(common.load_mono(run, harmony, SR), segments)
        if key_source == "chords":
            key = chord_line_key(segments)
            if key is None:
                key_source = None
        segments = finish(segments, uses_flats(key))
    payload = run.header("chords") | {
        "method": (METHOD_V3 if v3 else METHOD) + ("+chordnet" if model_info else ""),
        "model": model_info,
        "vocabulary": VOCABULARY,
        "stems": stems,
        "bass_stem": "bass" if bass is not None else None,
    }
    if acoustic:
        payload["method"] += "+acoustic-v1"
    if v3:  # v2's file has neither field (CONTRACT.md, chords v3)
        payload |= {"harmony_without_bass": feats.harmony is not None,
                    "bass_trust": None if trust is None else round(trust, 2)}
    payload |= {
        "tuning_cents": round(100 * feats.tuning, 1),
        "key": {k: key[k] for k in ("tonic", "mode", "label")} if key else None,
        "key_source": key_source,
        "spelling": "flats" if uses_flats(key) else "sharps",
        "beats": beats,
        "tempo_bpm": run.tempo_bpm,
        "duration_s": duration,
        "chords": segments,
        "timings": {"analyse_s": round(time.perf_counter() - t0, 2)},
    }
    reporter.update("write", 0, "Writing the chords")
    path = common.write_json(run.out_path("chords.json"), payload)
    sections.refresh(run_dir)
    n = sum(1 for s in segments if s["label"] != "N")
    reporter.update("write", 1, f"{n} chord changes found")
    return path
