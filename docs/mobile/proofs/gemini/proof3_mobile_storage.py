"""Proof 3: Measure mobile stem storage formats, encode/decode times, and summing fidelity.

Generates a 180-second (44.1 kHz stereo) deterministic 6-stem track plus mix,
encodes all 6 stems + mix with FFmpeg into candidate formats (32-bit float WAV,
16-bit PCM WAV, 16-bit FLAC L5/L8, 24-bit FLAC L5, Opus 128k/192k, AAC 192k),
decodes them back to 44.1 kHz float32, checks priming delay via cross-correlation,
computes per-stem SNR and sum-of-6-stems vs original mix SNR, and reports playback
RAM models (Web Audio decoded AudioBuffers vs native Rust streaming ring buffers).

Usage:
    <venv>/python.exe docs/mobile/proofs/gemini/proof3_mobile_storage.py
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 44100
SECONDS = 180
SAMPLES = SR * SECONDS
STEM_NAMES = ("drums", "bass", "other", "vocals", "guitar", "piano")


def make_six_stems(seconds: int = SECONDS, sr: int = SR) -> dict[str, np.ndarray]:
    n = seconds * sr
    t = np.arange(n, dtype=np.float64) / sr
    rng = np.random.default_rng(7)

    # Drums: kick + snare + hihat
    beat = np.mod(t, 0.5)
    kick = 0.35 * np.sin(2.0 * np.pi * (55.0 + 50.0 * np.exp(-beat / 0.03)) * beat) * np.exp(-beat / 0.09)
    snare_p = np.mod(t + 0.5, 1.0)
    snare = 0.16 * rng.standard_normal(n) * np.exp(-snare_p / 0.05) * (snare_p < 0.25)
    hat_p = np.mod(t, 0.25)
    hat = 0.07 * rng.standard_normal(n) * np.exp(-hat_p / 0.02) * (hat_p < 0.08)
    drums = np.stack([kick + snare + 0.8 * hat, kick + snare + 1.0 * hat], axis=0)

    # Bass
    f_bass = np.where((t % 4.0) < 2.0, 82.41, 110.0)
    ph_b = 2.0 * np.pi * np.cumsum(f_bass) / sr
    b_sig = 0.24 * np.sin(ph_b) + 0.10 * np.sin(2.0 * ph_b)
    bass = np.stack([b_sig, b_sig], axis=0)

    # Guitar
    g_l = 0.10 * np.sin(2.0 * np.pi * 164.81 * t) + 0.08 * np.sin(2.0 * np.pi * 246.94 * t) + 0.05 * np.sin(2.0 * np.pi * 329.63 * t)
    g_r = 0.08 * np.sin(2.0 * np.pi * 164.81 * t) + 0.10 * np.sin(2.0 * np.pi * 246.94 * t) + 0.06 * np.sin(2.0 * np.pi * 659.25 * t)
    guitar = np.stack([g_l, g_r], axis=0)

    # Piano
    p_env = np.exp(-np.mod(t, 1.0) / 0.35)
    p_sig = 0.10 * p_env * (np.sin(2.0 * np.pi * 261.63 * t) + np.sin(2.0 * np.pi * 392.00 * t) + np.sin(2.0 * np.pi * 493.88 * t))
    piano = np.stack([p_sig * 0.9, p_sig * 1.0], axis=0)

    # Vocals
    ph_v = 2.0 * np.pi * np.cumsum(330.0 + 90.0 * np.sin(2.0 * np.pi * 0.25 * t)) / sr
    v_sig = 0.14 * np.sin(ph_v) + 0.07 * np.sin(2.0 * ph_v)
    vocals = np.stack([v_sig, v_sig * 0.95], axis=0)

    # Other
    o_sig = 0.08 * np.sin(2.0 * np.pi * 196.0 * t) + 0.05 * np.sin(2.0 * np.pi * 293.66 * t)
    other = np.stack([o_sig * 0.85, o_sig], axis=0)

    stems = {"drums": drums, "bass": bass, "other": other, "vocals": vocals, "guitar": guitar, "piano": piano}
    mix = sum(stems.values())
    peak = float(np.max(np.abs(mix)))
    if peak > 0.9:
        scale = 0.9 / peak
        stems = {k: (v * scale).astype(np.float32) for k, v in stems.items()}
    else:
        stems = {k: v.astype(np.float32) for k, v in stems.items()}
    return stems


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


def estimate_lag_samples(ref_ch: np.ndarray, got_ch: np.ndarray, max_lag: int = 4096) -> int:
    """Find integer sample shift `lag` maximizing correlation between ref[0:N] and got[lag:lag+N]."""
    n = min(SR * 2, len(ref_ch) - max_lag, len(got_ch) - max_lag)
    r = ref_ch[max_lag : max_lag + n].astype(np.float64)
    best_lag = 0
    best_corr = -1e30
    for lag in range(-max_lag, max_lag + 1):
        g = got_ch[max_lag + lag : max_lag + lag + n].astype(np.float64)
        c = float(np.dot(r, g))
        if c > best_corr:
            best_corr = c
            best_lag = lag
    return best_lag


def run_ffmpeg_encode(src_wav: Path, dst: Path, ff_args: list[str]) -> float:
    t0 = time.perf_counter()
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(src_wav), *ff_args, str(dst)],
        check=True,
    )
    return time.perf_counter() - t0


def run_ffmpeg_decode_f32(src: Path, out_raw: Path) -> float:
    t0 = time.perf_counter()
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-ar", str(SR), "-ac", "2", "-f", "f32le", str(out_raw)],
        check=True,
    )
    return time.perf_counter() - t0


def read_raw_f32_stereo(path: Path) -> np.ndarray:
    arr = np.fromfile(path, dtype=np.float32)
    frames = len(arr) // 2
    return arr[: frames * 2].reshape(frames, 2).T


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scratch", default=str(Path(tempfile.gettempdir()) / "toolshed-mobile-proofs"))
    parser.add_argument("--out", default=str(Path(__file__).resolve().with_name("proof3_results.json")))
    parser.add_argument("--keep-scratch", action="store_true")
    args = parser.parse_args()

    work = Path(args.scratch) / "storage"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True, exist_ok=True)

    print("Generating 180 s synthetic 6-stem track...", flush=True)
    stems = make_six_stems()
    mix = sum(stems.values()).astype(np.float32)

    src_dir = work / "src"
    src_dir.mkdir()
    src_paths: dict[str, Path] = {}
    for name, arr in {**stems, "mix": mix}.items():
        p = src_dir / f"{name}.wav"
        sf.write(p, arr.T, SR, subtype="FLOAT")
        src_paths[name] = p

    formats = [
        ("wav_f32", ".wav", ["-c:a", "pcm_f32le"]),
        ("wav_i16", ".wav", ["-c:a", "pcm_s16le"]),
        ("flac_16_l5", ".flac", ["-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "5"]),
        ("flac_16_l8", ".flac", ["-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "8"]),
        ("flac_24_l5", ".flac", ["-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", "-compression_level", "5"]),
        ("opus_128", ".ogg", ["-c:a", "libopus", "-b:a", "128k"]),
        ("opus_192", ".ogg", ["-c:a", "libopus", "-b:a", "192k"]),
        ("aac_192", ".m4a", ["-c:a", "aac", "-b:a", "192k"]),
    ]

    results_formats = {}
    for fmt_name, ext, ff_args in formats:
        fmt_dir = work / fmt_name
        fmt_dir.mkdir()
        stems_bytes = 0
        mix_bytes = 0
        enc_stems_s = 0.0
        dec_stems_s = 0.0
        decoded_stems: dict[str, np.ndarray] = {}

        try:
            for name in (*STEM_NAMES, "mix"):
                dst = fmt_dir / f"{name}{ext}"
                dt_enc = run_ffmpeg_encode(src_paths[name], dst, ff_args)
                sz = dst.stat().st_size
                if name == "mix":
                    mix_bytes = sz
                else:
                    stems_bytes += sz
                    enc_stems_s += dt_enc
                    raw_p = fmt_dir / f"{name}.raw"
                    dt_dec = run_ffmpeg_decode_f32(dst, raw_p)
                    dec_stems_s += dt_dec
                    decoded_stems[name] = read_raw_f32_stereo(raw_p)
                    raw_p.unlink()

            # Measure raw SNR and lag-aligned SNR
            sample_lag = estimate_lag_samples(stems["drums"][0], decoded_stems["drums"][0])
            raw_snrs = {}
            aligned_snrs = {}
            aligned_sum = np.zeros_like(mix, dtype=np.float64)
            raw_sum = np.zeros_like(mix, dtype=np.float64)
            for name in STEM_NAMES:
                ref = stems[name]
                got = decoded_stems[name]
                n_cmp = min(ref.shape[1], got.shape[1])
                raw_snrs[name] = snr_db(ref[:, :n_cmp], got[:, :n_cmp])
                raw_sum[:, :n_cmp] += got[:, :n_cmp]

                if sample_lag >= 0:
                    g_al = got[:, sample_lag:]
                    r_al = ref[:, : g_al.shape[1]]
                    n_al = min(r_al.shape[1], g_al.shape[1])
                    aligned_snrs[name] = snr_db(r_al[:, :n_al], g_al[:, :n_al])
                    aligned_sum[:, :n_al] += g_al[:, :n_al]
                else:
                    off = -sample_lag
                    r_al = ref[:, off:]
                    g_al = got[:, : r_al.shape[1]]
                    n_al = min(r_al.shape[1], g_al.shape[1])
                    aligned_snrs[name] = snr_db(r_al[:, :n_al], g_al[:, :n_al])
                    aligned_sum[:, off : off + n_al] += g_al[:, :n_al]

            n_valid = SAMPLES - abs(sample_lag) - 2048
            stems_mb = round(stems_bytes / 2**20, 2)
            total_mb = round((stems_bytes + mix_bytes) / 2**20, 2)

            entry = {
                "ok": True,
                "stems_6_mb": stems_mb,
                "stems_6_plus_mix_mb": total_mb,
                "library_10_songs_stems_only_gb": round(stems_mb * 10 / 1024, 2),
                "library_50_songs_stems_only_gb": round(stems_mb * 50 / 1024, 2),
                "encode_6_stems_s": round(enc_stems_s, 2),
                "decode_6_stems_s": round(dec_stems_s, 2),
                "detected_lag_samples": int(sample_lag),
                "per_stem_raw_snr_db": raw_snrs,
                "per_stem_aligned_snr_db": aligned_snrs,
                "median_stem_aligned_snr_db": round(float(np.median(list(aligned_snrs.values()))), 2),
                "sum_6_stems_vs_mix_raw_snr_db": snr_db(mix[:, :n_valid], raw_sum[:, :n_valid]),
                "sum_6_stems_vs_mix_aligned_snr_db": snr_db(mix[:, abs(sample_lag) : abs(sample_lag) + n_valid],
                                                            aligned_sum[:, abs(sample_lag) : abs(sample_lag) + n_valid]),
            }
            results_formats[fmt_name] = entry
            print(f"  {fmt_name}: 6stems={stems_mb} MB | enc={entry['encode_6_stems_s']}s dec={entry['decode_6_stems_s']}s | "
                  f"lag={sample_lag} smp | sum_raw={entry['sum_6_stems_vs_mix_raw_snr_db']} dB | "
                  f"sum_aligned={entry['sum_6_stems_vs_mix_aligned_snr_db']} dB", flush=True)
        except Exception as exc:
            results_formats[fmt_name] = {"ok": False, "error": str(exc)}
            print(f"  {fmt_name} failed: {exc}", flush=True)

    # Analytical playback RAM models (180 s stereo, 44.1 kHz & 48 kHz)
    bytes_f32_44k = SAMPLES * 2 * 4
    bytes_f32_48k = int(SECONDS * 48000) * 2 * 4
    bytes_i16_44k = SAMPLES * 2 * 2
    ring_2s_f32_48k = int(2 * 48000) * 2 * 4
    ram_models = {
        "desktop_webaudio_6_stems_48k_f32_mb": round(6 * bytes_f32_48k / 2**20, 1),
        "desktop_webaudio_6_stems_plus_orig_48k_f32_mb": round(7 * bytes_f32_48k / 2**20, 1),
        "native_ram_6_stems_44k_i16_mb": round(6 * bytes_i16_44k / 2**20, 1),
        "native_streaming_6_stems_2s_ring_48k_f32_mb": round(6 * ring_2s_f32_48k / 2**20, 2),
        "single_stem_44k_f32_mb": round(bytes_f32_44k / 2**20, 1),
    }

    payload = {
        "song_seconds": SECONDS,
        "sample_rate": SR,
        "channels": 2,
        "formats": results_formats,
        "playback_ram_models_mb": ram_models,
    }

    out_path = Path(args.out)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Wrote {out_path.name}", flush=True)

    if not args.keep_scratch:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
