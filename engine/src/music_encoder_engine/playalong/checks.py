"""Checks of the play-along outputs against CONTRACT.md ("Play along"), for the tests and the
end-to-end scripts. Each returns a list of problems (empty = conforms)."""

from __future__ import annotations

import json

from .common import STAGES

NUMBER = (int, float)
EVENTS = {"progress", "done", "error"}


def check_events(lines: list[str]) -> list[str]:
    problems: list[str] = []
    last = -1.0
    events = []
    for i, line in enumerate(lines):
        try:
            ev = json.loads(line)
        except ValueError:
            problems.append(f"line {i + 1} is not JSON")
            continue
        events.append(ev)
        for key, kind in (("event", str), ("stage", str), ("percent", NUMBER), ("message", str)):
            if not isinstance(ev.get(key), kind):
                problems.append(f"line {i + 1}: {key} missing or of the wrong type")
        if ev.get("event") not in EVENTS:
            problems.append(f"line {i + 1}: unknown event {ev.get('event')!r}")
        if ev.get("stage") not in STAGES:
            problems.append(f"line {i + 1}: unknown stage {ev.get('stage')!r}")
        pct = ev.get("percent")
        if isinstance(pct, NUMBER):
            if pct < last:
                problems.append(f"line {i + 1}: percent went back from {last} to {pct}")
            last = max(last, pct)
    if not events:
        return problems + ["no events"]
    final = [e for e in events if e.get("event") in ("done", "error")]
    if len(final) != 1 or events[-1] is not final[0]:
        problems.append("the stream must end with exactly one done or error event")
    elif final[0]["event"] == "done" and not isinstance(final[0].get("result_path"), str):
        problems.append("done without result_path")
    elif final[0]["event"] == "error" and not isinstance(final[0].get("error_type"), str):
        problems.append("error without error_type")
    return problems


def _header(obj: dict, kind: str) -> list[str]:
    problems = []
    if obj.get("schema_version") != 1:
        problems.append("schema_version must be 1")
    if obj.get("kind") != kind:
        problems.append(f"kind must be {kind!r}")
    return problems


def _times(items: list, what: str, keys=("start", "end")) -> list[str]:
    problems = []
    prev = -1.0
    for i, it in enumerate(items):
        if not all(isinstance(it.get(k), NUMBER) for k in keys):
            problems.append(f"{what}[{i}]: start/end missing")
            continue
        if it["end"] < it["start"]:
            problems.append(f"{what}[{i}]: ends before it starts")
        if it["start"] < prev - 1e-6:
            problems.append(f"{what}[{i}]: not sorted by start")
        prev = it["start"]
    return problems


# Every quality chords.json may hold (chords.INTERVALS; maj, min and 5 before chords v2).
CHORD_QUALITIES = ("maj", "min", "5", "7", "maj7", "min7", "sus2", "sus4", "dim", "aug", "maj6", "min6", "dim7",
                   "hdim7", "minmaj7")


def check_chords(obj: dict) -> list[str]:
    problems = _header(obj, "chords")
    chords = obj.get("chords")
    if not isinstance(chords, list):
        return problems + ["chords must be a list"]
    problems += _times(chords, "chords")
    for i, c in enumerate(chords):
        if c.get("label") == "N":
            if c.get("root") is not None or c.get("quality") is not None:
                problems.append(f"chords[{i}]: N has a root or quality")
        elif not (isinstance(c.get("root"), int) and 0 <= c["root"] < 12 and c.get("quality") in CHORD_QUALITIES):
            problems.append(f"chords[{i}]: root 0-11 and a known quality needed")
        elif "bass" in c and not (isinstance(c["bass"], int) and 0 <= c["bass"] < 12 and c["bass"] != c["root"]):
            problems.append(f"chords[{i}]: bass must be a pitch class other than the root")
    if obj.get("spelling") not in ("sharps", "flats"):
        problems.append("spelling must be sharps or flats")
    if not isinstance(obj.get("beats"), list):
        problems.append("beats must be a list")
    return problems


def check_tab(obj: dict) -> list[str]:
    problems = _header(obj, "tab")
    inst = obj.get("instrument") or {}
    tuning = inst.get("tuning")
    if obj.get("part") not in ("guitar", "bass") or not isinstance(tuning, list):
        return problems + ["part and instrument.tuning needed"]
    if obj.get("draft") is not True:
        problems.append("draft must be true")
    notes = obj.get("notes")
    if not isinstance(notes, list):
        return problems + ["notes must be a list"]
    problems += _times(notes, "notes")
    for i, n in enumerate(notes):
        s, f, m = n.get("string"), n.get("fret"), n.get("midi")
        if not (isinstance(s, int) and 0 <= s < len(tuning) and isinstance(f, int) and 0 <= f <= inst.get("frets", 24)):
            problems.append(f"notes[{i}]: string or fret out of range")
        elif tuning[s] + f != m:
            problems.append(f"notes[{i}]: string {s} fret {f} does not play MIDI {m}")
    return problems


def check_drums(obj: dict) -> list[str]:
    problems = _header(obj, "drums")
    drums = obj.get("drums")
    if not isinstance(drums, list) or not drums:
        return problems + ["drums must be a non-empty list"]
    if obj.get("draft") is not True:
        problems.append("draft must be true")
    grid = obj.get("grid")
    if not isinstance(grid, list) or any(not isinstance(b, NUMBER) for b in grid):
        return problems + ["grid must be a list of times"]
    if any(b2 <= b1 for b1, b2 in zip(grid, grid[1:])):
        problems.append("grid must be increasing")
    sub, per_bar, down = obj.get("subdivision"), obj.get("beats_per_bar"), obj.get("downbeat")
    if not (isinstance(sub, int) and sub > 0 and isinstance(per_bar, int) and per_bar > 0
            and isinstance(down, int) and 0 <= down < per_bar):
        problems.append("subdivision, beats_per_bar and downbeat (0..beats_per_bar-1) needed")
        sub = None
    if obj.get("bars_from") not in ("description", "mix", "assumed"):
        problems.append("bars_from must be description, mix or assumed")
    hits = obj.get("hits")
    if not isinstance(hits, list):
        return problems + ["hits must be a list"]
    prev = -1.0
    last_step = (len(grid) - 1) * sub if sub and grid else None
    for i, h in enumerate(hits):
        t, step, vel = h.get("t"), h.get("step"), h.get("velocity")
        if not isinstance(t, NUMBER) or h.get("drum") not in drums:
            problems.append(f"hits[{i}]: t and a drum of `drums` needed")
            continue
        if t < prev - 1e-6:
            problems.append(f"hits[{i}]: not sorted by t")
        prev = t
        if not (isinstance(vel, NUMBER) and 0 <= vel <= 1):
            problems.append(f"hits[{i}]: velocity 0..1 needed")
        if last_step is not None and not (isinstance(step, int) and 0 <= step <= last_step):
            problems.append(f"hits[{i}]: step outside the grid")
    return problems


def check_lyrics(obj: dict) -> list[str]:
    problems = _header(obj, "lyrics")
    if obj.get("source") not in ("lrclib", "lrclib_timed", "transcribed"):
        problems.append("source must be lrclib, lrclib_timed or transcribed")
    lines = obj.get("lines")
    if not isinstance(lines, list):
        return problems + ["lines must be a list"]
    problems += _times(lines, "lines")
    for i, ln in enumerate(lines):
        if not isinstance(ln.get("text"), str):
            problems.append(f"lines[{i}]: text missing")
        words = ln.get("words")
        if words is not None:
            problems += _times(words, f"lines[{i}].words")
    return problems
