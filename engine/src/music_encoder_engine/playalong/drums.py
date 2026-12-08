"""`drums`: a draft drum sheet (kick, snare, hi-hat) of the drum part of a finished run.

Signal processing only, no trained model and no weights to download:
1. a magnitude spectrogram of the drum stem on a mel scale (30 Hz to 17 kHz, 10 ms frames),
2. non-negative matrix factorisation with one spectral template per drum (`TEMPLATES`): the
   spectrogram is explained as kick + snare + hi-hat, each with its own loudness over time
   (its activation). The templates start as generic shapes (a kick is low, a snare has a body
   around 200 Hz and wires over the middle, a hi-hat is bright), then adapt a little to this
   kit, held near their start so a drum cannot take over another's role (semi-adaptive NMF,
   after Dittmar and Gärtner, "Real-time transcription and separation of drum recordings
   based on NMF decomposition", DAFx 2014). Since the model is additive, a snare and a
   hi-hat struck together are both heard.
3. a hit is a sharp rise of a drum's activation (peak picking with a threshold that follows
   the part's loudness), and its time is snapped to the nearest sixteenth note of the beat.

What it does not do: toms, cymbals other than the hi-hat (a crash or a ride mostly reads as
hi-hat), open and closed hi-hat, flams, triplets and swing (snapped to sixteenths). The result
is a draft, like the tab: CONTRACT.md "drums.json"; the accuracy on generated grooves is in
docs/justification/engine.md.
"""

from __future__ import annotations

import time
from pathlib import Path

import numpy as np

from ..errors import EngineError
from . import common

SR = 44100
N_FFT = 2048  # 46 ms window: a kick's fundamental needs a few bins under 100 Hz
HOP = 441  # 10 ms frames
N_BANDS = 64
F_MIN, F_MAX = 30.0, 17000.0
DRUMS = ("kick", "snare", "hihat")
# Generic spectral shapes: (centre Hz, width in octaves, weight) bumps on a log-frequency axis.
TEMPLATES = {
    "kick": ((60.0, 0.9, 1.0), (3000.0, 1.0, 0.02)),
    "snare": ((200.0, 0.5, 0.6), (3000.0, 0.8, 0.35)),
    "hihat": ((9000.0, 0.7, 1.0), (14000.0, 0.6, 0.6)),
}
NMF_FIXED_ITERS = 25  # templates held while the activations settle
NMF_ADAPT_ITERS = 25  # then the templates move toward this kit...
TEMPLATE_HOLD = 0.6  # ...but keep this share of their generic shape
# Peak picking on each drum's activation rise (the onset novelty).
RISE_FRAMES = 3  # rise over the last 30 ms
PEAK_RADIUS = 3  # a hit is the highest rise within 30 ms either side
MIN_GAP_S = 0.05  # one drum cannot be struck twice within 50 ms (32nd notes at 150 bpm: 50 ms)
REL_THRESHOLD = 0.12  # a hit's rise is at least this share of the part's strong hits (95th percentile)
LOCAL_WINDOW_S = 1.0  # ...and stands above the mean rise of the surrounding second
LOCAL_FACTOR = 1.5
# Crosstalk: a drum struck hard lifts the others' activations a little. A weak hit (below
# CROSSTALK_MAX_VELOCITY) within CROSSTALK_S of another drum's hit CROSSTALK_RATIO times as
# strong is that leak, not a hit.
CROSSTALK_S = 0.045
CROSSTALK_MAX_VELOCITY = 0.35
CROSSTALK_RATIO = 2.5
SUBDIVISION = 4  # sixteenth notes: steps per beat


def mel_bank() -> np.ndarray:
    import librosa

    return librosa.filters.mel(sr=SR, n_fft=N_FFT, n_mels=N_BANDS, fmin=F_MIN, fmax=F_MAX, norm="slaney")


def band_centres() -> np.ndarray:
    import librosa

    return librosa.mel_frequencies(n_mels=N_BANDS + 2, fmin=F_MIN, fmax=F_MAX)[1:-1]


def spectrogram(y: np.ndarray) -> np.ndarray:
    """Mel-band magnitudes, (N_BANDS, frames); frame i is centred on i * HOP samples."""
    import librosa

    mag = np.abs(librosa.stft(y.astype(np.float32), n_fft=N_FFT, hop_length=HOP, center=True))
    return (mel_bank() @ mag).astype(np.float64)


