"""Verse, chorus and the rest: where the song's sections are, for jumping and looping.

No model (the structure models with published weights, such as allin1, are licensed for
non-commercial use only). The sections come from what is already known about the track:

1. **Synced lyrics** (the best clue). A chorus is the lines that come back: every line whose
   words are sung again elsewhere is "repeated". Runs of repeated lines, and runs of the others,
   cut by a long pause (a stanza gap), are blocks; repeated blocks with the same lines form a
   group, and the largest group that comes back at least twice is the Chorus. The other sung
   blocks are Verses, or a Bridge when one comes after the second chorus, before a last one, on
   chords the verses do not use.
2. **The vocal part.** A stretch of at least GAP_BARS bars with no singing is an Intro (before the
   first sung line), an Outro (after the last) or an Instrumental (between two). "No singing"
   is relative: the vocal part at least UNSUNG_DB quieter than in the sung lines, since a
   separation leaves some of the band in it. A block ends where the voice drops to that level,
   even when the word times hold its last word on (they can, over an instrumental, when the
   band bleeds into the vocal part).
3. **The chords**, for the bridge (above).

Without timed lyrics (synced, or transcribed) there are no sections. An attempt from the sound
alone (4-bar phrases grouped by their chords, the louder group the chorus) labelled 4 of 9
generated test songs, and found under a third of their section starts within a beat
(docs/justification/engine.md, section 22.4): guessing, so it was left out.

When the lyrics give no chorus that comes back, or there are none, the sections are
said to be unsure (`confident: false`) and the app shows none: no labels beat wrong ones.
Section edges are moved to the nearest bar line (bars of 4 beats, their first beat the one that
most chord changes land on).
"""

from __future__ import annotations

import re
import sys
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np

from . import common

GAP_BARS = 2  # a stretch with no singing this long between sung blocks is its own section
STANZA_GAP_S = 3.0  # a pause this long between two sung lines starts a new block
LINE_SIMILAR = 0.85  # two lines with this share of their words in common, in order, are the same line
BLOCK_SIMILAR = 0.5  # two repeated blocks sharing this share of their lines are the same part
UNSUNG_DB = 8.0  # a gap is unsung when the vocal part is this much quieter there than in the lines
# A bridge shares less than this of its chords with every verse. Half of them (two chords of
# four) is still a bridge: the margin is for where the singing is heard to stop.
BRIDGE_CHORDS = 0.55
LABELS = ("Intro", "Verse", "Chorus", "Bridge", "Instrumental", "Outro")


# ---------- the grid ----------

def bar_starts(beats: list[float], chords: list[dict]) -> list[float]:
    """The first beat of every bar: beats taken 4 by 4, from the phase most chord changes land on."""
    if len(beats) < 4:
        return list(beats)
    changes = [c["start"] for c in chords if c.get("label") not in (None, "N")]
    b = np.asarray(beats)
    scores = []
    for phase in range(4):
        downs = b[phase::4]
        scores.append(sum(1 for t in changes if downs.size and np.min(np.abs(downs - t)) < 0.12))
    phase = int(np.argmax(scores))
    downs = [float(t) for t in b[phase::4]]
    # The beat tracker often misses the first beat or two: the bars go back to the song's start.
    bar = float(np.median(np.diff(downs))) if len(downs) > 1 else 4 * float(np.median(np.diff(b)))
    while downs[0] - bar > -bar / 2:
        downs.insert(0, max(0.0, downs[0] - bar))
    return downs


def snap(t: float, grid: list[float], tolerance: float) -> float:
    """`t` moved to the nearest grid time within `tolerance`, else left as it is."""
    if not grid:
        return t
    g = np.asarray(grid)
    i = int(np.argmin(np.abs(g - t)))
    return float(g[i]) if abs(g[i] - t) <= tolerance else t


# ---------- lyrics ----------

