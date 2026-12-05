"""Score the Fix panel's bleed setting ("less bleed" / "more complete") on the MUSDB18 sample.

Usage: python eval/eval_bleed.py <musdb_dir> <work_dir> [--model NAME] [--limit N]

The setting is arithmetic on the parts a run already has (rework.compute_bleed), so the clips
are separated once, in process, with the engine's default model (or --model), and the parts
are kept in <work_dir>/tNN.npz. Then, for each part the setting can be applied to (vocals,
drums, bass, other) and each amount (-1, -0.5, +0.5, +1; the app's "less bleed 100 %" is -1,
"more complete 50 %" is +0.5), the setting is applied and every part is scored against the true
stems: SDR per 1-second frame (energy of the true stem over energy of the error, the definition
museval's SDR reduces to without its distortion filter), median over frames, then the median
over clips. MUSDB has vocals/drums/bass/other, so guitar + piano + other are summed.

Printed per part and amount: the change in SDR of the part that was edited and of each other
part, against amount 0, and for the edited part how much of the other parts it carries (SIR,
higher is less bleed) and how much sound no true stem explains (SAR, higher is fewer
artefacts), see `sir_sar`. Written to <work_dir>/bleed.json. The parts are separated from the raw
clip, not through AAC, so the absolute values differ slightly from eval_musdb.py's.

Then, the weak separations (cycle 6): the setting's "more complete" end is meant for a part
the separation left thin, which the medians over all clips hide. For each part, two groups of
clips: the bottom quartile of that part's SDR at amount 0, and the clips where the part is
"thin", i.e. its energy is below THIN times the true stem's (see `THIN`). For each group and
amount the edited part's median SDR / SIR / SAR change and how many clips gain more than 0.05 dB
and more than 0.5 dB of SDR. bleed.json also keeps every clip's scores (`per_clip`), so other
groupings can be made without separating again.

Keep <musdb_dir> and <work_dir> outside the repository: no audio is ever committed.
"""
import argparse
import json
import statistics
import sys
import time
from pathlib import Path

import musdb
import numpy as np

from music_encoder_engine.rework import compute_bleed
from music_encoder_engine.separation import DEFAULT_MODEL, get_separator

TARGETS = ["vocals", "drums", "bass", "other"]
AMOUNTS = [-1.0, -0.5, 0.0, 0.5, 1.0]
# A part is "thin" when its energy over the clip is below this share of the true stem's:
# 0.7 is -1.5 dB, beyond the ~1 dB a listener notices as a level change, and since the
# separated part also carries some bleed, its own sound is then at least 30 % short in energy.
THIN = 0.7


def plain_sdr(reference: np.ndarray, estimate: np.ndarray, rate: int = 44100) -> float | None:
    values = []
    for start in range(0, reference.shape[-1] - rate + 1, rate):
        s, e = reference[:, start:start + rate], estimate[:, start:start + rate]
        num, den = float(np.sum(s ** 2)), float(np.sum((s - e) ** 2))
        if num > 1e-7 and den > 0:
            values.append(10 * np.log10(num / den))
    return float(np.median(values)) if values else None


def sir_sar(refs: dict, estimate: np.ndarray, part: str, rate: int = 44100) -> tuple[float, float] | None:
    """Bleed and damage of one part, BSS-Eval style but with one gain per true stem and frame
    (museval fits 512-tap filters): per 1-second frame the estimate is projected on the four
    true stems; SIR = energy of its share of `part` over energy of its share of the other
    stems (the bleed), SAR = energy of the whole projection over what no stem explains (the
    artefacts). Medians over frames where `part` sounds."""
    names = list(refs)
    sirs, sars = [], []
    for start in range(0, estimate.shape[-1] - rate + 1, rate):
        basis = np.stack([refs[k][:, start:start + rate].ravel() for k in names], axis=1).astype(np.float64)
        e = estimate[:, start:start + rate].ravel().astype(np.float64)
        if float(np.sum(basis[:, names.index(part)] ** 2)) <= 1e-7:
            continue
        coef, *_ = np.linalg.lstsq(basis, e, rcond=None)
        shares = basis * coef
        target = shares[:, names.index(part)]
        interference = shares.sum(axis=1) - target
        artefacts = e - shares.sum(axis=1)
        t, i, a = (float(np.sum(x ** 2)) for x in (target, interference, artefacts))
        if t > 0 and i > 0 and a > 0:
            sirs.append(10 * np.log10(t / i))
            sars.append(10 * np.log10((t + i) / a))
    return (float(np.median(sirs)), float(np.median(sars))) if sirs else None


