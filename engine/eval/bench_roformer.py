"""Time BS-RoFormer SW per chunk: v0.3 (fp32 weights under fp16 autocast) against the v0.4 fast
path (native fp16, batched band layers; separation/fast_roformer.py), in one process, on CUDA.

Usage: python eval/bench_roformer.py [--chunks 12] [--warmup 3] [--rounds 2]

The input is a generated band (synth.band_mix), so nothing is read from disk but the weights.
Both variants run in alternation, `--rounds` times, so a GPU warming up or throttling weighs on
both alike. Prints per-chunk latency (median of the timed chunks, device synchronised), peak
memory allocated, and the largest difference between the two outputs.
"""

from __future__ import annotations

import argparse
import dataclasses
import statistics
import time

import numpy as np
import torch

from music_encoder_engine import synth
from music_encoder_engine.separation.msst_separator import MsstSeparator


def chunks(seconds_per_chunk: float, n: int) -> torch.Tensor:
    sr = 44100
    total = seconds_per_chunk * n
    band = synth.band_mix(total, sr)
    mix = synth.to_stereo(sum(band.values())).astype(np.float32)
    length = int(round(seconds_per_chunk * sr))
    return torch.from_numpy(np.ascontiguousarray(mix[:, : length * n])).reshape(2, n, length).permute(1, 0, 2).contiguous()


def time_variant(sep: MsstSeparator, batch: torch.Tensor, warmup: int) -> tuple[list[float], float, torch.Tensor]:
    torch.cuda.reset_peak_memory_stats()
    amp = not sep.fast
    times, first = [], None
    with torch.inference_mode():
        for i in range(batch.shape[0]):
            x = batch[i:i + 1].cuda()
            torch.cuda.synchronize()
            t0 = time.perf_counter()
            with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                out = sep.model(x)
            torch.cuda.synchronize()
            if i >= warmup:
                times.append(1000 * (time.perf_counter() - t0))
            if first is None:
                first = out.float().cpu()
    return times, torch.cuda.max_memory_allocated() / 2**20, first


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chunks", type=int, default=12)
    ap.add_argument("--warmup", type=int, default=3)
    ap.add_argument("--rounds", type=int, default=2)
    a = ap.parse_args()
    seg = 588800 / 44100
    batch = chunks(seg, a.chunks + a.warmup)
    results: dict[str, list[float]] = {"v0.3 autocast": [], "v0.4 fast fp16": []}
    peaks: dict[str, float] = {}
    outs: dict[str, torch.Tensor] = {}
    for _ in range(a.rounds):
        for name, fast in (("v0.3 autocast", False), ("v0.4 fast fp16", True)):
            sep = MsstSeparator("bs_roformer_sw")
            if not fast:
                sep.spec = dataclasses.replace(sep.spec, fast_fp16=False)
            sep.load("cuda")
            assert sep.fast == fast
            times, peak, first = time_variant(sep, batch, a.warmup)
            results[name] += times
            peaks[name] = max(peaks.get(name, 0.0), peak)
            outs[name] = first
            del sep
            torch.cuda.empty_cache()
    base = statistics.median(results["v0.3 autocast"])
    for name, times in results.items():
        med = statistics.median(times)
        print(f"{name:16s} {med:7.1f} ms/chunk (n={len(times)}, min {min(times):.1f}, max {max(times):.1f})"
              f"  x{base / med:.2f}  peak allocated {peaks[name]:.0f} MiB")
    diff = (outs["v0.4 fast fp16"] - outs["v0.3 autocast"]).abs()
    print(f"max |difference| on the first chunk: {diff.max():.5f} (RMS {diff.pow(2).mean().sqrt():.6f})")


if __name__ == "__main__":
    main()
