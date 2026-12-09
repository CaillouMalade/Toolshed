"""Measure the storage prototype (docs/ideas/STORAGE.md, "Prototype") on finished run folders.

    python engine/scripts/storage_measure.py --song <audio file> --model <name> --work <scratch dir>
        --out results.json [--analysis] [--rework] [--open-files]

One song per call (Arthur's disk rule, 2026-12-09): `process` separates it twice into --work,
float WAV then FLAC (the FLAC run is deleted once its sizes are taken), and the float run is
measured in place. --run <existing run folder> still works, copying its files into --work.
Delete --work after each song; it refuses to start with under 50 GB free on the system disk.

Run it with the engine's interpreter and this checkout's engine on the path
(`PYTHONPATH=engine/src`). Every run folder given is only read: the script copies it into
`--work` as it is (float WAV, as v0.4.1 keeps it) and converts a second copy to the prototype's
16-bit FLAC with `storage.write_parts`, exactly as the engine now writes a new run. Then:

- sizes on disk, before and after, per run;
- the time to write the FLAC files (4 threads, as `process` does) and to read every file back,
  WAV and FLAC, in Python;
- how far each FLAC part is from its float original (SNR, dB) and the parts' sum from the mix;
- `--analysis`: chords, the guitar and bass tabs and the drum sheet, computed on both copies
  and compared;
- `--rework`: one session of four changes in the Fix menu (less bleed on drums, bass and
  vocals, more complete other), on the float copy with v0.4.1's rule (every step kept for undo)
  and on the FLAC copy with the prototype's (the first separation, the last step and now), with
  the folder's size after each change;
- `--song`: the separation itself, timed by the engine, once per format. Loads the model: a
  heavy job, one at a time.

One job at a time, one file in memory at a time where it can (a 4-minute stereo part is 85 MB
as float). Nothing is written outside `--work`. Audio never leaves the machine.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import shutil
import sys
import time
from pathlib import Path

import numpy as np

from music_encoder_engine import rework, storage
from music_encoder_engine.playalong.common import make_reporter
from music_encoder_engine.progress import Reporter

AUDIO = (".wav", ".flac")
# Arthur's disk rule (2026-12-09): no separation with less free space than this on C:.
MIN_FREE_GB = 50


def folder_bytes(path: Path) -> int:
    """Bytes on disk, counting a file hard-linked twice in the folder once."""
    seen, total = set(), 0
    for f in path.rglob("*"):
        if f.is_file():
            st = f.stat()
            key = (st.st_dev, st.st_ino) if st.st_ino else f
            if key not in seen:
                seen.add(key)
                total += st.st_size
    return total


def audio_bytes(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file() and f.suffix in AUDIO)


def result_of(run: Path) -> dict:
    return json.loads((run / "result.json").read_text(encoding="utf-8"))


def copy_run(src: Path, dst: Path) -> None:
    """The run's own files (result.json, the parts, the original), not its play-along results."""
    dst.mkdir(parents=True)
    (dst / "stems").mkdir()
    r = result_of(src)
    files = ["result.json", *(s["path"] for s in r["stems"])]
    if (r.get("mix") or {}).get("path"):
        files.append(r["mix"]["path"])
    for rel in files:
        shutil.copyfile(src / rel, dst / rel)


def to_flac(wav_run: Path, flac_run: Path) -> dict:
    """Convert a float WAV run to the prototype's format, as `process` would have written it."""
    r = result_of(wav_run)
    flac_run.mkdir(parents=True)
    (flac_run / "stems").mkdir()
    files = [s["path"] for s in r["stems"]] + ([r["mix"]["path"]] if r.get("mix") else [])
    # The gain from the loudest sample over every file, reading one at a time.
    peak = 0.0
    for rel in files:
        a, sr = storage.read_part(wav_run / rel)
        peak = max(peak, float(np.max(np.abs(a))))
        del a
    gain = storage.HEADROOM / peak if peak > storage.HEADROOM else 1.0
    # Write as `process` does: every file at once, in storage.WRITE_THREADS threads.
    jobs = []
    for rel in files:
        a, sr = storage.read_part(wav_run / rel)
        jobs.append((flac_run / (str(Path(rel).with_suffix(".flac")).replace("\\", "/")), a))
    t = time.perf_counter()
    clipped = storage.write_parts(jobs, sr, storage.FLAC, gain)
    write_s = time.perf_counter() - t
    del jobs
    t = time.perf_counter()
    for rel in files:
        a, _ = storage.read_part(wav_run / rel)
        storage.write_part(flac_run / "one.flac", a, sr, storage.FLAC, gain)
    write_one_thread_s = time.perf_counter() - t
    (flac_run / "one.flac").unlink()
    r["separator"].update({"stem_gain": gain, "format": "flac"})
    r["audio"]["sample_format"] = "int16"
    for s in r["stems"]:
        s["path"] = str(Path(s["path"]).with_suffix(".flac")).replace("\\", "/")
    if r.get("mix"):
        r["mix"]["path"] = str(Path(r["mix"]["path"]).with_suffix(".flac"))
    (flac_run / "result.json").write_text(json.dumps(r, indent=2), encoding="utf-8")
    return {"gain": gain, "clipped_samples": clipped, "write_s_4_threads": round(write_s, 2),
            "write_s_1_thread": round(write_one_thread_s, 2), "files": len(files)}


