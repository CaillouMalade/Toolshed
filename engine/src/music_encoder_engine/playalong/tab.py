"""`tab`: a draft tab for the guitar or the bass part of a finished run.

Notes come from Basic Pitch on the part's stem (transcribe.py), positions from the playability
rule (fretting.py). The result is a draft: the transcription misses and invents notes, and the
fingering is one plausible choice, not the one the player used.
"""

from __future__ import annotations

import time
from pathlib import Path

from ..errors import EngineError
from . import common
from .fretting import INSTRUMENTS, Instrument, Note, assign, hand_travel
from .transcribe import BASIC_PITCH_TAG, SAMPLE_RATE, load_session, transcribe

# Notes shorter than this, or quieter than this (Basic Pitch's 0..1 amplitude), are dropped:
# on separated stems they are mostly bleed from other parts (justification: engine.md 16.3).
MIN_NOTE_S = 0.06
MIN_VELOCITY = {"guitar": 0.25, "bass": 0.3}
# The bass is mostly one note at a time: keep at most this many notes per event.
MAX_POLYPHONY = {"guitar": 6, "bass": 2}
# Overtones heard as notes: a note 12, 19, 24 or 28 semitones (harmonics 2 to 5) above a note
# starting with it, and much quieter than it, is that note's overtone, not a note played.
# Measured on generated riffs (tuning seeds, not the reported ones): such false notes had
# about 0.55 of the real note's amplitude, real notes in octaves about 1.0.
HARMONIC_INTERVALS = (12, 19, 24, 28)
HARMONIC_GHOST_RATIO = 0.7
SAME_ONSET_S = 0.05

STRING_NAMES = {"guitar": ["E", "A", "D", "G", "B", "e"], "bass": ["E", "A", "D", "G"]}


def stem_for(run: common.Run, part: str) -> str:
    """The stem to transcribe: the part's own stem when the model made one, else `other`
    (four-stem models put the guitar there)."""
    names = run.stem_names
    if part in names:
        return part
    if part == "guitar" and "other" in names:
        return "other"
    raise EngineError(f"this track has no {part} part to transcribe (its parts: {', '.join(names)})",
                      "input", "start")


def drop_overtones(notes: list[Note]) -> list[Note]:
    """Remove notes that are a quieter overtone of a note starting at the same time."""
    import bisect

    ordered = sorted(notes, key=lambda n: n.start)
    starts = [n.start for n in ordered]
    out = []
    for n in ordered:
        lo = bisect.bisect_left(starts, n.start - SAME_ONSET_S)
        hi = bisect.bisect_right(starts, n.start + SAME_ONSET_S)
        ghost = any(m is not n and n.midi - m.midi in HARMONIC_INTERVALS
                    and n.velocity < HARMONIC_GHOST_RATIO * m.velocity for m in ordered[lo:hi])
        if not ghost:
            out.append(n)
    return out


def filter_notes(notes: list[Note], part: str) -> list[Note]:
    kept = [n for n in notes if n.end - n.start >= MIN_NOTE_S and n.velocity >= MIN_VELOCITY[part]]
    kept = drop_overtones(kept)
    limit = MAX_POLYPHONY[part]
    if limit >= 6:
        return kept
    # Keep the loudest `limit` notes of any group starting together.
    from .fretting import group_events

    out: list[Note] = []
    for ev in group_events(kept):
        out.extend(sorted(ev, key=lambda n: -n.velocity)[:limit])
    return sorted(out, key=lambda n: (n.start, n.midi))


def build_tab(notes: list[Note], inst: Instrument, part: str) -> tuple[list[dict], dict]:
    placed, dropped = assign(notes, inst)
    out = [{"start": round(p.start, 3), "end": round(p.end, 3), "midi": p.midi, "string": p.string,
            "fret": p.fret, "velocity": round(p.velocity, 3)} for p in placed]
    frets = [p.fret for p in placed]
    stats = {"notes": len(placed), "dropped": dropped,
             "hand_travel_frets": round(hand_travel(placed), 1),
             "highest_fret": max(frets) if frets else None}
    return out, stats


def run_tab(run_dir: Path, part: str, reporter: common.PlayAlongReporter) -> Path:
    if part not in INSTRUMENTS:
        raise EngineError(f"unknown part {part!r}: use guitar or bass", "input", "start")
    t0 = time.perf_counter()
    reporter.update("start", 0, f"Building a {part} tab")
    run = common.load_run(run_dir)
    stem = stem_for(run, part)
    inst = INSTRUMENTS[part]

    reporter.update("load_model", 0, "Loading the note transcription model")
    session = load_session(lambda f, m: reporter.update("load_model", f, m))
    reporter.update("load_model", 1, "Note transcription model ready")
    t_load = time.perf_counter()

    reporter.update("analyse", 0, f"Reading the {stem} part")
    audio = common.load_mono(run, [stem], SAMPLE_RATE)
    raw = transcribe(audio, session, inst.lowest, inst.highest,
                     progress=lambda f: reporter.update("analyse", 0.05 + 0.75 * f, "Listening for notes"))
    notes = filter_notes(raw, part)
    reporter.update("analyse", 0.85, f"{len(notes)} notes found; choosing strings and frets")
    tab, stats = build_tab(notes, inst, part)
    reporter.update("analyse", 0.9, "Finding the beat")
    mix = common.load_mono(run, run.stem_names)
    beats = common.beat_times(mix)
    t_analyse = time.perf_counter()

    payload = common.header("tab") | {
        "part": part,
        "stem": stem,
        "draft": True,
        "instrument": {"name": inst.name, "tuning": list(inst.tuning), "string_names": STRING_NAMES[part],
                       "frets": inst.frets, "tuning_name": "standard"},
        "transcriber": {"name": "basic-pitch", "version": BASIC_PITCH_TAG, "licence": "Apache-2.0"},
        "notes": tab,
        "beats": beats,
        "tempo_bpm": run.tempo_bpm,
        "duration_s": run.duration_s,
        "stats": stats | {"raw_notes": len(raw)},
        "timings": {"load_model_s": round(t_load - t0, 2), "analyse_s": round(t_analyse - t_load, 2)},
    }
    reporter.update("write", 0, "Writing the tab")
    path = common.write_json(run.out_path(f"tab-{part}.json"), payload)
    reporter.update("write", 1, f"{stats['notes']} notes in the tab")
    return path
