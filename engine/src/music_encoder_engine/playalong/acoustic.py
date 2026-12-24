"""Acoustic guitar decoding at 44.1 kHz with optional trained rankings."""

import itertools

import numpy as np

from .fretting import GUITAR, Placed
from .ranking import rank

SR = 44100
OPEN = GUITAR.tuning
# Open-string stiffness of a light steel set. Partial k sits at k f0 sqrt(1 + B k^2),
# and B grows by 2^(1/6) per fret: that is how the string is heard.
B0 = np.log(np.array([8.6, 4.9, 3.2, 2.3, 6, 1.9]) * 1e-5)
GRID = np.linspace(-12, -6.7, 40)
HANDS = np.arange(1, 19)


def hz(m):
    return 440 * 2 ** ((m - 69) / 12)


def fit(x, sr, a, b, m, others):
    s = x[int((a + 0.02) * sr) : int(min(max(b, a + 0.15), a + 0.42) * sr)]
    f0, u = hz(m), sr / 32768
    k = np.array(
        [
            k
            for k in range(2, min(24, int(6000 / f0)) + 1)
            if all(
                abs(12 * np.log2(k * f0 / hz(o) / max(1, round(k * f0 / hz(o))))) > 0.5
                for o in others
            )
        ],
        float,
    )
    if len(s) < 0.08 * sr or len(k) < 4:
        return GRID * 0
    X = np.abs(np.fft.rfft(s * np.hanning(len(s)), 32768)) + 1e-12
    bend = 2 ** (np.arange(-32, 33, 4) / 1200)
    P = np.interp(
        k * f0 * bend[:, None, None] * (1 + np.exp(GRID)[:, None] * k * k) ** 0.5,
        np.arange(len(X)) * u,
        X,
    )
    top = P.max((0, 1))
    floor = [np.median(X[int((q - 0.5) * f0 / u) : int((q + 0.5) * f0 / u)]) for q in k]
    return (P / top * np.clip(np.log(top / floor) / 3 - 0.3, 0, 1)).sum(-1).max(0)


def grips(event, cost):
    out = []
    for h in HANDS:
        table = {0: (0, ())}
        for n in event:
            new = {}
            for mask, (c, p) in table.items():
                for (s, f), v in cost[n].items():
                    if mask >> s & 1 or f and not h <= f <= h + 4:
                        continue
                    w = (
                        c
                        + v
                        + (0.5 * (f == h + 4) if f else 0.1 + 0.2 * max(0, h - 3)),
                        p + (s,),
                    )
                    q = mask | 1 << s
                    new[q] = min(new.get(q, w), w)
            table = new
        c, p = min(table.values(), default=(np.inf, ()))
        out.append((c + 0.05 * abs(h - 4), p))
    return out


def place(filtered, audio):
    sr = SR
    notes = [(n.start, n.end, n.midi, n.velocity) for n in filtered]
    notes = sorted(n for n in notes if 40 <= n[2] <= 86)
    if not notes:
        return []
    events = []
    for i, n in enumerate(notes):
        if not events or n[0] - notes[events[-1][0]][0] > 0.05:
            events.append([])
        events[-1].append(i)
    fits = [
        fit(
            audio,
            sr,
            *n[:3],
            [
                o[2]
                for o in notes
                if o[2] != n[2] and o[0] < min(n[1], n[0] + 0.4) and o[1] > n[0] + 0.03
            ],
        )
        for n in notes
    ]
    logits = rank(
        "tabs",
        [[m, end - start, vel, *y] for (start, end, m, vel), y in zip(notes, fits)],
    )
    base = B0
    cost = []
    for n, y in zip(notes, fits):
        spots = [(s, n[2] - o) for s, o in enumerate(OPEN) if 0 <= n[2] - o <= 22]
        v = np.interp([base[s] + f * 0.1155 for s, f in spots], GRID, y)
        penalty = np.minimum(4, 0.8 * (v.max() - v))
        if logits is not None:
            z = logits[len(cost), [s for s, _ in spots]]
            penalty = penalty * 0.4 + np.minimum(4, 0.65 * (z.max() - z))
        cost.append(dict(zip(spots, penalty)))
    nodes, kept = [], []
    for e in events:
        e = sorted(e, key=lambda i: -notes[i][3])[:6]
        while not np.isfinite(min(g := grips(e, cost))[0]):
            e.pop()
        nodes.append(g)
        kept.append(e)
    total, back = np.array([c for c, _ in nodes[0]]), []
    jump = np.minimum(0.5 * abs(HANDS[:, None] - HANDS), 3)
    for j in range(1, len(nodes)):
        T = total[:, None] + jump / (
            1 + notes[min(kept[j])][0] - notes[min(kept[j - 1])][0]
        )
        back.append(T.argmin(0))
        total = T.min(0) + [c for c, _ in nodes[j]]
    h, out = total.argmin(), []
    for j in range(len(nodes) - 1, -1, -1):
        out += zip(kept[j], nodes[j][h][1])
        h = back[j - 1][h] if j else h
    return [
        Placed(*notes[i], int(s), int(notes[i][2] - GUITAR.tuning[s]))
        for i, s in sorted(out)
    ]


