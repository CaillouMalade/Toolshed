"""Proof 1: Profile Toolshed's cached separation models for mobile feasibility.

Measures:
1. Exact parameter counts, checkpoint sizes, theoretical FP32/FP16/INT8 footprints,
   and 180-second chunk counts (via engine's chunk_offsets).
2. Exact FLOPs per chunk (via torch.utils.flop_counter.FlopCounterMode) and
   TFLOPs for a 180-second track.
3. CPU single-chunk inference times at 4 threads (mobile big-core proxy) and
   8 threads (desktop baseline), plus CUDA FP32/FP16 chunk times and peak VRAM.
4. Precision fidelity (FP16 autocast, native FP16 neural core, BF16 autocast,
   dynamic INT8 Linear) against FP32 reference, including full-band SNR,
   per-stem SNR, sub-200 Hz SNR, and sum-to-mix preservation.

Usage (from repo root, using engine venv):
    <venv>/python.exe docs/mobile/proofs/gemini/proof1_model_profile.py
"""

from __future__ import annotations

import argparse
import copy
import gc
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
from torch.utils.flop_counter import FlopCounterMode

REPO_ROOT = Path(__file__).resolve().parents[4]
ENGINE_SRC = REPO_ROOT / "engine" / "src"
if str(ENGINE_SRC) not in sys.path:
    sys.path.insert(0, str(ENGINE_SRC))

from music_encoder_engine.separation.chunking import chunk_offsets  # noqa: E402
from music_encoder_engine.separation.demucs_separator import _load_pinned  # noqa: E402
from music_encoder_engine.separation.demucs_weights import MODELS as DEMUCS_MODELS  # noqa: E402
from music_encoder_engine.separation.fast_roformer import FastBSRoformer  # noqa: E402
from music_encoder_engine.separation.msst_separator import _build, _state_dict  # noqa: E402
from music_encoder_engine.separation.msst_specs import SPECS as MSST_SPECS  # noqa: E402
from music_encoder_engine.separation.weights import cache_dir  # noqa: E402


SR = 44100
SONG_SECONDS = 180
SONG_SAMPLES = SR * SONG_SECONDS