def to_targets(stems: dict) -> dict:
    return {"vocals": stems["vocals"], "drums": stems["drums"], "bass": stems["bass"],
            "other": stems["other"] + stems.get("guitar", 0) + stems.get("piano", 0)}


def energy_ratio(reference: np.ndarray, estimate: np.ndarray) -> float | None:
    """Energy of the separated part over that of the true stem, over the whole clip."""
    ref = float(np.sum(reference.astype(np.float64) ** 2))
    return float(np.sum(estimate.astype(np.float64) ** 2)) / ref if ref > 1e-5 else None


def group_report(clips: list, part: str, members: list[int], amounts) -> dict:
    """Median change of the edited part's SDR / SIR / SAR against amount 0 over `members`, and
    how many of them gain more than 0.05 and more than 0.5 dB of SDR."""
    out = {}
    for amount in amounts:
        d = {"SDR": [], "SIR": [], "SAR": []}
        for i in members:
            base, edit = clips[i]["base"][part], clips[i]["edits"][part][str(amount)]
            for k, kb in (("SDR", "sdr"), ("SIR", "sir"), ("SAR", "sar")):
                if base[kb] is not None and edit[kb] is not None:
                    d[k].append(edit[kb] - base[kb])
        out[str(amount)] = {
            "clips": len(d["SDR"]),
            "median_change": {k: (statistics.median(v) if v else None) for k, v in d.items()},
            "better_0.05": sum(1 for x in d["SDR"] if x > 0.05),
            "better_0.5": sum(1 for x in d["SDR"] if x > 0.5),
        }
    return out


def weak_report(clips: list) -> dict:
    """Per part: all clips, the bottom quartile of base SDR, and the thin clips (energy ratio
    below THIN); for -0.5, +0.5 and +1."""
    report = {}
    for part in TARGETS:
        scored = [i for i, c in enumerate(clips) if c["base"][part]["sdr"] is not None]
        q1 = float(np.percentile([clips[i]["base"][part]["sdr"] for i in scored], 25))
        groups = {
            "all": scored,
            "bottom_quartile": [i for i in scored if clips[i]["base"][part]["sdr"] <= q1],
            "thin": [i for i in scored if clips[i]["base"][part]["energy_ratio"] is not None
                     and clips[i]["base"][part]["energy_ratio"] < THIN],
        }
        report[part] = {"q1_sdr": q1, "groups": {}}
        for name, members in groups.items():
            ratios = [clips[i]["base"][part]["energy_ratio"] for i in members
                      if clips[i]["base"][part]["energy_ratio"] is not None]
            report[part]["groups"][name] = {
                "members": [clips[i]["name"] for i in members],
                "median_base_sdr": statistics.median([clips[i]["base"][part]["sdr"] for i in members]) if members else None,
                "median_energy_ratio": statistics.median(ratios) if ratios else None,
                "amounts": group_report(clips, part, members, [-0.5, 0.5, 1.0]),
            }
    return report


def print_weak(report: dict) -> None:
    def fmt(v, spec="+5.2f"):
        return format(v, spec) if v is not None else "  -  "

    print("\nweak separations: change of the edited part's SDR against amount 0 (median over the group; "
          f"clips gaining > 0.05 / > 0.5 dB); thin = energy below {THIN} x the true stem's")
    for part, r in report.items():
        for name, g in r["groups"].items():
            head = (f"{part:6s} {name:15s} n={len(g['members']):2d} base SDR {fmt(g['median_base_sdr'], '5.2f')} "
                    f"energy {fmt(g['median_energy_ratio'], '4.2f')}")
            cells = []
            for amount in ("-0.5", "0.5", "1.0"):
                x = g["amounts"][amount]
                m = x["median_change"]
                cells.append(f"{float(amount):+4.1f}: SDR {fmt(m['SDR'])} ({x['better_0.05']:2d}/{x['better_0.5']:2d}) "
                             f"SIR {fmt(m['SIR'])} SAR {fmt(m['SAR'])}")
            print(head + "  |  " + "  |  ".join(cells))


