"""Proof 1: can HT Demucs 6 be exported for a phone runtime, how big is it, and how much work
is one song?

What it does, all on this PC (CPU only, no phone):
1. Loads `htdemucs_6s` exactly as the engine does (pinned Hugging Face commit, from the cache).
2. Counts parameters, and the floating-point operations of one 7.8 s window
   (torch.utils.flop_counter, so matrix products and convolutions only).
3. Exports the network *without* its STFT and inverse STFT to ONNX (opset 17). Core ML has no
   complex numbers and mobile runtimes handle STFT badly, so a phone app does the STFT itself
   (Accelerate / KissFFT / Rust) and runs only this "core" in the runtime. That split is also
   what the published Core ML and ONNX conversions do.
4. Checks the ONNX core + an outside inverse STFT against the PyTorch model on the same input.
5. Makes an fp16 copy and an int8 (dynamic, weights only) copy, and reports file sizes and the
   error each one adds (signal-to-error ratio of the stems against fp32 PyTorch, in dB).
6. Times one window on this CPU with ONNX Runtime at 1, 4 and 8 threads, then gives the time for
   a 3-minute song (31 windows at 25 % overlap). That is a *measurement on a laptop CPU*, used
   only as one input to the phone estimates in MOBILE-PLAN.md.

Run (from the repository root, with an environment that has torch, demucs, onnx, onnxruntime
and onnxscript; the engine's own .venv does not have onnx):

    python docs/mobile/proofs/htdemucs_onnx.py --work <scratch folder outside the repo>

The exported files go to --work and must never be committed (they are model weights).

Memory: on 2026-12-08 this script's process peaked at about 9 GB on the laptop, during the fp16
and int8 timing runs (ONNX Runtime's default memory arena, plus fp16 kernels the x86 CPU lacks).
Run it alone, only with more than 12 GB of free memory, and consider dropping the int8 variant
(it is already known to be unusable). `ort_memory.py` measures one window at a time instead.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import sys
import time
from pathlib import Path

import numpy as np
import torch

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "engine" / "src"))


def sdr(ref: np.ndarray, est: np.ndarray) -> float:
    """Signal-to-error ratio in dB (the same formula as the engine's tests, no scaling)."""
    num = float(np.sum(ref.astype(np.float64) ** 2))
    den = float(np.sum((ref.astype(np.float64) - est.astype(np.float64)) ** 2)) + 1e-20
    return 10 * math.log10(num / den + 1e-20)


class Core(torch.nn.Module):
    """HTDemucs.forward from `mag = self._magnitude(z)` to just before `self._mask`, unchanged
    apart from taking the waveform and the spectrogram (complex as channels) as inputs."""

    def __init__(self, m, static_std: bool = False):
        super().__init__()
        self.m = m
        # static_std: compute the standard deviation with the element count as a Python
        # constant. torch.std exports the count as a float computed in the graph (2,752,512 for
        # the spectrogram), which overflows half precision (max 65,504): proof 1b.
        self.static_std = static_std

    def _std(self, x, dims, mean):
        if not self.static_std:
            return x.std(dim=dims, keepdim=True)
        n = 1
        for d in dims:
            n *= x.shape[d]
        return torch.sqrt(((x - mean) ** 2).mean(dim=dims, keepdim=True) * (n / (n - 1)))

    def forward(self, mix: torch.Tensor, mag: torch.Tensor):
        m = self.m
        x = mag
        B, C, Fq, T = x.shape
        mean = x.mean(dim=(1, 2, 3), keepdim=True)
        std = self._std(x, (1, 2, 3), mean)
        x = (x - mean) / (1e-5 + std)
        xt = mix
        meant = xt.mean(dim=(1, 2), keepdim=True)
        stdt = self._std(xt, (1, 2), meant)
        xt = (xt - meant) / (1e-5 + stdt)
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(m.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(m.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = m.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and m.freq_emb is not None:
                frs = torch.arange(x.shape[-2], device=x.device)
                emb = m.freq_emb(frs).t()[None, :, :, None].expand_as(x)
                x = x + m.freq_emb_scale * emb
            saved.append(x)
        if m.crosstransformer:
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = x.reshape(b, c, f * t)
                x = m.channel_upsampler(x)
                x = x.reshape(b, -1, f, t)
                xt = m.channel_upsampler_t(xt)
            x, xt = m.crosstransformer(x, xt)
            if m.bottom_channels:
                b, c, f, t = x.shape
                x = x.reshape(b, c, f * t)
                x = m.channel_downsampler(x)
                x = x.reshape(b, -1, f, t)
                xt = m.channel_downsampler_t(xt)
        for idx, decode in enumerate(m.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = m.depth - len(m.tdecoder)
            if idx >= offset:
                tdec = m.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip, length_t)
        S = len(m.sources)
        x = x.view(B, S, -1, Fq, T)
        x = x * std[:, None] + mean[:, None]
        L = mix.shape[-1]
        xt = xt.view(B, S, -1, L)
        xt = xt * stdt[:, None] + meant[:, None]
        return x, xt


def outside(m, x_spec: torch.Tensor, xt: torch.Tensor, length: int) -> torch.Tensor:
    """What the app would do after the runtime: complex mask -> inverse STFT -> add branches."""
    z = m._mask(None, x_spec)
    return m._ispec(z, length) + xt


def file_mb(p: Path) -> float:
    total = p.stat().st_size
    data = p.with_suffix(p.suffix + ".data")
    if data.exists():
        total += data.stat().st_size
    return total / 1e6


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", required=True, help="scratch folder outside the repository")
    ap.add_argument("--out", default=str(Path(__file__).with_name("htdemucs_onnx.result.json")))
    args = ap.parse_args()
    work = Path(args.work)
    work.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

    from music_encoder_engine.separation.demucs_separator import _load_pinned

    bag = _load_pinned("htdemucs_6s")
    m = bag.models[0].eval()
    sr = m.samplerate
    L = int(m.segment * sr)  # 7.8 s training window: 343980 samples
    res: dict = {"model": "htdemucs_6s", "sources": list(m.sources), "window_samples": L,
                 "window_s": L / sr, "machine": platform.processor() or platform.machine(),
                 "torch": torch.__version__}
    res["parameters"] = int(sum(p.numel() for p in m.parameters()))

    # A test window: band-limited noise plus a few tones, so every branch sees real signal.
    t = torch.arange(L) / sr
    mix = 0.1 * torch.randn(1, 2, L)
    for f in (55.0, 220.0, 440.0, 1320.0):
        mix += 0.1 * torch.sin(2 * math.pi * f * t)
    with torch.no_grad():
        z = m._spec(mix)
        mag = m._magnitude(z)
        core = Core(m).eval()
        ref = m(mix)  # the whole PyTorch model, STFT included
        xs, xt = core(mix, mag)
        mine = outside(m, xs, xt, L)
    res["core_vs_pytorch_sdr_db"] = round(sdr(ref.numpy(), mine.numpy()), 1)

    from torch.utils.flop_counter import FlopCounterMode

    with torch.no_grad(), FlopCounterMode(display=False) as fc:
        core(mix, mag)
    res["gflop_per_window"] = round(fc.get_total_flops() / 1e9, 1)

    # 3-minute song: windows of L with 25 % overlap, as the engine's chunker does.
    song = 180 * sr
    step = int(L * 0.75)
    windows = 1 + math.ceil(max(0, song - L) / step)
    res["windows_per_3min_song"] = windows
    res["gflop_per_3min_song"] = round(res["gflop_per_window"] * windows, 0)

    onnx32 = work / "htdemucs_6s_core.onnx"
    torch.onnx.export(core, (mix, mag), str(onnx32), opset_version=17,
                      input_names=["mix", "mag"], output_names=["spec_out", "time_out"],
                      dynamo=False)
    import onnx
    import onnxruntime as ort

    res["onnx_fp32_mb"] = round(file_mb(onnx32), 1)
    g = onnx.load(str(onnx32))
    res["onnx_op_types"] = sorted({n.op_type for n in g.graph.node})

    from onnxruntime.transformers.float16 import convert_float_to_float16

    onnx16 = work / "htdemucs_6s_core_fp16.onnx"
    onnx.save(convert_float_to_float16(g, keep_io_types=True), str(onnx16))
    res["onnx_fp16_mb"] = round(file_mb(onnx16), 1)

    from onnxruntime.quantization import QuantType, quantize_dynamic

    onnx8 = work / "htdemucs_6s_core_int8.onnx"
    quantize_dynamic(str(onnx32), str(onnx8), weight_type=QuantType.QInt8)
    res["onnx_int8_mb"] = round(file_mb(onnx8), 1)

    feeds = {"mix": mix.numpy(), "mag": mag.numpy()}
    res["variants"] = {}
    for name, path in (("fp32", onnx32), ("fp16", onnx16), ("int8", onnx8)):
        row: dict = {}
        for threads in (1, 4, 8):
            so = ort.SessionOptions()
            so.intra_op_num_threads = threads
            so.inter_op_num_threads = 1
            try:
                sess = ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])
            except Exception as exc:  # an op without a CPU kernel at this precision
                row["error"] = f"{type(exc).__name__}: {str(exc)[:200]}"
                break
            out = sess.run(None, feeds)  # warm-up, and the output for the error check
            times = []
            for _ in range(3):
                t0 = time.perf_counter()
                sess.run(None, feeds)
                times.append(time.perf_counter() - t0)
            sec = sorted(times)[1]
            row[f"s_per_window_{threads}t"] = round(sec, 3)
            row[f"s_per_3min_song_{threads}t"] = round(sec * windows, 1)
            if threads == 1:
                est = outside(m, torch.from_numpy(out[0]).float(), torch.from_numpy(out[1]).float(), L)
                row["stems_vs_pytorch_sdr_db"] = round(sdr(ref.numpy(), est.numpy()), 1)
        res["variants"][name] = row

    Path(args.out).write_text(json.dumps(res, indent=2) + "\n")
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
