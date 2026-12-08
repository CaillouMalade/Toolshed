"""Accuracy of the drum sheet (`playalong/drums.py`) on generated grooves with known hits.

    uv run python scripts/drum_eval.py --seeds 0 70 --bleed 0 0.05 0.15

Every seed is a different kit, tempo and one of `testsignals.DRUM_STYLES`. A hit is found when
the transcriber names the same drum within 50 ms (the usual drum-transcription tolerance),
each true hit matched at most once. Seeds 100 to 120 were used to choose the templates and
thresholds; report other seeds. Nothing is written to disk.
"""

from __future__ import annotations

import argparse
import collections
import time

from music_encoder_engine.playalong import testsignals as ts
from music_encoder_engine.playalong.drums import DRUMS, transcribe

TOLERANCE_S = 0.05


def score(truth, found) -> dict[str, tuple[int, int, int]]:
    out = {}
    for d in DRUMS:
        true_t = [t for t, dd, _ in truth if dd == d]
        got = sorted(h["t"] for h in found if h["drum"] == d)
        used, tp = set(), 0
        for t in true_t:
            near = [j for j, f in enumerate(got) if j not in used and abs(f - t) <= TOLERANCE_S]
            if near:
                used.add(min(near, key=lambda j: abs(got[j] - t)))
                tp += 1
        out[d] = (tp, len(true_t), len(got))
    return out


def f_measure(tp: int, n_true: int, n_found: int) -> tuple[float, float, float]:
    p = tp / n_found if n_found else 0.0
    r = tp / n_true if n_true else 0.0
    return p, r, (2 * p * r / (p + r) if p + r else 0.0)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--seeds", type=int, nargs=2, default=[0, 70], metavar=("FIRST", "END"))
    ap.add_argument("--bleed", type=float, nargs="+", default=[0.0, 0.05, 0.15])
    ap.add_argument("--duration", type=float, default=20.0)
    args = ap.parse_args()
    for bleed in args.bleed:
        total = collections.defaultdict(lambda: [0, 0, 0])
        by_style = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0, 0]))
        elapsed = 0.0
        seeds = range(*args.seeds)
        for seed in seeds:
            song = ts.drum_groove(seed, duration=args.duration, bleed=bleed)
            t0 = time.perf_counter()
            hits = transcribe(song.parts["drums"])
            elapsed += time.perf_counter() - t0
            style = ts.DRUM_STYLES[seed % len(ts.DRUM_STYLES)]
            for d, counts in score(song.hits, hits).items():
                for acc in (total[d], by_style[style][d]):
                    for i in range(3):
                        acc[i] += counts[i]
        print(f"bleed {bleed}: seeds {args.seeds[0]}..{args.seeds[1] - 1}, {args.duration:g} s each, "
              f"{elapsed / len(seeds):.2f} s per clip")
        for d in DRUMS:
            p, r, f = f_measure(*total[d])
            print(f"  {d:6s} precision {p:.3f} recall {r:.3f} F {f:.3f}  ({total[d][0]}/{total[d][1]} found, {total[d][2]} named)")
        for style in ts.DRUM_STYLES:
            if style in by_style:
                print(f"    {style:10s} " + "  ".join(f"{d} F {f_measure(*by_style[style][d])[2]:.2f}" for d in DRUMS))


if __name__ == "__main__":
    main()