def snr_db(ref: np.ndarray, got: np.ndarray) -> float:
    noise = float(np.sum((ref.astype(np.float64) - got) ** 2))
    signal = float(np.sum(ref.astype(np.float64) ** 2))
    if signal == 0:
        return float("nan")
    return float("inf") if noise == 0 else 10 * np.log10(signal / noise)


def accuracy(wav_run: Path, flac_run: Path) -> dict:
    rw, rf = result_of(wav_run), result_of(flac_run)
    g = storage.stem_gain(rf)
    parts, sums = {}, {}
    for sw, sf_ in zip(rw["stems"], rf["stems"]):
        a, _ = storage.read_part(wav_run / sw["path"])
        b, _ = storage.read_part(flac_run / sf_["path"], g)
        parts[sw["name"]] = {"snr_db": round(snr_db(a, b), 1), "rms_dbfs": sw.get("rms_dbfs"),
                             "present": sw.get("present"), "max_diff_16bit_steps": round(float(np.max(np.abs(a - b))) * 32768 * g, 2)}
        sums["wav"] = a if "wav" not in sums else sums["wav"] + a
        sums["flac"] = b if "flac" not in sums else sums["flac"] + b
        del a, b
    out = {"parts": parts}
    if rw.get("mix"):
        mw, _ = storage.read_part(wav_run / rw["mix"]["path"])
        mf, _ = storage.read_part(flac_run / rf["mix"]["path"], storage.mix_gain(rf))
        out["mix_snr_db"] = round(snr_db(mw, mf), 1)
        out["sum_vs_mix_db"] = {"wav": round(snr_db(mw, sums["wav"]), 2), "flac": round(snr_db(mf, sums["flac"]), 2)}
    return out


def read_times(run: Path) -> dict:
    r = result_of(run)
    g = storage.stem_gain(r)
    files = [(s["path"], g) for s in r["stems"]] + ([(r["mix"]["path"], storage.mix_gain(r))] if r.get("mix") else [])
    best = []
    for rel, gain in files:
        times = []
        for _ in range(3):
            t = time.perf_counter()
            a, _ = storage.read_part(run / rel, gain)
            times.append(time.perf_counter() - t)
            del a
        best.append(min(times))
    return {"read_s_all_files": round(sum(best), 3), "read_s_per_file_max": round(max(best), 3)}


# ---------- analysis ----------

