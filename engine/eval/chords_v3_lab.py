"""Chords v3 lab: why the chords follow the bass, and what to do instead (engine.md section 25).

Research only, like chords_lab.py. Per benchmark item (eval_chords.py) the beat-level pictures
are cached once (`lab3.npz`): the chroma of the harmonic stems with and without the bass, three
readings of the bass stem, the level, on the engine's beats and on the reference beats. Every
experiment then runs in memory in a few seconds, so approaches can be compared on equal terms.

    uv run --group eval python eval/chords_v3_lab.py features [--sets ...] [--workers 2]
    uv run --group eval python eval/chords_v3_lab.py try '<json settings>' ... [--sets ...]
    uv run --group eval python eval/chords_v3_lab.py table <name>=<json> ... [--out file.json]

`try` and `table` print, per set, root / majmin / sevenths, the number of chords found for
each chord of the reference (`seg`), and on the sets with a known bass line how often the root
named on a beat is the bass note when the bass is off the root (`follow`).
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
COMPRESSION = 30.0
BASS_OCTAVES = 4  # C1 to B4 of the bass stem
F0_BINS = 2 * BPO + 24  # fundamentals looked for from C1 to G#3
ALL_SETS = ["gs", "aam", "aam-htdemucs_6s", "aam-bs_roformer_sw", "syn-rich", "syn-detuned", "syn-power",
            "syn-walk", "gs-walk"]
CN_SOURCES = ("mix", "harmonic", "nobass")


# --- features ---------------------------------------------------------------------------------

def cqt(y: np.ndarray, tuning: float, octaves: int) -> np.ndarray:
    import librosa

    if len(y) < HOP * 2 or not np.any(np.abs(y) > 1e-7):
        return np.zeros((octaves * BPO, max(1, 1 + len(y) // HOP)), np.float32)
    return np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.note_to_hz("C1"), n_bins=octaves * BPO,
                              bins_per_octave=BPO, tuning=tuning * BPO / 12)).astype(np.float32)


_FOLD: dict[int, np.ndarray] = {}


def fold(n_bins: int) -> np.ndarray:
    import librosa

    if n_bins not in _FOLD:
        _FOLD[n_bins] = librosa.filters.cq_to_chroma(n_input=n_bins, bins_per_octave=BPO, n_chroma=12,
                                                     fmin=librosa.note_to_hz("C1"))
    return _FOLD[n_bins]


def compressed_chroma(C: np.ndarray) -> np.ndarray:
    return fold(C.shape[0]) @ np.log1p(COMPRESSION * C / max(float(C.max()), 1e-9))


def bass_f0(C: np.ndarray) -> np.ndarray:
    """(12, frames): per frame, the pitch class of the strongest fundamental of the bass stem
    (each bin scored with its second and third harmonics), weighted by its strength. A chroma
    of the bass also lights the fifth (the third harmonic); this reads the note played."""
    n = C.shape[0]
    sal = C.copy()
    for k, w in ((2, 0.6), (3, 0.4)):
        shift = int(round(BPO * np.log2(k)))
        sal[: n - shift] += w * C[shift:]
    sal = sal[:F0_BINS]
    top = sal.argmax(axis=0)
    strength = sal.max(axis=0)
    out = np.zeros((12, C.shape[1]), np.float32)
    out[((top + 1) // (BPO // 12)) % 12, np.arange(C.shape[1])] = strength
    return out


def frame_mean(x: np.ndarray, edges: np.ndarray, part: tuple[float, float] = (0.0, 1.0)) -> np.ndarray:
    """x's frames averaged between the edges; `part` keeps a share of each span (0 to 0.5: its
    first half)."""
    times = np.arange(x.shape[1]) * HOP / SR
    n = len(edges) - 1
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n - 1)
    weights = np.ones(len(times))
    if part != (0.0, 1.0):
        pos = (times - edges[idx]) / np.maximum(edges[idx + 1] - edges[idx], 1e-6)
        weights = ((pos >= part[0]) & (pos < part[1])).astype(float)
    counts = np.maximum(np.bincount(idx, weights=weights, minlength=n), 1e-9)
    return np.stack([np.bincount(idx, weights=row * weights, minlength=n) for row in x]) / counts


def grid(beats: np.ndarray, duration: float) -> np.ndarray:
    from music_encoder_engine.playalong import chords

    return chords.frame_edges([float(b) for b in beats], duration)


def extended(beats: np.ndarray, duration: float) -> np.ndarray:
    """The beats carried on to both ends of the track at the tempo of the nearest eight: the
    beat tracker drops the beats of a quiet start or end, and the chords then have one frame
    for the whole stretch before the first beat."""
    beats = beats[(beats > 0) & (beats < duration)]
    if len(beats) < 4:
        return beats
    first = float(np.median(np.diff(beats[:9])))
    last = float(np.median(np.diff(beats[-9:])))
    before = beats[0] - first * np.arange(int(beats[0] / first), 0, -1)
    after = beats[-1] + last * np.arange(1, int((duration - beats[-1]) / last) + 1)
    out = np.concatenate([before, beats, after])
    return out[(out > 0.25 * first) & (out < duration - 0.25 * last)]


def features(run_dir: str) -> str:
    import librosa

    from music_encoder_engine.playalong import chords, common

    run_path = Path(run_dir)
    out = run_path / "lab3.npz"
    if out.is_file():
        return str(out)
    run = common.load_run(run_path)
    ref = json.loads((run_path / "reference.json").read_text(encoding="utf-8"))
    stems = chords.harmonic_stems(run)
    y = common.load_mono(run, stems)
    duration = float(run.duration_s or len(y) / SR)
    tuning = chords.estimate_tuning(y, SR)
    has_bass = "bass" in run.stem_names and run.stem_present("bass") and len(stems) > 1
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=HOP)[0][None, :]
    Ca = cqt(y, tuning, 7)
    pictures = {"ch_all": compressed_chroma(Ca)}
    del Ca
    if has_bass:
        yb = common.load_mono(run, ["bass"])
        n = min(len(y), len(yb))
        pictures["ch_nb"] = compressed_chroma(cqt(y[:n] - yb[:n], tuning, 7))
        Cb = cqt(yb, tuning, BASS_OCTAVES)
        pictures["b_chroma"] = compressed_chroma(Cb[: 3 * BPO])
        pictures["b_f0"] = bass_f0(Cb)
        pictures["b_rms"] = librosa.feature.rms(y=yb, frame_length=2048, hop_length=HOP)[0][None, :]
    meter = (run.result.get("description") or {}).get("meter")
    arrays: dict[str, np.ndarray] = {
        "tuning": np.float32(tuning), "duration": np.float64(duration), "has_bass": np.bool_(has_bass),
        "meter": np.array([meter["beats_per_bar"], meter["first_downbeat_s"]] if meter else [0, -1.0])}
    beats = np.array(common.run_beats(run), dtype=float)
    grids = {"beats": beats, "ext": extended(beats, duration), "oracle": np.array(ref["beats"], dtype=float)}
    for g, beats in grids.items():
        edges = grid(beats, duration)
        arrays[f"{g}/edges"] = edges
        arrays[f"{g}/level"] = np.sqrt(frame_mean(rms ** 2, edges)[0]).astype(np.float32)
        for name, x in pictures.items():
            arrays[f"{g}/{name}"] = frame_mean(x, edges).astype(np.float32)
        if has_bass:
            arrays[f"{g}/b_f0_on"] = frame_mean(pictures["b_f0"], edges, (0.0, 0.5)).astype(np.float32)
    np.savez_compressed(out, **arrays)
    return str(out)


LOW_CUTS = {"c2": 1, "c3": 2}  # octaves of the CQT (from C1) left out of a low-cut picture


def features_low_cut(run_dir: str) -> str:
    """The harmony pictures heard only above the bass register (`lab3hi.npz`): `nb_c2` and
    `nb_c3` are the no-bass chroma from C2 and from C3 up, `all_c3` every harmonic stem from C3
    up. A separator leaks some of the bass into the other stems; this leaves the leak out."""
    from music_encoder_engine.playalong import chords, common

    run_path = Path(run_dir)
    out = run_path / "lab3hi.npz"
    if out.is_file() or not (run_path / "lab3.npz").is_file():
        return str(out)
    z = np.load(run_path / "lab3.npz")
    run = common.load_run(run_path)
    stems = chords.harmonic_stems(run)
    y = common.load_mono(run, stems)
    tuning = float(z["tuning"])
    pictures = {}
    Ca = cqt(y, tuning, 7)
    Ca[: LOW_CUTS["c3"] * BPO] = 0
    pictures["all_c3"] = compressed_chroma(Ca)
    del Ca
    if bool(z["has_bass"]):
        yb = common.load_mono(run, ["bass"])
        n = min(len(y), len(yb))
        C = cqt(y[:n] - yb[:n], tuning, 7)
        for name, octaves in LOW_CUTS.items():
            C[: octaves * BPO] = 0
            pictures[f"nb_{name}"] = compressed_chroma(C)
    arrays = {}
    for g in ("beats", "ext", "oracle"):
        for name, x in pictures.items():
            arrays[f"{g}/{name}"] = frame_mean(x, z[f"{g}/edges"]).astype(np.float32)
    tmp = out.with_name(out.stem + ".part.npz")
    np.savez_compressed(tmp, **arrays)
    tmp.replace(out)
    return str(out)


def cn_logits(run_dir: str, checkpoint: str, source: str) -> str:
    """ChordNet's frame logits of a mix of the run's stems (`cn-<source>.npz`): `mix` every
    stem, `harmonic` without drums and vocals, `nobass` without the bass as well."""
    import chordnet_lab

    from music_encoder_engine.playalong import chordmodel, chords, common
    from music_encoder_engine.playalong.vendor import chordnet as cn

    out = Path(run_dir) / f"cn-{source}.npz"
    if out.is_file():
        return str(out)
    model, mean, std = chordnet_lab.load(checkpoint)
    run = common.load_run(Path(run_dir))
    names = run.stem_names if source == "mix" else chords.harmonic_stems(run)
    if source == "nobass":
        names = [n for n in names if n != "bass"] or names
    y = common.load_mono(run, names, sr=cn.SAMPLE_RATE)
    p, hop = chordmodel.frame_probabilities(y, model, mean, std)
    tmp = out.with_name(out.stem + ".part.npz")
    np.savez_compressed(tmp, probs=p.astype(np.float16), hop=np.float64(hop))
    tmp.replace(out)
    return str(out)


# --- items in memory --------------------------------------------------------------------------

def load_item(run_dir: str) -> dict | None:
    run = Path(run_dir)
    if not (run / "lab3.npz").is_file():
        return None
    z = dict(np.load(run / "lab3.npz"))
    if (run / "lab3hi.npz").is_file():
        try:
            z |= dict(np.load(run / "lab3hi.npz"))
        except (OSError, ValueError, EOFError):
            pass
    ref = json.loads((run / "reference.json").read_text(encoding="utf-8"))
    desc = json.loads((run / "result.json").read_text(encoding="utf-8")).get("description") or {}
    item = {"set": run.parent.name, "name": run.name, "ref": ref, "z": z, "key": desc.get("key"),
            "trusted": desc.get("key_source") == "pitched_parts", "cn": {}}
    for src in CN_SOURCES:
        f = run / f"cn-{src}.npz"
        if f.is_file():
            try:
                c = dict(np.load(f))
            except (OSError, ValueError, EOFError):  # being written by another process
                continue
            if "probs" in c:
                p = c["probs"].astype(np.float32)
            else:  # chordnet_lab.py's cache: logits, X still in
                lg = c["logits"].astype(np.float64)
                lg[:, 168] = -1e9
                p = np.exp(lg - lg.max(1, keepdims=True))
                p = (p / p.sum(1, keepdims=True)).astype(np.float32)
            item["cn"][src] = (p, float(c["hop"]))
    return item


_ITEMS: dict[str, list[dict]] = {}


def items_of(sets: list[str]) -> list[dict]:
    out = []
    for s in sets:
        if s not in _ITEMS:
            dirs = [str(ec.item_dir(s, args)) for _, args in ec.SETS[s]()]
            _ITEMS[s] = [it for it in map(load_item, dirs) if it is not None]
        out += _ITEMS[s]
    return out


# --- the recogniser, every choice a setting -----------------------------------------------------

# v2 as shipped in 0.4.1.
BASE = {
    "grid": "beats",  # beats (the engine's), ext (carried on to both ends), oracle (the reference's)
    "harm": "all",  # the stems of the chroma: all, or nobass
    "bass": 0.25, "bass_feat": "b_chroma",  # b_chroma, b_f0, b_f0_on
    "bass_tones": [1.0, 0.0, 0.0],  # what the bass note says for a chord with it as root, third, fifth
    "bass_norm": "max",  # the bass picture divided by its strongest class, or "sum"
    "bass_start": 0.0, "start_feat": "whole", "start_mode": "bonus",  # bass-on-root bonus when a chord starts (whole beat or "on")
    "bass_down": 0.0,  # bass bonus on the bar starts only
    "mob_min": None, "mob_lo": 0.3, "mob_hi": 0.8,  # trust in the bass falls as it moves more
    "key_bonus": 0.03, "penalty": 0.12,
    "metric": None,  # change-penalty multipliers [bar start, half bar, other beats], or "data"
    "phase": "engine",  # where the bar starts: engine, oracle, search
    "interval": 0.0,  # weight of the root-movement prior
    "key_prior": 0.0,  # weight of the chords-of-the-key prior (besides key_bonus)
    "cn": 0.0, "cn_src": "mix",  # weight and source of the chord model's probabilities
    "templates": 1.0,  # weight of the template scores (0: the chord model alone)
    "pool": 0.0, "pool_len": 8, "pool_min": 0.9, "pool_feat": None,  # repeats share their evidence
    "sevenths": 0.08, "relative": 0.0, "slash": 0.0,
    "key": "engine",
}


def cn_grid(item: dict, src: str, edges: np.ndarray) -> np.ndarray | None:
    """The chord model's 170 probabilities averaged over each grid frame: (170, n)."""
    if src not in item["cn"]:
        return None
    key = (src, len(edges), float(edges[1]) if len(edges) > 1 else 0.0)
    cache = item.setdefault("_cn", {})
    if key not in cache:
        p, hop = item["cn"][src]
        cache[key] = frame_mean_hop(p.T, edges, hop)
    return cache[key]