def make_rich_mix(seconds: float, sr: int = SR) -> np.ndarray:
    """Deterministic stereo synthetic band mix with strong <200 Hz energy."""
    n = int(round(seconds * sr))
    t = np.arange(n, dtype=np.float64) / sr
    rng = np.random.default_rng(42)

    # Kick drum every 0.5 s (60 Hz body + transient)
    beat_phase = np.mod(t, 0.5)
    kick = 0.45 * np.sin(2.0 * np.pi * (55.0 + 60.0 * np.exp(-beat_phase / 0.03)) * beat_phase) * np.exp(-beat_phase / 0.09)

    # Snare noise burst on beats 2 and 4 (0.25 s offset, every 1.0 s)
    snare_phase = np.mod(t + 0.5, 1.0)
    snare_env = np.exp(-snare_phase / 0.05) * (snare_phase < 0.25)
    snare = 0.22 * rng.standard_normal(n) * snare_env

    # Bassline: E2 (82.41 Hz) and A2 (110 Hz) with 2nd/3rd harmonics
    bass_freq = np.where((t % 2.0) < 1.0, 82.41, 110.0)
    bass_phase = 2.0 * np.pi * np.cumsum(bass_freq) / sr
    bass = 0.28 * np.sin(bass_phase) + 0.12 * np.sin(2.0 * bass_phase) + 0.05 * np.sin(3.0 * bass_phase)

    # Guitar power chord + arpeggio (164.8 - 659.3 Hz)
    guitar = (
        0.14 * np.sin(2.0 * np.pi * 164.81 * t)
        + 0.12 * np.sin(2.0 * np.pi * 246.94 * t)
        + 0.10 * np.sin(2.0 * np.pi * 329.63 * t)
        + 0.06 * np.sin(2.0 * np.pi * 659.25 * t)
    ) * (0.6 + 0.4 * np.sin(2.0 * np.pi * 2.0 * t))

    # Piano chords (C4, E4, G4, B4)
    piano_env = np.exp(-np.mod(t, 1.0) / 0.35)
    piano = 0.12 * piano_env * (
        np.sin(2.0 * np.pi * 261.63 * t)
        + np.sin(2.0 * np.pi * 329.63 * t)
        + np.sin(2.0 * np.pi * 392.00 * t)
        + np.sin(2.0 * np.pi * 493.88 * t)
    )

    # Vocal-like vibrato melody (220 -> 587 Hz)
    vib = 5.0 * np.sin(2.0 * np.pi * 5.5 * t)
    f_vox = 330.0 + 110.0 * np.sin(2.0 * np.pi * 0.25 * t) + vib
    vox_phase = 2.0 * np.pi * np.cumsum(f_vox) / sr
    vocals = 0.18 * np.sin(vox_phase) + 0.09 * np.sin(2.0 * vox_phase) + 0.04 * np.sin(3.0 * vox_phase)

    left = kick + snare + bass + 0.9 * guitar + 0.8 * piano + vocals
    right = kick + snare + bass + 0.8 * guitar + 0.9 * piano + 0.95 * vocals
    stereo = np.stack([left, right], axis=0).astype(np.float32)
    peak = float(np.max(np.abs(stereo)))
    if peak > 0.9:
        stereo = (stereo / peak * 0.9).astype(np.float32)
    return stereo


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
    """Ideal FFT low-pass mask below `cutoff` Hz on the last axis."""
    n = audio.shape[-1]
    freqs = np.fft.rfftfreq(n, d=1.0 / sr)
    spec = np.fft.rfft(audio.astype(np.float64), axis=-1)
    spec[..., freqs > cutoff] = 0.0
    return np.fft.irfft(spec, n=n, axis=-1).astype(np.float64)