def templates() -> np.ndarray:
    """(N_BANDS, 3) generic spectra of DRUMS, each summing to 1."""
    logf = np.log2(band_centres())
    cols = []
    for drum in DRUMS:
        col = sum(w * np.exp(-0.5 * ((logf - np.log2(c)) / width) ** 2) for c, width, w in TEMPLATES[drum])
        col = np.asarray(col) + 1e-4
        cols.append(col / col.sum())
    return np.stack(cols, axis=1)


def nmf(V: np.ndarray, W0: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Semi-adaptive NMF (KL divergence, multiplicative updates): V ~ W @ H with W kept near
    W0. Returns (W, H)."""
    eps = 1e-10
    W = W0.copy()
    H = np.full((W.shape[1], V.shape[1]), float(V.mean()) + eps)
    ones = np.ones_like(V)
    for it in range(NMF_FIXED_ITERS + NMF_ADAPT_ITERS):
        R = V / (W @ H + eps)
        H *= (W.T @ R) / (W.T @ ones + eps)
        if it >= NMF_FIXED_ITERS:
            R = V / (W @ H + eps)
            W_new = W * (R @ H.T) / (ones @ H.T + eps)
            W_new /= W_new.sum(axis=0, keepdims=True) + eps
            W = TEMPLATE_HOLD * W0 + (1 - TEMPLATE_HOLD) * W_new
    return W, H


def rise(act: np.ndarray) -> np.ndarray:
    """How much the activation went up over the last RISE_FRAMES frames (0 when it fell)."""
    prev = np.full_like(act, np.inf)
    for k in range(1, RISE_FRAMES + 1):
        shifted = np.concatenate([np.full(k, act[0]), act[:-k]])
        prev = np.minimum(prev, shifted)
    return np.maximum(act - prev, 0.0)


def pick(novelty: np.ndarray, gate: float = 0.0) -> list[int]:
    """Frames of the hits: local maxima of the novelty above both thresholds, MIN_GAP_S apart
    (the stronger kept). `gate` is a floor in the novelty's units (silence)."""
    from scipy.ndimage import maximum_filter1d, uniform_filter1d

    if not novelty.size or novelty.max() <= 0:
        return []
    local_max = maximum_filter1d(novelty, size=2 * PEAK_RADIUS + 1, mode="constant") == novelty
    candidates = np.flatnonzero(local_max & (novelty > 0))
    if not candidates.size:
        return []
    strong = float(np.percentile(novelty[candidates], 95))
    window = max(1, int(round(LOCAL_WINDOW_S * SR / HOP)))
    local = uniform_filter1d(novelty, size=window, mode="nearest") * LOCAL_FACTOR
    floor = max(REL_THRESHOLD * strong, gate)
    keep = [int(i) for i in candidates if novelty[i] >= floor and novelty[i] >= local[i]]
    gap = int(round(MIN_GAP_S * SR / HOP))
    out: list[int] = []
    for i in sorted(keep, key=lambda i: -novelty[i]):
        if all(abs(i - j) >= gap for j in out):
            out.append(i)
    return sorted(out)


def transcribe(y: np.ndarray) -> list[dict]:
    """Hits of the drum stem `y` (mono, SR): [{t, drum, velocity}] sorted by time. `velocity`
    is the hit's rise against that drum's strong hits (95th percentile), 0..1."""
    if len(y) < N_FFT or not np.any(np.abs(y) > 1e-5):
        return []
    V = spectrogram(y)
    _, H = nmf(V, templates())
    # Silence: a rise smaller than a thousandth of the loudest frame's level is not a hit.
    gate = 1e-3 * float(H.max())
    hits = []
    for k, drum in enumerate(DRUMS):
        nov = rise(H[k])
        frames = pick(nov, gate)
        if not frames:
            continue
        ref = float(np.percentile(nov[frames], 95)) or 1.0
        for i in frames:
            # The rise peaks a frame or two after the attack: the hit is where it started.
            start = i
            while start > 0 and i - start < RISE_FRAMES and H[k][start - 1] < H[k][start]:
                start -= 1
            t = (start + 0.5) * HOP / SR
            hits.append({"t": round(t, 3), "drum": drum, "velocity": round(min(1.0, float(nov[i]) / ref), 2)})
    return drop_crosstalk(sorted(hits, key=lambda h: (h["t"], DRUMS.index(h["drum"]))))


def drop_crosstalk(hits: list[dict]) -> list[dict]:
    """Remove the weak hits that are another drum's leak (see CROSSTALK_S)."""
    out = []
    for h in hits:
        leak = h["velocity"] < CROSSTALK_MAX_VELOCITY and any(
            o["drum"] != h["drum"] and abs(o["t"] - h["t"]) <= CROSSTALK_S
            and o["velocity"] >= CROSSTALK_RATIO * h["velocity"] for o in hits)
        if not leak:
            out.append(h)
    return out


def beat_grid(beats: list[float], duration: float) -> np.ndarray:
    """The beats, extended at both ends by the median beat length so every hit falls between
    two beats. Empty when there are fewer than two beats."""
    b = np.asarray(beats, dtype=float)
    if len(b) < 2:
        return np.zeros(0)
    period = float(np.median(np.diff(b)))
    if period <= 0:
        return np.zeros(0)
    before = np.arange(b[0] - period, -period, -period)[::-1]
    after = np.arange(b[-1] + period, duration + period, period)
    return np.concatenate([before, b, after])


def quantise(hits: list[dict], grid: np.ndarray) -> list[dict]:
    """Add `step` to each hit: its nearest sixteenth on the grid, counted from grid[0]
    (step // SUBDIVISION is the beat). Two hits of one drum on one step: the louder stays."""
    if len(grid) < 2:
        return [h | {"step": None} for h in hits]
    sub = np.concatenate([np.linspace(a, b, SUBDIVISION, endpoint=False) for a, b in zip(grid[:-1], grid[1:])]
                         + [grid[-1:]])
    out: dict[tuple[int, str], dict] = {}
    for h in hits:
        j = int(np.clip(np.searchsorted(sub, h["t"]), 1, len(sub) - 1))
        step = j if abs(sub[j] - h["t"]) < abs(h["t"] - sub[j - 1]) else j - 1
        key = (step, h["drum"])
        if key not in out or out[key]["velocity"] < h["velocity"]:
            out[key] = h | {"step": step}
    return sorted(out.values(), key=lambda h: (h["t"], DRUMS.index(h["drum"])))


def bars(run: common.Run, grid: np.ndarray, mix: np.ndarray) -> tuple[int, int, str]:
    """(beats per bar, index in the grid of a bar's first beat, where that came from): the
    track's time signature when the description found one, else measured on this mix, else
    4/4 from the first beat ("assumed")."""
    from ..describe import meter

    found = (run.result.get("description") or {}).get("meter")
    source = "description"
    if not found and len(grid) >= 2:
        found, source = meter(mix, [float(b) for b in grid if b >= 0]), "mix"
    if not found or len(grid) < 2:
        return 4, 0, "assumed"
    per_bar = int(found["beats_per_bar"])
    first = int(np.argmin(np.abs(grid - float(found["first_downbeat_s"]))))
    return per_bar, first % per_bar, source


def run_drums(run_dir: Path, reporter: common.PlayAlongReporter) -> Path:
    t0 = time.perf_counter()
    reporter.update("start", 0, "Building a drum sheet")
    run = common.load_run(run_dir)
    if "drums" not in run.stem_names:
        raise EngineError(f"this track has no drum part (its parts: {', '.join(run.stem_names)})", "input", "start")
    reporter.update("load_model", 1, "No model needed")
    t_load = time.perf_counter()

    reporter.update("analyse", 0, "Reading the drums part")
    y = common.load_mono(run, ["drums"], SR)
    reporter.update("analyse", 0.2, "Listening for the kick, the snare and the hi-hat")
    hits = transcribe(y)
    reporter.update("analyse", 0.7, f"{len(hits)} hits found; finding the beat")
    mix = common.load_mono(run, run.stem_names)
    duration = len(y) / SR
    beats = common.run_beats(run, mix)
    grid = beat_grid(beats, duration)
    hits = quantise(hits, grid)
    per_bar, downbeat, source = bars(run, grid, mix)
    t_analyse = time.perf_counter()

    reporter.update("write", 0, "Writing the drum sheet")
    payload = common.header("drums") | {
        "stem": "drums",
        "draft": True,
        "method": "nmf-templates",
        "drums": list(DRUMS),
        "hits": hits,
        "grid": [round(float(b), 3) for b in grid],
        "subdivision": SUBDIVISION,
        "beats_per_bar": per_bar,
        "downbeat": downbeat,
        "bars_from": source,
        "tempo_bpm": run.tempo_bpm,
        "duration_s": round(duration, 3),
        "stats": {d: sum(h["drum"] == d for h in hits) for d in DRUMS},
        "timings": {"load_s": round(t_load - t0, 2), "analyse_s": round(t_analyse - t_load, 2)},
    }
    path = common.write_json(run.out_path("drums.json"), payload)
    reporter.update("write", 1, "Drum sheet written")
    return path
