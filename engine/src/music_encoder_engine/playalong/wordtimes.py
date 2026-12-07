"""Word times for synced lyrics that only time their lines (LRC from lrclib.net).

A chord sheet puts each chord over the syllable it changes on, so the words of a line need
times. LRC gives the line's start only; spreading the words evenly up to the next line's
start put them seconds late whenever the singer stops before the next line (an instrumental
gap, a held last word). Here the vocal stem says when the line is actually sung:

1. The voiced span: from the line's start (or the first voiced moment within VOICE_LATE_S of
   it) to the last voiced moment before the next line starts.
2. The words share that span by their syllables (a long word takes longer to sing than a
   short one), not by their letters.
3. Each word's start then moves to the nearest vocal onset within SNAP_S, in order: sung
   syllables start with an onset, and the spread is only an estimate.

No model and no network: an RMS envelope and librosa's onset detector on the vocal stem.
"""

from __future__ import annotations

import re

import numpy as np

HOP_S = 0.01  # envelope resolution
VOICED_SHARE = 0.12  # a frame is voiced above this share of the stem's loud level (95th pct)
LINE_GAP_S = 0.7  # a silence this long ends the sung line (shorter ones are breaths)
VOICE_LATE_S = 1.0  # a singer starting this much after the LRC time moves the line's start
SNAP_S = 0.18  # a word's start moves to a vocal onset this close
MIN_WORD_S = 0.08  # two words never start closer than this
SYLLABLE_S = 0.3  # a line with no voice found: this long a syllable, up to the next line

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


def vocal_activity(vocals: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    """(voiced flag per HOP_S frame, onset times in seconds) of the vocal stem."""
    import librosa

    hop = max(1, int(round(sr * HOP_S)))
    if len(vocals) < hop * 4 or not np.any(np.abs(vocals) > 1e-6):
        return np.zeros(0, dtype=bool), np.zeros(0)
    rms = librosa.feature.rms(y=vocals, frame_length=hop * 4, hop_length=hop)[0]
    loud = float(np.percentile(rms, 95))
    voiced = rms > max(loud * VOICED_SHARE, 1e-5)
    env = librosa.onset.onset_strength(y=vocals, sr=sr, hop_length=hop)
    onsets = librosa.onset.onset_detect(onset_envelope=env, sr=sr, hop_length=hop, units="time", backtrack=True)
    return voiced, np.asarray(onsets, dtype=float)


def voiced_span(voiced: np.ndarray, start: float, limit: float) -> tuple[float, float] | None:
    """Where the line is sung between its LRC start and `limit` (the next line's start): from
    the first voiced frame (if within VOICE_LATE_S, else the LRC start) to the end of the voice
    before its first silence of LINE_GAP_S or more (the gap before the next line), or None
    when the voice is silent all along."""
    a, b = int(round(start / HOP_S)), min(int(round(limit / HOP_S)), len(voiced))
    if b <= a:
        return None
    idx = np.flatnonzero(voiced[a:b])
    if len(idx) == 0:
        return None
    begin = start + idx[0] * HOP_S if idx[0] * HOP_S <= VOICE_LATE_S else start
    gaps = np.flatnonzero(np.diff(idx) * HOP_S >= LINE_GAP_S)
    last = idx[gaps[0]] if len(gaps) else idx[-1]
    end = start + (last + 1) * HOP_S
    return begin, max(end, begin + MIN_WORD_S)


def time_line(text: str, start: float, limit: float, voiced: np.ndarray, onsets: np.ndarray) -> list[dict]:
    """Words [{start, end, text}] of one LRC line sung from `start`, before `limit`."""
    texts = text.split()
    if not texts:
        return []
    weights = np.array([syllables(t) for t in texts], dtype=float)
    span = voiced_span(voiced, start, limit) if len(voiced) else None
    if span is None:
        span = (start, min(limit, start + SYLLABLE_S * weights.sum()))
    begin, end = span
    end = max(end, begin + MIN_WORD_S * len(texts))
    edges = begin + np.concatenate([[0], np.cumsum(weights)]) / weights.sum() * (end - begin)
    starts = edges[:-1].copy()
    near = onsets[(onsets >= begin - SNAP_S) & (onsets < end)] if len(onsets) else onsets
    for i in range(1, len(starts)):  # the first word keeps the line's start
        if len(near):
            j = int(np.argmin(np.abs(near - starts[i])))
            if abs(near[j] - starts[i]) <= SNAP_S:
                starts[i] = near[j]
        starts[i] = max(starts[i], starts[i - 1] + MIN_WORD_S)
    starts = np.minimum(starts, end - MIN_WORD_S * (len(texts) - np.arange(len(texts))))
    starts = np.maximum.accumulate(np.maximum(starts, begin))
    ends = np.append(starts[1:], end)
    return [{"start": round(float(s), 3), "end": round(float(max(e, s)), 3), "text": t}
            for s, e, t in zip(starts, ends, texts)]


def time_words(lines: list[dict], vocals: np.ndarray | None, sr: int) -> list[dict]:
    """The lines with `words` filled where they were None, from the vocal stem when there is
    one (else by syllables from each line's start)."""
    voiced, onsets = vocal_activity(vocals, sr) if vocals is not None else (np.zeros(0, dtype=bool), np.zeros(0))
    out = []
    for i, ln in enumerate(lines):
        if ln.get("words"):
            out.append(ln)
            continue
        limit = lines[i + 1]["start"] if i + 1 < len(lines) else ln["end"]
        limit = max(limit, ln["start"] + MIN_WORD_S)
        out.append(ln | {"words": time_line(ln["text"], ln["start"], limit, voiced, onsets)})
    return out
