"""`chords`: the chords of a finished run, one per beat at most, with chroma templates and an HMM.

1. The harmonic parts (every stem but drums and vocals) are summed: drums smear the pitch
   picture and a sung melody adds notes that are not in the chord.
2. Constant-Q chroma (12 pitch classes) per frame, averaged over each beat (beats from the
   whole mix); the bass stem gives a second chroma, for the root.
3. Each beat is scored against 24 templates (12 major, 12 minor triads, with the overtones a
   real note adds) by cosine similarity, plus a bonus when the bass plays the root. Chords of
   the key get a bonus too; the key is the run's when it was read from the pitched parts, else
   the chord line's own (chosen once without a key, then again with it).
4. A hidden Markov model (Viterbi) picks the sequence: changing chord costs a fixed penalty,
   so a chord is kept unless the evidence for another is clearly better.
5. Beats where the harmonic parts are near silent are "N" (no chord).
6. Two beats or more of a chord whose third is missing become its power chord (with_power_chords).

Vocabulary: major and minor triads, and power chords ("E5": root and fifth, no third, as rock
guitar plays them). A seventh or a suspended chord comes out as its nearest triad (C7 as C, Am7
as Am or C). Every weight is a named constant explained in docs/justification/engine.md,
sections 17 and 22.
"""

from __future__ import annotations

import time
from pathlib import Path

import numpy as np

from ..describe import PITCH_CLASSES
from ..errors import EngineError
from . import common, sections

HOP = 512
BINS_PER_OCTAVE = 36
N_OCTAVES = 7
HARMONIC_DECAY = 0.6  # weight of the k-th harmonic is HARMONIC_DECAY ** (k - 1)
N_HARMONICS = 4
BASS_WEIGHT = 0.25  # bonus per unit of normalised bass chroma on the chord's root
KEY_BONUS = 0.06  # added to the score of a chord diatonic to the key (0.04 in v0.2)
# Power chords are decided once the chord line is chosen with the triads: a stretch of
# MIN_POWER_BEATS beats or more of one chord whose third is under THIRD_ABSENT of its root's or
# fifth's level (above each beat's floor, third_strength) is a power chord ("5"). The measures
# overlap (on generated songs, per chord: a distorted power chord's third 0.05 to 0.17, 5th to
# 95th percentile, a played triad's 0.13 to 0.55, its 1st percentile 0.11), so the threshold is
# low on purpose: about a quarter of power chords are named so, and almost no triad
# (engine.md section 22). A power chord named as its triad is still on the right root.
THIRD_ABSENT = 0.10
MIN_POWER_BEATS = 2
CHANGE_PENALTY = 0.12  # cost of changing chord between two beats, in score units
SILENT_REL_DB = -30.0  # a beat this far below the track's median harmonic level has no chord
FALLBACK_FRAME_S = 0.5  # frame length when no beat was found

QUALITIES = ("maj", "min")  # the chord line is chosen with these; "5" is decided per chord after
INTERVALS = {"maj": (0, 4, 7), "min": (0, 3, 7), "5": (0, 7)}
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


def chord_label(root: int, quality: str, flats: bool) -> str:
    name = (FLAT_NAMES if flats else PITCH_CLASSES)[root % 12]
    return name + {"min": "m", "5": "5"}.get(quality, "")


def templates() -> tuple[np.ndarray, list[tuple[int, str]]]:
    """24 unit-length chroma templates (rows) and their (root, quality): the triads."""
    rows, labels = [], []
    for quality in QUALITIES:
        intervals = INTERVALS[quality]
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


