"""Proof 1b: proof 1 found that HT Demucs 6 in plain fp16 gives NaN (an overflow), which matches
the Neural Engine failure reported by a published Core ML export. Two ways around it:

A. fp16 only on disk: the weights are stored in half precision (half the download), then
   widened to fp32 when the model loads, so the arithmetic stays fp32.
B. Mixed precision: fp16 everywhere except the operations that sum many squares or divide by
   them (normalisations, softmax, the statistics), which stay fp32.

C. As B, but the network exported again with the two standard deviations computed from a
   constant element count (`Core(static_std=True)` in proof 1). B still gave NaN: the count
   (2,752,512 elements) was computed inside the graph and cast to half precision, whose largest
   value is 65,504. With the count as a constant, only the statistics need fp32.

All are scored against the fp32 PyTorch model on proof 1's test window, as signal-to-error
ratio of the stems in dB (higher is closer; 60 dB and above is far below audibility), and B and C are
timed with ONNX Runtime on this CPU like proof 1.

    python docs/mobile/proofs/htdemucs_fp16.py --work <the same scratch folder as proof 1>
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch

import htdemucs_onnx as p1  # proof 1, same folder

KEEP_FP32 = ["ReduceMean", "Pow", "Sqrt", "Div", "LayerNormalization", "InstanceNormalization",
             "Softmax", "Erf", "ReduceProd", "Cast", "Sub"]
# Variant C: the core exported again with the element counts as constants (p1.Core static_std),
# then converted with only the statistics kept in fp32.
KEEP_FP32_C = ["ReduceMean", "Pow", "Sqrt", "Div", "LayerNormalization", "InstanceNormalization",
               "Softmax"]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True)
    ap.add_argument("--out", default=str(Path(__file__).with_name("htdemucs_fp16.result.json")))
    args = ap.parse_args()
    work = Path(args.work)
    torch.manual_seed(0)

    from music_encoder_engine.separation.demucs_separator import _load_pinned

    m = _load_pinned("htdemucs_6s").models[0].eval()
    sr = m.samplerate
    L = int(m.segment * sr)
    t = torch.arange(L) / sr
    mix = 0.1 * torch.randn(1, 2, L)
    for f in (55.0, 220.0, 440.0, 1320.0):
        mix += 0.1 * torch.sin(2 * math.pi * f * t)
    res: dict = {}
    with torch.no_grad():
        ref = m(mix).numpy()
        mag = m._magnitude(m._spec(mix))

        # A: round every weight to fp16 and back, run in fp32.
        state = {k: v.clone() for k, v in m.state_dict().items()}
        for p in m.parameters():
            p.copy_(p.half().float())
        res["A_fp16_storage_sdr_db"] = round(p1.sdr(ref, m(mix).numpy()), 1)
        m.load_state_dict(state)

    import onnx
    import onnxruntime as ort
    from onnxruntime.transformers.float16 import convert_float_to_float16

    g = onnx.load(str(work / "htdemucs_6s_core.onnx"))
    mixed = work / "htdemucs_6s_core_mixed.onnx"
    onnx.save(convert_float_to_float16(g, keep_io_types=True, op_block_list=KEEP_FP32), str(mixed))
    res["B_mixed_onnx_mb"] = round(mixed.stat().st_size / 1e6, 1)
    res["B_ops_kept_fp32"] = KEEP_FP32
    feeds = {"mix": mix.numpy(), "mag": mag.numpy()}
    for threads in (1, 8):
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        sess = ort.InferenceSession(str(mixed), so, providers=["CPUExecutionProvider"])
        out = sess.run(None, feeds)
        times = []
        for _ in range(3):
            t0 = time.perf_counter()
            sess.run(None, feeds)
            times.append(time.perf_counter() - t0)
        res[f"B_s_per_window_{threads}t"] = round(sorted(times)[1], 3)
        if threads == 1:
            with torch.no_grad():
                est = p1.outside(m, torch.from_numpy(out[0]).float(), torch.from_numpy(out[1]).float(), L)
            v = p1.sdr(ref, est.numpy())
            res["B_mixed_sdr_db"] = None if not np.isfinite(v) else round(v, 1)
            res["B_any_nan"] = bool(np.isnan(out[0]).any() or np.isnan(out[1]).any())
    # C: re-export with static element counts, convert, score and time.
    core_c = p1.Core(m, static_std=True).eval()
    onnx_c32 = work / "htdemucs_6s_core_static.onnx"
    torch.onnx.export(core_c, (mix, mag), str(onnx_c32), opset_version=17,
                      input_names=["mix", "mag"], output_names=["spec_out", "time_out"], dynamo=False)
    gc = onnx.load(str(onnx_c32))
    onnx_c16 = work / "htdemucs_6s_core_static_mixed.onnx"
    onnx.save(convert_float_to_float16(gc, keep_io_types=True, op_block_list=KEEP_FP32_C), str(onnx_c16))
    res["C_ops_kept_fp32"] = KEEP_FP32_C
    res["C_onnx_mb"] = round(onnx_c16.stat().st_size / 1e6, 1)
    for label, path in (("C_fp32_static", onnx_c32), ("C_mixed", onnx_c16)):
        sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        out = sess.run(None, feeds)
        t0 = time.perf_counter()
        sess.run(None, feeds)
        res[f"{label}_s_per_window_default_threads"] = round(time.perf_counter() - t0, 3)
        res[f"{label}_any_nan"] = bool(np.isnan(out[0]).any() or np.isnan(out[1]).any())
        with torch.no_grad():
            est = p1.outside(m, torch.from_numpy(out[0]).float(), torch.from_numpy(out[1]).float(), L)
        v = p1.sdr(ref, est.numpy())
        res[f"{label}_sdr_db"] = None if not np.isfinite(v) else round(v, 1)
    Path(args.out).write_text(json.dumps(res, indent=2) + "\n")
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
