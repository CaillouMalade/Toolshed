"""`tab`: a draft tab for the guitar or the bass part of a finished run.

Notes come from Basic Pitch on the part's stem (transcribe.py), positions from the playability
rule (fretting.py). The result is a draft: the transcription misses and invents notes, and the
fingering is one plausible choice, not the one the player used.
"""

from __future__ import annotations

import os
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


def stem_for(run: common.Run, part: str, source: str = "auto") -> str:
    """Prefer a usable dedicated track. Other is a fallback, never proof of a guitar."""
    names = run.stem_names
    if part == "guitar":
        if source == "mix" or (source in ("guitar", "other") and source in names):
            return source
        if source == "auto":
            own = next((s for s in run.stems if s["name"] == part), None)
            if own is None and "other" in names:
                return "other"
            weak = not run.stem_present(part) or (own or {}).get("energy_share", 1) < 0.001
            if weak and any(s["name"] == "other" and s.get("present", True)
                            and s.get("energy_share", 1) >= 0.01 for s in run.stems):
                return "other"
            # Some separators put nearly all the pitched accompaniment into Piano.
            # In that case try the summed parts. Never route a drums/bass-only mix
            # to the guitar transcriber just because Guitar was silent.
            if weak and any(s["name"] == "piano" and s.get("energy_share", 0) > .5 for s in run.stems):
                return "mix"
    if source != "auto":
        raise EngineError(f"cannot use {source} for the {part} tab", "input", "start")
    if part in names:
        return part
    raise EngineError(f"this track has no {part} part to transcribe (its parts: {', '.join(names)})",
                      "input", "start")


def has_attacks(audio) -> bool:
    """Guard Auto against a sustained pad in Other. Never gate an explicit choice.

    Require several clear attacks (6 dB rises in 40 ms, above the noise floor).
    Short clips get a proportionally smaller requirement. This is a heuristic,
    not instrument recognition. A quiet or legato part may need manual selection.
    """
    import numpy as np

    width = round(.04 * SAMPLE_RATE)
    frames = len(audio) // width
    if frames < 2:
        return False
    power = np.mean(audio[:frames * width].reshape(frames, width) ** 2, axis=1)
    rises = (power[1:] > 4 * power[:-1]) & (power[1:] > .02 * power.max())
    return np.count_nonzero(rises) >= min(6, max(1, round(frames * .04 / 2)))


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


def build_tab(notes: list[Note], inst: Instrument, part: str, *, acoustic_audio=None) -> tuple[list[dict], dict]:
    if acoustic_audio is None:
        placed, dropped = assign(notes, inst)
    else:
        from .acoustic import place
        placed = place(notes, acoustic_audio)
        dropped = len(notes) - len(placed)
    out = [{"start": round(p.start, 3), "end": round(p.end, 3), "midi": p.midi, "string": p.string,
            "fret": p.fret, "velocity": round(p.velocity, 3)} for p in placed]
    frets = [p.fret for p in placed]
    stats = {"notes": len(placed), "dropped": dropped,
             "hand_travel_frets": round(hand_travel(placed), 1),
             "highest_fret": max(frets) if frets else None}
    return out, stats


