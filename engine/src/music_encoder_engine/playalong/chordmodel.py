"""The optional chord model: ChordNet (ChordMini, MIT) listening to the whole mix.

Off unless the user asks for it (`chords --model chordnet`): the app offers it with a notice
and the weights (27.5 MB) are downloaded on first use, pinned by URL and SHA-256, into the
model cache (`separation/weights.py`). They are never bundled. The code and weights are MIT,
but part of the data they were trained on (DALI's YouTube audio, pseudo-labels from a teacher
trained on commercial recordings, an unnamed labelled set) is not licensed for
commercial use, so Toolshed treats it like HT Demucs: personal use, the user's choice
(THIRD_PARTY_NOTICES.md, engine.md section 24).

The model does not replace the chord templates: its probability for each major and minor
chord, folded from its 14 qualities and averaged over each beat, is added to the template
scores before the Viterbi pass (`chords.scores`). On the chord benchmark this beats either
alone (engine.md section 24).
"""

from __future__ import annotations

import logging
from typing import Callable

import numpy as np

from ..errors import EngineError
from ..separation.weights import WeightFile, evict_if_corrupt, fetch, is_cached
from . import common

log = logging.getLogger(__name__)

NAME = "chordnet-2e1d"
COMMIT = "aa6e3a8d7b017f082fd2aaff9329d5c26af49c03"
WEIGHTS = WeightFile(
    filename="chordmini-2e1d_model_best.pth",
    url=f"https://raw.githubusercontent.com/ptnghia-j/ChordMini/{COMMIT}/checkpoints/2e1d_model_best.pth",
    sha256="ecc3de5e7b5b4affdd8e903106e11c24440631e5f43cf22d2a5975b3f160229a",
    size=27523646,
)
LICENCE = ("ChordMini ChordNet 2E1D, code and weights MIT; trained partly on audio and labels not licensed "
           "for commercial use: personal use only.")
WEIGHT = 0.3  # the model's probability (0 to 1) added to a chord's template score
BATCH = 16
# The model's 14 qualities, each counted with the triad it colours.
TRIAD_OF = {"maj": "maj", "maj6": "maj", "maj7": "maj", "7": "maj", "aug": "maj", "sus2": "maj", "sus4": "maj",
            "min": "min", "min6": "min", "min7": "min", "minmaj7": "min", "dim": "min", "dim7": "min",
            "hdim7": "min"}


def downloaded() -> bool:
    return is_cached(WEIGHTS)


def load(progress: Callable[[float, str], None] | None = None):
    """(model, mean, std) from the cached checkpoint, downloading it first if needed."""
    import torch

    from .vendor import chordnet

    path = fetch(WEIGHTS, progress)
    try:
        ck = torch.load(path, map_location="cpu", weights_only=True)
    except Exception:
        if not evict_if_corrupt(WEIGHTS):
            raise
        ck = torch.load(fetch(WEIGHTS, progress), map_location="cpu", weights_only=True)
    try:
        norm = ck["normalization"]
        return chordnet.from_state(ck["model_state_dict"]), float(norm["mean"]), float(norm["std"])
    except Exception as exc:
        raise EngineError(f"could not load the chord model: {exc}", "model", "load_model") from exc


def model_input(y: np.ndarray, mean: float, std: float) -> np.ndarray:
    """(frames, 144) float32: the network's input for a mono signal at 22,050 Hz, the log CQT
    normalised with the checkpoint's mean and std."""
    import librosa

    from .vendor import chordnet_spec as cn

    C = librosa.cqt(y, sr=cn.SAMPLE_RATE, hop_length=cn.HOP, n_bins=cn.N_BINS,
                    bins_per_octave=cn.BINS_PER_OCTAVE, fmin=librosa.note_to_hz("C1"))
    return ((np.log(np.abs(C) + 1e-6).T - mean) / std).astype(np.float32)


