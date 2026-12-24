"""String trees and a chord ranker trained on the training split of GuitarSet.
See docs/ACOUSTIC_RESEARCH.md for evaluation and attribution.
"""

import logging
import os
from functools import lru_cache

import numpy as np

from ..errors import EngineError
from ..separation.weights import WeightFile, fetch, sha256_of

OPEN = np.array([40, 45, 50, 55, 59, 64])
GRID = np.linspace(-12, -6.7, 40)
RATE = np.log(2) / 6


def _pack(*xs):
    return np.stack(np.broadcast_arrays(*xs), -1).astype(np.float32)


def _tabs(x, base):
    m, dur, vel = x[:, :3].T[:, :, None]
    y = x[:, 3:]
    s = np.arange(6)
    f = m - OPEN
    ok = (f >= 0) & (f <= 22)
    level = y.max(1, keepdims=True)
    spread = np.ptp(y, axis=1, keepdims=True)
    peak = GRID[y.argmax(1)][:, None]
    i = np.arange(len(y))[:, None]

    def at(z):
        u = np.clip((z + 12) * (39 / 5.3), 0, 39)
        j = np.minimum(u.astype(int), 38)
        return y[i, j] + (u - j) * (y[i, j + 1] - y[i, j])

    def rel(v):
        return v - np.where(ok, v, -1e6).max(1, keepdims=True)

    b = base + RATE * f
    v = at(b)
    left, right = at(b - 0.25), at(b + 0.25)
    best = np.maximum(np.maximum(left, right), v)
    ref = np.log(np.array([8.6, 4.9, 3.2, 2.3, 6, 1.9]) * 1e-5) + RATE * f
    z = at(ref)
    mass = np.exp(1.5 * (y - level))
    center = (mass @ GRID[:, None]) / mass.sum(1, keepdims=True)
    a = _pack(
        f,
        f == 0,
        abs(f - 4),
        s,
        dur,
        vel,
        ok.sum(1, keepdims=True),
        level,
        spread,
        peak - b,
        abs(peak - b),
        center - b,
        abs(center - b),
        v,
        v - level,
        rel(v),
        rel(v) / (0.3 + spread),
        best - level,
        rel(best),
        left - v,
        right - v,
        v - (left + right) / 2,
        at(b + 0.5) - v,
        at(b - 0.5) - v,
        b,
        abs(peak - ref),
        z - level,
        rel(z),
        rel(z) / (0.3 + spread),
        rel(-abs(peak - b)),
        rel(-abs(center - b)),
    )
    return a, ok


def _score(X, params, key, features, width, count):
    x = np.asarray(X, dtype=float)
    if x.ndim != 2 or x.shape[1] != width or not np.isfinite(x).all():
        raise ValueError("invalid feature rows")
    trees = params[key]
    base = params["base"]
    depth = (trees.shape[1] + 1).bit_length() - 2
    out = np.full((len(x), count), -1e9)
    tid = np.arange(len(trees))
    for start in range(0, len(x), 256):
        a, ok = features(x[start : start + 256], base)
        rows = a[ok]
        node = np.zeros((len(rows), len(trees)), np.int32)
        for _ in range(depth):
            j = trees[tid, node, 0].astype(np.int32)
            right = rows[np.arange(len(rows))[:, None], j] > trees[tid, node, 1]
            node = 2 * node + 1 + right
        out[start : start + 256][ok] = trees[tid, node, 2].sum(1, dtype=float)
    return out


def predict_tabs(X, params):
    return _score(X, params, "tab", _tabs, 43, 6)


LOW = -1e9


def chord_features(X):
    """[N, 24, 16]: how each chord relates to stock's label, the chroma, the lowest note and the
    first score. Nothing depends on the key: transposing a song only transposes the answer."""
    X = np.asarray(X, float)
    n = len(X)
    c, s = X[:, 3:15], X[:, 15:39]
    root, minor = np.arange(24) % 12, np.arange(24) // 12
    third, other, fifth = (
        (root + 4 - minor) % 12,
        (root + 3 + minor) % 12,
        (root + 7) % 12,
    )
    stock = X[:, 2:3].astype(int)
    known, was_minor = stock >= 0, stock // 12 == 1
    up, same = (root - stock) % 12, minor == stock // 12
    low = X[:, 1:2].astype(int)
    parts = [
        known & same & (up == 0),
        known & ~same & (up == 0),
        known & ~same & np.where(was_minor, up == 3, up == 9),  # the relative chord
        known & ~same & np.where(was_minor, up == 8, up == 4),  # shares the upper third
        known & same & ((up == 7) | (up == 5)),
        c[:, root],
        c[:, third],
        c[:, other],
        c[:, fifth],
        c[:, (root + 10) % 12],
        c[:, (root + 11) % 12],
        low == root,
        low == third,
        low == fifth,
        s - s.max(1, keepdims=True),
        np.broadcast_to(minor == 1, (n, 24)),
    ]
    return np.stack([np.asarray(p, float) for p in parts], 2)


def _network(x, can, params, name):
    """Average of small networks with a linear path, as log probabilities over the candidates."""
    x = (x - params[name + "_mean"]) / params[name + "_std"]
    out = 0
    for w, a, b, v in zip(*(params[name + k] for k in ("_w", "_a", "_b", "_v"))):
        z = np.where(can, x @ w + np.maximum(x @ a + b, 0) @ v, LOW)
        z = z - z.max(1, keepdims=True)
        p = np.exp(np.maximum(z, -700)) * can
        out = out + p / p.sum(1, keepdims=True)
    out = out / len(params[name + "_w"])
    return np.where(can, np.log(out + 1e-12), LOW)


def in_batches(X, params, name, features, width, size=4096):
    parts = [np.zeros((0, width))]
    for i in range(0, len(X), size):
        x, can = features(X[i : i + size])
        ok = can.any(1, keepdims=True)
        parts.append(np.where(ok, _network(x, can | ~ok, params, name), LOW))
    return np.concatenate(parts)


def predict_chords(X, params):
    x = np.asarray(X)
    scores = in_batches(
        x,
        params,
        "chord",
        lambda x: (chord_features(x), np.ones((len(x), 24), bool)),
        24,
    )
    # Require stronger evidence to override the existing chord recognizer.
    scores[np.arange(len(x)), x[:, 2].astype(int)] += 2.0
    return scores


MODEL = WeightFile(
    "Toolshed-acoustic-v1.npz",
    "https://github.com/CaillouMalade/Toolshed/releases/download/v0.5.1/Toolshed-acoustic-v1.npz",
    "895672a21c26190d9e65564f5277c420795d715fe2e05ad5606cda8dae259793",
    14441,
)


@lru_cache(maxsize=1)
def _load():
    try:
        path = fetch(MODEL, timeout=8)
        if sha256_of(path) != MODEL.sha256:
            raise ValueError("invalid acoustic model digest")
        with np.load(path, allow_pickle=False) as archive:
            return dict(archive)
    except (OSError, EngineError, ValueError) as exc:
        logging.getLogger(__name__).warning("Using acoustic fallback: %s", exc)
        return None


def rank(task, features):
    if os.getenv("TOOLSHED_ACOUSTIC") != "1":
        return None
    params = _load()
    if params is None:
        return None
    return (predict_tabs if task == "tabs" else predict_chords)(features, params)
