"""How well the sections are found, on generated songs with a known structure.

    uv run python eval/eval_sections.py [--songs 9] [--out <file>]

`testsignals.structured_song` plays one of three structures (intro, verses, choruses, a bridge
or an instrumental, an outro) with a progression per kind of section and a louder chorus; the
chorus has the same 4 lines each time. Each song becomes a run folder, the chords are found by
`run_chords`, and `run_sections` runs as in the app, in four conditions:

- `lyrics`: synced lyrics as LRCLIB gives them (each line's start only), timed by the voice.
- `lyrics_bleed`: the same with 15 % of the other parts bled into every stem (the vocal part
  then hears the band in the instrumental stretches).
- `audio`: no lyrics: since the sound-only path was left out, the right answer is nothing.
- `instrumental`: no voice and no lyrics: the right answer is to show nothing.

Scores per song: `said` (sections were shown), `accuracy` (the share of the song's time whose
label is right, counted over the whole song, so a missing label counts as wrong), and the share
of true section starts with a shown start within one beat (`starts_found`). Run folders are
written to a temporary folder and deleted.
"""

from __future__ import annotations

import argparse
import json
import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

from music_encoder_engine.playalong import common, sections, testsignals as ts, wordtimes
from music_encoder_engine.playalong.chords import run_chords


class Quiet(common.PlayAlongReporter):
    def __init__(self) -> None:
        pass

    def update(self, stage: str, fraction: float, message: str) -> None:
        pass


def score(found: dict, truth: list[tuple[float, float, str]], duration: float, beat: float) -> dict:
    shown = found["sections"] if found["confident"] else []
    t = np.arange(0, duration, 0.05)

    def label_at(spans, x):
        for s in spans:
            a, b, lab = (s["start"], s["end"], s["label"]) if isinstance(s, dict) else s
            if a <= x < b:
                return lab
        return None

    right = np.mean([label_at(shown, x) == label_at(truth, x) for x in t])
    starts = [a for a, _, _ in truth[1:]]
    found_starts = [s["start"] for s in shown]
    hit = np.mean([any(abs(f - a) <= beat for f in found_starts) for a in starts]) if starts else 1.0
    return {"said": bool(shown), "accuracy": float(right) if shown else 0.0, "starts_found": float(hit) if shown else 0.0,
            "labels": [s["label"] for s in shown]}


def one(seed: int, condition: str, work: Path) -> dict:
    voice = condition != "instrumental"
    song, truth, lines = ts.structured_song(seed, voice=voice)
    run = work / f"{condition}-{seed}"
    ts.write_run(song, run, seed=seed, bleed=0.15 if condition == "lyrics_bleed" else 0.0)
    run_chords(run, Quiet())
    if condition.startswith("lyrics"):
        lrc = [{"start": ln["start"], "end": (lines[i + 1]["start"] if i + 1 < len(lines) else ln["start"] + 5), "text": ln["text"], "words": None}
               for i, ln in enumerate(lines)]
        from music_encoder_engine.decode import load_wav

        vocals, sr = load_wav(run / "stems" / "vocals.wav")
        timed = wordtimes.time_words(lrc, vocals.mean(axis=0), sr)
        common.write_json(common.load_run(run).out_path("lyrics.json"), common.header("lyrics") | {"source": "lrclib", "instrumental": False, "lines": timed})
    sections.run_sections(run)
    found = json.loads((run / "playalong" / "sections.json").read_text(encoding="utf-8"))
    shutil.rmtree(run, ignore_errors=True)
    out = score(found, truth, song.duration, 60 / song.bpm)
    out |= {"seed": seed, "structure": [lab for _, _, lab in truth]}
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--songs", type=int, default=9)
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args()
    work = Path(tempfile.mkdtemp(prefix="eval-sections-"))
    started = time.perf_counter()
    report: dict = {"date": time.strftime("%Y-%m-%d"), "songs": args.songs, "conditions": {}}
    try:
        for condition in ("lyrics", "lyrics_bleed", "audio", "instrumental"):
            rows = [one(seed, condition, work) for seed in range(args.songs)]
            said = [r for r in rows if r["said"]]
            summary = {
                "said": f"{len(said)}/{len(rows)}",
                "accuracy_median_all": round(statistics.median(r["accuracy"] for r in rows), 3),
                "accuracy_median_when_said": round(statistics.median(r["accuracy"] for r in said), 3) if said else None,
                "starts_found_median_when_said": round(statistics.median(r["starts_found"] for r in said), 3) if said else None,
            }
            report["conditions"][condition] = {"summary": summary, "songs": rows}
            print(condition, summary, flush=True)
            for r in rows:
                print("   ", r["seed"], "said" if r["said"] else "quiet", round(r["accuracy"], 3), r["labels"], file=sys.stderr)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    report["elapsed_s"] = round(time.perf_counter() - started, 1)
    if args.out:
        args.out.write_text(json.dumps(report, indent=1), encoding="utf-8")
        print("wrote", args.out)


if __name__ == "__main__":
    main()
