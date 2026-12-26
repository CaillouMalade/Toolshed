"""Lyric text helpers: LRC parsing, word normalisation, and timing plain lyrics with the words
a transcription heard. Pure functions, no network and no model."""

from __future__ import annotations

import difflib
import re
import unicodedata
from typing import Callable

_TIME = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
_WORD_TIME = re.compile(r"<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>")  # "enhanced" LRC: a time before a word
_TAG = re.compile(r"^\[[a-zA-Z]+:.*\]$")  # [ar:...], [ti:...], [offset:...]
_OFFSET = re.compile(r"^\[offset:\s*([+-]?\d+)\]$", re.IGNORECASE)

MIN_ALIGNED_SHARE = 0.3  # below this share of matched words, plain lyrics are not used


def _seconds(m: re.Match) -> float:
    frac = m.group(3) or "0"
    return int(m.group(1)) * 60 + int(m.group(2)) + int(frac) / (10 ** len(frac))


def _timed_words(text: str, offset: float) -> tuple[str, list[dict] | None]:
    """Strip word tags, keeping the times they give and leaving missing ones for time_lines.
    A time inside a word is a syllable's: the word keeps its first."""
    tags = list(_WORD_TIME.finditer(text))
    if not tags:
        return text, None
    plain = " ".join(_WORD_TIME.sub("", text).split())
    prefix = text[: tags[0].start()]
    words = [{"start": None, "end": None, "text": t} for t in prefix.split()]
    joined = bool(prefix) and not prefix[-1].isspace()
    for i, m in enumerate(tags):
        chunk = text[m.end(): tags[i + 1].start() if i + 1 < len(tags) else len(text)]
        at = round(max(0.0, _seconds(m) - offset), 3)
        if words and words[-1]["end"] is None:
            words[-1]["end"] = at
        parts = chunk.split()
        if not parts:
            joined = False
            continue
        if joined and not chunk[0].isspace():
            words[-1] |= {"text": words[-1]["text"] + parts[0], "end": None}
        else:
            words.append({"start": at, "end": None, "text": parts[0]})
        words.extend({"start": None, "end": None, "text": t} for t in parts[1:])
        joined = not chunk[-1].isspace()
    return plain, words or None


def parse_lrc(text: str, duration: float = 0.0) -> list[dict]:
    """LRC text to lines [{start, end, text}] sorted by time. A line with several time tags
    is repeated at each. `end` is the next timestamp, even an empty marker. The last line
    defaults to 5 s, within the track. The `[offset:ms]` tag is applied (positive = earlier). `words` is None
    for untagged lines. A missing time inside a tagged line is None until time_lines fills it."""
    stamped: list[tuple[float, str, list[dict] | None]] = []
    offset = 0.0
    for raw in text.splitlines():
        raw = raw.strip()
        if not raw:
            continue
        if m := _OFFSET.match(raw):
            offset = int(m.group(1)) / 1000
            continue
        times = list(_TIME.finditer(raw))
        if not times:
            continue
        words, timed = _timed_words(raw[times[-1].end():].strip(), offset)
        starts = [round(max(0.0, _seconds(m) - offset), 3) for m in times]
        # A repeated line has only one set of absolute word tags. A pickup can fit
        # two adjacent windows, so assign it once, to the nearer line tag.
        owner = 0
        if timed and len(starts) > 1:
            first = next((w[key] for w in timed for key in ("start", "end") if w[key] is not None), None)
            if first is not None:
                latest = round(first + 0.5, 3) if timed[0]["start"] is not None else first
                eligible = (i for i, start in enumerate(starts) if start <= latest)
                owner = min(eligible, key=lambda i: abs(starts[i] - first), default=-1)
        for i, start in enumerate(starts):
            stamped.append((start, words, timed if i == owner else None))
    stamped.sort(key=lambda x: x[0])
    lines = []
    for i, (start, words, timed) in enumerate(stamped):
        if not words:
            continue
        marks = [t for w in timed or [] for t in (w["start"], w["end"]) if t is not None]
        end = stamped[i + 1][0] if i + 1 < len(stamped) else max([start + 5.0, *marks])
        if duration > 0:
            end = min(end, duration)
        end = round(max(end, start), 3)
        if timed:
            # Absolute word tags belong only to the matching repeat. The first word
            # may be a pickup and the last may be held across the following line.
            earliest = round(start - 0.5, 3) if timed[0]["start"] is not None else start
            starts = [w["start"] for w in timed if w["start"] is not None]
            if not marks or marks != sorted(marks) or marks[0] < earliest or any(t > end for t in starts):
                timed = None
            elif timed[-1]["end"] is None and timed[-1]["start"] is not None:
                timed = [*timed[:-1], timed[-1] | {"end": end}]
        lines.append({"start": start, "end": end, "text": words, "words": timed})
    return lines


