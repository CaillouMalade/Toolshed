"""Read the harder guitar remix (eval_guitar_remix.py --with-other) separately for songs that
already have a guitar and songs that do not.

Usage: python eval/guitar_hard_split.py <work_root> [--low 0.1] [--high 0.5]

The problem it solves: in the harder remix the song's own "other" stem stays in the mix. In
many MUSDB songs that stem is mostly guitars. A model that works puts those guitars in its
guitar stem next to the added one, and the score counts them as errors, because the only
"true guitar" the test knows is the added one. On such songs the score says nothing.

MUSDB does not label which songs have guitars, so this uses the two 6-stem models themselves,
on the ORIGINAL clips (the `musdb-<model>` runs, where no guitar was added): the share of the
energy outside vocals, drums and bass that each puts in its guitar stem.
- "no guitar in the song": both models put less than `--low` of it in guitar. Here the added
  guitar competes with keyboards, synths or strings only, and the score is meaningful.
- "guitar in the song": both put more than `--high` there. Reported only to show the effect.
Both models have to agree, so the split does not favour either of them.

Needs, under <work_root>, the kept stems of `musdb-bs_roformer_sw` and `musdb-htdemucs_6s`
and the `results.json` of each `guitarhard-<model>` run. Prints the median guitar SDR per
model and group, and in how many clips each model beats htdemucs_6s.
"""
import argparse
import json
import statistics
from pathlib import Path

import numpy as np
import soundfile as sf

JUDGES = ("bs_roformer_sw", "htdemucs_6s")
FAMILY = ("guitar", "piano", "other")


def guitar_share(clip_out: Path) -> float:
    energy = {}
    for stem in json.loads((clip_out / "result.json").read_text(encoding="utf-8"))["stems"]:
        if stem["name"] in FAMILY:
            x, _ = sf.read(clip_out / stem["path"], dtype="float32")
            energy[stem["name"]] = float(np.sum(x ** 2))
    return energy["guitar"] / (sum(energy.values()) + 1e-12)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("work_root")
    ap.add_argument("--low", type=float, default=0.1)
    ap.add_argument("--high", type=float, default=0.5)
    a = ap.parse_args()
    root = Path(a.work_root)
    runs = {p.name.removeprefix("guitarhard-"): json.loads((p / "results.json").read_text(encoding="utf-8"))["clips"]
            for p in sorted(root.glob("guitarhard-*")) if (p / "results.json").is_file()}
    n = len(next(iter(runs.values())))
    shares = [[guitar_share(root / f"musdb-{m}" / f"t{i:02d}" / "out") for m in JUDGES] for i in range(n)]
    groups = {"no guitar in the song": [i for i in range(n) if max(shares[i]) < a.low],
              "guitar in the song": [i for i in range(n) if min(shares[i]) > a.high],
              "all clips": list(range(n))}
    out = {}
    for group, clips in groups.items():
        out[group] = {"clips": len(clips)}
        for model, rows in runs.items():
            scores = [rows[i].get("guitar") for i in clips]
            line = {"median_guitar": round(statistics.median(scores), 2)}
            if model != "htdemucs_6s" and "htdemucs_6s" in runs:
                line["beats_htdemucs_6s_in"] = sum(s > runs["htdemucs_6s"][i]["guitar"] for s, i in zip(scores, clips))
            out[group][model] = line
    print(json.dumps(out, indent=1))
    (root / "guitarhard-split.json").write_text(json.dumps(out, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
