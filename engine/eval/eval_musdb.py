"""Evaluate an engine model on the MUSDB18 7-second sample (test subset, 50 clips).

Usage: python eval/eval_musdb.py <data_dir> <work_dir> <engine_exe> [limit]
                                 [--model NAME] [--device auto|cuda|cpu] [--keep-stems]

Each mixture -> AAC MP4 (256 kb/s) -> engine CLI (--json) -> stems -> museval SDR against the
ground truth. MUSDB has vocals/drums/bass/other, so the engine's guitar + piano + other are
summed into "other". Per clip the SDR is the median over museval's 1-second frames; the
summary is the median (and mean) of those over the clips.

<data_dir> is the MUSDB sample folder (downloaded there by the `musdb` package on first use,
about 155 MB). Keep it and <work_dir> outside the repository: no audio is ever committed.
`--keep-stems` leaves each clip's stems in <work_dir>/tNN/out so combinations can be scored
without running the models again (eval/combine_cached.py).

Same procedure as the V1 baseline script of 2026-12-04; `--model`, `--device` and
`--keep-stems` were added for V2.
"""
import argparse
import json
import shutil
import statistics
import subprocess
import time
from pathlib import Path

import musdb
import museval
import numpy as np
import soundfile as sf

TARGETS = ["vocals", "drums", "bass", "other"]


def clip_sdr(track, estimates: dict) -> dict:
    scores = museval.eval_mus_track(track, estimates)
    sdr = {}
    for t in scores.scores["targets"]:
        v = [float(f["metrics"]["SDR"]) for f in t["frames"] if f["metrics"]["SDR"] is not None]
        v = [x for x in v if np.isfinite(x)]
        sdr[t["name"]] = float(np.median(v)) if v else None
    return sdr


def to_musdb_targets(stems: dict) -> dict:
    return {"vocals": stems["vocals"], "drums": stems["drums"], "bass": stems["bass"],
            "other": stems["other"] + stems.get("guitar", 0) + stems.get("piano", 0)}


def summarise(rows: list) -> dict:
    ok = [r for r in rows if "sdr" in r]
    out = {"clips_ok": len(ok), "clips": len(rows), "median_sdr": {}, "mean_sdr": {}}
    for k in TARGETS:
        v = [r["sdr"][k] for r in ok if r["sdr"].get(k) is not None]
        if v:
            out["median_sdr"][k] = round(statistics.median(v), 2)
            out["mean_sdr"][k] = round(statistics.mean(v), 2)
    if ok and "timings" in ok[0]:
        out["separate_s_median"] = statistics.median(r["timings"]["separate_s"] for r in ok)
        out["total_s_median"] = statistics.median(r["timings"]["total_s"] for r in ok)
        out["peak_vram_mb_max"] = max((r["vram_mb"] or 0) for r in ok)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("data"), ap.add_argument("work"), ap.add_argument("exe")
    ap.add_argument("limit", nargs="?", type=int)
    ap.add_argument("--model")
    ap.add_argument("--device", default="auto")
    ap.add_argument("--keep-stems", action="store_true")
    a = ap.parse_args()
    data, work = Path(a.data), Path(a.work)
    work.mkdir(parents=True, exist_ok=True)
    mus = musdb.DB(root=str(data), download=True, subsets="test")
    tracks = mus.tracks[: a.limit] if a.limit else mus.tracks
    rows = []
    for i, tr in enumerate(tracks):
        d = work / f"t{i:02d}"
        d.mkdir(exist_ok=True)
        wav, mp4 = d / "mix.wav", d / "mix.mp4"
        sf.write(wav, tr.audio, tr.rate, subtype="FLOAT")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10",
                        "-i", str(wav), "-shortest", "-c:v", "libx264", "-c:a", "aac", "-b:a", "256k", str(mp4)],
                       check=True)
        cmd = [a.exe, "process", str(mp4), "--out", str(d / "out"), "--device", a.device, "--json"]
        if a.model:
            cmd += ["--model", a.model]
        t0 = time.time()
        p = subprocess.run(cmd, capture_output=True, text=True)
        wall = time.time() - t0
        if p.returncode != 0:
            rows.append({"track": tr.name, "error": p.stdout[-500:] + p.stderr[-500:]})
            print(f"[{i}] {tr.name}: ENGINE ERROR", flush=True)
            continue
        res = json.loads((d / "out" / "result.json").read_text(encoding="utf-8"))
        n = tr.audio.shape[0]
        stems = {}
        for s in res["stems"]:
            x, _ = sf.read(d / "out" / s["path"], dtype="float32")
            x = x[:n] if x.shape[0] >= n else np.pad(x, ((0, n - x.shape[0]), (0, 0)))
            stems[s["name"]] = x
        sdr = clip_sdr(tr, to_musdb_targets(stems))
        ref_present = {k: float(20 * np.log10(np.sqrt(np.mean(tr.targets[k].audio ** 2)) + 1e-12)) for k in TARGETS}
        pres = {s["name"]: (s["present"], round(s["energy_share"], 3)) for s in res["stems"]}
        rows.append({"track": tr.name, "sdr": sdr, "ref_rms_dbfs": ref_present, "engine_present": pres,
                     "timings": res["timings"], "vram_mb": res.get("resources", {}).get("peak_vram_mb"),
                     "device": res["separator"]["device"], "wall_s": wall,
                     "tempo": res["description"]["tempo_bpm"], "key": (res["description"]["key"] or {}).get("label"),
                     "summary": res["description"]["summary"]})
        print(f"[{i}] {tr.name}: " + " ".join(f"{k}={v:.2f}" if v is not None else f"{k}=nan" for k, v in sdr.items())
              + f" | {wall:.1f}s", flush=True)
        if not a.keep_stems:
            shutil.rmtree(d / "out")
        wav.unlink()
        mp4.unlink()
    summary = summarise(rows)
    summary["model"] = a.model or "(engine default)"
    (work / "results.json").write_text(json.dumps({"summary": summary, "clips": rows}, indent=1), encoding="utf-8")
    print("\nSUMMARY over", summary["clips_ok"], "of", summary["clips"], "clips, model", summary["model"])
    for k in TARGETS:
        if k in summary["median_sdr"]:
            print(f"  {k:6s} median SDR {summary['median_sdr'][k]:5.2f} dB  mean {summary['mean_sdr'][k]:5.2f}")
    print("  separate_s median", summary.get("separate_s_median"), " total_s median", summary.get("total_s_median"),
          " peak VRAM max", summary.get("peak_vram_mb_max"))


if __name__ == "__main__":
    main()
