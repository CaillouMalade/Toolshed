"""How close the lyrics' word times are to when the words are sung, on generated singing.

    uv run python eval/eval_wordtimes.py [--songs 4] [--first-seed 300] [--desktop]

`testsignals.sung_lines` sings lines of made-up words (a pitched, voiced tone per syllable,
with gaps between words and lines) and knows when each word starts, in five styles: plain, with
held words, with melisma, legato, and with breaths in the middle of lines. The lines are given to
`wordtimes.time_words` with only their start times, as LRCLIB's synced lyrics give them, plus
the singing as the vocal stem: clean, then with 15 % and 30 % of a generated band bled in.
"Spread" is the v0.2 rule, kept as the baseline: each line's words spread over the time to the
next line, by letters. Score: the error of each word's start, in seconds (median, 90th
percentile, and the share within 0.15 s). By default nothing is written to disk. With --desktop,
each trial uses a temporary stereo FLAC and a local LRC reply through run_lyrics, including
the 16 kHz resample and lyrics.json. The separate pulse checks use fixed-pitch envelopes
with known starts, independent of sung_lines. No separation, speech model or network. The constants in
wordtimes.py were chosen on seeds 0 to 7 (100 to 107 for the harder styles): do not score on those.

docs/justification/engine.md, section 22.3.
"""

from __future__ import annotations

import argparse
import tempfile
from pathlib import Path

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


def stamp(t: float) -> str:
    minutes, ms = divmod(round(t * 1000), 60000)
    return f"[{minutes:02d}:{ms / 1000:06.3f}]"


def desktop_lines(synced: str, audio: np.ndarray) -> list[dict]:
    with tempfile.TemporaryDirectory() as folder:
        doc = ts.timed_lyrics(Path(folder), audio, synced)
    assert doc["word_times"] == "vocals"
    return doc["lines"]


def score_pulses(audio: np.ndarray, raw: list[str], truth: list[tuple[str, list[float]]],
                 token: str, errors: dict[str, list[float]]) -> None:
    lines = desktop_lines("\n".join(raw), audio)
    for (case, starts), line in zip(truth, lines, strict=True):
        for wanted, word in zip(starts, line["words"], strict=True):
            assert word["text"] == token
            errors[case].append(abs(word["start"] - wanted))


def pulse_errors() -> dict[str, list[float]]:
    """Repeated tokens on isolated pulses. Neither syllable counts nor the aligner's pace set their starts."""
    rng = np.random.default_rng(62047)
    errors = {case: [] for case in ("hold and rest", "empty marker", "late entry", "plain")}
    for _ in range(6):
        audio = np.zeros(4 * 24 * ts.SR, np.float32)
        raw, truth = [], []

        def pulse(a: float, b: float, gain: float) -> None:
            i, j = round(a * ts.SR), round(b * ts.SR)
            t = np.arange(j - i) / ts.SR
            attack, release = rng.uniform(0.008, 0.038, 2)
            env = np.minimum(1, t / attack) * np.minimum(1, (b - a - t) / release)
            phase = 2 * np.pi * (173 * t + 0.025 * np.sin(2 * np.pi * 4.1 * t))
            audio[i:j] += env * gain * (np.sin(phase) + 0.14 * np.sin(2 * phase) + 0.08 * np.sin(4 * phase))

        for i, case in enumerate(list(errors) * 4):
            start = i * 6
            at = start + (rng.uniform(0.13, 0.83) if case == "late entry" else rng.uniform(0, 0.1))
            starts = []
            for j in range(rng.integers(3, 6)):
                held = case == "hold and rest" and j == 0
                end = at + (rng.uniform(1.1, 2.55) if held else rng.uniform(0.15, 0.38))
                pulse(at, end, rng.uniform(0.14, 0.37))
                starts.append(round(at, 3))
                at = end + (rng.uniform(0.79, 1.34) if held else rng.uniform(0.085, 0.18))
            assert end < start + 6
            raw.append(stamp(start) + " ".join(["nu"] * len(starts)))
            truth.append((case, starts))
            if case == "empty marker":
                raw.append(stamp(end + 0.1))
                pulse(end + rng.uniform(0.25, 0.6), end + rng.uniform(0.9, 1.55), 0.3)
        audio += rng.normal(0, 0.001, len(audio)).astype(np.float32)
        score_pulses(audio, raw, truth, "nu", errors)
    return errors