def window_starts(n: int) -> list[int]:
    """The first frame of each window of SEQ_LEN frames, overlapping by half."""
    from .vendor import chordnet_spec as cn

    return list(range(0, n, cn.SEQ_LEN // 2))


def padded(x: np.ndarray) -> np.ndarray:
    """x with zero frames after it, so every window is whole."""
    from .vendor import chordnet_spec as cn

    n, L = len(x), cn.SEQ_LEN
    return np.pad(x, ((0, (-n) % L + L), (0, 0)))


def probabilities(acc: np.ndarray, count: np.ndarray) -> tuple[np.ndarray, float]:
    """(probabilities [frames, 170] with X removed, frame hop in seconds) from the smoothed
    logits summed over the windows (`acc`, float32) and how many windows covered each frame."""
    from .vendor import chordnet_spec as cn

    lg = acc.astype(np.float64) / np.maximum(count, 1)[:, None]
    lg[:, cn.X_INDEX] = -np.inf
    p = np.exp(lg - lg.max(axis=1, keepdims=True))
    return p / p.sum(axis=1, keepdims=True), cn.HOP / cn.SAMPLE_RATE


def frame_probabilities(y: np.ndarray, model, mean: float, std: float) -> tuple[np.ndarray, float]:
    """(probabilities [frames, 170] with X removed, frame hop in seconds) of a mono signal at
    22,050 Hz: windows of 108 frames overlapping by half, logits smoothed over 9 frames and
    averaged where windows overlap, as ChordMini does. The phone runs the same steps with the
    network in ONNX Runtime (app/src-tauri/sep/src/chordnet.rs)."""
    import torch

    from .vendor import chordnet as cn

    x = model_input(y, mean, std)
    n, L = len(x), cn.SEQ_LEN
    xp = padded(x)
    acc = np.zeros((n, cn.N_INDEX + 1), np.float32)
    count = np.zeros(n, np.float32)
    starts = window_starts(n)
    with torch.no_grad():
        for b in range(0, len(starts), BATCH):
            batch = starts[b:b + BATCH]
            logits = cn.smooth(model(torch.from_numpy(np.stack([xp[s:s + L] for s in batch])))).numpy()
            for k, s in enumerate(batch):
                m = min(L, n - s)
                acc[s:s + m] += logits[k, :m]
                count[s:s + m] += 1
    return probabilities(acc, count)


def triad_probabilities(p: np.ndarray, hop: float, edges: np.ndarray, labels: list[tuple[int, str]]) -> np.ndarray:
    """[len(labels), frames]: each (root, maj|min) label's probability, its sevenths, sixths,
    sus and so on folded in, averaged over each frame between `edges`."""
    from .vendor import chordnet_spec as cn

    where = {lab: i for i, lab in enumerate(labels)}
    folded = np.zeros((len(labels), len(p)))
    for root in range(12):
        for qi, q in enumerate(cn.QUALITIES):
            folded[where[(root, TRIAD_OF[q])]] += p[:, root * len(cn.QUALITIES) + qi]
    n = len(edges) - 1
    times = np.arange(len(p)) * hop
    idx = np.clip(np.searchsorted(edges, times, side="right") - 1, 0, max(n - 1, 0))
    counts = np.maximum(np.bincount(idx, minlength=n), 1)
    return np.stack([np.bincount(idx, weights=row, minlength=n) for row in folded]) / counts


def model_scores(run: common.Run, edges: np.ndarray, labels: list[tuple[int, str]], loaded) -> np.ndarray:
    """WEIGHT x the model's triad probabilities on the chord grid, from all the run's stems
    summed (the mix: the model was trained on mixes). `loaded` is what `load()` returned."""
    from .vendor import chordnet_spec as cn

    model, mean, std = loaded
    y = common.load_mono(run, run.stem_names, sr=cn.SAMPLE_RATE)
    if len(y) == 0:
        return np.zeros((len(labels), len(edges) - 1))
    p, hop = frame_probabilities(y, model, mean, std)
    return WEIGHT * triad_probabilities(p, hop, edges, labels)
