"""Score combinations of models from stems that eval_musdb.py / eval_guitar_remix.py already
wrote with `--keep-stems`, without running any model again.

Usage:
  python eval/combine_cached.py musdb  <musdb_dir> <work_root> [limit]
  python eval/combine_cached.py guitar <musdb_dir> <work_root> <guitarset_mic_dir> [limit]

<work_root> holds one folder per model: `musdb-<model>/tNN/out/stems/*.wav` or
`guitar-<model>/tNN/out/stems/*.wav`. A combination is skipped when a model it needs has no
cached stems. This is for choosing which combination to build; the numbers reported in the
docs come from running the built combination through the engine CLI like any other model.

The combinations (equal weights everywhere, nothing is tuned on these clips):
- ens(A,B): vocals, drums and bass are the average of A's and B's stems; "other" is the
  average of everything-else from A (other + guitar + piano) and from B.
- guitar ens(A,G): the guitar stem is the average of 6-stem model A's guitar and guitar-only
  model G's guitar.
- G on rest(A): G's guitar, limited to what A did not assign to vocals, drums or bass, is not
  computable from cached stems (G would have to run on a different input) and is left out.
"""
import json
import statistics
import sys
from pathlib import Path

import musdb
import museval
import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).parent))
from eval_guitar_remix import build_mix, sdr_of, take_for  # noqa: E402
from eval_musdb import TARGETS, clip_sdr  # noqa: E402

FAMILY = ("other", "guitar", "piano")


def load_stems(folder: Path, n: int) -> dict | None:
    result = folder / "out" / "result.json"
    if not result.is_file():
        return None
    stems = {}
    for s in json.loads(result.read_text(encoding="utf-8"))["stems"]:
        x, _ = sf.read(folder / "out" / s["path"], dtype="float32")
        stems[s["name"]] = x[:n] if len(x) >= n else np.pad(x, ((0, n - len(x)), (0, 0)))
    return stems


def four(stems: dict) -> dict:
    """Any multi-stem model's output as MUSDB's four targets."""
    return {"vocals": stems["vocals"], "drums": stems["drums"], "bass": stems["bass"],
            "other": sum(stems[k] for k in FAMILY if k in stems)}


def average(*models: dict) -> dict:
    fours = [four(m) for m in models]
    return {k: sum(f[k] for f in fours) / len(fours) for k in TARGETS}


MUSDB_COMBOS = {
    "ens(bs_roformer_sw, scnet_xl_ihf)": ("bs_roformer_sw", "scnet_xl_ihf"),
    "ens(bs_roformer_sw, bs_roformer_4stems_ft)": ("bs_roformer_sw", "bs_roformer_4stems_ft"),
    "ens(bs_roformer_sw, htdemucs_ft)": ("bs_roformer_sw", "htdemucs_ft"),
    "ens(bs_roformer_sw, scnet_xl_ihf, bs_roformer_4stems_ft)":
        ("bs_roformer_sw", "scnet_xl_ihf", "bs_roformer_4stems_ft"),
    "ens(scnet_xl_ihf, htdemucs_ft)": ("scnet_xl_ihf", "htdemucs_ft"),
}


def run_musdb(data: str, root: Path, limit: int | None) -> None:
    tracks = musdb.DB(root=data, subsets="test").tracks
    tracks = tracks[:limit] if limit else tracks
    scores: dict[str, list] = {}
    for i, tr in enumerate(tracks):
        n = tr.audio.shape[0]
        cache: dict[str, dict | None] = {}

        def get(model: str):
            if model not in cache:
                cache[model] = load_stems(root / f"musdb-{model}" / f"t{i:02d}", n)
            return cache[model]

        for name, members in MUSDB_COMBOS.items():
            stems = [get(m) for m in members]
            if any(s is None for s in stems):
                continue
            scores.setdefault(name, []).append(clip_sdr(tr, average(*stems)))
        print(f"[{i}] {tr.name}", flush=True)
    out = {}
    for name, rows in scores.items():
        out[name] = {"clips": len(rows),
                     "median_sdr": {k: round(statistics.median(r[k] for r in rows if r[k] is not None), 2)
                                    for k in TARGETS}}
        print(f"{name:58s} n={len(rows)} " + " ".join(f"{k}={v:.2f}" for k, v in out[name]["median_sdr"].items()))
    (root / "combine-musdb.json").write_text(json.dumps(out, indent=1), encoding="utf-8")


def run_guitar(data: str, root: Path, guitarset: str, limit: int | None) -> None:
    tracks = musdb.DB(root=data, subsets="test").tracks
    tracks = tracks[:limit] if limit else tracks
    takes = sorted(Path(guitarset).glob("*_mic.wav"))
    six = [m for m in ("bs_roformer_sw", "htdemucs_6s") if (root / f"guitar-{m}").is_dir()]
    scores: dict[str, list] = {}
    for i, tr in enumerate(tracks):
        mix, guitar, backing = build_mix(tr, take_for(i, takes))
        n = len(mix)
        g_only = load_stems(root / "guitar-melband_guitar" / f"t{i:02d}", n)
        for m in six:
            a = load_stems(root / f"guitar-{m}" / f"t{i:02d}", n)
            if a is None or g_only is None:
                continue
            est = 0.5 * (a["guitar"] + g_only["guitar"])
            scores.setdefault(f"guitar ens({m}, melband_guitar)", []).append(sdr_of(guitar, backing, est, mix))
        print(f"[{i}]", flush=True)
    out = {name: {"clips": len(v), "median_guitar": round(statistics.median(x for x in v if x is not None), 2)}
           for name, v in scores.items()}
    print(json.dumps(out, indent=1))
    (root / "combine-guitar.json").write_text(json.dumps(out, indent=1), encoding="utf-8")


if __name__ == "__main__":
    kind, data, root = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    if kind == "musdb":
        run_musdb(data, root, int(sys.argv[4]) if len(sys.argv) > 4 else None)
    else:
        run_guitar(data, root, sys.argv[4], int(sys.argv[5]) if len(sys.argv) > 5 else None)