def frame_mean_hop(x: np.ndarray, edges: np.ndarray, hop: float) -> np.ndarray:
    times = np.arange(x.shape[1]) * hop
    n = len(edges) - 1
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, n - 1)
    counts = np.maximum(np.bincount(idx, minlength=n), 1)
    return np.stack([np.bincount(idx, weights=row, minlength=n) for row in x]) / counts


CN_QUALITIES = ("min", "maj", "dim", "aug", "min6", "maj6", "min7", "minmaj7", "maj7", "7", "dim7", "hdim7",
                "sus2", "sus4")
CN_TRIAD = {"maj": "maj", "maj6": "maj", "maj7": "maj", "7": "maj", "aug": "maj", "sus2": "maj", "sus4": "maj",
            "min": "min", "min6": "min", "min7": "min", "minmaj7": "min", "dim": "min", "dim7": "min", "hdim7": "min"}


def cn_triads(P: np.ndarray, labels: list[tuple[int, str]]) -> np.ndarray:
    where = {lab: i for i, lab in enumerate(labels)}
    out = np.zeros((len(labels), P.shape[1]))
    for root in range(12):
        for qi, q in enumerate(CN_QUALITIES):
            out[where[(root, CN_TRIAD[q])]] += P[root * len(CN_QUALITIES) + qi]
    return out


