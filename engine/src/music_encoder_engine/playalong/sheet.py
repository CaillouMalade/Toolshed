"""Paste chords: the chords of a chord sheet the user pasted, lined up with the song.

Recognising chords from audio is hard; following a known list of chords is much easier (a
forced alignment). The user pastes a chord sheet (from any site, a book, or their own), the
engine reads the chords out of it, in order, and finds when each one is played.

Reading the sheet (`parse`):
- a line is a chord line when nearly all its words are chord names ("Am  F  C  G",
  "| Am7 | % | Dsus4 D |"); lyric lines, section names ("[Chorus]", "Verse 2:") and tab
  lines are skipped; "x2", "(x4)", "2x" at the end of a chord line repeat it; "%" repeats the
  bar before; ChordPro brackets ("[Am]words [F]more") count too;
- "Capo 3" (any case) says the chords are shapes played 3 frets up: they sound 3 semitones
  higher;
- a chord name is a root (A to G, # or b), a quality (m, 7, maj7, m7, sus4, dim, aug, 6, 9...)
  and an optional bass ("/E"). Qualities outside the engine's (chords.INTERVALS) are mapped to
  the nearest one (9 and 13 to 7, maj9 to maj7, add9 to the triad).

Lining up (`align`), on the same beat chroma as the recogniser (chords.extract):
- a left-to-right hidden Markov model over the sheet's chords: on each beat the song stays on
  the chord or moves to the next one (CHANGE_PENALTY); before the first chord and after the
  last, "no chord" is allowed;
- sheets often write a verse once and say "repeat" or leave it out: at the end of any line of
  the sheet, the song may also go back to the start of any line (JUMP_PENALTY), so a verse
  written once is followed every time it comes back;
- a sheet in another key (a capo the sheet did not mention, a band tuned down a semitone) is
  found by trying the sheet in all 12 transpositions and keeping the one that fits best,
  unless it is clearly no better than as written (KEEP_AS_WRITTEN).
The chord names are the sheet's own, spelled as written ("Bb", not "A#").
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..errors import EngineError
from . import chords, common

CHANGE_PENALTY = 0.12  # as the recogniser's
JUMP_PENALTY = 0.35  # going back to the start of a line of the sheet
NO_CHORD_SCORE = 0.45  # a frame's score for "no chord" before the first or after the last chord
KEEP_AS_WRITTEN = 0.02  # per beat: a transposition must fit this much better to be used
MAX_SHEET_CHARS = 200_000
MAX_CHORDS = 2000

LETTERS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
ACCIDENTALS = {"#": 1, "♯": 1, "b": -1, "♭": -1, "": 0}
# Suffix -> quality. Matched exactly (case matters: "M7" is major seventh, "m7" minor seventh).
SUFFIXES = {
    "": "maj", "maj": "maj", "M": "maj", "major": "maj",
    "m": "min", "min": "min", "-": "min", "mi": "min", "minor": "min",
    "5": "5", "(no3)": "5",
    "7": "7", "dom7": "7", "9": "7", "11": "7", "13": "7", "7b9": "7", "7#9": "7", "7#5": "7", "7b5": "7",
    "7#11": "7", "9sus4": "sus4", "7sus4": "sus4", "7sus": "sus4", "7sus2": "sus2",
    "maj7": "maj7", "M7": "maj7", "Maj7": "maj7", "ma7": "maj7", "j7": "maj7", "Δ": "maj7", "Δ7": "maj7",
    "maj9": "maj7", "M9": "maj7", "maj13": "maj7", "Maj9": "maj7",
    "m7": "min7", "min7": "min7", "-7": "min7", "mi7": "min7", "m9": "min7", "m11": "min7", "min9": "min7",
    "m13": "min7",
    "sus": "sus4", "sus4": "sus4", "sus2": "sus2", "2": "maj", "add9": "maj", "add2": "maj", "add11": "maj",
    "madd9": "min", "m(add9)": "min", "add4": "maj",
    "dim": "dim", "°": "dim", "o": "dim", "dim7": "dim7", "°7": "dim7", "o7": "dim7",
    "m7b5": "hdim7", "ø": "hdim7", "ø7": "hdim7", "min7b5": "hdim7", "-7b5": "hdim7", "m7-5": "hdim7",
    "aug": "aug", "+": "aug", "+5": "aug", "#5": "aug",
    "6": "maj6", "maj6": "maj6", "M6": "maj6", "69": "maj6", "6/9": "maj6", "6add9": "maj6",
    "m6": "min6", "min6": "min6", "-6": "min6", "m69": "min6",
    "mmaj7": "minmaj7", "mM7": "minmaj7", "m(maj7)": "minmaj7", "minmaj7": "minmaj7", "m/maj7": "minmaj7",
}
CHORD = re.compile(r"^([A-G])([#b♯♭]?)(.*?)(?:/([A-G])([#b♯♭]?))?$")
REPEAT = re.compile(r"^[(\[]?(?:x|×)\s*(\d{1,2})[)\]]?$|^[(\[]?(\d{1,2})\s*(?:x|×)[)\]]?$", re.IGNORECASE)
CAPO = re.compile(r"\bcapo\b\D{0,12}(\d{1,2})", re.IGNORECASE)
IGNORED = {"|", "||", "|:", ":|", "||:", ":||", "/", "-", "–", "—", "(", ")", "...", "..", "*", "riff"}
NO_CHORD = {"N.C.", "NC", "N.C", "n.c.", "N/C"}
SECTION = re.compile(r"^\s*[\[(]?\s*(intro|verse|chorus|pre-chorus|prechorus|bridge|outro|solo|interlude|"
                     r"instrumental|refrain|coda|ending|hook|break|tag)\b(?:\s*\d+)?\s*[\])]?\s*(?:\(?\s*(?:x|×)\s*\d+\s*\)?)?\s*:?\s*", re.IGNORECASE)


@dataclass(frozen=True)
class SheetChord:
    root: int | None  # None: "N.C."
    quality: str | None
    bass: int | None
    text: str  # as written, for the label
    line: int  # which line of chords it came from (for "back to the start of a line")


def parse_chord(token: str) -> tuple[int, str, int | None] | None:
    """(root, quality, bass) of a chord name, or None when the token is not one."""
    token = token.strip().strip(",;")
    m = CHORD.match(token)
    if not m:
        return None
    letter, acc, suffix, bass_letter, bass_acc = m.groups()
    suffix = suffix.replace("(", "").replace(")", "") if suffix not in SUFFIXES else suffix
    if suffix not in SUFFIXES:
        return None
    root = (LETTERS[letter] + ACCIDENTALS[acc]) % 12
    bass = (LETTERS[bass_letter] + ACCIDENTALS[bass_acc or ""]) % 12 if bass_letter else None
    return root, SUFFIXES[suffix], (None if bass == root else bass)


def _tokens(line: str) -> list[str]:
    line = line.replace("|", " | ").replace("\t", " ")
    return [t for t in line.split() if t]


def chord_line(line: str) -> list[str] | None:
    """The chord tokens of a chord line (with "%" and a trailing repeat kept as tokens), or
    None for any other line."""
    line = SECTION.sub("", line, count=1) if SECTION.match(line) else line
    toks = _tokens(line)
    words = [t for t in toks if t not in IGNORED and not REPEAT.match(t)]
    if not words:
        return None
    chordish = [t for t in words if t == "%" or t in NO_CHORD or parse_chord(t) is not None]
    # Every word a chord name; or, on a longer line, all but one short word (a "riff" or
    # "then" between chords). A lyric line rarely passes: "A" is a chord, "man" is not.
    if len(chordish) == len(words):
        return [t for t in toks if t == "%" or t in NO_CHORD or REPEAT.match(t) or parse_chord(t) is not None]
    if len(words) >= 4 and len(chordish) >= len(words) - 1 and all(len(w) <= 6 for w in words):
        return [t for t in toks if t == "%" or t in NO_CHORD or REPEAT.match(t) or parse_chord(t) is not None]
    return None


def parse(text: str) -> tuple[list[SheetChord], int]:
    """(the sheet's chords in order, consecutive repeats merged; the capo fret or 0)."""
    if len(text) > MAX_SHEET_CHARS:
        raise EngineError("the chord sheet is too long", "input", "analyse")
    capo = 0
    out: list[SheetChord] = []
    line_no = 0
    for raw in text.splitlines():
        m = CAPO.search(raw)
        if m and len(raw.strip()) < 40:
            capo = int(m.group(1)) % 12
            continue
        inline = re.findall(r"\[([^\]\s]{1,12})\]", raw)
        tokens = [t for t in inline if parse_chord(t) is not None or t in NO_CHORD] if inline else None
        if not tokens:
            tokens = chord_line(raw)
        if not tokens:
            continue
        repeat = 1
        if tokens and REPEAT.match(tokens[-1]):
            g = REPEAT.match(tokens[-1]).groups()
            repeat = max(1, min(16, int(g[0] or g[1])))
            tokens = tokens[:-1]
        chords_here: list[tuple] = []
        for t in tokens:
            if REPEAT.match(t):
                continue
            if t == "%":
                if chords_here:
                    chords_here.append(chords_here[-1])
                continue
            if t in NO_CHORD:
                chords_here.append((None, None, None, "N.C."))
                continue
            root, quality, bass = parse_chord(t)
            chords_here.append((root, quality, bass, t.strip(",;")))
        for _ in range(repeat):
            for i, (root, quality, bass, txt) in enumerate(chords_here):
                item = SheetChord(root, quality, bass, txt, line_no)
                if out and (out[-1].root, out[-1].quality, out[-1].bass) == (root, quality, bass) and i > 0:
                    continue
                out.append(item)
            line_no += 1
        if len(out) > MAX_CHORDS:
            raise EngineError("the chord sheet has too many chords", "input", "analyse")
    return out, capo


# --- alignment --------------------------------------------------------------------------------

def emission(seq: list[SheetChord], chroma: np.ndarray, bass: np.ndarray | None, shift: int) -> np.ndarray:
    """(len(seq), frames): how well each chord of the sheet, moved `shift` semitones, fits each
    frame (the recogniser's score: cosine with the chord's template, a bass bonus)."""
    norm = chroma / np.maximum(np.linalg.norm(chroma, axis=0, keepdims=True), 1e-9)
    b = bass / np.maximum(bass.max(axis=0, keepdims=True), 1e-9) if bass is not None else None
    cache: dict = {}
    rows = []
    for c in seq:
        key = (c.root, c.quality)
        if key not in cache:
            if c.root is None:
                cache[key] = np.full(chroma.shape[1], NO_CHORD_SCORE)
            else:
                root = (c.root + shift) % 12
                row = chords.template(root, chords.INTERVALS[c.quality]) @ norm
                if b is not None:
                    row = row + chords.BASS_WEIGHT * b[root]
                cache[key] = row
        rows.append(cache[key])
    return np.array(rows)


def viterbi_sheet(emit: np.ndarray, line_starts: np.ndarray, line_ends: np.ndarray,
                  silent: np.ndarray) -> tuple[list[int], float]:
    """Best path through the sheet. States: 0 = before the sheet ("no chord"), 1..K = the
    sheet's chords, K + 1 = after it. Each frame: stay, move to the next chord, or (from the
    last chord of a line) go to the first chord of any line. Silent frames say nothing."""
    k, n = emit.shape
    e = np.vstack([np.full((1, n), NO_CHORD_SCORE), emit, np.full((1, n), NO_CHORD_SCORE)])
    e[:, silent] = 0.0
    s = k + 2
    neg = -1e18
    best = np.full(s, neg)
    best[0] = e[0, 0]
    best[1] = e[1, 0]
    back = np.zeros((s, n), dtype=np.int32)
    starts = line_starts + 1
    ends = line_ends + 1
    idx = np.arange(s)
    for f in range(1, n):
        stay = best
        move = np.full(s, neg)
        move[1:] = best[:-1] - CHANGE_PENALTY
        move_from = idx - 1
        # Back (or ahead) to the start of a line, from the last chord of a line.
        j = int(ends[np.argmax(best[ends])]) if len(ends) else 0
        jump_val = best[j] - JUMP_PENALTY
        jump = np.full(s, neg)
        jump[starts] = jump_val
        cand = np.stack([stay, move, jump])
        choice = np.argmax(cand, axis=0)
        new = cand[choice, idx]
        back[:, f] = np.where(choice == 0, idx, np.where(choice == 1, move_from, j))
        best = new + e[:, f]
    # The path may end before the sheet ends (a song cut short) but ends after its last line
    # are preferred: end on any state.
    last = int(np.argmax(best))
    total = float(best[last])
    path = [last]
    for f in range(n - 1, 0, -1):
        path.append(int(back[path[-1], f]))
    return path[::-1], total


@dataclass
class Alignment:
    segments: list[dict]
    shift: int  # semitones the sheet was moved (capo or key)
    fit: float  # mean score per beat
    used: int  # how many of the sheet's chords were placed


def align(seq: list[SheetChord], chroma: np.ndarray, level: np.ndarray, edges: np.ndarray,
          bass: np.ndarray | None, capo: int = 0, find_key: bool = True) -> Alignment:
    """The sheet's chords on the frames between `edges` (from chords.Features.per_frame)."""
    if not seq:
        raise EngineError("no chords were found in the sheet", "input", "analyse")
    silent = chords.silent_frames(level)
    lines = np.array([c.line for c in seq])
    starts = np.array([0] + [i for i in range(1, len(seq)) if lines[i] != lines[i - 1]])
    ends = np.array([i - 1 for i in starts[1:]] + [len(seq) - 1])
    tried = {}
    shifts = range(12) if find_key else [capo % 12]
    for shift in shifts:
        path, total = viterbi_sheet(emission(seq, chroma, bass, shift), starts, ends, silent)
        tried[shift] = (total / max(1, len(path)), path)
    written = capo % 12
    shift = max(tried, key=lambda s: tried[s][0])
    if tried[shift][0] < tried[written][0] + KEEP_AS_WRITTEN:
        shift = written
    fit, path = tried[shift]
    segments: list[dict] = []
    for f, state in enumerate(path):
        start, end = float(edges[f]), float(edges[f + 1])
        if state == 0 or state == len(seq) + 1 or silent[f] or seq[state - 1].root is None:
            root = quality = bass_pc = None
            label = "N"
            index = None
        else:
            c = seq[state - 1]
            root, quality = (c.root + shift) % 12, c.quality
            bass_pc = (c.bass + shift) % 12 if c.bass is not None else None
            label = c.text if shift == 0 else chords.chord_label(root, quality, "b" in c.text[1:2], bass_pc)
            index = state - 1
        if segments and segments[-1]["label"] == label and segments[-1].get("sheet_index") == index:
            segments[-1]["end"] = round(end, 3)
            continue
        seg = {"start": round(start, 3), "end": round(end, 3), "root": root, "quality": quality, "label": label}
        if bass_pc is not None:
            seg["bass"] = bass_pc
        if index is not None:
            seg["sheet_index"] = index
        segments.append(seg)
    used = len({s["sheet_index"] for s in segments if "sheet_index" in s})
    return Alignment(segments, shift, round(float(fit), 4), used)


def key_of(segments: list[dict]) -> dict | None:
    key = chords.chord_line_key(segments)
    return {k: key[k] for k in ("tonic", "mode", "label")} if key else None


def run_sheet(run_dir: Path, sheet_path: Path, reporter: common.PlayAlongReporter) -> Path:
    """`chords --sheet <file>`: writes `<run>/playalong/chord-sheet.json` (CONTRACT.md); the
    recognised `chords.json` is left as it is."""
    t0 = time.perf_counter()
    reporter.update("start", 0, "Reading the chord sheet")
    run = common.load_run(run_dir)
    try:
        text = Path(sheet_path).read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        raise EngineError(f"could not read the chord sheet: {exc}", "input", "start") from exc
    seq, capo = parse(text)
    if not seq:
        raise EngineError("no chords were found in the sheet", "input", "analyse")
    reporter.update("analyse", 0, "Finding the beat")
    beats = common.run_beats(run)
    duration = run.duration_s or len(common.load_mono(run, run.stem_names)) / common.ANALYSIS_SR
    reporter.update("analyse", 0.3, f"Listening for the sheet's {len(seq)} chords")
    stems = chords.harmonic_stems(run)
    feats = chords.extract(run, stems, beats, duration)
    edges = chords.frame_edges(beats, duration)
    chroma, level, bass = feats.per_frame(edges)
    reporter.update("analyse", 0.7, "Lining the chords up with the song")
    result = align(seq, chroma, level, edges, bass, capo)
    payload = common.header("chord_sheet") | {
        "method": "sheet-hmm/1",
        "capo": capo,
        "shift": result.shift,
        "fit": result.fit,
        "sheet_chords": len(seq),
        "placed": result.used,
        # The key of the placed chords, and how the sheet spells them (its own accidentals).
        "key": key_of(result.segments),
        "spelling": "flats" if any(len(c["label"]) > 1 and c["label"][1] == "b" for c in result.segments) else "sharps",
        "beats": beats,
        "duration_s": duration,
        "chords": result.segments,
        "timings": {"analyse_s": round(time.perf_counter() - t0, 2)},
    }
    reporter.update("write", 0, "Writing the lined-up chords")
    path = common.write_json(run.out_path("chord-sheet.json"), payload)
    reporter.update("write", 1, f"{result.used} of the sheet's {len(seq)} chords placed")
    return path
