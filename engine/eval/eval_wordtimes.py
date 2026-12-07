"""How close the lyrics' word times are to when the words are sung, on generated singing.

    uv run python eval/eval_wordtimes.py [--songs 10]

`testsignals.sung_lines` sings lines of made-up words (a pitched, voiced tone per syllable,
with gaps between words and lines) and knows when each word starts. The lines are given to
`wordtimes.time_words` with only their start times, as LRCLIB's synced lyrics give them, plus
the singing as the vocal stem: clean, then with 15 % and 30 % of a generated band bled in.
"Spread" is the v0.2 rule, kept as the baseline: each line's words spread over the time to the
next line, by letters. Score: the error of each word's start, in seconds (median, 90th
percentile, and the share within 0.15 s). Nothing is written to disk.

docs/justification/engine.md, section 22.
"""

from __future__ import annotations

import argparse

import numpy as np

from music_encoder_engine.playalong import testsignals as ts
from music_encoder_engine.playalong import wordtimes as wt


def spread(lines: list[dict]) -> list[list[float]]:
    """v0.2: each line's words spread by letters up to the next line's start."""
    out = []
    for i, line in enumerate(lines):
        end = lines[i + 1]["start"] if i + 1 < len(lines) else line["end"]
        words = line["text"].split()
        total = sum(len(w) + 1 for w in words)
        at, starts = 0, []
        for w in words:
            starts.append(line["start"] + at / total * (end - line["start"]))
            at += len(w) + 1
        out.append(starts)
    return out


def errors(songs: int, bleed: float) -> tuple[list[float], list[float]]:
    old, new = [], []
    for seed in range(songs):
        audio, truth = ts.sung_lines(seed)
        audio = audio.copy()
        if bleed:
            band = ts.chord_song(seed, duration=len(audio) / ts.SR)
            mix = sum(band.parts.values())[: len(audio)]
            audio[: len(mix)] += bleed * mix / max(1e-9, float(np.abs(mix).max())) * float(np.abs(audio).max())
        lines = [
            {
                "start": line["start"],
                "end": truth[i + 1]["start"] if i + 1 < len(truth) else line["start"] + 5,
                "text": line["text"],
                "words": None,
            }
            for i, line in enumerate(truth)
        ]
        timed = wt.time_words(lines, audio, ts.SR)
        for line, t, s in zip(truth, timed, spread(lines)):
            for word, tw, sw in zip(line["words"], t["words"], s):
                new.append(abs(tw["start"] - word["start"]))
                old.append(abs(sw - word["start"]))
    return old, new


def summary(e: list[float]) -> str:
    a = np.array(e)
    return f"median {np.median(a):.3f} s, p90 {np.percentile(a, 90):.3f} s, within 0.15 s {np.mean(a < 0.15):.0%} ({len(a)} words)"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--songs", type=int, default=10)
    args = parser.parse_args()
    for bleed in (0.0, 0.15, 0.30):
        old, new = errors(args.songs, bleed)
        if bleed == 0:
            print(f"spread (v0.2):            {summary(old)}")
        print(f"voice, {bleed:.0%} bleed:{' ' * (4 - len(f'{bleed:.0%}'))}       {summary(new)}")


if __name__ == "__main__":
    main()