SHAPES = {
    "maj": ((0, 4, 7), (0, 4, 7, 10), (0, 4, 7, 11)),
    "min": ((0, 3, 7), (0, 3, 7, 10)),
}
LABELS = [(r, q) for q in SHAPES for r in range(12)]


def activations(dictionary, spectrum):
    try:
        from scipy.optimize import nnls

        return nnls(dictionary, spectrum)[0]
    except (ImportError, RuntimeError):
        # Android ships NumPy only. Projected gradient on the same non-negative fit.
        gram = dictionary.T @ dictionary
        target = dictionary.T @ spectrum
        step = 1 / max(1e-12, gram.sum(axis=1).max())
        x = np.zeros_like(target)
        for _ in range(60):
            x = np.maximum(0, x + step * (target - gram @ x))
        return x


def adjust(audio, segments):
    """Overtones explained away; sevenths join their triad; lowest note hints the root."""
    sr = SR
    N = 16384
    f = np.arange(int(2000 * N / sr)) * sr / N
    pad = np.pad(audio, N)
    pieces = []
    for g, s in enumerate(segments):
        if s["root"] is not None:
            e = np.linspace(
                s["start"], s["end"], max(1, round((s["end"] - s["start"]) / 0.35)) + 1
            )
            pieces += [(g, a, b) for a, b in itertools.pairwise(e)]
    if not pieces:
        return [dict(s) for s in segments]
    S = []
    for _, a, b in pieces:
        x = pad[int((a + b) / 2 * sr) + N // 2 :][:N]
        S.append(abs(np.fft.rfft(np.pad(x, (0, N - len(x))) * np.hanning(N)))[: len(f)])
    m = np.mean(S, 0)
    i = np.flatnonzero((m[1:-1] > m[:-2]) & (m[1:-1] > m[2:]) & (f[1:-1] > 150)) + 1
    tune = np.angle((m[i] * np.exp(24j * np.pi * np.log2(f[i] / 440))).sum()) / 6.2832
    pitch = np.arange(36, 85)
    D = np.array(
        [
            sum(
                0.7**k
                * np.exp(-0.7 * ((f - k * hz(p + tune) - hz(p + tune)) * N / sr) ** 2)
                for k in range(8)
            )
            for p in pitch
        ]
    ).T
    features = []
    score = np.zeros((len(S), 24))
    for i, s in enumerate(S):
        act = activations(D, s / (s.max() + 1e-12))
        act /= act.max() + 1e-12
        c = np.bincount(pitch % 12, act**0.5, 12)
        c /= np.linalg.norm(c) + 1e-12
        low = pitch[(act > 0.2) & (pitch < 58)][:1] % 12
        g = segments[pieces[i][0]]
        was = g["root"], "min" if g["quality"][:3] == "min" else "maj"
        for j, (r, q) in enumerate(LABELS):
            score[i, j] = (
                max(
                    c[(r + np.array(v)) % 12].sum() / len(v) ** 0.5
                    - 0.05 * (len(v) - 3)
                    for v in SHAPES[q]
                )
                + 0.15 * (r in low)
                + 0.15 * ((r, q) == was)
            )
        _, a, b = pieces[i]
        features.append(
            [
                b - a,
                low[0] if low.size else -1,
                was[0] + 12 * (was[1] == "min"),
                *c,
                *score[i],
            ]
        )
    logits = rank("chords", features)
    if logits is not None:
        score = 0.5 * score + 0.07 * logits
    total, back = score[0], []
    for i in range(1, len(S)):
        d = pieces[i][0] - pieces[i - 1][0]
        go = total.max() - (0.25, 0.08, 0)[min(d, 2)]
        back.append(np.where(total >= go, np.arange(24), total.argmax()))
        total = np.maximum(total, go) + score[i]
    path = [total.argmax()]
    for b in back[::-1]:
        path.append(b[path[-1]])
    out = [dict(s) for s in segments if s["root"] is None]
    for (g, a, b), j in zip(pieces, path[::-1]):
        r, q = LABELS[j]
        original = segments[g]
        item = {"start": float(a), "end": float(b), "root": r, "quality": q}
        # Preserve sevenths and inversions when the underlying triad agrees.
        if original["root"] == r and original["quality"].startswith("min") == (
            q == "min"
        ):
            item["quality"] = original["quality"]
            if original.get("bass") is not None:
                item["bass"] = original["bass"]
        out.append(item)
    return sorted(out, key=lambda s: s["start"])