def positions(item: dict, cfg: dict, n_frames: int, phase: int | None = None) -> tuple[np.ndarray, int]:
    """Each frame's place in its bar (0 = it starts on a downbeat, -1 unknown) and the beats per bar."""
    z, g = item["z"], cfg["grid"]
    edges = z[f"{g}/edges"]
    starts = edges[:-1]
    if g == "oracle" or cfg["phase"] == "oracle":
        downs = np.array(item["ref"].get("downbeats") or [], dtype=float)
        if len(downs) < 2:
            return np.full(n_frames, -1), 0
        gaps = np.diff(downs)
        per_bar = int(round(float(np.median(gaps)) / max(float(np.median(np.diff(starts[1:]))), 1e-6))) or 4
        pos = np.full(n_frames, -1)
        d_idx = [int(np.argmin(np.abs(starts - d))) for d in downs]
        for a, b in zip(d_idx, d_idx[1:] + [n_frames]):
            pos[a:b] = np.arange(b - a) % per_bar
        if d_idx:
            first = d_idx[0]
            pos[:first] = (np.arange(first) - first) % per_bar
        return pos, per_bar
    per_bar, first = int(z["meter"][0]), float(z["meter"][1])
    if per_bar <= 0:
        per_bar, first = 4, float(starts[1]) if n_frames > 1 else 0.0
    i0 = int(np.argmin(np.abs(starts - first))) if phase is None else phase
    return (np.arange(n_frames) - i0) % per_bar, per_bar