def run_htdemucs_native_fp16_core(model: nn.Module, mix: torch.Tensor) -> torch.Tensor:
    """Run HTDemucs with STFT/iSTFT and norm in FP32, and neural core layers in native FP16."""
    from einops import rearrange

    length = mix.shape[-1]
    length_pre_pad = None
    training_length = int(model.segment * model.samplerate)
    if model.use_train_segment and length < training_length:
        length_pre_pad = length
        mix = torch.nn.functional.pad(mix, (0, training_length - length_pre_pad))

    z = model._spec(mix.float())
    mag = model._magnitude(z).to(mix.device).float()
    x = mag

    b, c, fq, t_len = x.shape
    mean = x.mean(dim=(1, 2, 3), keepdim=True)
    std = x.std(dim=(1, 2, 3), keepdim=True)
    x = ((x - mean) / (1e-5 + std)).half()

    xt = mix.float()
    meant = xt.mean(dim=(1, 2), keepdim=True)
    stdt = xt.std(dim=(1, 2), keepdim=True)
    xt = ((xt - meant) / (1e-5 + stdt)).half()

    saved, saved_t, lengths, lengths_t = [], [], [], []
    for idx, encode in enumerate(model.encoder):
        lengths.append(x.shape[-1])
        inject = None
        if idx < len(model.tencoder):
            lengths_t.append(xt.shape[-1])
            tenc = model.tencoder[idx]
            xt = tenc(xt)
            if not tenc.empty:
                saved_t.append(xt)
            else:
                inject = xt
        x = encode(x, inject)
        if idx == 0 and model.freq_emb is not None:
            frs = torch.arange(x.shape[-2], device=x.device)
            emb = model.freq_emb(frs).t()[None, :, :, None].expand_as(x)
            x = x + model.freq_emb_scale * emb
        saved.append(x)

    if model.crosstransformer:
        from demucs.transformer import create_2d_sin_embedding

        if model.bottom_channels:
            _, _, f, _ = x.shape
            x = rearrange(x, "b c f t -> b c (f t)")
            x = model.channel_upsampler(x)
            x = rearrange(x, "b c (f t) -> b c f t", f=f)
            xt = model.channel_upsampler_t(xt)

        ct = model.crosstransformer
        b_ct, c_ct, fr_ct, t1_ct = x.shape
        pos_emb_2d = create_2d_sin_embedding(c_ct, fr_ct, t1_ct, x.device, ct.max_period).to(x.dtype)
        pos_emb_2d = rearrange(pos_emb_2d, "b c fr t1 -> b (t1 fr) c")
        x = rearrange(x, "b c fr t1 -> b (t1 fr) c")
        x = ct.norm_in(x)
        x = x + ct.weight_pos_embed * pos_emb_2d

        b_xt, c_xt, t2_xt = xt.shape
        xt = rearrange(xt, "b c t2 -> b t2 c")
        pos_emb = ct._get_pos_embedding(t2_xt, b_xt, c_xt, x.device).to(xt.dtype)
        pos_emb = rearrange(pos_emb, "t2 b c -> b t2 c")
        xt = ct.norm_in_t(xt)
        xt = xt + ct.weight_pos_embed * pos_emb

        for idx in range(ct.num_layers):
            if idx % 2 == ct.classic_parity:
                x = ct.layers[idx](x)
                xt = ct.layers_t[idx](xt)
            else:
                old_x = x
                x = ct.layers[idx](x, xt)
                xt = ct.layers_t[idx](xt, old_x)

        x = rearrange(x, "b (t1 fr) c -> b c fr t1", t1=t1_ct)
        xt = rearrange(xt, "b t2 c -> b c t2")

        if model.bottom_channels:
            x = rearrange(x, "b c f t -> b c (f t)")
            x = model.channel_downsampler(x)
            x = rearrange(x, "b c (f t) -> b c f t", f=f)
            xt = model.channel_downsampler_t(xt)

    for idx, decode in enumerate(model.decoder):
        skip = saved.pop(-1)
        x, pre = decode(x, skip, lengths.pop(-1))
        offset = model.depth - len(model.tdecoder)
        if idx >= offset:
            tdec = model.tdecoder[idx - offset]
            length_t = lengths_t.pop(-1)
            if tdec.empty:
                pre = pre[:, :, 0]
                xt, _ = tdec(pre, None, length_t)
            else:
                skip_t = saved_t.pop(-1)
                xt, _ = tdec(xt, skip_t, length_t)

    num_sources = len(model.sources)
    x = x.float().view(b, num_sources, -1, fq, t_len)
    x = x * std[:, None] + mean[:, None]
    zout = model._mask(z, x)
    x_audio = model._ispec(zout, training_length if model.use_train_segment else length)

    xt = xt.float().view(b, num_sources, -1, training_length if model.use_train_segment else length)
    xt = xt * stdt[:, None] + meant[:, None]
    out = xt + x_audio
    if length_pre_pad:
        out = out[..., :length_pre_pad]
    return out


def count_flops(fn) -> float | None:
    try:
        with torch.inference_mode():
            with FlopCounterMode(display=False) as fc:
                fn()
        return float(fc.get_total_flops())
    except Exception as exc:
        print(f"  [warn] FlopCounterMode failed: {exc}", flush=True)
        return None


def bench_cpu(fn, threads: int, repeats: int = 2) -> float:
    torch.set_num_threads(threads)
    with torch.inference_mode():
        fn()  # warmup
        times = []
        for _ in range(repeats):
            t0 = time.perf_counter()
            fn()
            times.append(time.perf_counter() - t0)
    return round(float(np.median(times)), 4)


def bench_cuda(fn, repeats: int = 3) -> dict:
    if not torch.cuda.is_available():
        return {"available": False}
    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    with torch.inference_mode():
        fn()  # warmup
        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()
        times = []
        for _ in range(repeats):
            t0 = time.perf_counter()
            fn()
            torch.cuda.synchronize()
            times.append(time.perf_counter() - t0)
    return {
        "available": True,
        "chunk_s": round(float(np.median(times)), 4),
        "peak_allocated_mb": round(torch.cuda.max_memory_allocated() / 2**20, 1),
        "peak_reserved_mb": round(torch.cuda.max_memory_reserved() / 2**20, 1),
    }


