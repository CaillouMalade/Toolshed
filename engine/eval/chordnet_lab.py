"""ChordNet (ChordMini) on the chord benchmark: frame logits cached per item (`cn-<source>.npz`),
then decoded and scored. Research only, like chords_lab.py.

    uv run --group eval python eval/chordnet_lab.py logits <checkpoint.pth> [--source mix|harmonic]
    uv run --group eval python eval/chordnet_lab.py try '<json settings>' [--source mix]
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

SETS = ["gs", "aam", "aam-htdemucs_6s", "aam-bs_roformer_sw", "syn-rich", "syn-detuned", "syn-power"]
_MODEL = {}


def load(checkpoint: str):
    import torch

    from music_encoder_engine.playalong.vendor import chordnet

    if checkpoint not in _MODEL:
        torch.set_num_threads(3)
        ck = torch.load(checkpoint, map_location="cpu", weights_only=True)
        norm = ck["normalization"]
        _MODEL[checkpoint] = (chordnet.from_state(ck["model_state_dict"]), float(norm["mean"]), float(norm["std"]))
    return _MODEL[checkpoint]


def logits(run_dir: str, checkpoint: str, source: str) -> str:
    import librosa
    import torch

    from music_encoder_engine.playalong import chords, common
    from music_encoder_engine.playalong.vendor import chordnet as cn

    out = Path(run_dir) / f"cn-{source}.npz"
    if out.is_file():
        return str(out)
    model, mean, std = load(checkpoint)
    run = common.load_run(Path(run_dir))
    names = run.stem_names if source == "mix" else chords.harmonic_stems(run)
    y = common.load_mono(run, names, sr=cn.SAMPLE_RATE)
    C = librosa.cqt(y, sr=cn.SAMPLE_RATE, hop_length=cn.HOP, n_bins=cn.N_BINS, bins_per_octave=cn.BINS_PER_OCTAVE,
                    fmin=librosa.note_to_hz("C1"))
    x = ((np.log(np.abs(C) + 1e-6).T - mean) / std).astype(np.float32)
    n = len(x)
    L = cn.SEQ_LEN
    pad = (-n) % L
    xp = np.pad(x, ((0, pad + L), (0, 0)))
    acc = np.zeros((n, 170), np.float32)
    cnt = np.zeros(n, np.float32)
    starts = list(range(0, n, L // 2))
    with torch.no_grad():
        for b0 in range(0, len(starts), 16):
            batch = starts[b0:b0 + 16]
            win = torch.from_numpy(np.stack([xp[s:s + L] for s in batch]))
            lg = cn.smooth(model(win)).numpy()
            for k, s in enumerate(batch):
                m = min(L, n - s)
                acc[s:s + m] += lg[k, :m]
                cnt[s:s + m] += 1
    np.savez_compressed(out, logits=acc / np.maximum(cnt, 1)[:, None], hop=np.float64(cn.HOP / cn.SAMPLE_RATE))
    return str(out)


def segments_from_frames(labels: list[tuple], hop: float, duration: float) -> list[dict]:
    segs: list[dict] = []
    for i, (root, q) in enumerate(labels):
        s, e = i * hop, min((i + 1) * hop, duration)
        if segs and segs[-1]["root"] == root and segs[-1]["quality"] == q:
            segs[-1]["end"] = e
        else:
            segs.append({"start": s, "end": e, "root": root, "quality": q, "label": "x"})
    return segs


def decode(z, cfg: dict, run: Path) -> list[dict]:
    from music_encoder_engine.playalong.vendor import chordnet as cn

    lg = z["logits"]
    hop = float(z["hop"])
    duration = json.loads((run / "result.json").read_text(encoding="utf-8"))["audio"]["duration_s"]
    if cfg.get("hmm"):
        # Log-probabilities, a fixed cost per change (Viterbi), X never chosen.
        lp = lg - np.log(np.sum(np.exp(lg - lg.max(1, keepdims=True)), 1, keepdims=True)) - lg.max(1, keepdims=True)
        lp[:, cn.X_INDEX] = -1e9
        emit = lp.T
        n_states, n = emit.shape
        best = emit[:, 0].copy()
        back = np.zeros((n_states, n), dtype=np.int32)
        pen = cfg["hmm"]
        for t in range(1, n):
            k = int(np.argmax(best))
            change = best[k] - pen
            stay = best >= change
            back[:, t] = np.where(stay, np.arange(n_states), k)
            best = np.where(stay, best, change) + emit[:, t]
        path = [int(np.argmax(best))]
        for t in range(n - 1, 0, -1):
            path.append(int(back[path[-1], t]))
        idx = path[::-1]
    else:
        lg = lg.copy()
        lg[:, cn.X_INDEX] = -1e9
        idx = lg.argmax(1)
    labels = [cn.label(int(i)) for i in idx]
    if cfg.get("vocab") == "majmin":
        reduce = {"maj": "maj", "maj6": "maj", "maj7": "maj", "7": "maj", "aug": "maj", "sus2": "maj", "sus4": "maj",
                  "min": "min", "min6": "min", "min7": "min", "minmaj7": "min", "dim": "min", "dim7": "min", "hdim7": "min"}
        labels = [(r, reduce[q]) if r is not None else (r, q) for r, q in labels]
    return segments_from_frames(labels, hop, duration)


def try_item(run_dir: str, cfg: dict, source: str) -> dict:
    run = Path(run_dir)
    z = np.load(run / f"cn-{source}.npz")
    ref = json.loads((run / "reference.json").read_text(encoding="utf-8"))
    est = decode(z, cfg, run)
    return {"set": run.parent.name, "item": run.name, "style": ref.get("style"),
            "scores": ec.score([tuple(c) for c in ref["chords"]], est)}


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["logits", "try"])
    p.add_argument("args", nargs="*")
    p.add_argument("--sets", nargs="+", default=SETS)
    p.add_argument("--source", default="mix", choices=["mix", "harmonic"])
    p.add_argument("--workers", type=int, default=2)
    a = p.parse_args()
    dirs = []
    for s in a.sets:
        dirs += [str(ec.item_dir(s, args)) for _, args in ec.SETS[s]() if (ec.item_dir(s, args) / "reference.json").is_file()]
    with ProcessPoolExecutor(a.workers) as pool:
        if a.action == "logits":
            for i, _ in enumerate(pool.map(logits, dirs, [a.args[0]] * len(dirs), [a.source] * len(dirs))):
                if i % 25 == 0:
                    print(f"{i + 1}/{len(dirs)}", file=sys.stderr)
            return 0
        for js in a.args:
            cfg = json.loads(js)
            ok = [d for d in dirs if (Path(d) / f"cn-{a.source}.npz").is_file()]
            rows = list(pool.map(try_item, ok, [cfg] * len(ok), [a.source] * len(ok), chunksize=4))
            res = {"sets": {s: ec.summarise([r for r in rows if r["set"] == s]) for s in a.sets}}
            from chords_lab import table
            print(js, a.source, "|", table(res), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
