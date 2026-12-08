"""Chord experiments on the benchmark of eval_chords.py: features cached once per item, then any
number of recogniser settings scored in seconds. Research only; what wins moves into
`playalong/chords.py` and is measured again through the real command (eval_chords.py run).

    uv run --group eval python eval/chords_lab.py features [--sets ...]
    uv run --group eval python eval/chords_lab.py try '<json settings>' [--sets ...]
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import eval_chords as ec  # noqa: E402

SR = 22050
HOP = 512
BPO = 36


def cqt(y: np.ndarray, tuning: float, fmin: str, octaves: int) -> np.ndarray:
    import librosa

    return np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.note_to_hz(fmin), n_bins=octaves * BPO,
                              bins_per_octave=BPO, tuning=tuning)).astype(np.float32)


def features(run_dir: str) -> str:
    import librosa

    from music_encoder_engine.playalong import chords, common

    run = common.load_run(Path(run_dir))
    out = Path(run_dir) / "lab.npz"
    if out.is_file():
        return str(out)
    stems = chords.harmonic_stems(run)
    y = common.load_mono(run, stems)
    tuning = float(librosa.estimate_tuning(y=y, sr=SR, bins_per_octave=12))
    beats = common.run_beats(run)
    arrays = {"tuning": np.float32(tuning), "beats": np.array(beats, dtype=np.float64),
              "C0": cqt(y, 0.0, "C1", 7), "Ct": cqt(y, tuning * BPO / 12, "C1", 7),
              "rms": librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0].astype(np.float32),
              "duration": np.float64(run.duration_s or len(y) / SR)}
    if "bass" in run.stem_names and run.stem_present("bass"):
        yb = common.load_mono(run, ["bass"])
        arrays["B0"] = cqt(yb, 0.0, "C1", 3)
        arrays["Bt"] = cqt(yb, tuning * BPO / 12, "C1", 3)
    meter = (run.result.get("description") or {}).get("meter")
    arrays["meter"] = np.array([meter["beats_per_bar"], meter["first_downbeat_s"]] if meter else [0, -1.0])
    np.savez_compressed(out, **arrays)
    return str(out)


# --- decoding --------------------------------------------------------------------------------------

# The shipped settings (chords.py v2). v0.4's were tuning False, compress 0, key_bonus 0.06,
# vocab "majmin" and its power-chord rule (removed from the engine, so no longer here).
BASE = {"tuning": True, "compress": 30.0, "grid": "beats", "key_bonus": 0.03, "penalty": 0.12, "bass": 0.25,
        "bass_src": "stem", "downbeat": 1.0, "offbeat": 1.0, "key": "engine", "vocab": "majmin,7,maj7,min7",
        "harmonics": 4, "decay": 0.6, "silent_db": -30.0, "ext_margin": 0.08, "slash": 0.0, "cn": 0.0}
_FOLD = {}


def fold(n_bins: int) -> np.ndarray:
    import librosa

    if n_bins not in _FOLD:
        _FOLD[n_bins] = librosa.filters.cq_to_chroma(n_input=n_bins, bins_per_octave=BPO, n_chroma=12,
                                                     fmin=librosa.note_to_hz("C1"))
    return _FOLD[n_bins]


def grid_edges(f, ref: dict, cfg: dict) -> tuple[np.ndarray, np.ndarray]:
    """Frame edges and, per frame start, the change-penalty multiplier."""
    duration = float(f["duration"])
    if cfg["grid"].startswith("oracle"):
        beats = np.array(ref["beats"], dtype=float)
        downs = set(np.round(ref["downbeats"], 3))
    else:
        beats = f["beats"]
        bpb, first = f["meter"]
        downs = set()
        if bpb > 0 and len(beats):
            i0 = int(np.argmin(np.abs(beats - first)))
            downs = {round(float(b), 3) for b in beats[i0 % int(bpb)::int(bpb)]}
    beats = beats[(beats > 0) & (beats < duration)]
    if len(beats) < 2:
        e = np.append(np.arange(0.0, duration, 0.5), duration)
        return e, np.ones(len(e) - 1)
    pts, mult = [0.0], [1.0]
    half = cfg["grid"].endswith("half")
    for i, b in enumerate(beats):
        if half:
            prev = beats[i - 1] if i else max(0.0, b - (beats[1] - beats[0]))
            mid = (prev + b) / 2
            if mid > pts[-1] + 1e-3:
                pts.append(mid)
                mult.append(cfg["offbeat"])
        pts.append(float(b))
        mult.append(cfg["downbeat"] if round(float(b), 3) in downs else 1.0)
    pts.append(duration)
    return np.array(pts), np.array(mult)


def frame_mean(x: np.ndarray, edges: np.ndarray) -> np.ndarray:
    times = np.arange(x.shape[1]) * HOP / SR
    n = len(edges) - 1
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n - 1)
    counts = np.maximum(np.bincount(idx, minlength=n), 1)
    return np.stack([np.bincount(idx, weights=row, minlength=n) for row in x]) / counts


def templates(cfg: dict, qualities: tuple) -> tuple[np.ndarray, list]:
    from music_encoder_engine.playalong.chords import INTERVALS

    rows, labels = [], []
    for q in qualities:
        for root in range(12):
            t = np.zeros(12)
            for iv in INTERVALS[q]:
                for k in range(1, cfg["harmonics"] + 1):
                    t[(root + iv + int(round(12 * np.log2(k)))) % 12] += cfg["decay"] ** (k - 1)
            rows.append(t / np.linalg.norm(t))
            labels.append((root, q))
    return np.array(rows), labels


def viterbi(emit: np.ndarray, penalty: np.ndarray) -> list[int]:
    n_states, n = emit.shape
    best = emit[:, 0].copy()
    back = np.zeros((n_states, n), dtype=int)
    for t in range(1, n):
        k = int(np.argmax(best))
        change = best[k] - penalty[t]
        stay = best >= change
        back[:, t] = np.where(stay, np.arange(n_states), k)
        best = np.where(stay, best, change) + emit[:, t]
    path = [int(np.argmax(best))]
    for t in range(n - 1, 0, -1):
        path.append(int(back[path[-1], t]))
    return path[::-1]


def decode_once(f, ref, cfg, key) -> list[dict]:
    from music_encoder_engine.playalong import chords

    edges, mult = grid_edges(f, ref, cfg)
    C = f["Ct"] if cfg["tuning"] else f["C0"]
    if cfg["compress"]:
        C = np.log1p(cfg["compress"] * C / max(float(C.max()), 1e-9))
    chroma = frame_mean(fold(C.shape[0]) @ C, edges)
    rms = f["rms"][None, :]
    level = np.sqrt(frame_mean(rms ** 2, edges)[0])
    bass = None
    if cfg["bass"] and cfg["bass_src"] == "stem" and "B0" in f:
        B = f["Bt"] if cfg["tuning"] else f["B0"]
        bass = frame_mean(fold(B.shape[0]) @ B, edges)
    elif cfg["bass"] and cfg["bass_src"] == "low":
        lowC = C[: 2 * BPO]
        bass = frame_mean(fold(lowC.shape[0]) @ lowC, edges)
    width = np.diff(edges)
    beat_len = np.median(width) * (2 if cfg["grid"].endswith("half") else 1)
    w = np.clip(width / max(beat_len, 1e-6), 0.25, 2.0)
    T, labels = templates(cfg, ("maj", "min"))
    norm = chroma / np.maximum(np.linalg.norm(chroma, axis=0, keepdims=True), 1e-9)
    s = T @ norm
    if bass is not None:
        b = bass / np.maximum(bass.max(axis=0, keepdims=True), 1e-9)
        for i, (root, _) in enumerate(labels):
            s[i] += cfg["bass"] * b[root]
    if cfg.get("cn") and "cn_logits" in f:
        s += cfg["cn"] * cn_probs(f, edges, labels)
    fav = chords.diatonic(key)
    for i, lab in enumerate(labels):
        if lab in fav:
            s[i] += cfg["key_bonus"]
    silent = 20 * np.log10(np.maximum(level, 1e-12) / max(np.median(level[level > 0]) if np.any(level > 0) else 1, 1e-12)) < cfg["silent_db"]
    big = 1e6
    emit = np.vstack([s, np.zeros((1, s.shape[1]))]) * w
    emit[:-1, silent] = -big
    emit[-1, ~silent] = -big
    emit[-1, silent] = 0
    path = viterbi(emit, cfg["penalty"] * mult)
    states = [*labels, None]
    segs: list[dict] = []
    for i, st in enumerate(path):
        lab = states[st]
        root, q = (None, None) if lab is None else lab
        if segs and segs[-1]["root"] == root and segs[-1]["quality"] == q:
            segs[-1]["end"] = float(edges[i + 1])
            segs[-1]["frames"].append(i)
        else:
            segs.append({"start": float(edges[i]), "end": float(edges[i + 1]), "root": root, "quality": q, "frames": [i]})
    if cfg.get("cn_ext") and "cn_logits" in f:
        extend_cn(segs, cn_grid(f, edges), cfg["cn_ext"])
    elif cfg["vocab"] != "majmin":
        extend(segs, chroma, bass, cfg)
    for sg in segs:
        sg.pop("frames")
        sg["label"] = "N" if sg["root"] is None else "x"
    return segs


EXT = {"maj": ("maj", "7", "maj7", "sus4", "sus2"), "min": ("min", "min7")}


def extend(segs, chroma, bass, cfg) -> None:
    """Decorate each triad segment: a seventh or a sus chord when its template fits the
    segment's mean chroma better than the triad's by `ext_margin`; a slash bass when the bass
    chroma's strongest pitch class is a chord tone other than the root by `slash`."""
    from music_encoder_engine.playalong.chords import INTERVALS

    INTERVALS.update({"7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "min7": (0, 3, 7, 10), "sus4": (0, 5, 7),
                      "sus2": (0, 2, 7)})
    allowed = [q for q in ("maj", "min", "7", "maj7", "min7", "sus4", "sus2") if q in cfg["vocab"].split(",") or q in ("maj", "min")]
    T, labels = templates(cfg, tuple(allowed))
    index = {lab: i for i, lab in enumerate(labels)}
    for sg in segs:
        if sg["root"] is None or sg["quality"] not in EXT:
            continue
        c = chroma[:, sg["frames"]].mean(axis=1)
        c = c / max(np.linalg.norm(c), 1e-9)
        base = T[index[(sg["root"], sg["quality"])]] @ c
        best, q_best = base, sg["quality"]
        for q in EXT[sg["quality"]]:
            if q in allowed and q != sg["quality"]:
                v = T[index[(sg["root"], q)]] @ c - cfg["ext_margin"]
                if v > best:
                    best, q_best = v, q
        sg["quality"] = q_best
        if cfg["slash"] and bass is not None:
            bb = bass[:, sg["frames"]].mean(axis=1)
            bb = bb / max(bb.max(), 1e-9)
            tones = [(sg["root"] + iv) % 12 for iv in INTERVALS[q_best]][1:]
            top = int(np.argmax(bb))
            if top in tones and bb[top] - bb[sg["root"]] > cfg["slash"]:
                sg["bass"] = top