def demucs_cache_bytes(model_name: str) -> int:
    import yaml
    from huggingface_hub import hf_hub_download

    repo, revision, yaml_name, _ = DEMUCS_MODELS[model_name]
    yaml_path = Path(hf_hub_download(repo, yaml_name, revision=revision, local_files_only=True))
    bag = yaml.safe_load(yaml_path.read_text(encoding="utf-8"))
    total = yaml_path.stat().st_size
    for sig in bag["models"]:
        p = Path(hf_hub_download(repo, f"{sig}.safetensors", revision=revision, local_files_only=True))
        total += p.stat().st_size
    return total


def precision_metrics(ref: np.ndarray, got: np.ndarray, stem_names: list[str], mix_np: np.ndarray) -> dict:
    per_stem = {name: snr_db(ref[i], got[i]) for i, name in enumerate(stem_names)}
    ref_low = lowpass_200hz(ref)
    got_low = lowpass_200hz(got)
    low_per_stem = {name: snr_db(ref_low[i], got_low[i]) for i, name in enumerate(stem_names)}
    return {
        "overall_snr_db": snr_db(ref, got),
        "low_200hz_overall_snr_db": snr_db(ref_low, got_low),
        "max_abs_diff": round(float(np.max(np.abs(got.astype(np.float64) - ref.astype(np.float64)))), 6),
        "sum_vs_ref_sum_snr_db": snr_db(ref.sum(axis=0), got.sum(axis=0)),
        "sum_vs_mix_snr_db": snr_db(mix_np, got.sum(axis=0)),
        "per_stem_snr_db": per_stem,
        "low_200hz_per_stem_snr_db": low_per_stem,
    }


