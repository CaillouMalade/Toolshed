"""Proof 2: Export mobile-ready neural cores to ONNX and benchmark on CPU.

Covers:
1. HTDemucs 6-stem neural core (STFT/iSTFT separated out of the graph):
   - Verify wrapper numerical parity with PyTorch HTDemucs.
   - Export FP32 ONNX (opset 17), inspect all unique ONNX operators.
   - Convert to FP16 ONNX (keep IO float32) and dynamic INT8 ONNX.
   - Measure size on disk, isolated process PeakWorkingSetSize (RAM),
     ONNX Runtime CPUExecutionProvider latency (1, 4, 8 threads), and full
     reconstructed 6-stem audio SNR (overall, per-stem, <200 Hz, sum-to-mix).
2. RoFormer ONNX export feasibility (melband_guitar + bs_roformer_sw cores,
   STFT/iSTFT external, real-arithmetic rotary cos/sin tables, math attention):
   - Export, inspect op counts, measure ONNX size, CPU 4-thread time, and parity.
3. Basic Pitch (basic-pitch-icassp2022-nmp.onnx) 180-second CPU benchmark
   in isolated subprocesses (1 and 4 threads, batch=1 and batch=8).

Usage:
    <venv>/python.exe docs/mobile/proofs/gemini/proof2_onnx_mobile.py
"""

from __future__ import annotations

import argparse
import copy
import ctypes
from ctypes import wintypes
import gc
import json
import math
import os
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

REPO_ROOT = Path(__file__).resolve().parents[4]
ENGINE_SRC = REPO_ROOT / "engine" / "src"
SCRATCH_DEFAULT = Path(tempfile.gettempdir()) / "toolshed-mobile-proofs"
PYDEPS_DEFAULT = SCRATCH_DEFAULT / "pydeps"

for p in (str(ENGINE_SRC), str(PYDEPS_DEFAULT)):
    if p not in sys.path:
        sys.path.insert(0, p)

import onnx  # noqa: E402
import onnxruntime as ort  # noqa: E402
from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: E402
from onnxruntime.transformers import float16 as ort_float16  # noqa: E402

from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp_notes  # noqa: E402
from music_encoder_engine.separation.chunking import chunk_offsets  # noqa: E402
from music_encoder_engine.separation.demucs_separator import _load_pinned  # noqa: E402
from music_encoder_engine.separation.fast_roformer import FastBSRoformer  # noqa: E402
from music_encoder_engine.separation.msst_separator import _build, _state_dict  # noqa: E402
from music_encoder_engine.separation.msst_specs import SPECS as MSST_SPECS  # noqa: E402
from music_encoder_engine.separation.weights import cache_dir  # noqa: E402

SR = 44100
SONG_SAMPLES = 180 * SR


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def peak_rss_mb() -> float:
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    kernel32.K32GetProcessMemoryInfo.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
        wintypes.DWORD,
    ]
    kernel32.K32GetProcessMemoryInfo.restype = wintypes.BOOL
    pmc = PROCESS_MEMORY_COUNTERS()
    pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
    ok = kernel32.K32GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb)
    if not ok:
        return 0.0
    return round(pmc.PeakWorkingSetSize / 2**20, 1)


def make_rich_mix(seconds: float, sr: int = SR) -> np.ndarray:
    n = int(round(seconds * sr))
    t = np.arange(n, dtype=np.float64) / sr
    rng = np.random.default_rng(42)
    beat_phase = np.mod(t, 0.5)
    kick = 0.45 * np.sin(2.0 * np.pi * (55.0 + 60.0 * np.exp(-beat_phase / 0.03)) * beat_phase) * np.exp(-beat_phase / 0.09)
    snare_phase = np.mod(t + 0.5, 1.0)
    snare = 0.22 * rng.standard_normal(n) * np.exp(-snare_phase / 0.05) * (snare_phase < 0.25)
    bass_freq = np.where((t % 2.0) < 1.0, 82.41, 110.0)
    bass_phase = 2.0 * np.pi * np.cumsum(bass_freq) / sr
    bass = 0.28 * np.sin(bass_phase) + 0.12 * np.sin(2.0 * bass_phase) + 0.05 * np.sin(3.0 * bass_phase)
    guitar = (
        0.14 * np.sin(2.0 * np.pi * 164.81 * t)
        + 0.12 * np.sin(2.0 * np.pi * 246.94 * t)
        + 0.10 * np.sin(2.0 * np.pi * 329.63 * t)
        + 0.06 * np.sin(2.0 * np.pi * 659.25 * t)
    ) * (0.6 + 0.4 * np.sin(2.0 * np.pi * 2.0 * t))
    piano = 0.12 * np.exp(-np.mod(t, 1.0) / 0.35) * (
        np.sin(2.0 * np.pi * 261.63 * t) + np.sin(2.0 * np.pi * 329.63 * t)
        + np.sin(2.0 * np.pi * 392.00 * t) + np.sin(2.0 * np.pi * 493.88 * t)
    )
    vox_phase = 2.0 * np.pi * np.cumsum(330.0 + 110.0 * np.sin(2.0 * np.pi * 0.25 * t)) / sr
    vocals = 0.18 * np.sin(vox_phase) + 0.09 * np.sin(2.0 * vox_phase)
    left = kick + snare + bass + 0.9 * guitar + 0.8 * piano + vocals
    right = kick + snare + bass + 0.8 * guitar + 0.9 * piano + 0.95 * vocals
    stereo = np.stack([left, right], axis=0).astype(np.float32)
    peak = float(np.max(np.abs(stereo)))
    return (stereo / peak * 0.9).astype(np.float32) if peak > 0.9 else stereo


def snr_db(ref: np.ndarray, got: np.ndarray) -> float:
    ref64 = ref.astype(np.float64)
    got64 = got.astype(np.float64)
    sig = float(np.sum(ref64 * ref64))
    err = float(np.sum((got64 - ref64) ** 2))
    if sig <= 1e-30:
        return 0.0
    if err <= 1e-30:
        return 140.0
    return round(10.0 * math.log10(sig / err), 2)


def lowpass_200hz(audio: np.ndarray, sr: int = SR, cutoff: float = 200.0) -> np.ndarray:
    n = audio.shape[-1]
    freqs = np.fft.rfftfreq(n, d=1.0 / sr)
    spec = np.fft.rfft(audio.astype(np.float64), axis=-1)
    spec[..., freqs > cutoff] = 0.0
    return np.fft.irfft(spec, n=n, axis=-1).astype(np.float64)


