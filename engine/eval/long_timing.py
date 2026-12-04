"""Speed and memory test on a ~3-minute file: 26 MUSDB test mixtures (7 s each) joined into
one MP4 (3:02), run through the engine CLI.

Usage: python eval/long_timing.py <data_dir> <work_dir> <engine_exe> <device> [--model NAME] [--score]

Prints the engine's timings and peak VRAM. `--score` also scores the stems against the joined
ground truth with museval. The joins every 7 s are abrupt, so that score is only good for
comparing settings on a file long enough to need several windows (the 7-second clips fit in
one window, so they cannot show what the overlap between windows does).
"""
import argparse
import json
import subprocess
import time
from pathlib import Path

import musdb
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument("data"), ap.add_argument("work"), ap.add_argument("exe"), ap.add_argument("device")
ap.add_argument("--model")
ap.add_argument("--score", action="store_true")
a = ap.parse_args()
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
t0 = time.time()
p = subprocess.run(cmd, capture_output=True, text=True)
print("exit", p.returncode, "wall", round(time.time() - t0, 1), "s, audio", round(len(mix) / 44100, 1), "s")
if p.returncode != 0:
    raise SystemExit(p.stdout[-800:] + p.stderr[-800:])
r = json.loads((out / "result.json").read_text(encoding="utf-8"))
report = {"model": r["separator"]["name"], "timings": r["timings"], "resources": r.get("resources"),
          "device": r["separator"]["device"], "separator": r["separator"],
          "realtime_factor": round(r["audio"]["duration_s"] / r["timings"]["separate_s"], 1)}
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