# What chords do in real songs (chord_priors.py, from the CC0 Billboard annotations).
PRIORS = json.loads((Path(__file__).parent / "results" / "chord-priors-billboard.json").read_text(encoding="utf-8"))


def _interval_prior() -> np.ndarray:
    """[from minor][to minor][semitones up]: log of how much more often real songs make this
    move than if every other chord were as likely (1 in 23), between -3 and 2."""
    c = np.array(PRIORS["root_moves"]["counts"], dtype=float) + 1.0
    p = c / c.sum(axis=(1, 2), keepdims=True)
    return np.clip(np.log(p * 23), -3.0, 2.0)


def _metric_prior() -> list[float]:
    """Change-penalty multipliers [bar start, half bar, other beats] from where chords change
    in 4/4: the cost of a change is minus the log odds of one, the bar start counted as 1."""
    share = np.array(PRIORS["change_by_place_in_4_4"]["share"])
    cost = np.log(23) - np.log(share / (1 - share))
    return [1.0, round(float(cost[2] / cost[0]), 2), round(float((cost[1] + cost[3]) / 2 / cost[0]), 2)]


def _key_prior() -> dict[str, np.ndarray]:
    """{mode: [minor][semitones above the tonic]}: log of the chord's share of the time in
    songs of that mode against 1 in 24, between -3 and 2."""
    return {mode: np.clip(np.log((np.array(t["share"]) + 1e-3) * 24), -3.0, 2.0)
            for mode, t in PRIORS["chords_of_the_key"].items()}


INTERVAL_PRIOR = _interval_prior()
METRIC_PRIOR = _metric_prior()
KEY_PRIOR = _key_prior()


def transition(labels: list[tuple[int, str]], cfg: dict) -> np.ndarray:
    """(states, states) score added on a change from row to column (N last): minus the change
    penalty, plus the root-movement prior."""
    n = len(labels) + 1
    t = np.full((n, n), -1.0)
    np.fill_diagonal(t, 0.0)
    bonus = np.zeros((n, n))
    if cfg["interval"]:
        for i, (r1, q1) in enumerate(labels):
            for j, (r2, q2) in enumerate(labels):
                if i != j:
                    bonus[i, j] = INTERVAL_PRIOR[int(q1 == "min"), int(q2 == "min"), (r2 - r1) % 12]
    return t, bonus