def extend_cn(segs, P, factor) -> None:
    """Name sevenths from ChordNet: over the segment, the seventh's probability against the
    triad's (6ths, sus and aug counted with the triad they colour) times `factor`."""
    from music_encoder_engine.playalong.vendor import chordnet as cn

    q = {name: i for i, name in enumerate(cn.QUALITIES)}
    group = {"maj": ("maj", "maj6", "aug", "sus2", "sus4"), "min": ("min", "min6", "dim", "minmaj7")}
    for sg in segs:
        if sg["root"] is None or sg["quality"] not in EXT:
            continue
        m = P[:, sg["frames"]].mean(axis=1)
        r = sg["root"] * len(cn.QUALITIES)
        base = sum(m[r + q[x]] for x in group[sg["quality"]])
        best, q_best = base * factor, sg["quality"]
        for ext in (("7", "maj7") if sg["quality"] == "maj" else ("min7",)):
            v = m[r + q[ext]] + (m[r + q["hdim7"]] + m[r + q["dim7"]] if ext == "min7" else 0)
            if v > best:
                best, q_best = v, ext
        sg["quality"] = q_best


def run_key(run_dir: Path) -> tuple[dict | None, bool]:
    d = json.loads((run_dir / "result.json").read_text(encoding="utf-8")).get("description") or {}
    return d.get("key"), d.get("key_source") == "pitched_parts"


