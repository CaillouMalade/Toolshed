"""Speed and memory test on a ~3-minute file: 26 MUSDB test mixtures (7 s each) joined into
one MP4 (3:02), run through the engine CLI.

Usage: python eval/long_timing.py <data_dir> <work_dir> <engine_exe> <device> [--model NAME]
           [--score] [--repeat N] [--cool-to CELSIUS]

Prints the engine's timings and peak VRAM. `--score` also scores the stems against the joined
ground truth with museval. The joins every 7 s are abrupt, so that score is only good for
comparing settings on a file long enough to need several windows (the 7-second clips fit in
one window, so they cannot show what the overlap between windows does).

A laptop GPU slows down when it is hot: the same model took 40 s on a cool GPU and 65 s right
after two minutes of load. So `--repeat N` runs the engine N times and reports every
separation time and their median, `--cool-to C` waits before each run until the GPU is at or
below C degrees (at most 3 minutes), and each run records the GPU's temperature, clock and
power draw (nvidia-smi, every 2 s) so a throttled run can be recognised.
"""
import argparse
import json
import statistics
import subprocess
import threading
import time
from pathlib import Path

import musdb
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument("data"), ap.add_argument("work"), ap.add_argument("exe"), ap.add_argument("device")
ap.add_argument("--model")
ap.add_argument("--score", action="store_true")
ap.add_argument("--repeat", type=int, default=1)
ap.add_argument("--cool-to", type=float)
a = ap.parse_args()


def gpu_state() -> tuple[float, float, float] | None:
    """(temperature C, graphics clock MHz, power W) from nvidia-smi, or None without one."""
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=temperature.gpu,clocks.gr,power.draw",
                              "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=10).stdout
        t, c, w = (float(x) for x in out.strip().splitlines()[0].split(","))
        return t, c, w
    except Exception:
        return None


def run_engine(cmd: list[str]) -> tuple[subprocess.CompletedProcess, dict]:
    """Run the engine once; sample the GPU every 2 s while it runs."""
    if a.cool_to is not None:
        deadline = time.time() + 180
        while (state := gpu_state()) and state[0] > a.cool_to and time.time() < deadline:
            time.sleep(5)
    samples, stop = [], threading.Event()
    start = gpu_state()

    def sample() -> None:
        while not stop.wait(2):
            if (state := gpu_state()):
                samples.append(state)

    thread = threading.Thread(target=sample, daemon=True)
    thread.start()
    p = subprocess.run(cmd, capture_output=True, text=True)
    stop.set()
    thread.join()
    busy = [s for s in samples if s[2] > 20] or samples  # samples taken while the GPU worked
    gpu = {"start_temp_c": start[0] if start else None}
    if busy:
        gpu.update(max_temp_c=max(s[0] for s in busy), median_clock_mhz=statistics.median(s[1] for s in busy),
                   median_power_w=round(statistics.median(s[2] for s in busy), 1))
    return p, gpu


data, work, dev = Path(a.data), Path(a.work), a.device
work.mkdir(parents=True, exist_ok=True)
mus = musdb.DB(root=str(data), subsets="test")
tracks = mus.tracks[:26]
mix = np.concatenate([t.audio for t in tracks])
wav, mp4 = work / "long.wav", work / "long.mp4"
sf.write(wav, mix, 44100, subtype="FLOAT")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10",
                "-i", str(wav), "-shortest", "-c:v", "libx264", "-c:a", "aac", "-b:a", "256k", str(mp4)], check=True)
out = work / f"out-{dev}"
cmd = [a.exe, "process", str(mp4), "--out", str(out), "--device", dev, "--json"]
if a.model:
    cmd += ["--model", a.model]
runs = []
for _ in range(a.repeat):
    t0 = time.time()
    p, gpu = run_engine(cmd)
    print("exit", p.returncode, "wall", round(time.time() - t0, 1), "s, audio", round(len(mix) / 44100, 1), "s")
    if p.returncode != 0:
        raise SystemExit(p.stdout[-800:] + p.stderr[-800:])
    r = json.loads((out / "result.json").read_text(encoding="utf-8"))
    runs.append({"separate_s": r["timings"]["separate_s"], "total_s": r["timings"]["total_s"],
                 "peak_vram_mb": (r.get("resources") or {}).get("peak_vram_mb"), "gpu": gpu})
    print("  run", json.dumps(runs[-1]))
median_s = statistics.median(x["separate_s"] for x in runs)
report = {"model": r["separator"]["name"], "audio_s": r["audio"]["duration_s"], "timings": r["timings"],
          "resources": r.get("resources"), "device": r["separator"]["device"], "separator": r["separator"],
          "runs": runs, "separate_s_median": round(median_s, 2),
          "separate_s_range": [min(x["separate_s"] for x in runs), max(x["separate_s"] for x in runs)],
          "realtime_factor": round(r["audio"]["duration_s"] / median_s, 1)}
if a.score:
    import museval

    n = len(mix)
    stems = {}
    for s in r["stems"]:
        x, _ = sf.read(out / s["path"], dtype="float32")
        stems[s["name"]] = x[:n] if len(x) >= n else np.pad(x, ((0, n - len(x)), (0, 0)))
    est = {"vocals": stems["vocals"], "drums": stems["drums"], "bass": stems["bass"],
           "other": stems["other"] + stems.get("guitar", 0) + stems.get("piano", 0)}
    names = ["vocals", "drums", "bass", "other"]
    ref = np.stack([np.concatenate([t.targets[k].audio for t in tracks]) for k in names])
    sdr, _, _, _ = museval.evaluate(ref, np.stack([est[k] for k in names]), win=44100, hop=44100)
    report["median_frame_sdr"] = {k: round(float(np.nanmedian(sdr[i])), 2) for i, k in enumerate(names)}
print(json.dumps(report))
(work / f"long-{dev}.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
