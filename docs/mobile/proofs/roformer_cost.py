"""Proof 2: how much heavier is BS-RoFormer SW than HT Demucs 6, per second of music?

Builds the engine's `bs_roformer_sw` network from its spec (the vendored MIT network code),
loads the cached checkpoint if one is given, counts parameters and the floating-point
operations of one chunk (torch.utils.flop_counter: matrix products, convolutions and
attention), and times one chunk on this PC's CPU in fp32 PyTorch. No export: the point is the
size of the work, which decides whether a phone can do it at all.

    python docs/mobile/proofs/roformer_cost.py [--ckpt <path to BS-Rofo-SW-Fixed.ckpt>]

Without --ckpt the weights are random: the counts and the timing are the same, only the output
is meaningless. The checkpoint lives in the engine's cache (outside the repository) and is
never committed.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import torch

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "engine" / "src"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default=None)
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--out", default=str(Path(__file__).with_name("roformer_cost.result.json")))
    args = ap.parse_args()
    torch.set_num_threads(args.threads)

    from music_encoder_engine.separation.msst_separator import _build, _state_dict
    from music_encoder_engine.separation.msst_specs import SPECS

    spec = SPECS["bs_roformer_sw"]
    kw = dict(spec.model_kwargs)
    kw["flash_attn"] = False  # plain attention on the CPU; same arithmetic
    from dataclasses import replace

    net = _build(replace(spec, model_kwargs=kw)).eval()
    if args.ckpt:
        state = _state_dict(torch.load(args.ckpt, map_location="cpu", weights_only=False))
        net.load_state_dict(state, strict=False)
    sr = 44100
    chunk = spec.chunk_size  # 588800 samples, 13.35 s
    res = {"model": "bs_roformer_sw", "chunk_samples": chunk, "chunk_s": round(chunk / sr, 2),
           "parameters": int(sum(p.numel() for p in net.parameters())),
           "weights_loaded": bool(args.ckpt)}
    x = 0.1 * torch.randn(1, 2, chunk)

    from torch.utils.flop_counter import FlopCounterMode

    with torch.no_grad(), FlopCounterMode(display=False) as fc:
        net(x)
    res["gflop_per_chunk"] = round(fc.get_total_flops() / 1e9, 1)
    res["gflop_per_second_of_audio"] = round(res["gflop_per_chunk"] / (chunk / sr), 1)
    # The engine's default overlap for this model is 2 (half-overlapping chunks).
    step = chunk // 2
    song = 180 * sr
    chunks = 1 + math.ceil(max(0, song - chunk) / step)
    res["chunks_per_3min_song_overlap_2"] = chunks
    res["gflop_per_3min_song"] = round(res["gflop_per_chunk"] * chunks)

    with torch.no_grad():
        net(x)  # warm-up
        times = []
        for _ in range(2):
            t0 = time.perf_counter()
            net(x)
            times.append(time.perf_counter() - t0)
    res[f"cpu_fp32_s_per_chunk_{args.threads}t"] = round(min(times), 2)
    res[f"cpu_fp32_s_per_3min_song_{args.threads}t"] = round(min(times) * chunks, 0)
    Path(args.out).write_text(json.dumps(res, indent=2) + "\n")
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
