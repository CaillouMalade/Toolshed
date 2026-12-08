"""Proof 3: the exported HT Demucs 6 graph in ONNX Runtime on the CPU: speed per thread count,
and what fp16 and int8 weights do to file size and to the output.

ONNX Runtime's CPU provider is the same code path ONNX Runtime Mobile uses on a phone without a
GPU/NPU delegate, so these timings, scaled by a CPU benchmark ratio, are the conservative phone
baseline. Input is generated audio. "SNR against fp32" compares stems with the fp32 graph's stems
on that generated audio; it is NOT a separation-quality (SDR) measurement on music.

Run (from engine/): python ../docs/mobile/proofs/fable/p3_onnx_runtime.py <dir_with_onnx_outside_repo>
"""
import json, sys, time
from pathlib import Path
import numpy as np, onnx, onnxruntime as ort, torch

d = Path(sys.argv[1]); src = d / "htdemucs_6s_core.onnx"
from music_encoder_engine.separation.demucs_separator import DemucsSeparator
from music_encoder_engine.synth import band_mix, to_stereo
sep = DemucsSeparator("htdemucs_6s"); sep.load("cpu"); m = sep.model.models[0].eval()
SR = 44100; SEG = int(m.segment * SR)
mix = torch.from_numpy(to_stereo(sum(band_mix(8.0, SR).values())).astype(np.float32)[:, :SEG])[None]
t = time.perf_counter(); z = m._spec(mix); mag = m._magnitude(z); stft_s = time.perf_counter() - t
feeds = {"mag": mag.numpy(), "mix": mix.numpy()}


def run(path, threads, n=3, opt=None):
    so = ort.SessionOptions(); so.intra_op_num_threads = threads
    if opt is not None: so.graph_optimization_level = opt
    t = time.perf_counter(); s = ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])
    load = time.perf_counter() - t
    f = {k: v.astype(np.float16) if s.get_inputs()[0].type == "tensor(float16)" else v for k, v in feeds.items()}
    ts = []
    for _ in range(n):
        t = time.perf_counter(); out = s.run(None, f); ts.append(time.perf_counter() - t)
    return out, load, ts


def stems(out):
    x, xt = (torch.from_numpy(o.astype(np.float32)) for o in out)
    return xt + m._ispec(m._mask(z, x), SEG)


res = {"stft_host_s": round(stft_s, 4), "fp32": {}}
ref = None
for th in (1, 2, 4, 8):
    out, load, ts = run(src, th)
    res["fp32"][f"threads_{th}"] = {"per_window_s": round(min(ts[1:]), 2), "first_run_s": round(ts[0], 2),
                                     "load_s": round(load, 2), "x_realtime": round(7.8 / min(ts[1:]), 2),
                                     "extrapolated_180s_song_s": round(min(ts[1:]) * 31, 1)}
    ref = stems(out)
t = time.perf_counter(); m._ispec(m._mask(z, torch.from_numpy(out[0])), SEG); res["istft_host_s"] = round(time.perf_counter() - t, 4)
res["fp32"]["file_mb"] = round(src.stat().st_size / 2**20, 1)


def snr(a):
    e = a - ref
    return round(float(10 * torch.log10(ref.pow(2).sum() / e.pow(2).sum())), 1)


# fp16 weights with fp32 inputs/outputs (what Core ML does by default, and what halves the download)
try:
    from onnxconverter_common import float16
    p16 = d / "htdemucs_6s_core_fp16.onnx"
    onnx.save(float16.convert_float_to_float16(onnx.load(str(src)), keep_io_types=True), str(p16))
    out, load, ts = run(p16, 4)
    res["fp16"] = {"file_mb": round(p16.stat().st_size / 2**20, 1), "snr_vs_fp32_db": snr(stems(out)),
                   "per_window_s_4_threads_cpu": round(min(ts[1:]), 2),
                   "note": "CPU has no fast fp16 kernels; speed here says nothing about a phone GPU/NPU"}
except Exception as exc:
    res["fp16"] = {"error": f"{type(exc).__name__}: {str(exc)[:300]}"}

# int8 weights, dynamic quantisation (no calibration data needed)
try:
    from onnxruntime.quantization import quantize_dynamic, QuantType
    for name, ops in (("int8_matmul_only", ["MatMul", "Gemm"]), ("int8_all", None)):
        p8 = d / f"htdemucs_6s_core_{name}.onnx"
        kw = {} if ops is None else {"op_types_to_quantize": ops}
        quantize_dynamic(str(src), str(p8), weight_type=QuantType.QInt8, **kw)
        try:
            out, load, ts = run(p8, 4)
            res[name] = {"file_mb": round(p8.stat().st_size / 2**20, 1), "snr_vs_fp32_db": snr(stems(out)),
                         "per_window_s_4_threads_cpu": round(min(ts[1:]), 2)}
        except Exception as exc:
            res[name] = {"file_mb": round(p8.stat().st_size / 2**20, 1), "run_error": f"{type(exc).__name__}: {str(exc)[:200]}"}
except Exception as exc:
    res["int8"] = {"error": f"{type(exc).__name__}: {str(exc)[:300]}"}
print(json.dumps(res, indent=1))
