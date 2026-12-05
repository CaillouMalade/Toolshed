"""`chords`: the chords of a finished run, one per beat at most, with chroma templates and an HMM.

1. The harmonic parts (every stem but drums and vocals) are summed: drums smear the pitch
   picture and a sung melody adds notes that are not in the chord.
2. Constant-Q chroma (12 pitch classes) per frame, averaged over each beat (beats from the
   whole mix); the bass stem gives a second chroma, for the root.
3. Each beat is scored against 24 templates (12 major, 12 minor triads, with the overtones a
   real note adds) by cosine similarity, plus a bonus when the bass plays the root.
   Chords of the detected key get a small bonus too.
4. A hidden Markov model (Viterbi) picks the sequence: changing chord costs a fixed penalty,
   so a chord is kept unless the evidence for another is clearly better.
5. Beats where the harmonic parts are near silent are "N" (no chord).

Vocabulary: major and minor triads only. A seventh or a suspended chord comes out as its
nearest triad (C7 as C, Am7 as Am or C). Every weight is a named constant explained in
docs/justification/engine.md, section 17.
"""

from __future__ import annotations

import time
from pathlib import Path

import numpy as np

from ..describe import PITCH_CLASSES
from ..errors import EngineError
from . import common

HOP = 512
BINS_PER_OCTAVE = 36
N_OCTAVES = 7
HARMONIC_DECAY = 0.6  # weight of the k-th harmonic is HARMONIC_DECAY ** (k - 1)
N_HARMONICS = 4
BASS_WEIGHT = 0.25  # bonus per unit of normalised bass chroma on the chord's root
KEY_BONUS = 0.04  # added to the score of a chord diatonic to the key
CHANGE_PENALTY = 0.12  # cost of changing chord between two beats, in score units
SILENT_REL_DB = -30.0  # a beat this far below the track's median harmonic level has no chord
FALLBACK_FRAME_S = 0.5  # frame length when no beat was found

QUALITIES = ("maj", "min")
FLAT_NAMES = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")
# Keys written with flats (the rest, C major / A minor included, use sharps).
FLAT_KEYS = {("F", "major"), ("A#", "major"), ("D#", "major"), ("G#", "major"), ("C#", "major"),
             ("D", "minor"), ("G", "minor"), ("C", "minor"), ("F", "minor"), ("A#", "minor"), ("D#", "minor")}
MAJOR_SCALE_CHORDS = ((0, "maj"), (2, "min"), (4, "min"), (5, "maj"), (7, "maj"), (9, "min"))
MINOR_SCALE_CHORDS = ((0, "min"), (3, "maj"), (5, "min"), (7, "min"), (7, "maj"), (8, "maj"), (10, "maj"))


def uses_flats(key: dict | None) -> bool:
    return bool(key) and (key.get("tonic"), key.get("mode")) in FLAT_KEYS


def chord_label(root: int, quality: str, flats: bool) -> str:
    name = (FLAT_NAMES if flats else PITCH_CLASSES)[root % 12]
    return name + ("m" if quality == "min" else "")


def templates() -> tuple[np.ndarray, list[tuple[int, str]]]:
    """24 unit-length chroma templates (rows) and their (root, quality)."""
    rows, labels = [], []
    for quality in QUALITIES:
        intervals = (0, 4, 7) if quality == "maj" else (0, 3, 7)
        for root in range(12):
            t = np.zeros(12)
            for iv in intervals:
                for k in range(1, N_HARMONICS + 1):
                    # k-th harmonic of a note: k times its frequency, 12*log2(k) semitones up.
                    t[(root + iv + int(round(12 * np.log2(k)))) % 12] += HARMONIC_DECAY ** (k - 1)
            rows.append(t / np.linalg.norm(t))
            labels.append((root, quality))
    return np.array(rows), labels


def diatonic(key: dict | None) -> set[tuple[int, str]]:
    if not key or key.get("tonic") not in PITCH_CLASSES:
        return set()
    tonic = PITCH_CLASSES.index(key["tonic"])
    table = MAJOR_SCALE_CHORDS if key.get("mode") == "major" else MINOR_SCALE_CHORDS
    return {((tonic + iv) % 12, q) for iv, q in table}


def scores(chroma: np.ndarray, bass: np.ndarray | None, key: dict | None) -> tuple[np.ndarray, list[tuple[int, str]]]:
    """Score of every template on every frame: chroma is (12, frames)."""
    t, labels = templates()
    norm = chroma / np.maximum(np.linalg.norm(chroma, axis=0, keepdims=True), 1e-9)
    s = t @ norm  # (24, frames)
    if bass is not None:
        b = bass / np.maximum(bass.max(axis=0, keepdims=True), 1e-9)
        for i, (root, _) in enumerate(labels):
            s[i] += BASS_WEIGHT * b[root]
    favoured = diatonic(key)
    for i, lab in enumerate(labels):
        if lab in favoured:
            s[i] += KEY_BONUS
    return s, labels


def viterbi(s: np.ndarray, silent: np.ndarray) -> list[int]:
    """Best state per frame; state 24 is N (no chord), forced on silent frames and
    impossible elsewhere."""
    n_states, n = s.shape[0] + 1, s.shape[1]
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
        change = best[k] - CHANGE_PENALTY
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