def profile_htdemucs_6s(mix_full: np.ndarray) -> dict:
    print("Profiling htdemucs_6s...", flush=True)
    bag = _load_pinned("htdemucs_6s")
    m = bag.models[0].eval()
    seg = int(m.segment * SR)
    chunks_180s = len(chunk_offsets(SONG_SAMPLES, seg, 0.25))
    params = sum(p.numel() for p in m.parameters())
    ckpt_bytes = demucs_cache_bytes("htdemucs_6s")

    chunk_np = mix_full[:, :seg]
    x_cpu = torch.from_numpy(chunk_np).unsqueeze(0)

    # FLOPs on neural forward pass
    flops = count_flops(lambda: m(x_cpu))
    gflops = round(flops / 1e9, 2) if flops is not None else None
    tflops_180s = round((flops * chunks_180s) / 1e12, 2) if flops is not None else None

    cpu_4t = bench_cpu(lambda: m(x_cpu), threads=4, repeats=2)
    cpu_8t = bench_cpu(lambda: m(x_cpu), threads=8, repeats=2)

    # CUDA & precision sweep
    with torch.inference_mode():
        ref_cpu = m(x_cpu)[0].numpy()

    cuda_fp32 = {}
    cuda_fp16_amp = {}
    cuda_fp16_native = {}
    cuda_bf16_amp = {}
    prec = {
        "fp32_sum_vs_mix_snr_db": snr_db(chunk_np, ref_cpu.sum(axis=0)),
    }

    if torch.cuda.is_available():
        m_cuda = copy.deepcopy(m).cuda().eval()
        x_cuda = x_cpu.cuda()
        cuda_fp32 = bench_cuda(lambda: m_cuda(x_cuda), repeats=3)
        with torch.inference_mode():
            ref_cuda = m_cuda(x_cuda)[0].cpu().numpy()

        def run_fp16_amp():
            with torch.autocast("cuda", dtype=torch.float16):
                return m_cuda(x_cuda)

        def run_bf16_amp():
            with torch.autocast("cuda", dtype=torch.bfloat16):
                return m_cuda(x_cuda)

        cuda_fp16_amp = bench_cuda(run_fp16_amp, repeats=3)
        cuda_bf16_amp = bench_cuda(run_bf16_amp, repeats=3)
        with torch.inference_mode():
            got_fp16_amp = run_fp16_amp()[0].float().cpu().numpy()
            got_bf16_amp = run_bf16_amp()[0].float().cpu().numpy()
        prec["fp16_autocast_vs_fp32"] = precision_metrics(ref_cuda, got_fp16_amp, list(m.sources), chunk_np)
        prec["bf16_autocast_vs_fp32"] = precision_metrics(ref_cuda, got_bf16_amp, list(m.sources), chunk_np)

        # Native FP16 neural core (STFT/iSTFT + norm in FP32)
        m_half = copy.deepcopy(m).cuda().half().eval()
        cuda_fp16_native = bench_cuda(lambda: run_htdemucs_native_fp16_core(m_half, x_cuda), repeats=3)
        with torch.inference_mode():
            got_fp16_native = run_htdemucs_native_fp16_core(m_half, x_cuda)[0].float().cpu().numpy()
        prec["fp16_native_core_vs_fp32"] = precision_metrics(ref_cuda, got_fp16_native, list(m.sources), chunk_np)

        del m_cuda, m_half, x_cuda
        torch.cuda.empty_cache()

    # Dynamic INT8 on Linear layers (CPU)
    m_int8 = torch.ao.quantization.quantize_dynamic(copy.deepcopy(m), {nn.Linear}, dtype=torch.qint8)
    cpu_4t_int8 = bench_cpu(lambda: m_int8(x_cpu), threads=4, repeats=2)
    with torch.inference_mode():
        got_int8 = m_int8(x_cpu)[0].numpy()
    prec["int8_dynamic_linear_vs_fp32"] = precision_metrics(ref_cpu, got_int8, list(m.sources), chunk_np)

    return {
        "stems": list(m.sources),
        "params": params,
        "checkpoint_mb": round(ckpt_bytes / 2**20, 2),
        "raw_weights_mb": {
            "fp32": round(params * 4 / 2**20, 2),
            "fp16": round(params * 2 / 2**20, 2),
            "int8": round(params / 2**20, 2),
        },
        "chunk_samples": seg,
        "chunk_s": round(seg / SR, 3),
        "overlap": 0.25,
        "chunks_180s": chunks_180s,
        "flops_per_chunk_gflops": gflops,
        "tflops_180s": tflops_180s,
        "cpu_4t_chunk_s": cpu_4t,
        "cpu_4t_180s_extrap_s": round(cpu_4t * chunks_180s, 1),
        "cpu_4t_int8_chunk_s": cpu_4t_int8,
        "cpu_4t_int8_180s_extrap_s": round(cpu_4t_int8 * chunks_180s, 1),
        "cpu_8t_chunk_s": cpu_8t,
        "cpu_8t_180s_extrap_s": round(cpu_8t * chunks_180s, 1),
        "cuda_fp32": cuda_fp32,
        "cuda_fp16_autocast": cuda_fp16_amp,
        "cuda_fp16_native_core": cuda_fp16_native,
        "cuda_bf16_autocast": cuda_bf16_amp,
        "precision_fidelity": prec,
    }