def noisy_pulse_errors() -> dict[str, list[float]]:
    """A different envelope and held position, with echoes and ambiguous returns. Keep this seed out of tuning."""
    rng = np.random.default_rng(20261226)
    errors = {case: [] for case in ("hold and rest", "hold only", "distractor", "split attack")}
    for batch in range(8):
        audio = np.zeros(20 * 11 * ts.SR, np.float32)
        raw, truth = [], []

        def pulse(a: float, b: float, gain: float) -> None:
            i, j = round(a * ts.SR), round(b * ts.SR)
            t = np.arange(j - i) / ts.SR
            attack, release = rng.uniform(0.009, 0.075), rng.uniform(0.012, 0.096)
            env = gain * np.minimum(1, t / attack) * np.minimum(1, (b - a - t) / release)
            phase = 2 * np.pi * (182 * t + 0.04 * np.sin(2 * np.pi * 3.6 * t))
            audio[i:j] += env * (np.sin(phase) + 0.21 * np.sin(2 * phase) + 0.08 * np.sin(3 * phase))

        for i, case in enumerate(list(errors) * 5):
            count = rng.integers(3, 7)
            held = rng.integers(0, count - 1)
            rest = case != "hold only" and (case != "distractor" or batch % 2 == 1)
            start = i * 11
            at = start + rng.uniform(0.05, 0.69)
            starts = []
            for j in range(count):
                starts.append(at)
                length = rng.uniform(0.11, 0.49) + (rng.uniform(0.65, 1.90) if j == held else 0)
                end = at + length
                gain = rng.uniform(0.08, 0.29)
                if j == held and case == "split attack":
                    pulse(at, at + length * 0.45, gain)
                    pulse(at + length * 0.53, end, gain)
                else:
                    pulse(at, end, gain)
                at = end + rng.uniform(0.045, 0.21)
                if j == held and rest:
                    at += rng.uniform(0.51, 1.92)
            raw.append(stamp(start) + " ".join(["zu"] * count))
            if case == "distractor":
                pulse(end + 1.15, end + 1.68, 0.18)
            assert end + 1.68 < start + 11
            truth.append((case, starts))
        clean = audio.copy()
        for delay, gain in ((0.107, 0.09), (0.201, 0.045)):
            k = round(delay * ts.SR)
            audio[k:] += gain * clean[:-k]
        audio += rng.normal(0, 0.002, len(audio)).astype(np.float32)
        audio += (0.011 * np.sin(2 * np.pi * 237 * np.arange(len(audio)) / ts.SR)).astype(np.float32)
        score_pulses(audio, raw + [stamp(len(audio) / ts.SR)], truth, "zu", errors)
    return errors


def errors(seeds: range, desktop: bool = False) -> dict[tuple[str, float], tuple[list[float], list[float]]]:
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
                if desktop:
                    synced = "\n".join(stamp(l["start"]) + l["text"] for l in lines)
                    timed = desktop_lines(synced + "\n" + stamp(lines[-1]["end"]), audio)
                else:
                    timed = wt.time_words(lines, audio, ts.SR)
                for line, t, s in zip(truth, timed, spread(lines), strict=True):
                    for word, tw, sw in zip(line["words"], t["words"], s, strict=True):
                        assert word["text"] == tw["text"]
                        new.append(abs(tw["start"] - word["start"]))
                        old.append(abs(sw - word["start"]))
    return out


def summary(e: list[float]) -> str:
    a = np.array(e)
    return (f"median {np.median(a):.4f} s, p90 {np.percentile(a, 90):.4f} s, "
            f"under 0.15 s {np.mean(a < 0.15):.2%} ({np.count_nonzero(a < 0.15)}/{len(a)} words)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--songs", type=int, default=4)
    parser.add_argument("--first-seed", type=int, default=300)
    parser.add_argument("--desktop", action="store_true", help="use temporary FLAC runs and the offline lyrics command")
    args = parser.parse_args()
    scores = errors(range(args.first_seed, args.first_seed + args.songs), args.desktop)
    for style in ts.SINGING:
        print(f"{style}, spread (v0.2): {summary(scores[style, 0.0][0])}")
        for bleed in BLEEDS:
            print(f"{style}, {bleed:.0%} bleed: {summary(scores[style, bleed][1])}")
    print(f"All styles and bleed levels: {summary([e for _, timed in scores.values() for e in timed])}")
    if args.desktop:
        for label, measure in (("Pulses", pulse_errors), ("Noisy pulses", noisy_pulse_errors)):
            pulses = measure()
            for case, values in pulses.items():
                print(f"{label}, {case}: {summary(values)}")
            print(f"{label} (separate control): {summary([e for values in pulses.values() for e in values])}")


if __name__ == "__main__":
    main()