def with_power_chords(path: list[int], labels: list[tuple[int, str]], chroma: np.ndarray) -> list[int]:
    """The path with each stretch of a triad whose third is missing, for MIN_POWER_BEATS beats in
    a row or more, turned into its power chord (state len(labels) + 1 + root, after N). The chord
    line itself, its changes, stays as chosen. One quiet-third beat alone is not enough: a beat
    that straddles a fast change can lose its third too (engine.md section 22)."""
    third = third_strength(chroma)
    n_states = len(labels)
    out = list(path)
    f = 0
    while f < len(path):
        state = path[f]
        if state >= n_states:
            f += 1
            continue
        root = labels[state][0]
        g = f
        while g < len(path) and path[g] == state and third[root, g] < THIRD_ABSENT:
            g += 1
        if g - f >= MIN_POWER_BEATS:
            out[f:g] = [n_states + 1 + root] * (g - f)
        f = max(g, f + 1)
    return out


def third_strength(chroma: np.ndarray) -> np.ndarray:
    """(12, frames): for each root, how strong its louder third (minor or major) is, above the
    beat's floor (its median pitch class: bleed, noise, a smeared spectrum), as a share of the
    root's or the fifth's level above the floor. A played third measures 0.4 or more; the third
    a distortion adds to a power chord, 0.1 to 0.2 (engine.md section 22)."""
    floor = np.median(chroma, axis=0, keepdims=True)
    above = np.maximum(chroma - floor, 0)
    out = np.zeros_like(chroma)
    for root in range(12):
        third = np.maximum(above[(root + 3) % 12], above[(root + 4) % 12])
        body = np.maximum(above[root], above[(root + 7) % 12])
        out[root] = third / np.maximum(body, 1e-9)
    return out


def viterbi(s: np.ndarray, silent: np.ndarray) -> list[int]:
    """Best state per frame; the last state (24) is N (no chord), forced on silent frames and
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
    path = with_power_chords(path, labels, chroma)
    # State numbers: the triads, then N, then the 12 power chords (with_power_chords).
    states = [*labels, None, *((root, "5") for root in range(12))]
    flats = uses_flats(key)
    segments: list[dict] = []
    for f, state in enumerate(path):
        start, end = float(edges[f]), float(edges[f + 1])
        if states[state] is None:
            root, quality, label = None, None, "N"
        else:
            root, quality = states[state]
            label = chord_label(root, quality, flats)
        if segments and segments[-1]["label"] == label:
            segments[-1]["end"] = round(end, 3)
        else:
            segments.append({"start": round(start, 3), "end": round(end, 3), "root": root,
                             "quality": quality, "label": label})
    return segments


def chord_line_key(segments: list[dict]) -> dict | None:
    """The key the chord line itself is in: the key whose chords take up most of the song,
    the tonic chord counted once more (songs come home to it), ties to the first chord's root.
    For a run with no key from the audio (the app shows it instead of "Key unclear")."""
    time_of: dict[tuple[int, str], float] = {}
    for seg in segments:
        if seg["root"] is not None:
            k = (seg["root"], seg["quality"])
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
    # The key that favours its chords: the run's when it was read from the pitched parts (engine
    # 0.3.0 on); else the key of the chord line itself, found without a key and then used to
    # choose again (an older run's key came from the whole mix, wrong or missing on dense songs);
    # else the run's. On generated songs with no key given, the chord line's key is right 9 times
    # in 10 (the tenth its relative) and gains a point over no key; a key read from the harmonic
    # parts' profile lost three (engine.md section 22).
    reporter.update("analyse", 0.9, "Choosing the chords")
    if run.key and run.key_source == "pitched_parts":
        key, key_source = run.key, "track"
        segments = recognise(chroma, level, edges, bass, key)
    else:
        segments = recognise(chroma, level, edges, bass, None)
        key, key_source = chord_line_key(segments), "chords"
        if key is None and run.key:
            key, key_source = run.key, "track"
        if key is not None:
            segments = recognise(chroma, level, edges, bass, key)
    if key is None:
        key_source = None
    if not np.isfinite(duration) or duration <= 0:
        raise EngineError("the track has no length", "input", "analyse")
    payload = common.header("chords") | {
        "method": "chroma-templates-hmm",
        "vocabulary": "major-minor-power",
        "stems": stems,
        "bass_stem": "bass" if bass is not None else None,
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