def decode(f, ref, cfg, run_dir) -> list[dict]:
    from music_encoder_engine.playalong import chords

    key, trusted = run_key(run_dir)
    if cfg["key"] == "none":
        return decode_once(f, ref, cfg, None)
    if cfg["key"] == "oracle":
        return decode_once(f, ref, cfg, ref.get("key_dict"))
    if trusted and cfg["key"] == "engine":
        return decode_once(f, ref, cfg, key)
    segs = decode_once(f, ref, cfg, None)
    k = chords.chord_line_key([s | {"label": "x"} for s in segs if s["quality"] in ("maj", "min", "5", None)]) or key
    return decode_once(f, ref, cfg, k) if k else segs


CN_REDUCE = {"maj": "maj", "maj6": "maj", "maj7": "maj", "7": "maj", "aug": "maj", "sus2": "maj", "sus4": "maj",
             "min": "min", "min6": "min", "min7": "min", "minmaj7": "min", "dim": "min", "dim7": "min", "hdim7": "min"}


def cn_grid(f, edges) -> np.ndarray:
    """ChordNet's 170 class probabilities (X dropped) averaged over each grid frame."""
    from music_encoder_engine.playalong.vendor import chordnet as cn

    lg = f["cn_logits"].astype(np.float64)
    lg[:, cn.X_INDEX] = -1e9
    p = np.exp(lg - lg.max(1, keepdims=True))
    p /= p.sum(1, keepdims=True)
    times = np.arange(len(p)) * float(f["cn_hop"])
    n = len(edges) - 1
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n - 1)
    counts = np.maximum(np.bincount(idx, minlength=n), 1)
    return np.stack([np.bincount(idx, weights=row, minlength=n) for row in p.T]) / counts


