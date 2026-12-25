"""How close the lyrics' word times are to when the words are sung, on generated singing.

    uv run python eval/eval_wordtimes.py [--songs 4] [--first-seed 300]

`testsignals.sung_lines` sings lines of made-up words (a pitched, voiced tone per syllable,
with gaps between words and lines) and knows when each word starts, in five styles: plain, with
held words, with melisma, legato, and with breaths in the middle of lines. The lines are given to
`wordtimes.time_words` with only their start times, as LRCLIB's synced lyrics give them, plus
the singing as the vocal stem: clean, then with 15 % and 30 % of a generated band bled in.
"Spread" is the v0.2 rule, kept as the baseline: each line's words spread over the time to the
next line, by letters. Score: the error of each word's start, in seconds (median, 90th
percentile, and the share within 0.15 s). Nothing is written to disk. The constants in
wordtimes.py were chosen on seeds 0 to 7 (100 to 107 for the harder styles): do not score on those.

docs/justification/engine.md, section 22.3.
"""

from __future__ import annotations

import argparse

import numpy as np

from music_encoder_engine.playalong import testsignals as ts
from music_encoder_engine.playalong import wordtimes as wt

BLEEDS = (0.0, 0.15, 0.30)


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


def errors(seeds: range) -> dict[tuple[str, float], tuple[list[float], list[float]]]:
    """(spread, timed) word-start errors for each style and bleed."""
    out: dict[tuple[str, float], tuple[list[float], list[float]]] = {}
    for seed in seeds:
        sung = {style: ts.sung_lines(seed, style=style) for style in ts.SINGING}
        song = ts.chord_song(seed, duration=max(len(audio) for audio, _ in sung.values()) / ts.SR)
        band = sum(song.parts.values())
        for style, (voice, truth) in sung.items():
            lines = [
                {
                    "start": line["start"],
                    "end": truth[i + 1]["start"] if i + 1 < len(truth) else line["start"] + 8,
                    "text": line["text"],
                    "words": None,
                }
                for i, line in enumerate(truth)
            ]
            for bleed in BLEEDS:
                under = band[: len(voice)]
                audio = voice.copy()
                audio[: len(under)] += bleed * under / max(1e-9, float(np.abs(under).max())) * float(np.abs(voice).max())
                old, new = out.setdefault((style, bleed), ([], []))
                for line, t, s in zip(truth, wt.time_words(lines, audio, ts.SR), spread(lines)):
                    for word, tw, sw in zip(line["words"], t["words"], s):
                        new.append(abs(tw["start"] - word["start"]))
                        old.append(abs(sw - word["start"]))
    return out


def summary(e: list[float]) -> str:
    a = np.array(e)
    return f"median {np.median(a):.3f} s, p90 {np.percentile(a, 90):.3f} s, within 0.15 s {np.mean(a < 0.15):.0%} ({len(a)} words)"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--songs", type=int, default=4)
    parser.add_argument("--first-seed", type=int, default=300)
    args = parser.parse_args()
    scores = errors(range(args.first_seed, args.first_seed + args.songs))
    for style in ts.SINGING:
        print(f"{style}, spread (v0.2): {summary(scores[style, 0.0][0])}")
        for bleed in BLEEDS:
            print(f"{style}, {bleed:.0%} bleed: {summary(scores[style, bleed][1])}")


if __name__ == "__main__":
    main()