def profile_htdemucs_ft(mix_full: np.ndarray) -> dict:
    print("Profiling htdemucs_ft...", flush=True)
    from demucs.apply import apply_model

    bag = _load_pinned("htdemucs_ft")
    bag.eval()
    seg = int(bag.models[0].segment * SR)
    chunks_180s = len(chunk_offsets(SONG_SAMPLES, seg, 0.25))
    params = sum(p.numel() for p in bag.parameters())
    ckpt_bytes = demucs_cache_bytes("htdemucs_ft")
    x_cpu = torch.from_numpy(mix_full[:, :seg]).unsqueeze(0)

    flops = count_flops(lambda: apply_model(bag, x_cpu, shifts=0, split=False))
    cpu_4t = bench_cpu(lambda: apply_model(bag, x_cpu, shifts=0, split=False), threads=4, repeats=1)
    cpu_8t = bench_cpu(lambda: apply_model(bag, x_cpu, shifts=0, split=False), threads=8, repeats=1)

    cuda_fp32 = {}
    if torch.cuda.is_available():
        bag_cuda = copy.deepcopy(bag).cuda().eval()
        x_cuda = x_cpu.cuda()
        cuda_fp32 = bench_cuda(lambda: apply_model(bag_cuda, x_cuda, shifts=0, split=False), repeats=2)
        del bag_cuda, x_cuda
        torch.cuda.empty_cache()

    return {
        "stems": list(bag.sources),
        "submodels": len(bag.models),
        "params": params,
        "checkpoint_mb": round(ckpt_bytes / 2**20, 2),
        "raw_weights_mb": {
            "fp32": round(params * 4 / 2**20, 2),
            "fp16": round(params * 2 / 2**20, 2),
            "int8": round(params / 2**20, 2),
        },
        "chunk_samples": seg,
        "chunk_s": round(seg / SR, 3),
        "overlap": 0.25,
        "chunks_180s": chunks_180s,
        "flops_per_chunk_gflops": round(flops / 1e9, 2) if flops is not None else None,
        "tflops_180s": round((flops * chunks_180s) / 1e12, 2) if flops is not None else None,
        "cpu_4t_chunk_s": cpu_4t,
        "cpu_4t_180s_extrap_s": round(cpu_4t * chunks_180s, 1),
        "cpu_8t_chunk_s": cpu_8t,
        "cpu_8t_180s_extrap_s": round(cpu_8t * chunks_180s, 1),
        "cuda_fp32": cuda_fp32,
    }


