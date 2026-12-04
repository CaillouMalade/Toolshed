"""Time the describe stage on a generated track, part by part.

    uv run python scripts/bench_describe.py [--seconds 180] [--out timings.json]

Uses the synthetic band from synth.py plus three near-silent stems (six stems, like
htdemucs_6s). Each part is timed three times after a warm-up call and the best time is kept,
so the numbers are steady-state; the cost of a cold start is measured by scripts/e2e.py
(`timings.describe_s` of a real run). `--out` also saves the values describe returned, to
compare two versions of the code.
"""

from __future__ import annotations

import argparse
import json
import time

import numpy as np

from music_encoder_engine import describe as d
from music_encoder_engine import synth

SR = 44100


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=180.0)
    ap.add_argument("--out")
    args = ap.parse_args()

    band = synth.band_mix(args.seconds, SR)
    stems = {name: synth.to_stereo(part).astype(np.float32) for name, part in band.items()}
    n = next(iter(stems.values())).shape[1]
    rng = np.random.default_rng(1)
    for extra in ("vocals", "guitar", "piano"):
        stems[extra] = (3e-4 * rng.standard_normal((2, n))).astype(np.float32)
    mix = sum(stems.values()).astype(np.float32)
    mono = d.to_mono(mix)
    d.warm_up()

    timings, results = {}, {}

    def timed(label, fn):
        best, out = float("inf"), None
        for _ in range(3):
            t = time.perf_counter()
            out = fn()
            best = min(best, time.perf_counter() - t)
        timings[label] = round(best, 3)
        print(f"{label:22s} {best:7.3f} s", flush=True)
        return out

    results["tempo"] = timed("tempo", lambda: d.tempo(mono, SR))
    results["key"] = timed("key", lambda: d.key(mono, SR))
    results["loudness"] = timed("loudness", lambda: d.loudness_lufs(mix, SR))
    results["activity"] = timed("stem_activity", lambda: d.stem_activity(mix, stems, SR))
    results["describe"] = timed("describe (all)", lambda: d.describe(mix, SR, stems))
    if hasattr(d, "describe") and "parallel" in d.describe.__code__.co_varnames:
        timed("describe (one thread)", lambda: d.describe(mix, SR, stems, parallel=False))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump({"seconds": args.seconds, "timings": timings, "results": results}, f, indent=1)


if __name__ == "__main__":
    main()