def separate_all(tracks, work: Path, model: str) -> None:
    todo = [(i, t) for i, t in enumerate(tracks) if not (work / f"t{i:02d}.npz").exists()]
    if not todo:
        return
    sep = get_separator(model)
    sep.load("cuda")
    for i, track in todo:
        t0 = time.perf_counter()
        stems = sep.separate(track.audio.T.astype(np.float32))
        np.savez(work / f"t{i:02d}.npz", **{k: v.astype(np.float32) for k, v in stems.items()})
        print(f"separated t{i:02d} {track.name[:40]:40s} {time.perf_counter() - t0:5.1f} s", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("musdb_dir")
    ap.add_argument("work_dir")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--limit", type=int, default=50)
    a = ap.parse_args()
    work = Path(a.work_dir)
    work.mkdir(parents=True, exist_ok=True)
    tracks = musdb.DB(root=a.musdb_dir, subsets="test").tracks[: a.limit]
    separate_all(tracks, work, a.model)

    # scores[part][amount][target] -> list over clips
    scores = {p: {str(x): {t: [] for t in TARGETS + ["SIR", "SAR"]} for x in AMOUNTS} for p in TARGETS}
    # clips[i]["base"][part]: sdr, sir, sar, energy_ratio at amount 0
    # clips[i]["edits"][part][amount]: sdr, sir, sar of the edited part and sdr of every part
    clips = []
    for i, track in enumerate(tracks):
        stems = dict(np.load(work / f"t{i:02d}.npz"))
        refs = {t: track.targets[t].audio.T for t in TARGETS}
        base = to_targets(stems)
        base_sdr = {t: plain_sdr(refs[t], base[t]) for t in TARGETS}
        clip = {"index": i, "name": track.name, "base": {}, "edits": {p: {} for p in TARGETS}}
        for part in TARGETS:
            for amount in AMOUNTS:
                est = base if amount == 0 else to_targets(compute_bleed(stems, part, amount))
                sdrs = {t: (base_sdr[t] if amount == 0 else plain_sdr(refs[t], est[t])) for t in TARGETS}
                for t in TARGETS:
                    if sdrs[t] is not None:
                        scores[part][str(amount)][t].append(sdrs[t])
                pair = sir_sar(refs, est[part], part)
                if pair is not None:
                    scores[part][str(amount)]["SIR"].append(pair[0])
                    scores[part][str(amount)]["SAR"].append(pair[1])
                rec = {"sdr": sdrs[part], "sir": pair[0] if pair else None, "sar": pair[1] if pair else None,
                       "energy_ratio": energy_ratio(refs[part], est[part]), "sdr_all": sdrs}
                if amount == 0:
                    clip["base"][part] = rec
                clip["edits"][part][str(amount)] = rec
        clips.append(clip)
        print(f"scored t{i:02d}", flush=True)

    summary = {}
    print(f"\nmodel {a.model}, {len(tracks)} clips: median SDR (dB) over clips; change against amount 0")
    for part in TARGETS:
        summary[part] = {}
        keys = TARGETS + ["SIR", "SAR"]
        base = {t: statistics.median(scores[part]["0.0"][t]) for t in keys}
        for amount in AMOUNTS:
            med = {t: statistics.median(scores[part][str(amount)][t]) for t in keys}
            # per-clip change of the edited part, to say how often it helps
            pairs = zip(scores[part][str(amount)][part], scores[part]["0.0"][part])
            better = sum(1 for x, y in pairs if x > y + 0.05)
            summary[part][str(amount)] = {"median": med, "change": {t: med[t] - base[t] for t in keys},
                                          "clips_better": better, "clips": len(scores[part]["0.0"][part])}
            others = " ".join(f"{t}={med[t] - base[t]:+5.2f}" for t in TARGETS if t != part)
            print(f"{part:6s} {amount:+4.1f}  {part}: {med[part]:5.2f} ({med[part] - base[part]:+5.2f}, "
                  f"better on {better:2d}/{summary[part][str(amount)]['clips']})  bleed SIR {med['SIR']:5.2f} "
                  f"({med['SIR'] - base['SIR']:+5.2f})  artefacts SAR {med['SAR']:5.2f} ({med['SAR'] - base['SAR']:+5.2f})"
                  f"   others: {others}")
    weak = weak_report(clips)
    print_weak(weak)
    (work / "bleed.json").write_text(json.dumps({"model": a.model, "clips": len(tracks), "summary": summary,
                                                 "thin_threshold": THIN, "weak": weak, "per_clip": clips}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