def preserve_unreadable(path: Path, part: str) -> None:
    """Never replace an unreadable or newer draft without preserving the original bytes."""
    import json
    import math
    import shutil
    import uuid

    from .checks import check_tab

    def number(value):
        return type(value) in (int, float) and math.isfinite(value)

    try:
        with path.open("rb") as old:
            try:
                # Apply the same file size limit as the desktop reader before parsing.
                if path.stat().st_size > 20 * 1024 * 1024:
                    raise ValueError("oversized tab")
                saved = json.load(old)
                inst = saved["instrument"]
                stats = saved["stats"]
                highest = stats["highest_fret"]
                if (not check_tab(saved) and type(saved["schema_version"]) is int and saved.get("part") == part
                        and isinstance(saved.get("stem"), str) and saved["stem"]
                        and isinstance(inst["string_names"], list)
                        and len(inst["string_names"]) == len(inst["tuning"]) == len(STRING_NAMES[part])
                        and all(isinstance(name, str) for name in inst["string_names"])
                        and all(type(m) is int and 0 <= m <= 127 for m in inst["tuning"])
                        and type(inst["frets"]) is int and 0 <= inst["frets"] <= 36
                        and type(stats["notes"]) is int and stats["notes"] == len(saved["notes"])
                        and (highest is None or type(highest) is int and 0 <= highest <= inst["frets"])
                        and isinstance(saved["beats"], list) and all(map(number, saved["beats"]))
                        and all(all(type(n[k]) is int for k in ("string", "fret", "midi"))
                                and all(number(n[k]) for k in ("start", "end", "velocity"))
                                and n["end"] > n["start"] >= 0 and 0 <= n["velocity"] <= 1 for n in saved["notes"])
                        and number(saved["duration_s"]) and saved["duration_s"] > 0):
                    return
            except (ValueError, AttributeError, KeyError, TypeError, RecursionError, IndexError, OverflowError):
                pass
            old.seek(0)
            backup = path.with_suffix(f".{uuid.uuid4().hex}.bak")
            with backup.open("xb") as target:
                shutil.copyfileobj(old, target)
    except FileNotFoundError:
        if not path.exists():
            return
        raise
    except OSError as exc:
        raise EngineError(f"cannot preserve the existing tab: {exc}", "io", "write") from exc


def run_tab(run_dir: Path, part: str, reporter: common.PlayAlongReporter, source: str = "auto") -> Path:
    if part not in INSTRUMENTS:
        raise EngineError(f"unknown part {part!r}: use guitar or bass", "input", "start")
    t0 = time.perf_counter()
    reporter.update("start", 0, f"Building a {part} tab")
    run = common.load_run(run_dir)
    stem = stem_for(run, part, source)
    inst = INSTRUMENTS[part]

    reporter.update("load_model", 0, "Loading the note transcription model")
    session = load_session(lambda f, m: reporter.update("load_model", f, m))
    reporter.update("load_model", 1, "Note transcription model ready")
    t_load = time.perf_counter()

    reporter.update("analyse", 0, f"Reading the {stem} part")
    audio = common.load_mono(run, run.stem_names if stem == "mix" else [stem], SAMPLE_RATE)
    # Normalisation can turn tiny leaks into convincing-looking notes. Do not
    # spend inference time on them. Explicit choices always bypass the guard.
    skip = False
    if source == "auto" and part == "guitar" and "guitar" in run.stem_names:
        if stem in ("other", "mix"):
            skip = not has_attacks(audio)
        elif not run.stem_present(stem):
            skip = any(s["name"] == stem and s.get("energy_share", 1) < .001 for s in run.stems)
    raw = [] if skip else transcribe(audio, session, inst.lowest, inst.highest,
                                    progress=lambda f: reporter.update("analyse", 0.05 + 0.75 * f, "Listening for notes"))
    notes = filter_notes(raw, part)
    reporter.update("analyse", 0.85, f"{len(notes)} notes found; choosing strings and frets")
    if notes and part == "guitar" and stem in ("guitar", "other") and os.getenv("TOOLSHED_ACOUSTIC") == "1":
        from .acoustic import SR
        tab, stats = build_tab(notes, inst, part, acoustic_audio=common.load_mono(run, [stem], SR))
        stats["placement"] = "acoustic-v1"
    else:
        tab, stats = build_tab(notes, inst, part)
    reporter.update("analyse", 0.9, "Finding the beat")
    beats = common.run_beats(run)
    t_analyse = time.perf_counter()

    payload = run.header("tab") | {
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
    target = run.out_path(f"tab-{part}.json")
    preserve_unreadable(target, part)
    path = common.write_json(target, payload)
    reporter.update("write", 1, f"{stats['notes']} notes in the tab")
    return path