def analyse(run: Path) -> dict:
    """Chords, the guitar and bass tabs and the drum sheet, timed; the outputs as written."""
    from music_encoder_engine.playalong.chords import run_chords
    from music_encoder_engine.playalong.drums import run_drums
    from music_encoder_engine.playalong.tab import run_tab

    names = {s["name"] for s in result_of(run)["stems"]}
    out, times = {}, {}
    jobs = [("chords", lambda rep: run_chords(run, rep))]
    jobs += [(f"tab-{p}", (lambda p: lambda rep: run_tab(run, p, rep))(p)) for p in ("guitar", "bass") if p in names]
    if "drums" in names:
        jobs.append(("drums", lambda rep: run_drums(run, rep)))
    for name, job in jobs:
        t = time.perf_counter()
        try:
            path = job(make_reporter(io.StringIO(), True))
            out[name] = json.loads(Path(path).read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001 - report it, keep measuring
            out[name] = {"error": str(exc)}
        times[name] = round(time.perf_counter() - t, 2)
    return {"outputs": out, "seconds": times}


def notes_of(tab: dict) -> list[tuple]:
    """(time, string, fret) of every note in a tab file, whatever its nesting."""
    found = []

    def walk(x):
        if isinstance(x, dict):
            if "string" in x and "fret" in x and any(k in x for k in ("time", "start", "t")):
                found.append((round(float(x.get("time", x.get("start", x.get("t")))), 3), x["string"], x["fret"]))
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(tab)
    return sorted(found)


def hits_of(drums: dict) -> list[tuple]:
    found = []

    def walk(x):
        if isinstance(x, dict):
            if any(k in x for k in ("drum", "instrument", "piece")) and any(k in x for k in ("time", "t", "start")):
                found.append((round(float(x.get("time", x.get("t", x.get("start")))), 3), x.get("drum", x.get("instrument", x.get("piece")))))
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(drums)
    return sorted(found)


def matched(a: list[tuple], b: list[tuple], tol: float = 0.03) -> int:
    """How many of `a` have a partner in `b` with the same fields, within `tol` seconds."""
    used, n = set(), 0
    for item in a:
        for j, other in enumerate(b):
            if j not in used and other[1:] == item[1:] and abs(other[0] - item[0]) <= tol:
                used.add(j)
                n += 1
                break
    return n


def compare_analysis(wav: dict, flac: dict) -> dict:
    out = {}
    for name, a in wav["outputs"].items():
        b = flac["outputs"].get(name, {})
        if "error" in a or "error" in b:
            out[name] = {"error": a.get("error") or b.get("error")}
            continue
        if name == "chords":
            ca, cb = a.get("chords", []), b.get("chords", [])
            same = ca == cb
            out[name] = {"identical": same, "changes": [len(ca), len(cb)],
                         "key": [a.get("key", {}).get("label") if a.get("key") else None,
                                 b.get("key", {}).get("label") if b.get("key") else None]}
            if not same:
                out[name]["labels_equal_in_order"] = [c.get("label") for c in ca] == [c.get("label") for c in cb]
        else:
            ea, eb = (notes_of(a), notes_of(b)) if name.startswith("tab") else (hits_of(a), hits_of(b))
            identical = {k: v for k, v in a.items() if k != "seconds"} == {k: v for k, v in b.items() if k != "seconds"}
            out[name] = {"identical_file": identical, "events": [len(ea), len(eb)],
                         "matched_within_30ms": matched(ea, eb)}
    return out


# ---------- the Fix menu ----------

SESSION = [("bleed", "drums", -0.5), ("bleed", "bass", -0.5), ("bleed", "vocals", -0.5), ("bleed", "other", 0.5)]


def fix_session(run: Path, keep_steps: int) -> list[dict]:
    names = {s["name"] for s in result_of(run)["stems"]}
    old = rework.UNDO_STEPS
    rework.UNDO_STEPS = keep_steps
    out = []
    try:
        for action, part, amount in SESSION:
            if part not in names:
                continue
            t = time.perf_counter()
            try:
                rework.rework(run, action, Reporter(io.StringIO(), True), part=part, amount=amount)
                err = None
            except Exception as exc:  # noqa: BLE001
                err = str(exc)
            out.append({"change": f"{action} {part} {amount:+}", "error": err,
                        "seconds": round(time.perf_counter() - t, 2), "folder_bytes": folder_bytes(run)})
    finally:
        rework.UNDO_STEPS = old
    return out


def prune_alone(wav_session_run: Path) -> int:
    """What the old run's folder would weigh after the same session with the pruning rule: the
    files that the first separation, the last step and now reference."""
    r = result_of(wav_session_run)
    edits = r.get("edits") or []
    keep = {s["path"] for s in r["stems"]}
    if edits:
        keep |= {s["path"] for s in edits[0]["previous_stems"]}
        keep |= {s["path"] for s in edits[-1]["previous_stems"] or []}
    other = sum(f.stat().st_size for f in wav_session_run.rglob("*") if f.is_file() and f.suffix not in AUDIO)
    mix = (r.get("mix") or {}).get("path")
    return other + sum((wav_session_run / p).stat().st_size for p in keep | ({mix} if mix else set()))


# ---------- separation ----------

def split(audio: Path, model: str, work: Path) -> dict:
    """`process` on one song twice, writing float WAV (as v0.4.1) then FLAC, with the engine's
    own timings. Leaves work/split-wav (the baseline run to measure) and deletes the FLAC run
    as soon as its sizes are taken."""
    from music_encoder_engine import pipeline

    out = {}
    for fmt in ("wav", "flac"):
        os.environ[storage.FORMAT_ENV] = fmt
        run = work / f"split-{fmt}"
        t = time.perf_counter()
        pipeline.process(audio, run, "auto", model, Reporter(io.StringIO(), True))
        wall = time.perf_counter() - t
        r = result_of(run)
        out[fmt] = {"timings": r["timings"], "wall_s": round(wall, 2), "device": r["separator"]["device"],
                    "folder_bytes": folder_bytes(run), "audio_bytes": audio_bytes(run)}
    os.environ.pop(storage.FORMAT_ENV, None)
    shutil.rmtree(work / "split-flac")
    return out


def disk_free_gb() -> float:
    return shutil.disk_usage(Path.home().anchor or "C:/").free / 1e9


def measure(entry: dict, wav: Path, flac: Path, args, own_copy: bool) -> None:
    """Everything but the separation, on a float WAV run `wav`; `flac` is made from it. With
    `own_copy`, `wav` is this script's own temporary run and the Fix session runs on it in place
    (no copy of its parts is ever made); otherwise on copies."""
    entry["bytes_before"] = {"folder": folder_bytes(wav), "audio": audio_bytes(wav)}
    entry["write"] = to_flac(wav, flac)
    entry["bytes_after"] = {"folder": folder_bytes(flac), "audio": audio_bytes(flac)}
    entry["per_file_bytes"] = {f.name: [f.stat().st_size, (flac / f.relative_to(wav)).with_suffix(".flac").stat().st_size]
                               for f in sorted(wav.rglob("*.wav"))}
    entry["accuracy"] = accuracy(wav, flac)
    entry["read_python"] = {"wav": read_times(wav), "flac": read_times(flac)}
    print(f"{entry['bytes_before']['folder'] / 1e6:.1f} MB -> {entry['bytes_after']['folder'] / 1e6:.1f} MB", flush=True)
    if args.analysis:
        shutil.rmtree(wav / "playalong", ignore_errors=True)  # both sides start from nothing
        a_wav, a_flac = analyse(wav), analyse(flac)
        entry["analysis"] = {"compare": compare_analysis(a_wav, a_flac),
                             "seconds": {"wav": a_wav["seconds"], "flac": a_flac["seconds"]}}
        print(f"analysis {json.dumps(entry['analysis']['compare'])}", flush=True)
    if args.open_files:
        # The files `open_time` reads, kept until the caller deletes the work folder.
        entry["open_files"] = {k: [str(d / s["path"]) for s in result_of(d)["stems"]] + [str(d / result_of(d)["mix"]["path"])]
                               for k, d in (("wav", wav), ("flac", flac))}
        entry["open_unscale"] = {"wav": 1.0, "flac": 1.0 / storage.stem_gain(result_of(flac))}
    if args.rework:
        s_wav, s_flac = wav, flac
        if not own_copy:
            s_wav, s_flac = wav.parent / "session-wav", wav.parent / "session-flac"
            copy_run(wav, s_wav)
            copy_run(flac, s_flac)
        entry["fix_session"] = {"wav_every_step": fix_session(s_wav, keep_steps=10_000),
                                "flac_last_step": fix_session(s_flac, keep_steps=rework.UNDO_STEPS)}
        entry["fix_session"]["wav_with_pruning_bytes"] = prune_alone(s_wav)
        print("fix session done", flush=True)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split(chr(10) * 2)[0])
    ap.add_argument("--song", type=Path, help="one audio file: separated twice into --work (heavy), then measured")
    ap.add_argument("--model", default="htdemucs_6s")
    ap.add_argument("--run", action="append", default=[], type=Path,
                    help="or: an existing float WAV run folder (read only; its files are copied into --work)")
    ap.add_argument("--work", required=True, type=Path, help="scratch folder (must not exist or be empty)")
    ap.add_argument("--analysis", action="store_true")
    ap.add_argument("--rework", action="store_true")
    ap.add_argument("--open-files", action="store_true", help="list the files for open_time (keep --work until then)")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    if disk_free_gb() < MIN_FREE_GB:
        ap.error(f"only {disk_free_gb():.0f} GB free on the system disk (the rule is {MIN_FREE_GB} GB): nothing started")
    args.work.mkdir(parents=True, exist_ok=True)
    if any(args.work.iterdir()):
        ap.error(f"{args.work} is not empty")
    if args.out.resolve().is_relative_to(args.work.resolve()):
        ap.error("--out must be outside --work, which is deleted afterwards")
    report: dict = {"date": time.strftime("%Y-%m-%d"), "python": sys.version.split()[0], "runs": {}}
    if args.song:
        entry = {"song": args.song.name, "model": args.model}
        entry["split"] = split(args.song.resolve(), args.model, args.work)
        wav = args.work / "split-wav"
        r = result_of(wav)
        entry.update({"duration_s": r["audio"]["duration_s"], "parts": [s["name"] for s in r["stems"]]})
        measure(entry, wav, args.work / "flac", args, own_copy=True)
        report["runs"]["song"] = entry
    for i, src in enumerate(args.run):
        r = result_of(src)
        entry = {"model": r["separator"]["name"], "duration_s": r["audio"]["duration_s"],
                 "parts": [s["name"] for s in r["stems"]]}
        key = f"run{i + 1}"
        copy_run(src, args.work / key / "wav")
        measure(entry, args.work / key / "wav", args.work / key / "flac", args, own_copy=False)
        report["runs"][key] = entry
    args.out.write_text(json.dumps(report, indent=2, default=float), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