class HTDemucsCore(nn.Module):
    """Exportable real-valued neural core of HTDemucs (STFT/iSTFT stay on the host)."""

    def __init__(self, m: nn.Module, freq_bins_after_enc0: int = 512):
        super().__init__()
        self.encoder = m.encoder
        self.tencoder = m.tencoder
        self.freq_emb = m.freq_emb
        self.freq_emb_scale = m.freq_emb_scale
        self.crosstransformer = m.crosstransformer
        self.bottom_channels = m.bottom_channels
        self.channel_upsampler = getattr(m, "channel_upsampler", None)
        self.channel_downsampler = getattr(m, "channel_downsampler", None)
        self.channel_upsampler_t = getattr(m, "channel_upsampler_t", None)
        self.channel_downsampler_t = getattr(m, "channel_downsampler_t", None)
        self.decoder = m.decoder
        self.tdecoder = m.tdecoder
        self.depth = m.depth
        self.num_sources = len(m.sources)
        self.register_buffer("frs", torch.arange(freq_bins_after_enc0, dtype=torch.long), persistent=False)

    def forward(self, mix: torch.Tensor, mag: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        b, _, fq, t_len = mag.shape
        length = mix.shape[-1]

        mean = mag.mean(dim=(1, 2, 3), keepdim=True)
        std = mag.std(dim=(1, 2, 3), keepdim=True)
        x = (mag - mean) / (1e-5 + std)

        meant = mix.mean(dim=(1, 2), keepdim=True)
        stdt = mix.std(dim=(1, 2), keepdim=True)
        xt = (mix - meant) / (1e-5 + stdt)

        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(self.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(self.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = self.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and self.freq_emb is not None:
                emb = self.freq_emb(self.frs).t().unsqueeze(0).unsqueeze(-1).expand_as(x)
                x = x + self.freq_emb_scale * emb
            saved.append(x)

        if self.crosstransformer:
            if self.bottom_channels:
                bf, cf, ff, tf = x.shape
                x = x.reshape(bf, cf, ff * tf)
                x = self.channel_upsampler(x)
                x = x.reshape(bf, -1, ff, tf)
                xt = self.channel_upsampler_t(xt)
            x, xt = self.crosstransformer(x, xt)
            if self.bottom_channels:
                bf, cf, ff, tf = x.shape
                x = x.reshape(bf, cf, ff * tf)
                x = self.channel_downsampler(x)
                x = x.reshape(bf, -1, ff, tf)
                xt = self.channel_downsampler_t(xt)

        for idx, decode in enumerate(self.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = self.depth - len(self.tdecoder)
            if idx >= offset:
                tdec = self.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    pre = pre[:, :, 0]
                    xt, _ = tdec(pre, None, length_t)
                else:
                    skip_t = saved_t.pop(-1)
                    xt, _ = tdec(xt, skip_t, length_t)

        x_spec = x.view(b, self.num_sources, 4, fq, t_len) * std[:, None] + mean[:, None]
        x_time = xt.view(b, self.num_sources, 2, length) * stdt[:, None] + meant[:, None]
        return x_spec, x_time


class HTDemucsNormCore(nn.Module):
    """Exportable HTDemucs neural core with input/output standardization kept on the host."""

    def __init__(self, m: nn.Module, freq_bins_after_enc0: int = 512):
        super().__init__()
        self.encoder = m.encoder
        self.tencoder = m.tencoder
        self.freq_emb = m.freq_emb
        self.freq_emb_scale = m.freq_emb_scale
        self.crosstransformer = m.crosstransformer
        self.bottom_channels = m.bottom_channels
        self.channel_upsampler = getattr(m, "channel_upsampler", None)
        self.channel_downsampler = getattr(m, "channel_downsampler", None)
        self.channel_upsampler_t = getattr(m, "channel_upsampler_t", None)
        self.channel_downsampler_t = getattr(m, "channel_downsampler_t", None)
        self.decoder = m.decoder
        self.tdecoder = m.tdecoder
        self.depth = m.depth
        self.num_sources = len(m.sources)
        self.register_buffer("frs", torch.arange(freq_bins_after_enc0, dtype=torch.long), persistent=False)

    def forward(self, xt: torch.Tensor, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        b, _, fq, t_len = x.shape
        length = xt.shape[-1]

        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(self.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(self.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = self.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and self.freq_emb is not None:
                emb = self.freq_emb(self.frs).t().unsqueeze(0).unsqueeze(-1).expand_as(x)
                x = x + self.freq_emb_scale * emb
            saved.append(x)

        if self.crosstransformer:
            if self.bottom_channels:
                bf, cf, ff, tf = x.shape
                x = self.channel_upsampler(x.reshape(bf, cf, ff * tf)).reshape(bf, -1, ff, tf)
                xt = self.channel_upsampler_t(xt)
            x, xt = self.crosstransformer(x, xt)
            if self.bottom_channels:
                bf, cf, ff, tf = x.shape
                x = self.channel_downsampler(x.reshape(bf, cf, ff * tf)).reshape(bf, -1, ff, tf)
                xt = self.channel_downsampler_t(xt)

        for idx, decode in enumerate(self.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = self.depth - len(self.tdecoder)
            if idx >= offset:
                tdec = self.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    xt, _ = tdec(pre[:, :, 0], None, length_t)
                else:
                    xt, _ = tdec(xt, saved_t.pop(-1), length_t)

        return x.view(b, self.num_sources, 4, fq, t_len), xt.view(b, self.num_sources, 2, length)


class OnnxRotary(nn.Module):
    """Pure real-valued rotary position embedding for static sequence length."""

    def __init__(self, freqs: torch.Tensor, seq_len: int, interpolate_factor: float = 1.0):
        super().__init__()
        pos = torch.arange(seq_len, dtype=torch.float32) / float(interpolate_factor)
        angles = torch.outer(pos, freqs.detach().float())
        self.register_buffer("cos_t", angles.cos()[None, None, :, :], persistent=False)
        self.register_buffer("sin_t", angles.sin()[None, None, :, :], persistent=False)

    def rotate_queries_or_keys(self, t: torch.Tensor) -> torch.Tensor:
        d = t.shape[-1]
        pair = t.reshape(*t.shape[:-1], d // 2, 2)
        x0 = pair[..., 0]
        x1 = pair[..., 1]
        out0 = x0 * self.cos_t - x1 * self.sin_t
        out1 = x0 * self.sin_t + x1 * self.cos_t
        return torch.stack((out0, out1), dim=-1).reshape(t.shape)


class MelBandCore(nn.Module):
    """ONNX-friendly neural core for MelBandRoformer (STFT/iSTFT external)."""

    def __init__(self, m: nn.Module, t_frames: int):
        super().__init__()
        self.register_buffer("freq_indices", m.freq_indices.detach().clone(), persistent=False)
        self.band_split = m.band_split
        self.layers = m.layers
        self.mask_estimators = m.mask_estimators
        self.num_bands = len(m.num_freqs_per_band)
        self.t_frames = t_frames
        self.dim = m.band_split.to_features[0][1].out_features
        # Replace rotary embeddings with static real cos/sin and set Attend.flash = False
        _patch_roformer_for_onnx(self.layers, t_frames=t_frames, f_bands=self.num_bands)

    def forward(self, stft_flat: torch.Tensor) -> torch.Tensor:
        # stft_flat: [1, 2050, T, 2] (real/imag stacked by (f s))
        x = stft_flat[:, self.freq_indices]  # [1, sum_band_freqs*2, T, 2]
        b, f_tot, t, c = x.shape
        x = x.permute(0, 2, 1, 3).reshape(b, t, f_tot * c)
        x = self.band_split(x)  # [1, T, bands, dim]
        for time_transformer, freq_transformer in self.layers:
            # Time attention: [1, bands, T, dim] -> [bands, T, dim]
            x = x.permute(0, 2, 1, 3).reshape(b * self.num_bands, t, self.dim)
            x = time_transformer(x)
            x = x.reshape(b, self.num_bands, t, self.dim).permute(0, 2, 1, 3)
            # Freq attention: [1, T, bands, dim] -> [T, bands, dim]
            x = x.reshape(b * t, self.num_bands, self.dim)
            x = freq_transformer(x)
            x = x.reshape(b, t, self.num_bands, self.dim)
        masks = torch.stack([fn(x) for fn in self.mask_estimators], dim=1)
        return masks.reshape(b, len(self.mask_estimators), t, -1, 2).permute(0, 1, 3, 2, 4)


class BSRoformerCore(nn.Module):
    """ONNX-friendly neural core for FastBSRoformer (FP32, batched bands, STFT/iSTFT external)."""

    def __init__(self, fast: FastBSRoformer, t_frames: int, n_bands: int = 62):
        super().__init__()
        from music_encoder_engine.separation.vendor.msst.bs_roformer import RMSNorm

        self.band_split = fast.band_split
        self.layers = fast.layers
        self.final_norm = fast.final_norm
        self.mask_estimators = fast.mask_estimators
        self.n_bands = n_bands
        self.t_frames = t_frames
        self.dim = fast.final_norm.gamma.shape[0]
        # Restore RMSNorm's pure F.normalize forward (FastBSRoformer patches it to F.rms_norm,
        # which ONNX opset 17 legacy export rejects).
        for mod in [*self.layers.modules(), self.final_norm]:
            if isinstance(mod, RMSNorm) and "forward" in mod.__dict__:
                del mod.__dict__["forward"]
        _patch_roformer_for_onnx(self.layers, t_frames=t_frames, f_bands=n_bands)

    def forward(self, stft_flat: torch.Tensor) -> torch.Tensor:
        # stft_flat: [1, 2050, T, 2]
        b, f_tot, t, c = stft_flat.shape
        x = stft_flat.permute(0, 2, 1, 3).reshape(b, t, f_tot * c)
        x = self.band_split(x)
        for time_transformer, freq_transformer in self.layers:
            x = x.permute(0, 2, 1, 3).reshape(b * self.n_bands, t, self.dim)
            x = time_transformer(x)
            x = x.reshape(b, self.n_bands, t, self.dim).permute(0, 2, 1, 3)
            x = x.reshape(b * t, self.n_bands, self.dim)
            x = freq_transformer(x)
            x = x.reshape(b, t, self.n_bands, self.dim)
        x = self.final_norm(x)
        mask = self.mask_estimators(x)  # [1, parts, T, f_tot*2]
        return mask.reshape(b, mask.shape[1], t, f_tot, 2).permute(0, 1, 3, 2, 4)


def _patch_roformer_for_onnx(layers: nn.ModuleList, t_frames: int, f_bands: int) -> None:
    for block in layers:
        time_tr, freq_tr = block[0], block[1]
        for tr, seq_len in ((time_tr, t_frames), (freq_tr, f_bands)):
            for mod in tr.modules():
                if hasattr(mod, "flash"):
                    mod.flash = False
                if hasattr(mod, "rotary_embed") and mod.rotary_embed is not None:
                    emb = mod.rotary_embed
                    if not isinstance(emb, OnnxRotary):
                        interp = float(getattr(emb, "interpolate_factor", 1.0))
                        mod.rotary_embed = OnnxRotary(emb.freqs, seq_len=seq_len, interpolate_factor=interp)


def onnx_op_summary(onnx_path: Path) -> dict:
    model = onnx.load(str(onnx_path), load_external_data=False)
    counts = Counter(node.op_type for node in model.graph.node)
    return {
        "total_nodes": sum(counts.values()),
        "unique_op_count": len(counts),
        "op_counts": dict(sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def run_worker_onnx(onnx_path: Path, threads: int, repeats: int, inputs_npz: Path, out_npz: Path | None) -> None:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    opts.log_severity_level = 3
    t_load0 = time.perf_counter()
    sess = ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])
    load_s = time.perf_counter() - t_load0

    data = np.load(inputs_npz)
    feed = {inp.name: data[inp.name] for inp in sess.get_inputs()}

    # Warmup
    outs = sess.run(None, feed)
    times = []
    for _ in range(repeats):
        t0 = time.perf_counter()
        outs = sess.run(None, feed)
        times.append(time.perf_counter() - t0)

    if out_npz is not None:
        np.savez(out_npz, **{out.name: arr for out, arr in zip(sess.get_outputs(), outs)})

    payload = {
        "load_s": round(load_s, 4),
        "chunk_s": round(float(np.median(times)), 4),
        "runs_s": [round(x, 4) for x in times],
        "peak_rss_mb": peak_rss_mb(),
    }
    print(json.dumps(payload), flush=True)


def run_worker_basic_pitch(onnx_path: Path, threads: int, batch: int, seconds: int) -> None:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    opts.log_severity_level = 3
    sess = ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])

    sr = bp_notes.AUDIO_SAMPLE_RATE
    t = np.arange(seconds * sr, dtype=np.float32) / sr
    audio = (0.3 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)

    def run_fn(windows: np.ndarray):
        return sess.run(list(bp_notes.ONNX_OUTPUTS), {bp_notes.ONNX_INPUT: windows})

    # Warmup 1 window
    bp_notes.run_inference(audio[: sr * 4], run_fn, batch=batch)
    t0 = time.perf_counter()
    out = bp_notes.run_inference(audio, run_fn, batch=batch)
    dt = time.perf_counter() - t0
    payload = {
        "threads": threads,
        "batch": batch,
        "seconds": seconds,
        "wall_s": round(dt, 4),
        "frames": int(out["note"].shape[0]),
        "peak_rss_mb": peak_rss_mb(),
    }
    print(json.dumps(payload), flush=True)


def invoke_worker(args_list: list[str]) -> dict:
    env = dict(os.environ)
    env["PYTHONPATH"] = f"{ENGINE_SRC}{os.pathsep}{PYDEPS_DEFAULT}"
    proc = subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), *args_list],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    return json.loads(proc.stdout.strip().splitlines()[-1])


def test_htdemucs_onnx(scratch: Path, mix: np.ndarray) -> dict:
    print("Exporting htdemucs_6s core to ONNX...", flush=True)
    torch.backends.mha.set_fastpath_enabled(False)
    bag = _load_pinned("htdemucs_6s")
    m = copy.deepcopy(bag.models[0]).cpu().eval()
    seg = int(m.segment * SR)
    chunks_180s = len(chunk_offsets(SONG_SAMPLES, seg, 0.25))
    chunk_np = mix[:, :seg]
    x_t = torch.from_numpy(chunk_np).unsqueeze(0)

    with torch.no_grad():
        ref_stems = m(x_t)[0].numpy()
        z = m._spec(x_t)
        mag = m._magnitude(z)

    core = HTDemucsCore(m).eval()
    with torch.inference_mode():
        x_spec_pt, x_time_pt = core(x_t, mag)
        zout = m._mask(z, x_spec_pt)
        x_audio_pt = m._ispec(zout, seg)
        recon_pt = (x_time_pt + x_audio_pt)[0].numpy()
    wrapper_max_diff = float(np.max(np.abs(recon_pt - ref_stems)))
    print(f"  HTDemucsCore wrapper max abs diff vs HTDemucs.forward: {wrapper_max_diff:.2e}", flush=True)

    fp32_path = scratch / "htdemucs_6s_core_fp32.onnx"
    fp16_path = scratch / "htdemucs_6s_core_fp16.onnx"
    int8_path = scratch / "htdemucs_6s_core_int8.onnx"
    inputs_npz = scratch / "htdemucs_inputs.npz"
    np.savez(inputs_npz, mix=x_t.numpy(), mag=mag.numpy())

    t0 = time.perf_counter()
    torch.onnx.export(
        core,
        (x_t, mag),
        str(fp32_path),
        dynamo=False,
        opset_version=17,
        do_constant_folding=True,
        input_names=["mix", "mag"],
        output_names=["x_spec", "x_time"],
    )
    export_s = round(time.perf_counter() - t0, 2)
    op_summary = onnx_op_summary(fp32_path)
    print(f"  Exported FP32 ONNX in {export_s} s ({fp32_path.stat().st_size / 2**20:.1f} MB, {op_summary['total_nodes']} nodes)", flush=True)

    # Convert to FP16
    fp16_ok = True
    fp16_err = None
    try:
        model_fp32 = onnx.load(str(fp32_path))
        try:
            model_fp16 = ort_float16.convert_float_to_float16(model_fp32, keep_io_types=True, disable_shape_infer=False)
        except Exception:
            model_fp16 = ort_float16.convert_float_to_float16(model_fp32, keep_io_types=True, disable_shape_infer=True)
        onnx.save(model_fp16, str(fp16_path))
        del model_fp32, model_fp16
    except Exception as exc:
        fp16_ok = False
        fp16_err = str(exc)

    # Convert to INT8 dynamic
    int8_ok = True
    int8_err = None
    try:
        quantize_dynamic(str(fp32_path), str(int8_path), weight_type=QuantType.QUInt8)
    except Exception as exc:
        int8_ok = False
        int8_err = str(exc)

    def reconstruct_and_score(out_npz_path: Path) -> dict:
        d = np.load(out_npz_path)
        xs = torch.from_numpy(d["x_spec"].astype(np.float32))
        xt = torch.from_numpy(d["x_time"].astype(np.float32))
        with torch.inference_mode():
            zout_o = m._mask(z, xs)
            xa_o = m._ispec(zout_o, seg)
            got = (xt + xa_o)[0].numpy()
        ref_low = lowpass_200hz(ref_stems)
        got_low = lowpass_200hz(got)
        return {
            "overall_snr_db": snr_db(ref_stems, got),
            "low_200hz_overall_snr_db": snr_db(ref_low, got_low),
            "sum_vs_ref_sum_snr_db": snr_db(ref_stems.sum(axis=0), got.sum(axis=0)),
            "sum_vs_mix_snr_db": snr_db(chunk_np, got.sum(axis=0)),
            "max_abs_diff": round(float(np.max(np.abs(got.astype(np.float64) - ref_stems.astype(np.float64)))), 6),
            "per_stem_snr_db": {name: snr_db(ref_stems[i], got[i]) for i, name in enumerate(m.sources)},
            "low_200hz_per_stem_snr_db": {name: snr_db(ref_low[i], got_low[i]) for i, name in enumerate(m.sources)},
        }

    variants = {}
    configs = [("fp32", fp32_path, True, None)]
    if fp16_ok:
        configs.append(("fp16", fp16_path, True, None))
    else:
        configs.append(("fp16", fp16_path, False, fp16_err))
    if int8_ok:
        configs.append(("int8_dynamic", int8_path, True, None))
    else:
        configs.append(("int8_dynamic", int8_path, False, int8_err))

    for vname, vpath, ok, err in configs:
        if not ok:
            variants[vname] = {"ok": False, "error": err}
            continue
        size_mb = round(vpath.stat().st_size / 2**20, 2)
        out_npz = scratch / f"htdemucs_out_{vname}.npz"
        bench_threads = {}
        try:
            for th in (1, 4, 8):
                repeats = 1 if th == 1 else 2
                res = invoke_worker([
                    "--worker-onnx", str(vpath),
                    "--threads", str(th),
                    "--repeats", str(repeats),
                    "--inputs", str(inputs_npz),
                    *(["--out-npz", str(out_npz)] if th == 4 else []),
                ])
                res["extrap_180s_s"] = round(res["chunk_s"] * chunks_180s, 1)
                bench_threads[f"threads_{th}"] = res
            fidelity = reconstruct_and_score(out_npz)
            variants[vname] = {
                "ok": True,
                "size_mb": size_mb,
                "threads": bench_threads,
                "fidelity": fidelity,
            }
            print(f"  {vname}: {size_mb} MB | 4t={bench_threads['threads_4']['chunk_s']} s/chunk "
                  f"({bench_threads['threads_4']['extrap_180s_s']} s/180s) | "
                  f"RSS={bench_threads['threads_4']['peak_rss_mb']} MB | "
                  f"SNR={fidelity['overall_snr_db']} dB (<200Hz {fidelity['low_200hz_overall_snr_db']} dB)", flush=True)
        except Exception as exc:
            variants[vname] = {"ok": False, "size_mb": size_mb, "error": str(exc)}
            print(f"  {vname} failed: {exc}", flush=True)

    return {
        "wrapper_max_abs_diff_vs_pytorch": round(wrapper_max_diff, 8),
        "export_time_s": export_s,
        "opset": 17,
        "chunks_180s": chunks_180s,
        "graph": op_summary,
        "variants": variants,
    }


def test_roformer_onnx(scratch: Path, mix: np.ndarray) -> dict:
    out = {}
    # 1. Mel-Band Guitar (45 MB, 4 layers)
    print("Exporting melband_guitar core to ONNX...", flush=True)
    spec_g = MSST_SPECS["melband_guitar"]
    mg = _build(spec_g)
    mg.load_state_dict(_state_dict(torch.load(cache_dir() / spec_g.weight.filename, map_location="cpu", weights_only=True)), strict=True)
    mg.eval()
    seg_g = spec_g.chunk_size
    x_g = torch.from_numpy(mix[:, :seg_g]).unsqueeze(0)
    with torch.inference_mode():
        win = mg.stft_window_fn(device=torch.device("cpu"))
        stft_g = torch.view_as_real(torch.stft(x_g[0], **mg.stft_kwargs, window=win, return_complex=True))
        # [2, F, T, 2] -> [1, F*2, T, 2]
        stft_flat_g = stft_g.permute(1, 0, 2, 3).reshape(1, -1, stft_g.shape[2], 2)
        t_frames_g = stft_flat_g.shape[2]
    core_g = MelBandCore(copy.deepcopy(mg), t_frames=t_frames_g).eval()
    with torch.inference_mode():
        mask_pt = core_g(stft_flat_g)
    g_onnx = scratch / "melband_guitar_core_fp32.onnx"
    g_inputs = scratch / "melband_guitar_inputs.npz"
    np.savez(g_inputs, stft_flat=stft_flat_g.numpy())
    t0 = time.perf_counter()
    torch.onnx.export(
        core_g, (stft_flat_g,), str(g_onnx),
        dynamo=False, opset_version=17, do_constant_folding=True,
        input_names=["stft_flat"], output_names=["masks"],
    )
    exp_s = round(time.perf_counter() - t0, 2)
    g_out_npz = scratch / "melband_guitar_out.npz"
    g_bench = invoke_worker([
        "--worker-onnx", str(g_onnx),
        "--threads", "4",
        "--repeats", "1",
        "--inputs", str(g_inputs),
        "--out-npz", str(g_out_npz),
    ])
    g_mask_ort = np.load(g_out_npz)["masks"]
    g_ops = onnx_op_summary(g_onnx)
    chunks_g = len(chunk_offsets(SONG_SAMPLES, seg_g, spec_g.overlap))
    out["melband_guitar"] = {
        "ok": True,
        "size_mb": round(g_onnx.stat().st_size / 2**20, 2),
        "export_time_s": exp_s,
        "chunks_180s": chunks_g,
        "graph": g_ops,
        "threads_4": {**g_bench, "extrap_180s_s": round(g_bench["chunk_s"] * chunks_g, 1)},
        "mask_snr_vs_pytorch_db": snr_db(mask_pt.numpy(), g_mask_ort),
    }
    print(f"  melband_guitar ONNX: {out['melband_guitar']['size_mb']} MB | "
          f"4t={g_bench['chunk_s']} s/chunk | mask SNR={out['melband_guitar']['mask_snr_vs_pytorch_db']} dB", flush=True)
    del mg, core_g
    gc.collect()

    # 2. BS-RoFormer SW (699 MB, 12 layers, 6 stems) using batched FastBSRoformer in FP32
    print("Exporting bs_roformer_sw core (FastBSRoformer FP32) to ONNX...", flush=True)
    try:
        spec_sw = MSST_SPECS["bs_roformer_sw"]
        msw = _build(spec_sw)
        msw.load_state_dict(_state_dict(torch.load(cache_dir() / spec_sw.weight.filename, map_location="cpu", weights_only=True)), strict=True)
        msw.eval()
        fast_fp32 = FastBSRoformer(msw, dtype=torch.float32).eval()
        seg_sw = spec_sw.chunk_size
        x_sw = torch.from_numpy(mix[:, :seg_sw]).unsqueeze(0)
        with torch.inference_mode():
            win_sw = fast_fp32.stft_window_fn(device=torch.device("cpu"))
            stft_sw = torch.view_as_real(torch.stft(x_sw[0], **fast_fp32.stft_kwargs, window=win_sw, return_complex=True))
            stft_flat_sw = stft_sw.permute(1, 0, 2, 3).reshape(1, -1, stft_sw.shape[2], 2)
            t_frames_sw = stft_flat_sw.shape[2]
        core_sw = BSRoformerCore(fast_fp32, t_frames=t_frames_sw, n_bands=62).eval()
        with torch.inference_mode():
            mask_sw_pt = core_sw(stft_flat_sw)
        sw_onnx = scratch / "bs_roformer_sw_core_fp32.onnx"
        sw_inputs = scratch / "bs_roformer_sw_inputs.npz"
        np.savez(sw_inputs, stft_flat=stft_flat_sw.numpy())
        t0 = time.perf_counter()
        torch.onnx.export(
            core_sw, (stft_flat_sw,), str(sw_onnx),
            dynamo=False, opset_version=17, do_constant_folding=True,
            input_names=["stft_flat"], output_names=["masks"],
        )
        exp_sw_s = round(time.perf_counter() - t0, 2)
        sw_ops = onnx_op_summary(sw_onnx)
        sw_out_npz = scratch / "bs_roformer_sw_out.npz"
        sw_bench = invoke_worker([
            "--worker-onnx", str(sw_onnx),
            "--threads", "4",
            "--repeats", "1",
            "--inputs", str(sw_inputs),
            "--out-npz", str(sw_out_npz),
        ])
        sw_mask_ort = np.load(sw_out_npz)["masks"]
        chunks_sw = len(chunk_offsets(SONG_SAMPLES, seg_sw, spec_sw.overlap))
        out["bs_roformer_sw"] = {
            "ok": True,
            "size_mb": round(sw_onnx.stat().st_size / 2**20, 2),
            "export_time_s": exp_sw_s,
            "chunks_180s": chunks_sw,
            "graph": sw_ops,
            "threads_4": {**sw_bench, "extrap_180s_s": round(sw_bench["chunk_s"] * chunks_sw, 1)},
            "mask_snr_vs_pytorch_db": snr_db(mask_sw_pt.numpy(), sw_mask_ort),
        }
        print(f"  bs_roformer_sw ONNX: {out['bs_roformer_sw']['size_mb']} MB | "
              f"4t={sw_bench['chunk_s']} s/chunk ({round(sw_bench['chunk_s'] * chunks_sw, 1)} s/180s) | "
              f"RSS={sw_bench['peak_rss_mb']} MB | mask SNR={out['bs_roformer_sw']['mask_snr_vs_pytorch_db']} dB", flush=True)
        del msw, fast_fp32, core_sw
        gc.collect()
    except Exception as exc:
        out["bs_roformer_sw"] = {"ok": False, "error": str(exc)}
        print(f"  bs_roformer_sw ONNX failed: {exc}", flush=True)
    return out


def test_basic_pitch() -> dict:
    print("Benchmarking Basic Pitch ONNX (180 s mono)...", flush=True)
    bp_path = cache_dir() / "basic-pitch-icassp2022-nmp.onnx"
    runs = {}
    for th in (1, 4):
        for batch in (1, 8):
            key = f"threads_{th}_batch_{batch}"
            res = invoke_worker([
                "--worker-bp", str(bp_path),
                "--threads", str(th),
                "--batch", str(batch),
                "--seconds", "180",
            ])
            runs[key] = res
            print(f"  Basic Pitch {key}: {res['wall_s']} s, RSS={res['peak_rss_mb']} MB", flush=True)
    return {
        "size_mb": round(bp_path.stat().st_size / 2**20, 3),
        "runs": runs,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scratch", default=str(SCRATCH_DEFAULT))
    parser.add_argument("--out", default=str(Path(__file__).resolve().with_name("proof2_results.json")))
    parser.add_argument("--worker-onnx", default=None)
    parser.add_argument("--worker-bp", default=None)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--repeats", type=int, default=2)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--seconds", type=int, default=180)
    parser.add_argument("--inputs", default=None)
    parser.add_argument("--out-npz", default=None)
    parser.add_argument("--patch-rss-and-fp16", action="store_true")
    parser.add_argument("--finalize-mobile-metrics", action="store_true")
    args = parser.parse_args()

    if args.finalize_mobile_metrics:
        finalize_mobile_metrics(Path(args.scratch), Path(args.out))
        return
    if args.patch_rss_and_fp16:
        patch_rss_and_fp16_safe(Path(args.scratch), Path(args.out))
        return
    if args.worker_onnx:
        run_worker_onnx(Path(args.worker_onnx), args.threads, args.repeats, Path(args.inputs),
                        Path(args.out_npz) if args.out_npz else None)
        return
    if args.worker_bp:
        run_worker_basic_pitch(Path(args.worker_bp), args.threads, args.batch, args.seconds)
        return

    scratch = Path(args.scratch)
    scratch.mkdir(parents=True, exist_ok=True)
    mix = make_rich_mix(14.0)

    results = {
        "onnx_version": onnx.__version__,
        "onnxruntime_version": ort.__version__,
        "torch_version": torch.__version__,
        "htdemucs_6s": test_htdemucs_onnx(scratch, mix),
        "roformer": test_roformer_onnx(scratch, mix),
        "basic_pitch": test_basic_pitch(),
    }

    out_path = Path(args.out)
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"Wrote {out_path.name}", flush=True)


def patch_rss_and_fp16_safe(scratch: Path, out_path: Path) -> None:
    """Measure isolated PeakWorkingSetSize for cached ONNX artifacts and test FP16-safe op blocklist."""
    print("Patching isolated peak_rss_mb and testing fp16_safe_norm ONNX...", flush=True)
    data = json.loads(out_path.read_text(encoding="utf-8"))
    mix = make_rich_mix(14.0)
    bag = _load_pinned("htdemucs_6s")
    m = copy.deepcopy(bag.models[0]).cpu().eval()
    seg = int(m.segment * SR)
    chunk_np = mix[:, :seg]
    x_t = torch.from_numpy(chunk_np).unsqueeze(0)
    with torch.no_grad():
        ref_stems = m(x_t)[0].numpy()
        z = m._spec(x_t)

    # 1. Build fp16_safe_norm ONNX (keep reductions, norms, and softmax in FP32)
    fp32_path = scratch / "htdemucs_6s_core_fp32.onnx"
    fp16_safe_path = scratch / "htdemucs_6s_core_fp16_safe_norm.onnx"
    inputs_npz = scratch / "htdemucs_inputs.npz"
    block_ops = list(ort_float16.DEFAULT_OP_BLOCK_LIST) + [
        "ReduceMean", "Sub", "Pow", "Sqrt", "Div",
        "InstanceNormalization", "LayerNormalization", "Softmax",
    ]
    model_fp32 = onnx.load(str(fp32_path))
    try:
        model_safe = ort_float16.convert_float_to_float16(
            model_fp32, keep_io_types=True, op_block_list=block_ops, disable_shape_infer=False
        )
    except Exception:
        model_safe = ort_float16.convert_float_to_float16(
            model_fp32, keep_io_types=True, op_block_list=block_ops, disable_shape_infer=True
        )
    onnx.save(model_safe, str(fp16_safe_path))
    del model_fp32, model_safe

    chunks_ht = data["htdemucs_6s"]["chunks_180s"]
    out_safe_npz = scratch / "htdemucs_out_fp16_safe.npz"
    safe_bench = invoke_worker([
        "--worker-onnx", str(fp16_safe_path),
        "--threads", "4",
        "--repeats", "2",
        "--inputs", str(inputs_npz),
        "--out-npz", str(out_safe_npz),
    ])
    safe_bench["extrap_180s_s"] = round(safe_bench["chunk_s"] * chunks_ht, 1)
    d = np.load(out_safe_npz)
    with torch.inference_mode():
        zout_o = m._mask(z, torch.from_numpy(d["x_spec"].astype(np.float32)))
        xa_o = m._ispec(zout_o, seg)
        got = (torch.from_numpy(d["x_time"].astype(np.float32)) + xa_o)[0].numpy()
    ref_low = lowpass_200hz(ref_stems)
    got_low = lowpass_200hz(got)
    data["htdemucs_6s"]["variants"]["fp16_safe_norm"] = {
        "ok": True,
        "size_mb": round(fp16_safe_path.stat().st_size / 2**20, 2),
        "op_block_list_extra": ["ReduceMean", "Sub", "Pow", "Sqrt", "Div", "InstanceNormalization", "LayerNormalization", "Softmax"],
        "threads": {"threads_4": safe_bench},
        "fidelity": {
            "overall_snr_db": snr_db(ref_stems, got),
            "low_200hz_overall_snr_db": snr_db(ref_low, got_low),
            "sum_vs_ref_sum_snr_db": snr_db(ref_stems.sum(axis=0), got.sum(axis=0)),
            "sum_vs_mix_snr_db": snr_db(chunk_np, got.sum(axis=0)),
            "max_abs_diff": round(float(np.max(np.abs(got.astype(np.float64) - ref_stems.astype(np.float64)))), 6),
            "per_stem_snr_db": {name: snr_db(ref_stems[i], got[i]) for i, name in enumerate(m.sources)},
            "low_200hz_per_stem_snr_db": {name: snr_db(ref_low[i], got_low[i]) for i, name in enumerate(m.sources)},
        },
    }
    print(f"  fp16_safe_norm: {data['htdemucs_6s']['variants']['fp16_safe_norm']['size_mb']} MB | "
          f"RSS={safe_bench['peak_rss_mb']} MB | SNR={data['htdemucs_6s']['variants']['fp16_safe_norm']['fidelity']['overall_snr_db']} dB "
          f"(<200Hz {data['htdemucs_6s']['variants']['fp16_safe_norm']['fidelity']['low_200hz_overall_snr_db']} dB)", flush=True)

    # 2. Patch isolated peak_rss_mb for existing ONNX variants (4 threads)
    for vname, fname in (
        ("fp32", "htdemucs_6s_core_fp32.onnx"),
        ("fp16", "htdemucs_6s_core_fp16.onnx"),
        ("int8_dynamic", "htdemucs_6s_core_int8.onnx"),
    ):
        r = invoke_worker([
            "--worker-onnx", str(scratch / fname),
            "--threads", "4", "--repeats", "1", "--inputs", str(inputs_npz),
        ])
        data["htdemucs_6s"]["variants"][vname]["threads"]["threads_4"]["peak_rss_mb"] = r["peak_rss_mb"]
        print(f"  htdemucs_6s {vname} RSS={r['peak_rss_mb']} MB", flush=True)

    for rname, fname, in_npz in (
        ("melband_guitar", "melband_guitar_core_fp32.onnx", "melband_guitar_inputs.npz"),
        ("bs_roformer_sw", "bs_roformer_sw_core_fp32.onnx", "bs_roformer_sw_inputs.npz"),
    ):
        r = invoke_worker([
            "--worker-onnx", str(scratch / fname),
            "--threads", "4", "--repeats", "1", "--inputs", str(scratch / in_npz),
        ])
        data["roformer"][rname]["threads_4"]["peak_rss_mb"] = r["peak_rss_mb"]
        print(f"  {rname} RSS={r['peak_rss_mb']} MB", flush=True)

    bp_path = cache_dir() / "basic-pitch-icassp2022-nmp.onnx"
    for th in (1, 4):
        for batch in (1, 8):
            key = f"threads_{th}_batch_{batch}"
            r = invoke_worker(["--worker-bp", str(bp_path), "--threads", str(th), "--batch", str(batch), "--seconds", "180"])
            data["basic_pitch"]["runs"][key]["peak_rss_mb"] = r["peak_rss_mb"]
            print(f"  basic_pitch {key} RSS={r['peak_rss_mb']} MB", flush=True)

    out_path.write_text(json.dumps(sanitize_json(data), indent=2, allow_nan=False), encoding="utf-8")
    print(f"Patched {out_path.name}", flush=True)


def sanitize_json(obj):
    """Recursively replace non-finite floats (NaN/Inf) with None for strict RFC 8259 JSON."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize_json(v) for v in obj]
    return obj


_PURE_ORT_MEMORY_SCRIPT = r"""
import ctypes, json, sys, time
from ctypes import wintypes
import numpy as np
import onnxruntime as ort

class PMC(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD), ("pf", wintypes.DWORD),
        ("peak_ws", ctypes.c_size_t), ("ws", ctypes.c_size_t),
        ("qpp", ctypes.c_size_t), ("qp", ctypes.c_size_t),
        ("qnp", ctypes.c_size_t), ("qn", ctypes.c_size_t),
        ("commit", ctypes.c_size_t), ("peak_commit", ctypes.c_size_t),
    ]

k = ctypes.WinDLL("kernel32", use_last_error=True)
k.GetCurrentProcess.restype = wintypes.HANDLE
k.K32GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PMC), wintypes.DWORD]
k.K32GetProcessMemoryInfo.restype = wintypes.BOOL

def mem_mb():
    p = PMC(); p.cb = ctypes.sizeof(PMC)
    k.K32GetProcessMemoryInfo(k.GetCurrentProcess(), ctypes.byref(p), p.cb)
    return round(p.peak_ws / 2**20, 1), round(p.ws / 2**20, 1), round(p.peak_commit / 2**20, 1)

cfg = json.loads(sys.argv[1])
opts = ort.SessionOptions()
opts.intra_op_num_threads = cfg["threads"]
opts.inter_op_num_threads = 1
opts.enable_mem_pattern = cfg["arena"]
opts.enable_cpu_mem_arena = cfg["arena"]
opts.log_severity_level = 3

sess = ort.InferenceSession(cfg["onnx_path"], sess_options=opts, providers=["CPUExecutionProvider"])
data = np.load(cfg["inputs_npz"])

if cfg.get("mode") == "bp_batches":
    in_name = sess.get_inputs()[0].name
    out_names = [o.name for o in sess.get_outputs()]
    t0 = time.perf_counter()
    for key in sorted(data.files):
        sess.run(out_names, {in_name: data[key]})
    dt = time.perf_counter() - t0
else:
    feed = {inp.name: data[inp.name] for inp in sess.get_inputs()}
    repeats = int(cfg.get("repeats", 1))
    if repeats <= 0:
        t0 = time.perf_counter()
        outs = sess.run(None, feed)
        dt = time.perf_counter() - t0
    else:
        outs = sess.run(None, feed)
        times = []
        for _ in range(repeats):
            t0 = time.perf_counter()
            outs = sess.run(None, feed)
            times.append(time.perf_counter() - t0)
        dt = float(np.median(times))
    if cfg.get("out_npz"):
        np.savez(cfg["out_npz"], **{o.name: a for o, a in zip(sess.get_outputs(), outs)})

peak_ws, post_ws, peak_commit = mem_mb()
print(json.dumps({
    "chunk_s": round(dt, 4),
    "peak_ws_mb": peak_ws,
    "post_ws_mb": post_ws,
    "peak_commit_mb": peak_commit,
    "torch_imported": ("torch" in sys.modules),
}))
"""


def measure_pure_ort_memory(
    onnx_path: Path,
    inputs_npz: Path,
    threads: int = 4,
    arena: bool = True,
    repeats: int = 1,
    out_npz: Path | None = None,
    mode: str = "onnx",
) -> dict:
    """Run an isolated ONNX Runtime process without importing PyTorch and report OS working set / commit."""
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    cfg = {
        "onnx_path": str(onnx_path),
        "inputs_npz": str(inputs_npz),
        "threads": threads,
        "arena": arena,
        "repeats": repeats,
        "out_npz": str(out_npz) if out_npz else None,
        "mode": mode,
    }
    proc = subprocess.run(
        [sys.executable, "-c", _PURE_ORT_MEMORY_SCRIPT, json.dumps(cfg)],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    return json.loads(proc.stdout.strip().splitlines()[-1])


def _tag_torch_workers(data: dict) -> None:
    """Mark earlier worker RSS measurements that imported PyTorch so they aren't confused with pure-ORT RSS."""
    for v in data.get("htdemucs_6s", {}).get("variants", {}).values():
        for th_info in v.get("threads", {}).values():
            if isinstance(th_info, dict) and "peak_rss_mb" in th_info:
                th_info["worker_imports_torch"] = True
    for r in data.get("roformer", {}).values():
        if isinstance(r, dict) and isinstance(r.get("threads_4"), dict) and "peak_rss_mb" in r["threads_4"]:
            r["threads_4"]["worker_imports_torch"] = True
    for bp_run in data.get("basic_pitch", {}).get("runs", {}).values():
        if isinstance(bp_run, dict) and "peak_rss_mb" in bp_run:
            bp_run["worker_imports_torch"] = True


def finalize_mobile_metrics(scratch: Path, out_path: Path) -> None:
    """Export host-normalized FP16 HTDemucs ONNX, measure pure-ORT RAM, and emit strict RFC 8259 JSON."""
    print("Finalizing HTDemucsNormCore FP16 and pure-ORT memory metrics...", flush=True)
    data = json.loads(out_path.read_text(encoding="utf-8"))
    _tag_torch_workers(data)

    mix = make_rich_mix(14.0)
    torch.backends.mha.set_fastpath_enabled(False)
    bag = _load_pinned("htdemucs_6s")
    m = copy.deepcopy(bag.models[0]).cpu().eval()
    seg = int(m.segment * SR)
    chunk_np = mix[:, :seg]
    x_t = torch.from_numpy(chunk_np).unsqueeze(0)

    with torch.no_grad():
        ref_stems = m(x_t)[0].numpy()
        z = m._spec(x_t)
        mag = m._magnitude(z)
        mean = mag.mean(dim=(1, 2, 3), keepdim=True)
        std = mag.std(dim=(1, 2, 3), keepdim=True)
        x0 = (mag - mean) / (1e-5 + std)
        meant = x_t.mean(dim=(1, 2), keepdim=True)
        stdt = x_t.std(dim=(1, 2), keepdim=True)
        xt0 = (x_t - meant) / (1e-5 + stdt)

    norm_inputs_npz = scratch / "htdemucs_norm_inputs.npz"
    if not norm_inputs_npz.exists():
        np.savez(norm_inputs_npz, xt=xt0.numpy(), x=x0.numpy())

    fp32_norm_path = scratch / "htdemucs_6s_normcore_fp32.onnx"
    fp16_norm_path = scratch / "htdemucs_6s_normcore_fp16.onnx"
    if not fp16_norm_path.exists():
        norm_core = HTDemucsNormCore(m).eval()
        torch.onnx.export(
            norm_core,
            (xt0, x0),
            str(fp32_norm_path),
            opset_version=17,
            input_names=["xt", "x"],
            output_names=["x_spec", "x_time"],
            dynamo=False,
        )
        model_norm32 = onnx.load(str(fp32_norm_path))
        model_norm16 = ort_float16.convert_float_to_float16(model_norm32, keep_io_types=True)
        onnx.save(model_norm16, str(fp16_norm_path))
        del model_norm32, model_norm16, norm_core

    out_norm_npz = scratch / "htdemucs_norm_out_fp16.npz"
    chunks_ht = data["htdemucs_6s"]["chunks_180s"]
    arena_on = measure_pure_ort_memory(
        fp16_norm_path, norm_inputs_npz, threads=4, arena=True, repeats=2, out_npz=out_norm_npz
    )
    arena_off = measure_pure_ort_memory(
        fp16_norm_path, norm_inputs_npz, threads=4, arena=False, repeats=0
    )

    d_out = np.load(out_norm_npz)
    xs_den = torch.from_numpy(d_out["x_spec"].astype(np.float32)) * std[:, None] + mean[:, None]
    xt_den = torch.from_numpy(d_out["x_time"].astype(np.float32)) * stdt[:, None] + meant[:, None]
    with torch.no_grad():
        got = (xt_den + m._ispec(m._mask(z, xs_den), seg))[0].numpy()

    ref_low = lowpass_200hz(ref_stems)
    got_low = lowpass_200hz(got)
    data["htdemucs_6s"]["fp16_nan_root_cause"] = (
        "Naive and op-blocklist FP16 ONNX fail at node 11 (/Cast) converting ReduceProd=2,752,512 "
        "(element count N inside mag.std(dim=(1,2,3))) to float16 (>65,504 -> +Inf -> NaN). "
        "Keeping standardization alongside host STFT/iSTFT fixes ONNX FP16 cleanly."
    )
    data["htdemucs_6s"]["variants"]["fp16_host_norm"] = {
        "ok": True,
        "size_mb": round(fp16_norm_path.stat().st_size / 2**20, 2),
        "threads": {
            "threads_4_pure_ort": {
                **arena_on,
                "extrap_180s_s": round(arena_on["chunk_s"] * chunks_ht, 1),
            }
        },
        "fidelity": {
            "overall_snr_db": snr_db(ref_stems, got),
            "low_200hz_overall_snr_db": snr_db(ref_low, got_low),
            "sum_vs_ref_sum_snr_db": snr_db(ref_stems.sum(axis=0), got.sum(axis=0)),
            "sum_vs_mix_snr_db": snr_db(chunk_np, got.sum(axis=0)),
            "max_abs_diff": round(float(np.max(np.abs(got.astype(np.float64) - ref_stems.astype(np.float64)))), 6),
            "per_stem_snr_db": {name: snr_db(ref_stems[i], got[i]) for i, name in enumerate(m.sources)},
            "low_200hz_per_stem_snr_db": {name: snr_db(ref_low[i], got_low[i]) for i, name in enumerate(m.sources)},
        },
    }
    print(
        f"  fp16_host_norm: {data['htdemucs_6s']['variants']['fp16_host_norm']['size_mb']} MB | "
        f"4t={arena_on['chunk_s']} s/chunk | SNR={data['htdemucs_6s']['variants']['fp16_host_norm']['fidelity']['overall_snr_db']} dB "
        f"(<200Hz {data['htdemucs_6s']['variants']['fp16_host_norm']['fidelity']['low_200hz_overall_snr_db']} dB)",
        flush=True,
    )

    # Pure-ORT memory measurements without importing PyTorch
    ht_inputs_npz = scratch / "htdemucs_inputs.npz"
    mel_inputs_npz = scratch / "melband_guitar_inputs.npz"
    bp_batches_npz = scratch / "bp_batches_180s.npz"
    bp_path = cache_dir() / "basic-pitch-icassp2022-nmp.onnx"

    if not bp_batches_npz.exists():
        sr_bp = bp_notes.AUDIO_SAMPLE_RATE
        t_bp = np.arange(180 * sr_bp, dtype=np.float32) / sr_bp
        audio_bp = (0.3 * np.sin(2.0 * np.pi * 220.0 * t_bp)).astype(np.float32)
        bp_sess = ort.InferenceSession(str(bp_path), providers=["CPUExecutionProvider"])
        bp_out_names = [o.name for o in bp_sess.get_outputs()]
        bp_in_name = bp_sess.get_inputs()[0].name
        captured_batches = {}
        def capture_bp(windows: np.ndarray):
            captured_batches[f"b_{len(captured_batches):03d}"] = windows.astype(np.float32)
            return bp_sess.run(bp_out_names, {bp_in_name: windows})
        bp_notes.run_inference(audio_bp, capture_bp, batch=8)
        np.savez(bp_batches_npz, **captured_batches)
        del bp_sess

    def probe_mem(label: str, model_path: Path, inp_npz: Path, mode: str = "onnx", include_arena_on: bool = True) -> dict:
        res = {}
        if include_arena_on:
            res["arena_on"] = measure_pure_ort_memory(model_path, inp_npz, threads=4, arena=True, repeats=0, mode=mode)
        res["arena_off"] = measure_pure_ort_memory(model_path, inp_npz, threads=4, arena=False, repeats=0, mode=mode)
        on_msg = f"{res['arena_on']['peak_ws_mb']} MB (post {res['arena_on']['post_ws_mb']} MB)" if include_arena_on else "skipped (~21.2 GB in torch worker)"
        print(
            f"  pure_ort {label}: arena_on={on_msg}, "
            f"arena_off={res['arena_off']['peak_ws_mb']} MB (post {res['arena_off']['post_ws_mb']} MB)",
            flush=True,
        )
        return res

    pure_mem = {
        "htdemucs_6s_core_fp32": probe_mem("htdemucs_6s_core_fp32", scratch / "htdemucs_6s_core_fp32.onnx", ht_inputs_npz),
        "htdemucs_6s_normcore_fp16": {"arena_on": arena_on, "arena_off": arena_off},
        "htdemucs_6s_core_int8": probe_mem("htdemucs_6s_core_int8", scratch / "htdemucs_6s_core_int8.onnx", ht_inputs_npz),
        "basic_pitch_180s_t4_b8": probe_mem("basic_pitch_180s_t4_b8", bp_path, bp_batches_npz, mode="bp_batches"),
        "melband_guitar_core_fp32": {
            "skipped_oom": True,
            "note": "Skipped in pure-ORT probe after arena=False exited -1 (Windows commit limit) and arena=True reached 21231.2 MB in the earlier worker; full-chunk un-tiled RoFormer ONNX exceeds mobile RAM budgets.",
        },
    }
    print(
        f"  pure_ort htdemucs_6s_normcore_fp16: arena_on={arena_on['peak_ws_mb']} MB (post {arena_on['post_ws_mb']} MB), "
        f"arena_off={arena_off['peak_ws_mb']} MB (post {arena_off['post_ws_mb']} MB)",
        flush=True,
    )
    data["pure_ort_memory_mb"] = pure_mem

    out_path.write_text(json.dumps(sanitize_json(data), indent=2, allow_nan=False), encoding="utf-8")
    print(f"Finalized strict JSON in {out_path.name}", flush=True)


if __name__ == "__main__":
    main()
