"""Word times for synced lyrics that only time their lines (LRC from lrclib.net).

A chord sheet puts each chord over the syllable it changes on, so the words of a line need
times. LRC gives the line's start only; spreading the words evenly up to the next line's
start put them seconds late whenever the singer stops before the next line (an instrumental
gap, a held last word). Here the vocal stem says when the line is actually sung:

1. Where the voice is, judged line by line: what the separation left of the band in the stem is
   quieter than the singer, so a line's own two levels tell them apart.
2. The sung span: from the line's start (or the first voiced moment within VOICE_LATE_S of it)
   to the silence that ends the line. A breath in the middle of the words does not end it.
3. The places a word can start: vocal onsets, and the voice coming back after a silence. Each
   has a weight, from how sharp the onset is and how far the voice dipped before it.
4. The best path through them, one place a word, in order. A word is expected to be sung for its
   share of the syllables, counted in voiced time; a sharp onset can move it, a held word
   can last longer, and with no onset near, a word keeps the expected time.

Words that already have times (transcribed, or timed in the LRC itself) are left alone, and
`place_between` times only the words a transcription missed between two it heard. With no
voice under a line, or no usable vocal stem, the words get SYLLABLE_S a syllable from the line's
start. No model and no network: an RMS envelope and librosa's onset detector on the vocal stem.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass

import numpy as np

log = logging.getLogger(__name__)

HOP_S = 0.01  # envelope resolution
VOICED_SHARE = 0.12  # a frame is voiced above this share of the stem's loud level (95th pct)
BLEED_SHARE = 0.4  # and at most this share of the line's loud level, when it has a quieter layer
BLEED_DB = 6.0  # the two layers of a line are told apart when they are this far from each other
LINE_GAP_S = 0.7  # a silence this long ends the sung line (shorter ones are breaths)
VOICE_LATE_S = 1.0  # a singer starting this much after the LRC time moves the line's start
RETURN_S = 0.04  # the voice back after this much silence is a place a word can start
MIN_WORD_S = 0.08  # two words never start closer than this
PAUSE_S = 0.15  # a word followed by this much silence ends with the voice, not at the next word
SYLLABLE_S = 0.3  # a line with no voice found: this long a syllable, up to the next line
SPREAD = 0.55  # how far a word's sung time strays from its syllables' share (log scale, 1 sd)
HELD_COST = 0.15  # a word longer than its share costs this much of what a shorter one does
ONSET_WEIGHT = 2.0  # what the clearest onset is worth against a word's expected length
SYLLABLE_WEIGHT = 0.6  # what each onset too many or too few inside a word costs
CLEAR = 0.3  # an onset scoring this much counts as a syllable's
DIP_SHARE = 0.95  # how much of an onset's score is the dip before it (the rest: how sharp it is)
CLEAR_DIP = (0.5, 0.8)  # dips up to the first: a legato line; from the second: one sung apart
LEGATO_SPREAD = 0.15  # in a legato line an onset is as likely the band's as the singer's, so the
LEGATO_HELD_COST = 1.0  # words' lengths are trusted more: SPREAD and HELD_COST move to these two
PACES = (1.0, 0.85, 0.7, 0.55, 0.42)  # how much of the voiced time the words fill when some are held

_VOWELS = re.compile(r"[aeiouyàâäéèêëîïôöùûüœæáíóúãõåø]+", re.IGNORECASE)


def syllables(word: str) -> int:
    """A rough syllable count: groups of vowels, a silent final "e" left out, at least one."""
    w = re.sub(r"[^\w]", "", word.lower())
    if not w:
        return 1
    n = len(_VOWELS.findall(w))
    if w.endswith("e") and not w.endswith(("le", "ee")) and n > 1:
        n -= 1
    return max(1, n)


@dataclass(frozen=True)
class Voice:
    """What the vocal stem says, in frames of HOP_S (all empty for a silent or missing stem)."""

    level: np.ndarray  # RMS
    floor: float  # below this a frame is silent anywhere in the song
    onsets: np.ndarray  # frame of each vocal onset, in order
    sharpness: np.ndarray  # its onset strength


NO_VOICE = Voice(np.zeros(0), 0.0, np.zeros(0, dtype=int), np.zeros(0))


def listen(vocals: np.ndarray | None, sr: int) -> Voice:
    """The vocal stem's level and onsets. Anything wrong with the stem reads as no voice: the
    lyrics are still worth showing, with their words timed by syllables."""
    if vocals is None:
        return NO_VOICE
    try:
        return _listen(vocals, sr)
    except Exception as exc:  # noqa: BLE001 - evidence, never a reason to lose the lyrics
        log.warning("the vocal part could not be analysed, words are timed by syllables: %s", exc)
        return NO_VOICE


def _listen(vocals: np.ndarray, sr: int) -> Voice:
    import librosa

    hop = max(1, int(round(sr * HOP_S)))
    if len(vocals) < hop * 4 or not np.all(np.isfinite(vocals)) or not np.any(np.abs(vocals) > 1e-6):
        return NO_VOICE
    level = np.asarray(librosa.feature.rms(y=vocals, frame_length=hop * 4, hop_length=hop)[0], dtype=float)
    env = librosa.onset.onset_strength(y=vocals, sr=sr, hop_length=hop)
    # backtrack=True gives where the rise begins; its strength is the peak just after.
    onsets = np.unique(librosa.onset.onset_detect(onset_envelope=env, sr=sr, hop_length=hop, units="frames", backtrack=True))
    sharp = np.array([float(np.max(env[f: f + 12])) for f in onsets])
    floor = max(float(np.percentile(level, 95)) * VOICED_SHARE, 1e-5)
    return Voice(level, floor, onsets.astype(int), sharp)


def voiced_frames(voice: Voice, a: int, b: int) -> np.ndarray:
    """Which frames of [a, b) are sung. The stem's own floor, raised when the line has two clear
    layers (Otsu's split of its levels): the singer, and what is left of the band under it. A sound shorter than any word (a drum hit
    left in the stem) is not singing."""
    level = voice.level[a:b]
    if len(level) == 0:
        return np.zeros(0, dtype=bool)
    floor = voice.floor
    heard = np.sort(20 * np.log10(np.maximum(level[level > floor], 1e-9)))
    if len(heard) >= 20:
        n = np.arange(1, len(heard))
        low = np.cumsum(heard)[:-1] / n
        high = (heard.sum() - np.cumsum(heard)[:-1]) / (len(heard) - n)
        cut = int(np.argmax(n * (len(heard) - n) * (high - low) ** 2))
        if high[cut] - low[cut] >= BLEED_DB:
            split = 10 ** ((heard[cut] + heard[cut + 1]) / 40)
            floor = max(floor, min(split, BLEED_SHARE * float(np.percentile(level, 95))))
    voiced = level > floor
    turns = np.flatnonzero(np.diff(np.concatenate([[0], voiced.astype(int), [0]])))
    for on, off in zip(turns[::2], turns[1::2]):
        if (off - on) * HOP_S < MIN_WORD_S and on > 0 and off < len(voiced):
            voiced[on:off] = False
    return voiced


def sung_span(voiced: np.ndarray, expected_s: float, words: int) -> tuple[int, int] | None:
    """The frames [first, last) of a line that are its words, or None when the voice is silent. It
    starts with the voice when that is within VOICE_LATE_S. It ends with the voice too, or at the
    silence of LINE_GAP_S or more that leaves the singing closest to `expected_s` (its syllables
    at the song's pace): what comes after is an ad-lib or the next line, not these words."""
    idx = np.flatnonzero(voiced)
    if len(idx) == 0:
        return None
    first = int(idx[0]) if idx[0] * HOP_S <= VOICE_LATE_S else 0
    gaps = (np.diff(idx) - 1) * HOP_S
    ends = np.append(np.flatnonzero(gaps >= LINE_GAP_S), len(idx) - 1)
    if len(ends) == 2 and words > 1:
        # A held vowel can use up the expected time all by itself. Bridge a single
        # rest only when the sound leading into it lasts at least as long and we
        # hear one distinct stretch per word. A later stray sound can fool a count alone.
        breaks = np.flatnonzero(gaps >= RETURN_S)
        runs = np.diff(np.r_[0, breaks + 1, len(idx)]) * HOP_S
        before = runs[np.searchsorted(breaks, ends[0])]
        if before >= gaps[ends[0]] and len(runs) == words and np.all(runs >= MIN_WORD_S):
            return first, int(idx[-1]) + 1
    off = np.abs(np.log((ends + 1) * HOP_S / expected_s))
    return first, int(idx[ends[int(np.argmin(off))]]) + 1


def song_pace(sung_s: list[float], n_syllables: list[float]) -> float:
    """Seconds a syllable, over the lines that are sung (SYLLABLE_S when none is)."""
    paces = [s / n for s, n in zip(sung_s, n_syllables) if s > 0 and n > 0]
    return float(np.clip(np.median(paces), 0.1, 1.0)) if paces else SYLLABLE_S


def _places(voice: Voice, voiced: np.ndarray, a: int, first: int, last: int) -> tuple[np.ndarray, np.ndarray, float]:
    """Where a word can start in frames [first, last) of a line starting at frame `a`, and how
    much each place looks like a start, 0 to 1. Last, how much the line is sung apart: 1 with clear
    dips between its syllables, 0 when it is all one sound (legato)."""
    inside = (voice.onsets > a + first) & (voice.onsets < a + last)
    frames = {int(f) - a: float(s) for f, s in zip(voice.onsets[inside], voice.sharpness[inside])}
    top = float(np.percentile(list(frames.values()), 80)) if frames else 1.0
    back = np.flatnonzero(voiced[1:] & ~voiced[:-1]) + 1
    quiet = int(round(RETURN_S / HOP_S))
    for f in back:
        if first < f < last and not voiced[max(0, f - quiet): f].any() and not any(abs(f - k) <= 4 for k in frames):
            frames[int(f)] = top
    if not frames:
        return np.zeros(0, dtype=int), np.zeros(0), 0.0
    at = np.array(sorted(frames))
    level = voice.level
    dips = []
    for f in at:
        before = float(np.min(level[max(0, a + f - 5): a + f + 3]))
        after = float(np.max(level[a + f: a + f + 15]))
        dips.append(1 - min(1.0, before / max(after, 1e-9)))
    dip = np.array(dips)
    sharp = np.minimum(1.0, np.array([frames[int(f)] for f in at]) / max(top, 1e-9))
    apart = float(np.interp(np.percentile(dip, 80), CLEAR_DIP, (0.0, 1.0)))
    share = DIP_SHARE * apart
    return at, (1 - share) * sharp + share * dip, apart


def _best_path(weights: np.ndarray, sung: np.ndarray, at: np.ndarray, score: np.ndarray, apart: float,
               first: int, last: int) -> np.ndarray:
    """The start frame of each word (the first at `first`): the cheapest way through the places,
    over a few paces (a held word leaves less of the voiced time to the others)."""
    n = len(weights)
    total = float(sung[last] - sung[first])
    gap = int(round(MIN_WORD_S / HOP_S))
    clear = at[score >= CLEAR]
    spread = LEGATO_SPREAD + apart * (SPREAD - LEGATO_SPREAD)
    held_cost = LEGATO_HELD_COST + apart * (HELD_COST - LEGATO_HELD_COST)
    best, best_cost = None, np.inf
    for pace in PACES:
        want = np.maximum(weights / weights.sum() * total * pace, 1.0)
        # Each word's expected place is always allowed: worth nothing, but never missing.
        plain = np.searchsorted(sung[first: last + 1], sung[first] + np.cumsum(want)[:-1] / pace) + first
        spots = np.concatenate([at, np.minimum(plain, last - 1)])
        worth = np.concatenate([score, np.zeros(len(plain))])
        order = np.argsort(spots, kind="stable")
        spots, worth = spots[order], worth[order]

        after = np.searchsorted(clear, spots, side="right")  # clear onsets up to and at each spot
        upto = np.searchsorted(clear, spots, side="left")

        def cost(length: np.ndarray, inside: np.ndarray, i: int) -> np.ndarray:
            off = np.log((np.maximum(length, 0) + 3) / (want[i] + 3)) / spread
            return 0.5 * off**2 * np.where(off > 0, held_cost, 1.0) + SYLLABLE_WEIGHT * np.abs(inside - (weights[i] - 1))

        so_far = np.where(spots - first >= gap, cost(sung[spots] - sung[first], upto - np.searchsorted(clear, first + 4), 0), np.inf)
        so_far = so_far - ONSET_WEIGHT * worth
        back = []
        for i in range(1, n - 1):
            step = so_far[:, None] + cost(sung[spots][None, :] - sung[spots][:, None], upto[None, :] - after[:, None], i)
            step[spots[None, :] - spots[:, None] < gap] = np.inf
            back.append(np.argmin(step, axis=0))
            so_far = np.min(step, axis=0) - ONSET_WEIGHT * worth
        so_far = so_far + cost(sung[last] - sung[spots], len(clear) - after, n - 1)
        k = int(np.argmin(so_far))
        if so_far[k] < best_cost:
            best_cost = float(so_far[k])
            path = [k]
            for b in reversed(back):
                path.append(int(b[path[-1]]))
            best = spots[path[::-1]]
    if best is None:  # more words than the span has room for
        return first + np.concatenate([[0.0], np.cumsum(weights)[:-1]]) / weights.sum() * (last - first)
    return np.concatenate([[first], best]).astype(float)


def _by_syllables(texts: list[str], weights: np.ndarray, start: float, limit: float) -> list[dict]:
    """No voice to go by: SYLLABLE_S a syllable from the line's start, before the next line."""
    span = max(0.0, min(limit - start, SYLLABLE_S * weights.sum()))
    edges = start + np.concatenate([[0], np.cumsum(weights)]) / weights.sum() * span
    return [_word(s, e, t) for s, e, t in zip(edges[:-1], edges[1:], texts)]


def _word(start: float, end: float, text: str) -> dict:
    return {"start": round(float(start), 3), "end": round(float(max(end, start)), 3), "text": text}


def time_line(text: str, start: float, limit: float, voice: Voice, pace: float = SYLLABLE_S) -> list[dict]:
    """Words [{start, end, text}] of one line sung from `start`, before `limit`, in a song sung at
    `pace` seconds a syllable."""
    texts = text.split()
    if not texts:
        return []
    weights = np.array([syllables(t) for t in texts], dtype=float)
    a = int(round(start / HOP_S))
    voiced = voiced_frames(voice, a, int(round(limit / HOP_S)))
    span = sung_span(voiced, float(weights.sum()) * pace, len(texts))
    if span is None or (span[1] - span[0]) * HOP_S < MIN_WORD_S * len(texts):
        return _by_syllables(texts, weights, start, limit)
    first, last = span
    sung = np.concatenate([[0], np.cumsum(voiced)]).astype(float)
    if len(texts) == 1:
        starts = np.array([float(first)])
    else:
        starts = _best_path(weights, sung, *_places(voice, voiced, a, first, last), first, last)
    out = []
    for i, t in enumerate(texts):
        until = starts[i + 1] if i + 1 < len(texts) else float(last)
        # A word before a pause ends with the voice: the pause is not part of it.
        heard = np.flatnonzero(voiced[int(starts[i]): int(until)])
        if len(heard) and until - (int(starts[i]) + heard[-1] + 1) >= PAUSE_S / HOP_S:
            until = int(starts[i]) + heard[-1] + 1
        # Rounding both line edges to frames can add up to a hop to the sung span.
        out.append(_word(min(limit, start + starts[i] * HOP_S), min(limit, start + until * HOP_S), t))
    return out


def place_between(texts: list[str], start: float, end: float, voice: Voice) -> list[float] | None:
    """Start times for words sung somewhere between two others that end at `start` and begin at
    `end`, or None when the voice there does not say."""
    a = int(round(start / HOP_S))
    voiced = voiced_frames(voice, a, int(round(end / HOP_S)))
    turns = np.flatnonzero(np.diff(voiced.astype(int))) + 1
    # The tail of the word before, then a silence: these words come after it.
    if len(turns) >= 2 and voiced[0] and turns[0] <= 12 and turns[1] - turns[0] >= RETURN_S / HOP_S:
        voiced[: turns[0]] = False
    idx = np.flatnonzero(voiced)
    if not texts or len(idx) * HOP_S < MIN_WORD_S * len(texts):
        return None
    first, last = int(idx[0]), int(idx[-1]) + 1
    if len(texts) == 1:
        return [start + first * HOP_S]
    weights = np.array([syllables(t) for t in texts], dtype=float)
    sung = np.concatenate([[0], np.cumsum(voiced)]).astype(float)
    starts = _best_path(weights, sung, *_places(voice, voiced, a, first, last), first, last)
    return [start + float(s) * HOP_S for s in starts]


def has_times(words: list[dict] | None) -> bool:
    """Whether a line's words come with times worth keeping: every one timed, in order, and not
    all at one moment."""
    if not words:
        return False
    try:
        starts = [float(w["start"]) for w in words]
        ends = [float(w["end"]) for w in words]
    except (KeyError, TypeError, ValueError):
        return False
    ordered = all(x <= y for x, y in zip(starts, starts[1:])) and all(s <= e for s, e in zip(starts, ends))
    return bool(ordered and np.all(np.isfinite(starts + ends)) and (len(words) == 1 or starts[-1] > starts[0]))


def time_words(lines: list[dict], vocals: np.ndarray | None, sr: int) -> list[dict]:
    """`time_lines` on a vocal stem."""
    return time_lines(lines, listen(vocals, sr))


def _fill_words(line: dict, limit: float, voice: Voice, pace: float) -> list[dict]:
    """A missing LRC tag only leaves a gap up to the next tag. Time each gap independently."""
    words = line.get("words") or []
    # Fully timed lines reaching here failed has_times (for instance all at once).
    # Only use a partial set if it refers to these words and its anchors are ordered.
    marks = [w[k] for w in words if isinstance(w, dict) for k in ("start", "end") if w.get(k) is not None]
    if (not marks or len(marks) == 2 * len(words)
            or [w.get("text") if isinstance(w, dict) else None for w in words] != line["text"].split()
            or not all(isinstance(t, (int, float)) and np.isfinite(t) and t >= 0 for t in marks)
            or marks != sorted(marks)):
        return time_line(line["text"], line["start"], limit, voice, pace)
    out = []
    i = 0
    while i < len(words):
        j = i + 1
        while j < len(words) and words[j].get("start") is None and words[j - 1].get("end") is None:
            j += 1
        start = words[i].get("start")
        end = words[j - 1].get("end")
        a = start if start is not None else (out[-1]["end"] if out else line["start"])
        b = words[j]["start"] if j < len(words) and end is None else end
        b = min(limit, b) if b is not None else limit
        group = time_line(" ".join(w["text"] for w in words[i:j]), a, max(a, b), voice, pace)
        if start is not None:
            group[0]["start"] = start
        if end is not None:
            group[-1]["end"] = end
        out.extend(group)
        i = j
    return out


def time_lines(lines: list[dict], voice: Voice) -> list[dict]:
    """The lines with `words` filled where they had no usable times, from what the vocal stem
    says (else by syllables from each line's start)."""
    # An empty LRC marker can end a line well before the next one. A timed pickup
    # can also start before its line tag. Neither belongs to the preceding line.
    limits = [ln["end"] for ln in lines]
    for i, following in enumerate(lines[1:]):
        words = following.get("words")
        boundary = following["start"]
        first = words[0].get("start") if words and isinstance(words[0], dict) else None
        if isinstance(first, (int, float)) and round(boundary - 0.5, 3) <= first < boundary:
            boundary = first
        limits[i] = max(lines[i]["start"], min(limits[i], boundary))
    sung = [HOP_S * float(voiced_frames(voice, int(round(ln["start"] / HOP_S)), int(round(end / HOP_S))).sum())
            for ln, end in zip(lines, limits)]
    pace = song_pace(sung, [float(sum(syllables(t) for t in ln["text"].split())) for ln in lines])
    return [ln if has_times(ln.get("words")) else ln | {"words": _fill_words(ln, end, voice, pace)}
            for ln, end in zip(lines, limits)]