def viterbi(emit: np.ndarray, pen: np.ndarray, t: np.ndarray, bonus: np.ndarray, w_bonus: float,
            onset: np.ndarray | None = None) -> tuple[list[int], float]:
    """`onset` (states, frames): added when a chord starts on that frame (a change into it)."""
    n_states, n = emit.shape
    best = emit[:, 0].copy() + (onset[:, 0] if onset is not None else 0)
    back = np.zeros((n_states, n), dtype=int)
    if w_bonus == 0 and onset is not None:
        idx = np.arange(n_states)
        for f in range(1, n):
            order = np.argsort(best)
            k1, k2 = int(order[-1]), int(order[-2])
            src = np.where(idx == k1, k2, k1)  # the best other state
            change = best[src] - pen[f] + onset[:, f]
            stay = best >= change
            back[:, f] = np.where(stay, idx, src)
            best = np.where(stay, best, change) + emit[:, f]
    elif w_bonus == 0:
        for f in range(1, n):
            k = int(np.argmax(best))
            change = best[k] - pen[f]
            stay = best >= change
            back[:, f] = np.where(stay, np.arange(n_states), k)
            best = np.where(stay, best, change) + emit[:, f]
    else:
        for f in range(1, n):
            cand = best[:, None] + pen[f] * t + w_bonus * bonus  # from row to column
            back[:, f] = cand.argmax(axis=0)
            best = cand.max(axis=0) + emit[:, f]
    path = [int(np.argmax(best))]
    for f in range(n - 1, 0, -1):
        path.append(int(back[path[-1], f]))
    return path[::-1], float(best.max())