def cn_probs(f, edges, labels) -> np.ndarray:
    """ChordNet's probability of each (root, maj|min) label, its 14 qualities folded into
    the triad they extend, averaged over each grid frame (X dropped, N kept out)."""
    from music_encoder_engine.playalong.vendor import chordnet as cn

    lg = f["cn_logits"].astype(np.float64)
    lg[:, cn.X_INDEX] = -1e9
    p = np.exp(lg - lg.max(1, keepdims=True))
    p /= p.sum(1, keepdims=True)
    folded = np.zeros((len(labels), len(p)))
    where = {lab: i for i, lab in enumerate(labels)}
    for root in range(12):
        for qi, q in enumerate(cn.QUALITIES):
            folded[where[(root, CN_REDUCE[q])]] += p[:, root * len(cn.QUALITIES) + qi]
    times = np.arange(len(p)) * float(f["cn_hop"])
    n = len(edges) - 1
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n - 1)
    counts = np.maximum(np.bincount(idx, minlength=n), 1)
    return np.stack([np.bincount(idx, weights=row, minlength=n) for row in folded]) / counts


def try_item(run_dir: str, cfg: dict, reference: str) -> dict:
    run = Path(run_dir)
    f = dict(np.load(run / "lab.npz"))
    if cfg.get("cn") and (run / "cn-mix.npz").is_file():
        z = np.load(run / "cn-mix.npz")
        f["cn_logits"], f["cn_hop"] = z["logits"], z["hop"]
    ref = json.loads((run / "reference.json").read_text(encoding="utf-8"))
    est = decode(f, ref, cfg, run)
    return {"set": run.parent.name, "item": run.name, "style": ref.get("style"),
            "scores": ec.score([tuple(c) for c in ref[reference]], est), "tuning": float(f["tuning"])}


def try_settings(cfg: dict, sets: list[str], pool, reference: str = "chords") -> dict:
    cfg = BASE | cfg
    dirs = []
    for s in sets:
        dirs += [str(ec.item_dir(s, args)) for _, args in ec.SETS[s]() if (ec.item_dir(s, args) / "lab.npz").is_file()]
    rows = list(pool.map(try_item, dirs, [cfg] * len(dirs), [reference] * len(dirs), chunksize=4))
    out = {s: ec.summarise([r for r in rows if r["set"] == s]) for s in sets}
    return {"sets": out, "rows": rows}


def table(res: dict, metrics=("root", "majmin", "sevenths", "mirex")) -> str:
    return "  ".join(f"{s}: " + "/".join(f"{v[m]['pooled']:.3f}" if v[m]["pooled"] is not None else "-" for m in metrics)
                     for s, v in res["sets"].items() if v["items"])


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["features", "try"])
    p.add_argument("settings", nargs="*")
    p.add_argument("--sets", nargs="+", default=["gs", "aam", "aam-htdemucs_6s", "aam-bs_roformer_sw",
                                                 "syn-rich", "syn-detuned", "syn-power"])
    p.add_argument("--workers", type=int, default=2)
    a = p.parse_args()
    if a.action == "try":
        with ProcessPoolExecutor(a.workers) as pool:
            for js in a.settings:
                print(js, "|", table(try_settings(json.loads(js), a.sets, pool)), flush=True)
        return 0
    dirs = []
    for s in a.sets:
        dirs += [str(ec.item_dir(s, args)) for _, args in ec.SETS[s]() if (ec.item_dir(s, args) / "reference.json").is_file()]
    with ProcessPoolExecutor(a.workers) as pool:
        for i, _ in enumerate(pool.map(features, dirs)):
            if i % 25 == 0:
                print(f"{i + 1}/{len(dirs)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
