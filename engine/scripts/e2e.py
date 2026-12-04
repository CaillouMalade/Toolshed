"""End-to-end check: build a synthetic MP4, run the real CLI on it, validate the outputs.

    uv run python scripts/e2e.py --seconds 180 --device cuda --workdir <dir outside the repo>

Writes band.wav, band.mp4 and out/ into --workdir (default: a new temp dir). Prints the
measured timings, GPU memory and the description as JSON. nvidia-smi is sampled every 0.1 s
for whole-GPU memory in use (includes the CUDA context, which torch's counters do not).
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import soundfile as sf

from music_encoder_engine import synth
from music_encoder_engine.contract import check_events, check_result


def gpu_used_mb() -> float | None:
    if not shutil.which("nvidia-smi"):
        return None
    out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                         capture_output=True, text=True)
    try:
        return float(out.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=180.0)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--model", help="separator; omitted, the engine picks its default for the device")
    ap.add_argument("--workdir", type=Path)
    args = ap.parse_args()
    work = args.workdir or Path(tempfile.mkdtemp(prefix="music-encoder-e2e-"))
    work.mkdir(parents=True, exist_ok=True)

    band = synth.band_mix(args.seconds, 44100)
    wav, mp4, out = work / "band.wav", work / "band.mp4", work / "out"
    sf.write(str(wav), synth.to_stereo(sum(band.values())).T, 44100, subtype="FLOAT")
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", f"color=c=black:s=320x240:r=25:d={args.seconds}",
                    "-i", str(wav), "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", str(mp4)], check=True)

    baseline = gpu_used_mb()
    peak = [baseline or 0.0]
    stop = threading.Event()

    def sample():
        while not stop.is_set():
            used = gpu_used_mb()
            if used is not None:
                peak[0] = max(peak[0], used)
            time.sleep(0.1)

    sampler = threading.Thread(target=sample, daemon=True)
    if baseline is not None:
        sampler.start()
    t0 = time.perf_counter()
    command = [sys.executable, "-m", "music_encoder_engine", "process", str(mp4), "--out", str(out),
               "--device", args.device, "--json"]
    if args.model:
        command += ["--model", args.model]
    proc = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
    wall = time.perf_counter() - t0
    stop.set()

    lines = proc.stdout.splitlines()
    problems = check_events(lines)
    result = None
    if proc.returncode == 0:
        problems += check_result(out / "result.json")
        result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    report = {
        "workdir": str(work),
        "exit_code": proc.returncode,
        "audio_seconds": args.seconds,
        "event_count": len(lines),
        "contract_problems": problems,
        "cli_wall_s": round(wall, 2),
        "gpu_used_before_mb": baseline,
        "gpu_used_peak_mb": peak[0] if baseline is not None else None,
        "gpu_delta_mb": round(peak[0] - baseline, 1) if baseline is not None else None,
    }
    if result:
        report.update({
            "model": result["separator"]["name"],
            "device": result["separator"]["device"],
            "timings": result["timings"],
            "torch_peak_reserved_mb": result["resources"]["peak_vram_mb"],
            "realtime_factor_separation": round(args.seconds / result["timings"]["separate_s"], 1),
            "stems": {s["name"]: {k: s[k] for k in ("present", "energy_share", "rms_dbfs", "active_ranges")}
                      for s in result["stems"]},
            "stem_files": sorted(p.name for p in (out / "stems").glob("*.wav")),
            "description": result["description"],
        })
    else:
        report["stderr_tail"] = proc.stderr[-2000:]
    print(json.dumps(report, indent=2))
    return 0 if proc.returncode == 0 and not problems else 1


if __name__ == "__main__":
    sys.exit(main())