def pooled(s: np.ndarray, feat: np.ndarray, cfg: dict) -> np.ndarray:
    """Each beat's scores averaged with those of the beats that sound like it in context (the
    same place of a repeated verse): a bass that walks differently each time averages out."""
    L = int(cfg["pool_len"])
    n = feat.shape[1]
    if n < 2 * L:
        return s
    f = feat / np.maximum(np.linalg.norm(feat, axis=0, keepdims=True), 1e-9)
    S = f.T @ f
    # Mean similarity along the diagonal, L beats centred on (i, j).
    acc = np.zeros_like(S)
    cnt = np.zeros_like(S)
    for k in range(-(L // 2), L - L // 2):
        a0, a1 = max(0, -k), min(n, n - k)
        acc[a0:a1, a0:a1] += S[a0 + k:a1 + k, a0 + k:a1 + k]
        cnt[a0:a1, a0:a1] += 1
    R = acc / np.maximum(cnt, 1)
    w = np.clip((R - cfg["pool_min"]) / max(1 - cfg["pool_min"], 1e-6), 0, 1)
    ii = np.arange(n)
    w[np.abs(ii[:, None] - ii[None, :]) < L] = 0  # not its own neighbours
    w *= cfg["pool"]
    np.fill_diagonal(w, 1.0)
    return (s @ w.T) / w.sum(axis=1)[None, :]


def decode_once(item: dict, cfg: dict, key: dict | None) -> list[dict]:
    from music_encoder_engine.playalong import chords

    z, g = item["z"], cfg["grid"]
    edges = z[f"{g}/edges"]
    has_bass = bool(z["has_bass"])
    harm = {"nobass": "ch_nb", "all": "ch_all"}.get(cfg["harm"], cfg["harm"])
    if not has_bass and (harm == "ch_nb" or harm.startswith("nb_")):
        harm = cfg.get("harm_alone", "ch_all")  # no bass stem: the whole harmony picture
    chroma = z[f"{g}/{harm}"]
    level = z[f"{g}/level"]
    n = chroma.shape[1]
    T, labels = chords.templates()
    norm = chroma / np.maximum(np.linalg.norm(chroma, axis=0, keepdims=True), 1e-9)
    s = cfg["templates"] * (T @ norm)
    uses_bass = cfg["bass"] or cfg["bass_start"] or cfg["bass_down"]
    bass = z.get(f"{g}/{cfg['bass_feat']}") if has_bass and uses_bass else None
    onset = None
    if bass is not None:
        div = bass.max(axis=0, keepdims=True) if cfg["bass_norm"] == "max" else bass.sum(axis=0, keepdims=True)
        b = bass / np.maximum(div, 1e-9)
        trust = bass_trust(z[f"{g}/b_f0"], z[f"{g}/b_rms"], cfg)
        w0, w3, w5 = cfg["bass_tones"]
        fit = np.zeros_like(s)
        for i, (root, q) in enumerate(labels):
            third = 4 if q == "maj" else 3
            fit[i] = w0 * b[root] + w3 * b[(root + third) % 12] + w5 * b[(root + 7) % 12]
        s += trust * cfg["bass"] * fit
        if cfg["bass_down"]:
            pos, _ = positions(item, cfg, n)
            s += trust * cfg["bass_down"] * fit * (pos == 0)[None, :]
        if cfg["bass_start"]:
            first = z.get(f"{g}/b_f0_on") if cfg["start_feat"] == "on" else bass
            bf = first / np.maximum(first.max(axis=0, keepdims=True), 1e-9)
            onset = np.zeros((len(labels) + 1, n))
            for i, (root, _) in enumerate(labels):
                # "bonus": the bass on the root pays when a chord starts; "penalty": a chord that
                # starts without its root in the bass costs extra (never pays for a change).
                onset[i] = trust * cfg["bass_start"] * (bf[root] - (1.0 if cfg["start_mode"] == "penalty" else 0.0))
    P = cn_grid(item, cfg["cn_src"], edges) if cfg["cn"] else None
    if P is not None:
        s += cfg["cn"] * cn_triads(P, labels)
    if cfg["pool"]:
        s = pooled(s, z[f"{g}/{cfg['pool_feat']}"] if cfg["pool_feat"] else chroma, cfg)
    fav = chords.diatonic(key)
    for i, lab in enumerate(labels):
        if lab in fav:
            s[i] += cfg["key_bonus"]
    if cfg["key_prior"] and key and key.get("tonic") in ec.NAMES:
        tonic, table = ec.NAMES.index(key["tonic"]), KEY_PRIOR[key.get("mode", "major")]
        for i, (root, q) in enumerate(labels):
            s[i] += cfg["key_prior"] * table[int(q == "min"), (root - tonic) % 12]
    silent = chords.silent_frames(level)
    emit = np.vstack([s, np.zeros((1, n))])
    emit[:-1, silent] = -1e6
    emit[-1, ~silent] = -1e6
    emit[-1, silent] = 0
    t, bonus = transition(labels, cfg)

    def run(phase: int | None) -> tuple[list[int], float]:
        pen = np.full(n, cfg["penalty"])
        if cfg["metric"]:
            pos, per_bar = positions(item, cfg, n, phase)
            m_bar, m_half, m_other = METRIC_PRIOR if cfg["metric"] == "data" else cfg["metric"]
            mult = np.where(pos == 0, m_bar, np.where((per_bar % 2 == 0) & (pos == per_bar // 2), m_half, m_other))
            pen = pen * np.where(pos < 0, 1.0, mult)
        if cfg["interval"]:
            return viterbi(emit, pen, t, bonus, cfg["interval"])
        return viterbi(emit, pen, t, bonus, 0.0, onset)

    if cfg["metric"] and cfg["phase"] == "search" and g != "oracle":
        per_bar = int(z["meter"][0]) or 4
        path, _ = max((run(p) for p in range(per_bar)), key=lambda r: r[1])
    else:
        path, _ = run(None)
    segs: list[dict] = []
    for f, st in enumerate(path):
        root, q = labels[st] if st < len(labels) else (None, None)
        if segs and segs[-1]["root"] == root and segs[-1]["quality"] == q:
            segs[-1]["end"] = float(edges[f + 1])
            segs[-1]["frames"].append(f)
        else:
            segs.append({"start": float(edges[f]), "end": float(edges[f + 1]), "root": root, "quality": q, "frames": [f]})
    if cfg["relative"] and has_bass:
        relative_roots(segs, chroma, z[f"{g}/b_f0_on"], z[f"{g}/b_f0"], cfg)
    if cfg["sevenths"]:
        chords.SEVENTH_MARGIN, keep = cfg["sevenths"], chords.SEVENTH_MARGIN
        sev_chroma = z[f"{g}/ch_all"] if cfg.get("sev_src") == "all" else chroma
        chords.name_sevenths([sg for sg in segs if not sg.get("renamed")], sev_chroma,
                             [sg["frames"] for sg in segs if not sg.get("renamed")])
        chords.SEVENTH_MARGIN = keep
    if cfg["slash"] and has_bass:
        slash(segs, z[f"{g}/b_f0"], cfg)
    return segs


def bass_mobility(f0: np.ndarray, rms: np.ndarray) -> float:
    """Share of the beats (with a bass note) whose main bass note differs from the beat
    before: about 0.25 for a bass on the root of chords that last four beats, 0.8 to 1 for a
    walking line."""
    level = rms[0] if rms.ndim > 1 else rms
    on = level > 0.1 * max(float(np.median(level[level > 0])) if np.any(level > 0) else 0.0, 1e-9)
    notes = f0.argmax(axis=0)
    pairs = on[1:] & on[:-1]
    return float(np.mean(notes[1:][pairs] != notes[:-1][pairs])) if pairs.sum() >= 8 else 0.0


def bass_trust(f0: np.ndarray, rms: np.ndarray, cfg: dict) -> float:
    """1 for a bass that holds its notes, down to `mob_min` for one that walks."""
    if cfg["mob_min"] is None:
        return 1.0
    m = bass_mobility(f0, rms)
    lo, hi = cfg["mob_lo"], cfg["mob_hi"]
    return float(np.clip(1 - (m - lo) / max(hi - lo, 1e-6) * (1 - cfg["mob_min"]), cfg["mob_min"], 1.0))


RELATIVE = {"maj": ((9, "min7"),), "min": ((8, "maj7"), (9, "hdim7"))}


def relative_roots(segs: list[dict], chroma: np.ndarray, first: np.ndarray, whole: np.ndarray, cfg: dict) -> None:
    """The bass names the root when the other parts leave it out: a C major triad heard above a
    bass that starts the chord on A, and plays A more than C, is A minor 7. `relative` is the
    share of the chord's bass that must be on the new root."""
    for sg in segs:
        if sg["root"] is None or sg["quality"] not in RELATIVE:
            continue
        idx = sg["frames"]
        start = first[:, idx[0]]
        if start.max() <= 0:
            continue
        b = whole[:, idx].sum(axis=1)
        total = max(float(b.sum()), 1e-9)
        for step, q in RELATIVE[sg["quality"]][:1 if cfg.get("relative_only_m7") else 2]:
            r = (sg["root"] + step) % 12
            if int(start.argmax()) == r and b[r] / total >= cfg["relative"] and b[r] > b[sg["root"]]:
                sg["root"], sg["quality"], sg["renamed"] = r, q, True
                break


def slash(segs: list[dict], whole: np.ndarray, cfg: dict) -> None:
    """A bass that stays on the chord's third or fifth is an inversion (C/E)."""
    from music_encoder_engine.playalong.chords import INTERVALS

    for sg in segs:
        if sg["root"] is None:
            continue
        b = whole[:, sg["frames"]].sum(axis=1)
        total = max(float(b.sum()), 1e-9)
        top = int(b.argmax())
        if top != sg["root"] and (top - sg["root"]) % 12 in INTERVALS[sg["quality"]] and b[top] / total >= cfg["slash"]:
            sg["bass"] = top


def decode(item: dict, cfg: dict) -> list[dict]:
    from music_encoder_engine.playalong import chords

    if cfg["key"] == "none":
        return decode_once(item, cfg, None)
    if item["trusted"]:
        return decode_once(item, cfg, item["key"])
    segs = decode_once(item, cfg | {"sevenths": 0, "relative": 0, "slash": 0}, None)
    k = chords.chord_line_key(segs) or item["key"]
    return decode_once(item, cfg, k)


# --- scoring ----------------------------------------------------------------------------------

def bass_follow(item: dict, segs: list[dict], cfg: dict) -> tuple[int, int, int]:
    """(beats where the bass is off the chord's root, of them: the root named is the bass note,
    the root named is right), on the reference's beats."""
    ref = item["ref"]
    notes = ref.get("bass_notes")
    if not notes:
        return 0, 0, 0
    import mir_eval

    beats = ref["beats"]
    off = follow = right = 0
    for i, b in enumerate(beats[:-1]):
        e = beats[i + 1]
        mid = (b + e) / 2
        lab = next((c[2] for c in ref["chords"] if c[0] <= mid < c[1]), "N")
        root = mir_eval.chord.encode(lab)[0]
        if root < 0:
            continue
        dur = np.zeros(12)
        for s, en, m in notes:
            ov = min(e, en) - max(b, s)
            if ov > 0:
                dur[int(m) % 12] += ov
        if dur.sum() <= 0 or int(dur.argmax()) == root:
            continue
        est = next((sg["root"] for sg in segs if sg["start"] <= mid < sg["end"]), None)
        off += 1
        follow += est == int(dur.argmax())
        right += est == root
    return off, follow, right


def run_item(item: dict, cfg: dict) -> dict:
    segs = decode(item, cfg)
    for sg in segs:
        sg.pop("frames", None)
        sg["label"] = "N" if sg["root"] is None else "x"
    ref = item["ref"]
    scores = ec.score([tuple(c) for c in ref["chords"]], segs)
    n_est = sum(1 for sg in segs if sg["root"] is not None)
    n_ref = sum(1 for c in ref["chords"] if c[2] not in ("N", "X"))
    return {"set": item["set"], "item": item["name"], "style": ref.get("style"), "bass_style": ref.get("bass_style"),
            "scores": scores, "n_est": n_est, "n_ref": n_ref, "follow": bass_follow(item, segs, cfg)}


def evaluate(cfg: dict, sets: list[str]) -> dict:
    cfg = BASE | cfg
    rows = [run_item(it, cfg) for it in items_of(sets)]
    return {"rows": rows, "sets": {s: summary([r for r in rows if r["set"] == s]) for s in sets}}


def summary(rows: list[dict]) -> dict:
    out = ec.summarise(rows)
    if rows:
        out["seg_ratio"] = round(sum(r["n_est"] for r in rows) / max(sum(r["n_ref"] for r in rows), 1), 3)
        off = sum(r["follow"][0] for r in rows)
        out["follow"] = round(sum(r["follow"][1] for r in rows) / off, 3) if off else None
        out["off_right"] = round(sum(r["follow"][2] for r in rows) / off, 3) if off else None
    return out


def line(res: dict, metrics=("root", "majmin", "sevenths")) -> str:
    parts = []
    for s, v in res["sets"].items():
        if not v["items"]:
            continue
        txt = "/".join(f"{v[m]['pooled']:.3f}"[1:] if v[m]["pooled"] is not None else "-" for m in metrics)
        extra = f" x{v['seg_ratio']:.2f}" + (f" f{v['follow']:.2f}" if v.get("follow") is not None else "")
        parts.append(f"{s}: {txt}{extra}")
    return "  ".join(parts)


def by(rows: list[dict], field: str, metric: str = "majmin") -> dict:
    out = {}
    for k in sorted({r[field] for r in rows if r.get(field)}):
        sub = [r for r in rows if r.get(field) == k]
        out[k] = round(sum(r["scores"][metric][0] for r in sub) / max(sum(r["scores"][metric][1] for r in sub), 1e-9), 3)
    return out


def meter_report(sets: list[str]) -> None:
    """How good the engine's beats and bar starts are: beat F-measure against the reference
    (mir_eval, 70 ms), the tempo ratio, and the share of songs whose bars start where the
    reference's do (of the reference downbeats, most fall on an engine beat counted as 1)."""
    import mir_eval

    for s in sets:
        f, ratio, bars, same_len, searched = [], [], [], [], []
        for it in items_of([s]):
            z, ref = it["z"], it["ref"]
            est = z["beats/edges"][1:-1]
            rb = np.array(ref["beats"], dtype=float)
            if len(est) < 4 or len(rb) < 4:
                continue
            f.append(mir_eval.beat.f_measure(rb, est))
            ratio.append(float(np.median(np.diff(rb)) / np.median(np.diff(est))))
            downs = np.array(ref.get("downbeats") or [])
            if len(downs) < 2:
                continue
            ref_bar = int(round(float(np.median(np.diff(downs)) / np.median(np.diff(rb)))))
            pos, per_bar = positions(it, BASE | {"metric": "data"}, len(z["beats/edges"]) - 1)
            same_len.append(per_bar == ref_bar)
            starts = z["beats/edges"][:-1]
            near = [int(np.argmin(np.abs(starts - d))) for d in downs]
            hits = np.mean([pos[i] == 0 for i in near])
            bars.append(per_bar == ref_bar and hits > 0.6)
        print(f"{s:22} items {len(f):3}  beat F {np.mean(f):.3f}  tempo x{np.median(ratio):.2f} "
              f"(half/double {np.mean([abs(r - 1) > 0.25 for r in ratio]):.2f})  "
              f"bar length right {np.mean(same_len) if same_len else float('nan'):.2f}  "
              f"bar start right {np.mean(bars) if bars else float('nan'):.2f}", flush=True)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("action", choices=["features", "lowcut", "cn", "try", "table", "meter"])
    p.add_argument("settings", nargs="*")
    p.add_argument("--sets", nargs="+", default=ALL_SETS)
    p.add_argument("--workers", type=int, default=2)
    p.add_argument("--source", default="mix", choices=CN_SOURCES)
    p.add_argument("--checkpoint", default=str(Path.home() / ".cache" / "music-encoder" / "models"
                                               / "chordmini-2e1d_model_best.pth"))
    p.add_argument("--out", type=Path, default=None)
    a = p.parse_args()
    if a.action in ("features", "lowcut", "cn"):
        dirs = []
        for s in a.sets:
            dirs += [str(ec.item_dir(s, args)) for _, args in ec.SETS[s]()
                     if (ec.item_dir(s, args) / "reference.json").is_file()]
        with ProcessPoolExecutor(a.workers) as pool:
            if a.action == "features":
                jobs = pool.map(features, dirs)
            elif a.action == "lowcut":
                jobs = pool.map(features_low_cut, dirs)
            else:
                jobs = pool.map(cn_logits, dirs, [a.checkpoint] * len(dirs), [a.source] * len(dirs))
            for i, _ in enumerate(jobs):
                if i % 25 == 0:
                    print(f"{i + 1}/{len(dirs)}", file=sys.stderr, flush=True)
        return 0
    if a.action == "meter":
        meter_report(a.sets)
        return 0
    if a.action == "try":
        for js in a.settings:
            print(js, "|", line(evaluate(json.loads(js), a.sets)), flush=True)
        return 0
    results = {}
    for spec in a.settings:
        name, _, js = spec.partition("=")
        res = evaluate(json.loads(js or "{}"), a.sets)
        results[name] = {"settings": json.loads(js or "{}"), "sets": res["sets"],
                         "by_bass_style": {s: by([r for r in res["rows"] if r["set"] == s], "bass_style")
                                           for s in a.sets if s.endswith("walk") or "walk-" in s},
                         "by_style": {s: by([r for r in res["rows"] if r["set"] == s], "style") for s in a.sets
                                      if s.startswith("gs")}}
        print(f"{name:28}", line(res), flush=True)
    if a.out:
        a.out.parent.mkdir(parents=True, exist_ok=True)
        a.out.write_text(json.dumps(results, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