def plain_lines(text: str) -> list[str]:
    return [ln.strip() for ln in text.splitlines() if ln.strip() and not _TAG.match(ln.strip())]


def norm_word(word: str) -> str:
    """Lower case, accents and punctuation removed: what two spellings of a sung word share."""
    w = unicodedata.normalize("NFKD", word.lower())
    w = "".join(c for c in w if not unicodedata.combining(c))
    return re.sub(r"[^\w]", "", w)


def tokens(line: str) -> list[str]:
    return [t for t in line.split() if norm_word(t)]


def align_plain(lines: list[str], heard: list[dict], duration: float,
                place: Callable[[list[str], float, float], list[float] | None] | None = None) -> tuple[list[dict], float]:
    """Time plain lyric lines with transcribed words [{start, end, text}].

    The two word sequences are matched (difflib, on normalised words); matched lyric words take
    the heard word's time. The others go between their matched neighbours: where `place` (texts,
    the end of the word before, the start of the word after) hears them, else linearly.
    Returns (lines [{start, end, text, words}], share of lyric words matched)."""
    lyric = [(li, t) for li, line in enumerate(lines) for t in tokens(line)]
    if not lyric:
        return [], 0.0
    a = [norm_word(t) for _, t in lyric]
    b = [norm_word(w["text"]) for w in heard]
    times: list[tuple[float, float] | None] = [None] * len(a)
    matched = 0
    if b:
        sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
        for block in sm.get_matching_blocks():
            for k in range(block.size):
                w = heard[block.b + k]
                times[block.a + k] = (float(w["start"]), float(w["end"]))
                matched += 1
    share = matched / len(a)
    # Fill the gaps linearly between anchors (by word index); before the first and after the
    # last anchor, words are spread at 0.4 s each.
    anchors = [i for i, t in enumerate(times) if t is not None]
    starts = [0.0] * len(a)
    if not anchors:
        step = duration / max(len(a), 1)
        starts = [i * step for i in range(len(a))]
    else:
        for i in range(len(a)):
            if times[i] is not None:
                starts[i] = times[i][0]
                continue
            prev = max((j for j in anchors if j < i), default=None)
            nxt = min((j for j in anchors if j > i), default=None)
            if prev is not None and nxt is not None:
                # The previous word can be held for most of the interval.
                left, right = times[prev][1], times[nxt][0]
                f = (i - prev - 1) / (nxt - prev - 1)
                starts[i] = min(left, right) + f * max(0.0, right - left)
            elif prev is not None:
                starts[i] = min(duration, times[prev][1] + 0.4 * (i - prev - 1))
            else:
                starts[i] = max(0.0, times[nxt][0] - 0.4 * (nxt - i))
        for prev, nxt in zip(anchors, anchors[1:]):
            found = place([t for _, t in lyric[prev + 1: nxt]], times[prev][1], times[nxt][0]) if place and nxt > prev + 1 else None
            if found:
                starts[prev + 1: nxt] = found
    # Keep the sequence non-decreasing (a stray match must not send a word back in time).
    for i in range(1, len(starts)):
        starts[i] = max(starts[i], starts[i - 1])
    out: list[dict] = []
    for li, line in enumerate(lines):
        idx = [i for i, (l2, _) in enumerate(lyric) if l2 == li]
        if not idx:
            continue
        words = []
        for i in idx:
            if times[i] is not None:
                end = times[i][1]
            elif i < idx[-1]:
                end = starts[i + 1]
            else:
                end = min(starts[i] + 0.4, starts[i + 1] if i + 1 < len(starts) else duration)
            words.append({"start": round(starts[i], 3), "end": round(max(end, starts[i]), 3), "text": lyric[i][1]})
        out.append({"start": words[0]["start"], "end": words[-1]["end"], "text": line, "words": words})
    for i in range(len(out) - 1):
        out[i]["end"] = round(max(out[i]["end"], min(out[i + 1]["start"], out[i]["end"] + 2.0)), 3)
    return out, round(share, 3)


def lines_from_segments(segments: list[dict]) -> list[dict]:
    """Transcribed segments [{start, end, text, words}] to display lines (a long segment is
    cut at about 8 words so a line fits on screen)."""
    out = []
    for seg in segments:
        words = seg.get("words") or []
        if not words:
            if seg["text"].strip():
                out.append({"start": seg["start"], "end": seg["end"], "text": seg["text"].strip(), "words": None})
            continue
        chunk: list[dict] = []
        for w in words:
            chunk.append(w)
            if len(chunk) >= 8 or (len(chunk) >= 4 and w["text"].rstrip().endswith((",", ".", "?", "!"))):
                out.append(_line(chunk))
                chunk = []
        if chunk:
            out.append(_line(chunk))
    return out


def _line(words: list[dict]) -> dict:
    return {"start": words[0]["start"], "end": words[-1]["end"],
            "text": " ".join(w["text"].strip() for w in words).strip(), "words": words}
