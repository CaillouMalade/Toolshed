"""Score combinations of models from stems that eval_musdb.py / eval_guitar_remix.py already
wrote with `--keep-stems`, without running any model again.

Usage:
  python eval/combine_cached.py musdb  <musdb_dir> <work_root> [--quick]
  python eval/combine_cached.py guitar <musdb_dir> <work_root> <guitarset_mic_dir> [--quick] [--with-other]

`--quick` computes the SDR directly instead of calling museval: energy of the true stem over
energy of (estimate - true stem), per 1-second frame, median over frames. That is what
museval's default (BSS Eval v4) SDR is; museval spends its 40 CPU-seconds per clip on the
other three metrics. Checked on the 50 clips for three models: the medians are identical to
two decimals. The single models are listed next to the combinations.

<work_root> holds one folder per model: `musdb-<model>/tNN/out/stems/*.wav` or
`guitar-<model>/tNN/out/stems/*.wav` (`guitarhard-<model>/...` with `--with-other`, the
harder remix of eval_guitar_remix.py). A combination is skipped when a model it needs has no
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


QUICK = False


def plain_sdr(reference: np.ndarray, estimate: np.ndarray) -> float | None:
    """Median over 1-second frames of 10 log10(|s|^2 / |s - est|^2); silent frames are skipped."""
    values = []
    for start in range(0, len(reference) - 44099, 44100):
        s, e = reference[start:start + 44100], estimate[start:start + 44100]
        num, den = float(np.sum(s ** 2)), float(np.sum((s - e) ** 2))
        if num > 1e-7 and den > 0:
            values.append(10 * np.log10(num / den))
    return float(np.median(values)) if values else None


def score_four(track, estimates: dict) -> dict:
    if QUICK:
        return {k: plain_sdr(track.targets[k].audio, estimates[k]) for k in TARGETS}
    return clip_sdr(track, estimates)


def score_guitar(guitar, backing, estimate, mix) -> float | None:
    return plain_sdr(guitar, estimate) if QUICK else sdr_of(guitar, backing, estimate, mix)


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
    "htdemucs_6s": ("htdemucs_6s",),
    "htdemucs_ft": ("htdemucs_ft",),
    "scnet_xl_ihf": ("scnet_xl_ihf",),
    "bs_roformer_4stems_ft": ("bs_roformer_4stems_ft",),
    "bs_roformer_sw": ("bs_roformer_sw",),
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
            scores.setdefault(name, []).append(score_four(tr, average(*stems)))
    out = {}
    for name, rows in scores.items():
        out[name] = {"clips": len(rows), "metric": "plain SDR (--quick)" if QUICK else "museval SDR",
                     "median_sdr": {k: round(statistics.median(r[k] for r in rows if r[k] is not None), 2)
                                    for k in TARGETS}}
        print(f"{name:58s} n={len(rows)} " + " ".join(f"{k}={v:.2f}" for k, v in out[name]["median_sdr"].items()))
    (root / ("combine-musdb-quick.json" if QUICK else "combine-musdb.json")).write_text(json.dumps(out, indent=1), encoding="utf-8")


def run_guitar(data: str, root: Path, guitarset: str, limit: int | None, with_other: bool = False) -> None:
    tracks = musdb.DB(root=data, subsets="test").tracks
    tracks = tracks[:limit] if limit else tracks
    takes = sorted(Path(guitarset).glob("*_mic.wav"))
    prefix = "guitarhard" if with_other else "guitar"
    six = [m for m in ("bs_roformer_sw", "htdemucs_6s") if (root / f"{prefix}-{m}").is_dir()]
    scores: dict[str, list] = {}
    for i, tr in enumerate(tracks):
        mix, guitar, backing = build_mix(tr, take_for(i, takes), with_other)
        n = len(mix)
        g_only = load_stems(root / f"{prefix}-melband_guitar" / f"t{i:02d}", n)
        if g_only is not None:
            scores.setdefault("melband_guitar", []).append(score_guitar(guitar, backing, g_only["guitar"], mix))
        for m in six:
            a = load_stems(root / f"{prefix}-{m}" / f"t{i:02d}", n)
            if a is None:
                continue
            scores.setdefault(m, []).append(score_guitar(guitar, backing, a["guitar"], mix))
            if g_only is None:
                continue
            est = 0.5 * (a["guitar"] + g_only["guitar"])
            scores.setdefault(f"guitar ens({m}, melband_guitar)", []).append(score_guitar(guitar, backing, est, mix))
    out = {name: {"clips": len(v), "median_guitar": round(statistics.median(x for x in v if x is not None), 2)}
           for name, v in scores.items()}
    print(json.dumps(out, indent=1))
    (root / f"combine-{prefix}{'-quick' if QUICK else ''}.json").write_text(json.dumps(out, indent=1), encoding="utf-8")


if __name__ == "__main__":
    args = [x for x in sys.argv[1:] if x not in ("--quick", "--with-other")]
    QUICK = "--quick" in sys.argv
    kind, data, root = args[0], args[1], Path(args[2])
    if kind == "musdb":
        run_musdb(data, root, None)
    else:
        run_guitar(data, root, args[3], None, "--with-other" in sys.argv)
