"""Chords v3 prototype: the flag off against the flag on, through the real `chords` command.

    uv run --group eval python eval/chords_prototype.py [--sets ...] [--configs off on on+model] \
        [--workers 2] [--min-free-gb 12] [--limit N] [--out eval/results/chords-prototype-<date>.json]

Each song is run by `music_encoder_engine.cli.main(["chords", <run>, ...])` exactly as the app
calls the engine for "Find the chords", once per setting:

- `off`: `chords <run>` (the default: chords v2, byte for byte)
- `on`: `chords <run> --v3`
- `on+model`: `chords <run> --v3 --model chordnet` (the optional chord model, already downloaded)

Every run is a fresh process (one song, one setting), so its peak memory is its own: the peak
working set (Windows) or maximum resident set (macOS, Linux) of the whole command, Python and its
imports included. `wall_s` is the command from its start to chords.json written, imports
included and the interpreter's own start left out (on Windows also the peak commit, what the
machine's memory limit counts); `analyse_s` is the engine's own timing.

The songs are the chords v3 benchmark's (eval_chords.py; how each set is built is in
docs/justification/engine.md sections 24 and 25): `rwc-htdemucs_6s` (100 real songs separated by
the app), `gs-walk-htdemucs_6s` (real guitar with a generated walking bass, separated),
`gs-walk` (the same with the true stems) and `syn-walk-htdemucs_6s` (generated songs). They
live outside the repository (`$MUSIC_ENCODER_EVAL`); each run's chords.json is overwritten
there, as eval_chords.py does. Only scores, times and memory are written here, and the songs are
named by their place in the set ("song 001"), never by title or file name.

`--expect off=<results.json> ...` also counts the songs whose scores are the same as in an
earlier results file of eval_chords.py (the flag off should give v2's numbers again).

On a machine short of memory, `OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1` with `--workers 1`
keeps each song's process under about half a gigabyte of commit (NumPy and SciPy otherwise
commit some 0.5 GB each for their threads at import); the times are then single-threaded,
recorded as `math_threads`.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import statistics
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import eval_chords as ec  # noqa: E402

CONFIGS = {"off": [], "on": ["--v3"], "on+model": ["--v3", "--model", "chordnet"],
           "off+model": ["--model", "chordnet"]}
DEFAULT_SETS = ["rwc-htdemucs_6s", "gs-walk-htdemucs_6s", "gs-walk", "syn-walk-htdemucs_6s"]


def peak_memory_mb() -> tuple[float, float | None]:
    """This process's peak memory so far, in MB: (peak working set, peak commit) on Windows,
    (max RSS, None) elsewhere."""
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

        c = Counters()
        c.cb = ctypes.sizeof(c)
        k32 = ctypes.WinDLL("kernel32")
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.K32GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        if not k32.K32GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(c), c.cb):
            return float("nan"), None
        return c.PeakWorkingSetSize / 2**20, c.PeakPagefileUsage / 2**20
    import resource

    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return (peak / 2**20 if sys.platform == "darwin" else peak / 1024), None


def wait_for_memory(min_free_gb: float) -> None:
    while min_free_gb > 0 and ec.free_commit_gb() < min_free_gb:
        time.sleep(30)


def one(set_name: str, run_dir: str, config: str, min_free_gb: float) -> dict:
    """One song, one setting, in a process of its own."""
    wait_for_memory(min_free_gb)
    from music_encoder_engine import cli

    run = Path(run_dir)
    t0 = time.perf_counter()
    with contextlib.redirect_stdout(io.StringIO()):
        code = cli.main(["chords", str(run), *CONFIGS[config]])
    wall = time.perf_counter() - t0
    peak, commit = peak_memory_mb()
    if code != 0:
        raise RuntimeError(f"chords exited {code} on {set_name} {run.name} ({config})")
    out = json.loads((run / "playalong" / "chords.json").read_text(encoding="utf-8"))
    ref = json.loads((run / "reference.json").read_text(encoding="utf-8"))
    return {"set": set_name, "item": run.name, "config": config, "method": out["method"],
            "bass_trust": out.get("bass_trust"), "wall_s": round(wall, 2),
            "analyse_s": out["timings"]["analyse_s"], "peak_mb": round(peak), "peak_commit_mb": None if commit is None else round(commit),
            "scores": ec.score([tuple(c) for c in ref["chords"]], out["chords"]),
            "segments": len(out["chords"]), "style": ref.get("style")}


def costs(rows: list[dict]) -> dict:
    def stats(key):
        v = [r[key] for r in rows]
        return {"median": round(statistics.median(v), 2), "mean": round(statistics.fmean(v), 2),
                "max": round(max(v), 2)} if v else None

    out = {"wall_s": stats("wall_s"), "analyse_s": stats("analyse_s"), "peak_mb": stats("peak_mb")}
    if rows and rows[0]["peak_commit_mb"] is not None:
        out["peak_commit_mb"] = stats("peak_commit_mb")
    return out


def matches(rows: list[dict], earlier: Path) -> dict:
    """How many songs score the same (majmin and root, to 4 places) as in an earlier results file."""
    old = {(r["set"], r["item"]): r for r in json.loads(earlier.read_text(encoding="utf-8"))["items"]}
    same = compared = 0
    for r in rows:
        o = old.get((r["set"], r["item"]))
        if o is None:
            continue
        compared += 1
        same += all(round(o["scores"][m][0], 4) == round(r["scores"][m][0], 4)
                    and round(o["scores"][m][1], 4) == round(r["scores"][m][1], 4) for m in ("majmin", "root"))
    return {"file": earlier.name, "compared": compared, "same": same}


def anonymise(rows: list[dict]) -> None:
    """Songs named by their place in their set ("song 001"), never by file name."""
    for s in {r["set"] for r in rows}:
        order = {item: i + 1 for i, item in enumerate(sorted({r["item"] for r in rows if r["set"] == s}))}
        for r in rows:
            if r["set"] == s:
                r["item"] = f"song {order[r['item']]:03d}"


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--sets", nargs="+", default=DEFAULT_SETS)
    p.add_argument("--configs", nargs="+", default=["off", "on", "on+model"], choices=sorted(CONFIGS))
    p.add_argument("--workers", type=int, default=2)
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--min-free-gb", type=float, default=0.0, help="wait before each song while less is free")
    p.add_argument("--expect", nargs="*", default=[], metavar="CONFIG=FILE",
                   help="count the songs scoring as in an earlier eval_chords.py results file")
    p.add_argument("--out", type=Path, default=None)
    a = p.parse_args()
    items = [(s, str(ec.item_dir(s, args))) for s in a.sets for _, args in ec.SETS[s]()[: a.limit]]
    items = [(s, d) for s, d in items if (Path(d) / "reference.json").is_file()]
    # One setting after the other over every song, so two settings never write the same run at once.
    jobs = [(s, d, c) for c in a.configs for s, d in items]
    t0 = time.perf_counter()
    rows: list[dict] = []
    with ProcessPoolExecutor(a.workers, max_tasks_per_child=1) as pool:
        futures = {pool.submit(one, s, d, c, a.min_free_gb): (s, d, c) for s, d, c in jobs}
        for i, f in enumerate(as_completed(futures)):
            try:
                rows.append(f.result())
            except Exception as exc:  # noqa: BLE001 - report and go on
                print("FAILED", futures[f][0], futures[f][2], repr(exc), file=sys.stderr, flush=True)
            if i % 25 == 0:
                print(f"{i + 1}/{len(jobs)} in {time.perf_counter() - t0:.0f} s", file=sys.stderr, flush=True)
    rows.sort(key=lambda r: (r["config"], r["set"], r["item"]))
    expect = dict(e.split("=", 1) for e in a.expect)
    summary: dict = {}
    for c in a.configs:
        summary[c] = {}
        for s in a.sets:
            sel = [r for r in rows if r["config"] == c and r["set"] == s]
            if not sel:
                continue
            summary[c][s] = ec.summarise(sel) | costs(sel)
            if s.startswith("gs-walk"):
                for style in sorted({r["style"] for r in sel if r["style"]}):
                    summary[c][f"{s}/{style}"] = ec.summarise([r for r in sel if r["style"] == style])
        if c in expect:
            summary[c]["same_as_earlier"] = matches([r for r in rows if r["config"] == c], Path(expect[c]))
    anonymise(rows)
    out = {"date": time.strftime("%Y-%m-%d"), "machine": sys.platform, "workers": a.workers,
           "math_threads": os.environ.get("OPENBLAS_NUM_THREADS"), "limit_per_set": a.limit,
           "configs": {c: CONFIGS[c] for c in a.configs}, "wall_s": round(time.perf_counter() - t0, 1),
           "summary": summary, "items": rows}
    print(f"{'config':9} {'set':28} {'n':>4} {'majmin':>7} {'root':>6} {'7ths':>6} {'wall s':>7} {'peak MB':>8}")
    for c, sets in summary.items():
        for s, v in sets.items():
            if "wall_s" in v:
                print(f"{c:9} {s:28} {v['items']:>4} {v['majmin']['pooled']:>7.3f} {v['root']['pooled']:>6.3f} "
                      f"{v['sevenths']['pooled']:>6.3f} {v['wall_s']['median']:>7.2f} {v['peak_mb']['median']:>8.0f}")
    if a.out:
        a.out.parent.mkdir(parents=True, exist_ok=True)
        a.out.write_text(json.dumps(out, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