def profile_msst_model(name: str, mix_full: np.ndarray, check_fast_fp16: bool = False) -> dict:
    print(f"Profiling {name}...", flush=True)
    spec = MSST_SPECS[name]
    model = _build(spec)
    w_path = cache_dir() / spec.weight.filename
    ckpt_bytes = w_path.stat().st_size if w_path.is_file() else spec.weight.size
    state = _state_dict(torch.load(w_path, map_location="cpu", weights_only=True))
    model.load_state_dict(state, strict=True)
    model.eval()

    seg = spec.chunk_size
    chunks_default = len(chunk_offsets(SONG_SAMPLES, seg, spec.overlap))
    chunks_025 = len(chunk_offsets(SONG_SAMPLES, seg, 0.25))
    params = sum(p.numel() for p in model.parameters())
    chunk_np = mix_full[:, :seg]
    x_cpu = torch.from_numpy(chunk_np).unsqueeze(0)

    flops = count_flops(lambda: model(x_cpu))
    # For bs_roformer_sw on CPU, 1 timed repeat after warmup keeps script runtime reasonable.
    cpu_repeats = 1 if name in ("bs_roformer_sw", "scnet_xl_ihf") else 2
    cpu_4t = bench_cpu(lambda: model(x_cpu), threads=4, repeats=cpu_repeats)
    cpu_8t = bench_cpu(lambda: model(x_cpu), threads=8, repeats=cpu_repeats)

    cuda_fp32 = {}
    cuda_fp16 = {}
    prec = {}
    if torch.cuda.is_available():
        m_cuda = copy.deepcopy(model).cuda().eval()
        x_cuda = x_cpu.cuda()
        cuda_fp32 = bench_cuda(lambda: m_cuda(x_cuda), repeats=2)
        with torch.inference_mode():
            ref_cuda = m_cuda(x_cuda)[0]
            if ref_cuda.ndim == 2:
                ref_cuda = ref_cuda.unsqueeze(0)
            ref_np = ref_cuda.cpu().numpy()

        if check_fast_fp16:
            fast = FastBSRoformer(copy.deepcopy(model)).cuda().eval()
            cuda_fp16 = bench_cuda(lambda: fast(x_cuda), repeats=2)
            with torch.inference_mode():
                got_np = fast(x_cuda)[0].float().cpu().numpy()
            prec["fast_fp16_vs_fp32"] = precision_metrics(ref_np, got_np, list(spec.outputs), chunk_np)
            del fast
        else:
            def run_amp():
                with torch.autocast("cuda", dtype=torch.float16):
                    return m_cuda(x_cuda)

            cuda_fp16 = bench_cuda(run_amp, repeats=2)
            with torch.inference_mode():
                got = run_amp()[0]
                if got.ndim == 2:
                    got = got.unsqueeze(0)
                got_np = got.float().cpu().numpy()
            prec["fp16_autocast_vs_fp32"] = precision_metrics(ref_np, got_np, list(spec.outputs), chunk_np)

        del m_cuda, x_cuda
        torch.cuda.empty_cache()

    del model, state
    gc.collect()

    return {
        "arch": spec.arch,
        "stems": list(spec.outputs) + ([spec.residual] if spec.residual else []),
        "params": params,
        "checkpoint_mb": round(ckpt_bytes / 2**20, 2),
        "raw_weights_mb": {
            "fp32": round(params * 4 / 2**20, 2),
            "fp16": round(params * 2 / 2**20, 2),
            "int8": round(params / 2**20, 2),
        },
        "chunk_samples": seg,
        "chunk_s": round(seg / SR, 3),
        "overlap": spec.overlap,
        "chunks_180s": chunks_default,
        "chunks_180s_at_025_overlap": chunks_025,
        "flops_per_chunk_gflops": round(flops / 1e9, 2) if flops is not None else None,
        "tflops_180s": round((flops * chunks_default) / 1e12, 2) if flops is not None else None,
        "tflops_180s_at_025_overlap": round((flops * chunks_025) / 1e12, 2) if flops is not None else None,
        "cpu_4t_chunk_s": cpu_4t,
        "cpu_4t_180s_extrap_s": round(cpu_4t * chunks_default, 1),
        "cpu_8t_chunk_s": cpu_8t,
        "cpu_8t_180s_extrap_s": round(cpu_8t * chunks_default, 1),
        "cuda_fp32": cuda_fp32,
        "cuda_fp16": cuda_fp16,
        "precision_fidelity": prec,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scratch", default=str(Path(tempfile.gettempdir()) / "toolshed-mobile-proofs"))
    parser.add_argument("--out", default=str(Path(__file__).resolve().with_name("proof1_results.json")))
    args = parser.parse_args()

    Path(args.scratch).mkdir(parents=True, exist_ok=True)
    # 14 s is long enough for every single-chunk window (max 13.35 s for bs_roformer_sw)
    mix = make_rich_mix(14.0)

    results = {
        "note": "Measured on Windows desktop (Ryzen 9 8945HS, RTX 4050 Laptop 6 GB); GPU contention from concurrent agents possible.",
        "torch_version": torch.__version__,
        "cuda_available": torch.cuda.is_available(),
        "cuda_device_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        "song_seconds": SONG_SECONDS,
        "sample_rate": SR,
        "models": {},
    }

    results["models"]["htdemucs_6s"] = profile_htdemucs_6s(mix)
    results["models"]["melband_guitar"] = profile_msst_model("melband_guitar", mix, check_fast_fp16=False)
    results["models"]["scnet_xl_ihf"] = profile_msst_model("scnet_xl_ihf", mix, check_fast_fp16=False)
    results["models"]["bs_roformer_sw"] = profile_msst_model("bs_roformer_sw", mix, check_fast_fp16=True)
    results["models"]["htdemucs_ft"] = profile_htdemucs_ft(mix)

    out_path = Path(args.out)
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print(f"Wrote {out_path.name}", flush=True)


if __name__ == "__main__":
    main()