def norm_line(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", text.lower())).strip()


def _canonical(keys: list[str]) -> list[int]:
    """For each line, the index of the first line it is the same as (fuzzy: a word sung
    differently, a typo in the published lyrics)."""
    canon: list[int] = []
    for i, k in enumerate(keys):
        same = next((canon[j] for j in range(i) if keys[j] == k or SequenceMatcher(None, keys[j].split(), k.split()).ratio() >= LINE_SIMILAR), i)
        canon.append(same)
    return canon


def sung_end(line: dict) -> float:
    """Where the singing of a line stops: its last word's end when the words are timed (synced
    lyrics give a line's `end` as the next line's start, over any instrumental between)."""
    words = line.get("words") or []
    return float(words[-1]["end"]) if words else float(line["end"])


def lyric_blocks(lines: list[dict]) -> list[dict]:
    """Sung lines in blocks: [{start, end, lines: [canonical ids], repeated}]."""
    sung = [ln for ln in lines if norm_line(ln.get("text", ""))]
    if not sung:
        return []
    canon = _canonical([norm_line(ln["text"]) for ln in sung])
    counts = Counter(canon)
    rep = [counts[c] >= 2 for c in canon]
    blocks: list[dict] = []
    cur: list[int] = [0]

    def close() -> None:
        first, last = sung[cur[0]], sung[cur[-1]]
        blocks.append({"start": float(first["start"]), "end": sung_end(last), "lines": [canon[i] for i in cur],
                       "repeated": rep[cur[0]]})

    for i in range(1, len(sung)):
        gap = float(sung[i]["start"]) - sung_end(sung[i - 1])
        restart = rep[i] and len(cur) >= 2 and canon[i] == canon[cur[0]]
        if gap >= STANZA_GAP_S or rep[i] != rep[i - 1] or restart:
            close()
            cur = [i]
        else:
            cur.append(i)
    close()
    return blocks


def _jaccard(a: list[int], b: list[int]) -> float:
    sa, sb = set(a), set(b)
    return len(sa & sb) / max(1, len(sa | sb))


def chorus_blocks(blocks: list[dict]) -> set[int]:
    """Indices of the blocks of the chorus: the largest group of repeated blocks (by sung time)
    that comes back at least twice, with at least two lines a time; empty when there is none."""
    groups: list[list[int]] = []
    for i, b in enumerate(blocks):
        if not b["repeated"]:
            continue
        for g in groups:
            if _jaccard(blocks[g[0]]["lines"], b["lines"]) >= BLOCK_SIMILAR:
                g.append(i)
                break
        else:
            groups.append([i])
    best, best_time = set(), 0.0
    for g in groups:
        if len(g) < 2 or np.mean([len(blocks[i]["lines"]) for i in g]) < 2:
            continue
        time = sum(blocks[i]["end"] - blocks[i]["start"] for i in g)
        if time > best_time:
            best, best_time = set(g), time
    return best


# ---------- chords and sound ----------

def chord_share(chords: list[dict], start: float, end: float) -> dict[str, float]:
    """How much of [start, end) each chord takes, as shares."""
    out: dict[str, float] = {}
    for c in chords:
        label = c.get("label")
        if not label or label == "N":
            continue
        overlap = min(end, c["end"]) - max(start, c["start"])
        if overlap > 0:
            out[label] = out.get(label, 0.0) + overlap
    total = sum(out.values()) or 1.0
    return {k: v / total for k, v in out.items()}


def share_overlap(a: dict[str, float], b: dict[str, float]) -> float:
    return sum(min(a.get(k, 0.0), b.get(k, 0.0)) for k in set(a) | set(b))


def vocal_levels(run: common.Run, beats: list[float], sr: int = common.ANALYSIS_SR) -> np.ndarray | None:
    """Per beat, the loudness of the vocal part in dB; None without a vocal part."""
    if not beats or not run.stem_present("vocals"):
        return None
    mono = common.load_mono(run, ["vocals"], sr)
    step = beats[-1] - beats[-2] if len(beats) > 1 else 0.5
    edges = np.append(np.asarray(beats, float), beats[-1] + step)
    out = []
    for a, b in zip(edges[:-1], edges[1:]):
        x = mono[int(a * sr):max(int(a * sr) + 1, int(b * sr))]
        out.append(20 * np.log10(float(np.sqrt(np.mean(x ** 2))) + 1e-6) if x.size else -120.0)
    return np.asarray(out)


def _level(beats: list[float], vocal_db: np.ndarray, spans: list[tuple[float, float]]) -> float | None:
    idx = [i for i, b in enumerate(beats) if any(a <= b < e for a, e in spans)]
    return float(np.median(vocal_db[idx])) if idx else None


def _unsung(beats: list[float], vocal_db: np.ndarray | None, start: float, end: float, sung_db: float | None) -> bool:
    """Whether the vocal part is silent over [start, end): well below its level in the sung
    lines (a separation leaves some of the band in it, so "silent" is relative). True without a
    vocal part: the lyrics alone say nothing is sung there."""
    if vocal_db is None or sung_db is None:
        return True
    gap = _level(beats, vocal_db, [(start, end)])
    return gap is None or gap < sung_db - UNSUNG_DB


def _trim_end(beats: list[float], vocal_db: np.ndarray, start: float, end: float, sung_db: float) -> float:
    """`end` moved back to just after the last beat in [start, end) where the voice is still at
    sung level. Word times can run a held last word on over a following instrumental when the
    band bleeds into the vocal part; the vocal level says where the singing stopped."""
    step = beats[-1] - beats[-2] if len(beats) > 1 else 0.5
    ends = [*beats[1:], beats[-1] + step]
    # Only beats heard wholly inside the span: the one that straddles its end hears the next line.
    inside = [i for i, b in enumerate(beats) if start <= b and ends[i] <= end]
    loud = [i for i in inside if vocal_db[i] >= sung_db - UNSUNG_DB]
    # Moved only over beats heard quiet: the words' own end stands while the voice lasts to it.
    if not loud or loud[-1] == inside[-1]:
        return end
    return min(end, ends[loud[-1]])


def _timeline(sung_spans: list[tuple[float, float, str | None]], duration: float, bars: list[float],
              beats: list[float], vocal_db: np.ndarray | None) -> list[dict]:
    """Sung spans (start, end, label) in order to sections covering the song: their starts on
    bar lines, a long unsung gap between them its own section."""
    bar = float(np.median(np.diff(bars))) if len(bars) > 1 else 2.0
    gap_s = GAP_BARS * bar
    # Synced lyrics can be timed for a longer version of the song (lrclib.net, an album cut
    # against a radio edit): lines after the end start no section, and none runs past it.
    sung_spans = [(max(0.0, a), min(e, duration), lab) for a, e, lab in sung_spans if a < duration]
    if not sung_spans:
        return []
    sung_db = _level(beats, vocal_db, [(a, e) for a, e, _ in sung_spans]) if vocal_db is not None else None
    if vocal_db is not None and sung_db is not None:
        sung_spans = [(a, _trim_end(beats, vocal_db, a, e, sung_db), lab) for a, e, lab in sung_spans]
    out: list[dict] = []
    for i, (start, end, label) in enumerate(sung_spans):
        start = snap(start, bars, bar / 2)
        prev_end = out[-1]["end"] if out else 0.0
        if i == 0 and start >= gap_s:
            out.append({"start": 0.0, "end": start, "label": "Intro"})
        elif i == 0:
            start = 0.0
        elif out and start - prev_end >= gap_s and _unsung(beats, vocal_db, prev_end, start, sung_db):
            out.append({"start": prev_end, "end": start, "label": "Instrumental"})
        elif out:
            out[-1]["end"] = start
        out.append({"start": start, "end": max(start, snap(end, bars, bar / 2)), "label": label})
    if out:
        if duration - out[-1]["end"] >= gap_s:
            out.append({"start": out[-1]["end"], "end": duration, "label": "Outro"})
        else:
            out[-1]["end"] = duration
    # One section for two of the same in a row (a double chorus, a verse and its refrain).
    merged: list[dict] = []
    for s in out:
        if merged and merged[-1]["label"] == s["label"] and s["label"] in ("Verse", "Chorus"):
            merged[-1]["end"] = s["end"]
        elif s["end"] > s["start"]:
            merged.append(dict(s))
    return [{"start": round(min(s["start"], duration), 3), "end": round(min(s["end"], duration), 3), "label": s["label"]}
            for s in merged if s["start"] < duration]


def from_lyrics(lines: list[dict], chords: list[dict], beats: list[float], bars: list[float], duration: float,
                vocal_db: np.ndarray | None) -> tuple[list[dict], bool]:
    blocks = lyric_blocks(lines)
    chorus = chorus_blocks(blocks)
    if not chorus:
        return [], False
    labels = ["Chorus" if i in chorus else "Verse" for i in range(len(blocks))]
    # A bridge: sung once, after the second chorus and before another, on other chords.
    chorus_order = sorted(chorus)
    if len(chorus_order) >= 3 and chords:
        verses = {i: chord_share(chords, blocks[i]["start"], blocks[i]["end"]) for i, lab in enumerate(labels) if lab == "Verse"}
        for i, mine in verses.items():
            if not (chorus_order[1] < i < chorus_order[-1]):
                continue
            others = [v for j, v in verses.items() if j != i]
            if mine and others and all(share_overlap(mine, v) < BRIDGE_CHORDS for v in others):
                labels[i] = "Bridge"
    spans = [(b["start"], b["end"], lab) for b, lab in zip(blocks, labels)]
    return _timeline(spans, duration, bars, beats, vocal_db), True


def find_sections(duration: float, beats: list[float], chords: list[dict], lines: list[dict] | None,
                  vocal_db: np.ndarray | None) -> dict:
    """{basis, confident, sections: [{start, end, label}]}: from the lyrics, with the vocal part
    and the chords; nothing when unsure."""
    bars = bar_starts(beats, chords)
    # Lines timed after the end of this recording (a longer cut's synced lyrics) are not heard:
    # they neither start a section nor make a line "come back".
    lines = [ln for ln in lines if ln["start"] < duration] if lines else lines
    if lines:
        sections, sure = from_lyrics(lines, chords, beats, bars, duration, vocal_db)
        if sure:
            return {"basis": "lyrics", "confident": True, "sections": sections}
    return {"basis": None, "confident": False, "sections": []}


def _read(path: Path, run: common.Run) -> dict | None:
    import json

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and data.get("stem_revision") == run.revision else None


def run_sections(run_dir: Path) -> Path | None:
    """Write `playalong/sections.json` from what the run folder has (the chords' beats, else the
    description's; the synced lyrics when they are timed by line). Called at the end of the
    chords and the lyrics commands; None when the run has no beats to put bars on."""
    run = common.load_run(Path(run_dir))
    chords_doc = _read(run.out_path("chords.json"), run) or {}
    lyrics_doc = _read(run.out_path("lyrics.json"), run) or {}
    beats = chords_doc.get("beats") or (run.result.get("description") or {}).get("beats") or []
    if len(beats) < 8:
        run.out_path("sections.json").unlink(missing_ok=True)  # never sections of older chords
        return None
    chords = chords_doc.get("chords") or []
    # Published or transcribed lines both have times; a transcription repeats a chorus less
    # faithfully, but its repeated lines still count.
    lines = lyrics_doc.get("lines") if not lyrics_doc.get("instrumental") else None
    vocal_db = vocal_levels(run, beats) if lines else None
    found = find_sections(run.duration_s or float(beats[-1]), beats, chords, lines, vocal_db)
    payload = run.header("sections") | {
        "method": "lyrics-vocals-harmony",
        "inputs": {"chords": bool(chords), "lyrics": lyrics_doc.get("source") if lines else None},
    } | found
    return common.write_json(run.out_path("sections.json"), payload)


def refresh(run_dir: Path) -> None:
    """run_sections after the chords or the lyrics changed. The sections are extra: a failure
    here never fails the command that called it (the file is then left as it was)."""
    try:
        run_sections(run_dir)
    except Exception as exc:  # noqa: BLE001 - see above
        print(f"sections: not updated ({type(exc).__name__}: {exc})", file=sys.stderr)