def beat_chroma(y: np.ndarray, sr: int, edges: np.ndarray, fmin_note: str = "C1",
                octaves: int = N_OCTAVES) -> tuple[np.ndarray, np.ndarray]:
    """(chroma (12, frames) averaged per frame, RMS level per frame)."""
    import librosa

    n_frames = len(edges) - 1
    if len(y) < HOP * 2 or not np.any(np.abs(y) > 1e-7):
        return np.zeros((12, n_frames)), np.zeros(n_frames)
    cqt = np.abs(librosa.cqt(y, sr=sr, hop_length=HOP, fmin=librosa.note_to_hz(fmin_note),
                             n_bins=octaves * BINS_PER_OCTAVE, bins_per_octave=BINS_PER_OCTAVE))
    chroma = librosa.feature.chroma_cqt(C=cqt, sr=sr, hop_length=HOP, bins_per_octave=BINS_PER_OCTAVE, norm=None)
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0]
    times = librosa.frames_to_time(np.arange(chroma.shape[1]), sr=sr, hop_length=HOP)
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n_frames - 1)
    out = np.zeros((12, n_frames))
    counts = np.bincount(idx, minlength=n_frames).astype(float)
    for pc in range(12):
        out[pc] = np.bincount(idx, weights=chroma[pc], minlength=n_frames)
    m = min(len(rms), len(idx))
    level = np.bincount(idx[:m], weights=rms[:m] ** 2, minlength=n_frames)
    out /= np.maximum(counts, 1)
    level = np.sqrt(level / np.maximum(np.bincount(idx[:m], minlength=n_frames), 1))
    return out, level


def silent_frames(level: np.ndarray) -> np.ndarray:
    if not np.any(level > 0):
        return np.ones(len(level), dtype=bool)
    ref = np.median(level[level > 0])
    return 20 * np.log10(np.maximum(level, 1e-12) / ref) < SILENT_REL_DB


def recognise(chroma: np.ndarray, level: np.ndarray, edges: np.ndarray, bass: np.ndarray | None,
              key: dict | None) -> list[dict]:
    """Chord segments [{start, end, root, quality, label}] from per-frame features."""
    if chroma.shape[1] == 0:
        return []
    s, labels = scores(chroma, bass, key)
    silent = silent_frames(level)
    path = viterbi(s, silent)
    flats = uses_flats(key)
    segments: list[dict] = []
    for f, state in enumerate(path):
        start, end = float(edges[f]), float(edges[f + 1])
        if state == len(labels):
            root, quality, label = None, None, "N"
        else:
            root, quality = labels[state]
            label = chord_label(root, quality, flats)
        if segments and segments[-1]["label"] == label:
            segments[-1]["end"] = round(end, 3)
        else:
            segments.append({"start": round(start, 3), "end": round(end, 3), "root": root,
                             "quality": quality, "label": label})
    return segments


def harmonic_stems(run: common.Run) -> list[str]:
    names = run.stem_names
    chosen = [n for n in names if n not in ("drums", "vocals")]
    return chosen or [n for n in names if n != "drums"] or names


def run_chords(run_dir: Path, reporter: common.PlayAlongReporter) -> Path:
    t0 = time.perf_counter()
    reporter.update("start", 0, "Finding the chords")
    run = common.load_run(run_dir)
    stems = harmonic_stems(run)
    reporter.update("analyse", 0, "Finding the beat")
    mix = common.load_mono(run, run.stem_names)
    beats = common.beat_times(mix)
    duration = run.duration_s or len(mix) / common.ANALYSIS_SR
    edges = frame_edges(beats, duration)
    reporter.update("analyse", 0.25, f"Listening to the harmony ({', '.join(stems)})")
    y = common.load_mono(run, stems)
    chroma, level = beat_chroma(y, common.ANALYSIS_SR, edges)
    bass = None
    if "bass" in run.stem_names and run.stem_present("bass"):
        reporter.update("analyse", 0.7, "Listening to the bass")
        yb = common.load_mono(run, ["bass"])
        bass, _ = beat_chroma(yb, common.ANALYSIS_SR, edges, fmin_note="C1", octaves=3)
    key = run.key
    reporter.update("analyse", 0.9, "Choosing the chords")
    segments = recognise(chroma, level, edges, bass, key)
    if not np.isfinite(duration) or duration <= 0:
        raise EngineError("the track has no length", "input", "analyse")
    payload = common.header("chords") | {
        "method": "chroma-templates-hmm",
        "vocabulary": "major-minor",
        "stems": stems,
        "bass_stem": "bass" if bass is not None else None,
        "key": {k: key[k] for k in ("tonic", "mode", "label")} if key else None,
        "spelling": "flats" if uses_flats(key) else "sharps",
        "beats": beats,
        "tempo_bpm": run.tempo_bpm,
        "duration_s": duration,
        "chords": segments,
        "timings": {"analyse_s": round(time.perf_counter() - t0, 2)},
    }
    reporter.update("write", 0, "Writing the chords")
    path = common.write_json(run.out_path("chords.json"), payload)
    n = sum(1 for s in segments if s["label"] != "N")
    reporter.update("write", 1, f"{n} chord changes found")
    return path
