"""Practice at 0.5x on real recordings: how well does the app's pitch corrector keep voices,
guitars and drum hits, against two reference time-stretchers?

The app slows a track like a tape (every part read at 0.5x, so an octave down) and then moves the
mix back up an octave with its phase vocoder (app/src/mixer/phaseVocoder.ts). Its result should
sound like the original, twice as long. There is no "true" slowed recording to compare with, so
three measures are taken against the original, each made so that a perfect stretch scores like the
original itself:

- spectral distance (dB): the mel spectrogram of the output, frame by frame, against the
  original's at the matching time (output hop = 2 x original hop, same window). A perfect stretch
  of a steady sound has the same short-time spectrum. Lower is better. This is the overall
  "does it sound like the original" number, and it is what smearing, warble and phasiness raise.
- drum hits (drums stems and full mixes): for each clear hit in the original at time T, the
  output around 2T. *Pre-echo*: the energy from 40 to 4 ms before the hit against 0 to 40 ms
  after it, minus the same ratio in the original (from 20 to 2 ms before, 0 to 20 ms after, the
  same musical stretch). 0 dB = no smear before the hit. *Attack*: the 10-to-90 % rise time of the
  1 ms envelope, output over original: 1 = as sharp as the original, 2 = like a tape at 0.5x.
- pitch (vocals): YIN f0 of the output against the original's at the matching time, on the
  frames pYIN finds voiced in the original: median absolute error in cents and the spread
  (standard deviation) of the error over time, which shows warble, both within 100 cents; and
  the share of frames off by more than 100 cents (octave slips, mostly the tracker's own).
- lag: every output is first aligned on the original's 2x timing by the cross-correlation of
  20 ms energy envelopes (printed; the app removes its own delay, so it should be near 0).

Usage (from engine/, with the eval group: `uv run --group eval python eval/eval_stretch.py ...`):
  prepare <musdb_dir> <in_dir>              write the MUSDB 7 s test clips (vocals, drums, other,
                                            mixture) as float WAVs, skipping near-silent stems
  references <in_dir> <out_dir> [<rubberband_dir>]
                                            plain phase vocoder (librosa) and, if the Rubber Band
                                            command-line tools are given, Rubber Band (GPL, used
                                            here as a yardstick only, never shipped)
  score <in_dir> <out_dir> [method ...]     print the table; every folder in out_dir is a method

The app's own outputs are written into out_dir by
  STRETCH_EVAL_IN=<in_dir> STRETCH_EVAL_OUT=<out_dir> npx vitest run src/mixer/stretchEval.test.ts
No audio is committed; the MUSDB clips are research material and stay in a scratch folder.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

SR = 44100
SPEED = 0.5
STRETCH = 1 / SPEED
SOURCES = ["vocals", "drums", "other", "mixture"]


# ---------- prepare ----------

def prepare(musdb_dir: str, in_dir: str) -> None:
    import musdb

    out = Path(in_dir)
    out.mkdir(parents=True, exist_ok=True)
    mus = musdb.DB(root=musdb_dir, subsets="test")
    kept = []
    for i, track in enumerate(mus.tracks):
        for source in SOURCES:
            audio = track.audio if source == "mixture" else track.targets[source].audio
            audio = audio.astype(np.float32)
            rms = float(np.sqrt(np.mean(audio ** 2)))
            if rms < 10 ** (-40 / 20):  # near-silent stem: nothing to judge
                continue
            name = f"{i:02d}_{source}"
            sf.write(out / f"{name}.wav", audio, track.rate, subtype="FLOAT")
            kept.append(name)
    (out / "clips.json").write_text(json.dumps(kept, indent=1))
    print(f"{len(kept)} clips written to {out}")


# ---------- references ----------

def references(in_dir: str, out_dir: str, rubberband_dir: str | None) -> None:
    import librosa

    src = Path(in_dir)
    out = Path(out_dir)
    names = json.loads((src / "clips.json").read_text())
    (out / "librosa_pv").mkdir(parents=True, exist_ok=True)
    for name in names:
        x, sr = sf.read(src / f"{name}.wav", dtype="float32", always_2d=True)
        y = np.stack([librosa.effects.time_stretch(x[:, c], rate=SPEED) for c in range(x.shape[1])], axis=1)
        sf.write(out / "librosa_pv" / f"{name}.wav", y, sr, subtype="FLOAT")
    if rubberband_dir:
        rb = Path(rubberband_dir)
        variants = {
            # The command-line tool's default (R2 "faster" engine, transients "crisp").
            "rubberband_r2": [str(rb / "rubberband.exe")],
            # R2 in real-time mode: the constraint the app's corrector works under.
            "rubberband_r2_realtime": [str(rb / "rubberband.exe"), "--realtime"],
            # R3 "finer" engine, offline: the best this yardstick does.
            "rubberband_r3": [str(rb / "rubberband-r3.exe")],
        }
        for method, cmd in variants.items():
            (out / method).mkdir(parents=True, exist_ok=True)
            for name in names:
                subprocess.run(cmd + ["-q", "-t", str(STRETCH), str(src / f"{name}.wav"),
                                      str(out / method / f"{name}.wav")], check=True)
    print("references written")


# ---------- measures ----------

def mono(path: Path) -> np.ndarray:
    x, sr = sf.read(path, dtype="float64", always_2d=True)
    assert sr == SR, (path, sr)
    return x.mean(axis=1)


def mel_db(x: np.ndarray, hop: int) -> np.ndarray:
    import librosa

    m = librosa.feature.melspectrogram(y=x, sr=SR, n_fft=2048, hop_length=hop, n_mels=80, fmax=16000, center=True)
    return 10 * np.log10(m + 1e-12)


def best_lag(x: np.ndarray, y: np.ndarray) -> int:
    """Output lag (samples) against the ideal 2x timing, within +/-60 ms: the cross-correlation of
    20 ms energy envelopes (1 ms hop). Energy, not onsets, so a smeared attack is not "realigned"
    onto the hit, which would hide the smear the measures look for."""
    hop = SR // 1000
    w = 20 * hop

    def env(z: np.ndarray, step: int) -> np.ndarray:
        p = np.convolve(z ** 2, np.ones(w * step // hop) / w, mode="same")[::step]
        return np.log10(p + 1e-9)

    ex, ey = env(x, hop // 2), env(y, hop)
    n = min(len(ex), len(ey))
    ex, ey = ex[:n] - ex[:n].mean(), ey[:n] - ey[:n].mean()
    best, lag = -np.inf, 0
    for k in range(-60, 61):
        a = ex[max(0, -k):n - max(0, k)]
        b = ey[max(0, k):n - max(0, -k)]
        c = float(np.dot(a, b)) / len(a)
        if c > best:
            best, lag = c, k
    return lag * hop


def spectral_distance(x: np.ndarray, y: np.ndarray) -> float:
    X = mel_db(x, 256)
    Y = mel_db(y, 512)
    n = min(X.shape[1], Y.shape[1])
    X, Y = X[:, :n], Y[:, :n]
    floor = X.max() - 80
    X, Y = np.maximum(X, floor), np.maximum(Y, floor)
    loud = X.max(axis=0) > floor + 30  # frames with something in them
    if not loud.any():
        return float("nan")
    d = np.sqrt(np.mean((X[:, loud] - Y[:, loud]) ** 2, axis=0))
    return float(np.mean(d))


def envelope(x: np.ndarray, ms: float = 1.0) -> np.ndarray:
    """RMS in `ms` frames, hop 0.25 ms."""
    w = int(SR * ms / 1000)
    hop = int(SR * 0.00025)
    p = np.convolve(x ** 2, np.ones(w) / w, mode="same")
    return np.sqrt(p[::hop]), hop


def hits(x: np.ndarray) -> list[int]:
    """Clear hits in the original (sample positions): strong onsets with 100 ms before and 60 ms after
    free of other onsets, placed where the 1 ms envelope rises fastest."""
    import librosa

    env = librosa.onset.onset_strength(y=x, sr=SR, hop_length=128)
    frames = librosa.onset.onset_detect(onset_envelope=env, sr=SR, hop_length=128, units="frames")
    if len(frames) == 0:
        return []
    strength = env[frames]
    times = frames * 128
    keep = []
    e, hop = envelope(x)
    for k, t in enumerate(times):
        if strength[k] < np.median(strength):
            continue
        if (k > 0 and t - times[k - 1] < 0.1 * SR) or (k + 1 < len(times) and times[k + 1] - t < 0.06 * SR):
            continue
        if t < 0.1 * SR or t > len(x) - 0.1 * SR:
            continue
        a, b = (t - int(0.015 * SR)) // hop, (t + int(0.015 * SR)) // hop
        rise = np.diff(e[a:b])
        if len(rise) == 0:
            continue
        keep.append(int((a + int(np.argmax(rise)) + 1) * hop))
    return keep


def energy(x: np.ndarray, a: int, b: int) -> float:
    a, b = max(0, a), min(len(x), b)
    return float(np.sum(x[a:b] ** 2)) + 1e-12


def rise_ms(x: np.ndarray, t: int, before_ms: float, after_ms: float) -> float:
    """10-to-90 % rise time of the 1 ms envelope's peak within [t - before, t + after]."""
    e, hop = envelope(x[max(0, t - int(0.1 * SR)):t + int(0.1 * SR)])
    c = (t - max(0, t - int(0.1 * SR))) // hop
    a, b = c - int(before_ms / 0.25), c + int(after_ms / 0.25)
    seg = e[max(0, a):b]
    if len(seg) < 4:
        return float("nan")
    p = int(np.argmax(seg))
    peak = seg[p]
    base = seg[:p + 1].min()
    lo, hi = base + 0.1 * (peak - base), base + 0.9 * (peak - base)
    i90 = p
    while i90 > 0 and seg[i90 - 1] >= hi:
        i90 -= 1
    i10 = i90
    while i10 > 0 and seg[i10 - 1] >= lo:
        i10 -= 1
    return (i90 - i10) * 0.25


def hit_measures(x: np.ndarray, y: np.ndarray, positions: list[int]) -> tuple[list[float], list[float]]:
    pre, attack = [], []
    ms = SR // 1000
    for t in positions:
        u = int(round(t * STRETCH))
        ratio_out = energy(y, u - 40 * ms, u - 4 * ms) / energy(y, u, u + 40 * ms)
        ratio_in = energy(x, t - 20 * ms, t - 2 * ms) / energy(x, t, t + 20 * ms)
        pre.append(10 * np.log10(ratio_out / ratio_in))
        r_in = rise_ms(x, t, 5, 15)
        r_out = rise_ms(y, u, 10, 30)
        if r_in > 0.4 and np.isfinite(r_out):
            attack.append(r_out / r_in)
    return pre, attack


def pitch_errors(x: np.ndarray, y: np.ndarray, voiced: np.ndarray) -> np.ndarray:
    """YIN f0 (continuous, parabolic interpolation) of output against original, in cents, on the frames
    pYIN finds voiced in the original; octave slips (beyond 100 cents) are counted apart."""
    import librosa

    fx = librosa.yin(x[::2], fmin=70, fmax=1000, sr=SR // 2, frame_length=2048, hop_length=256)
    fy = librosa.yin(y[::2], fmin=70, fmax=1000, sr=SR // 2, frame_length=2048, hop_length=512)
    n = min(len(fx), len(fy), len(voiced))
    return 1200 * np.log2(fy[:n][voiced[:n]] / fx[:n][voiced[:n]])


def voicing(x: np.ndarray) -> np.ndarray:
    import librosa

    _, v, _ = librosa.pyin(x[::2], sr=SR // 2, fmin=70, fmax=1000, frame_length=2048, hop_length=256)
    return v


def score(in_dir: str, out_dir: str, methods: list[str]) -> None:
    src = Path(in_dir)
    out = Path(out_dir)
    names = json.loads((src / "clips.json").read_text())
    if not methods:
        methods = sorted(p.name for p in out.iterdir() if p.is_dir())
    results: dict[str, dict] = {}
    cache: dict[str, tuple[np.ndarray, list[int]]] = {}
    for method in methods:
        r = {s: {"lsd": []} for s in SOURCES}
        for s in ("drums", "mixture"):
            r[s].update(pre=[], attack=[])
        r["vocals"].update(cents=[], spread=[], slips=[])
        lags = []
        for name in names:
            source = name.split("_", 1)[1]
            if name not in cache:
                x = mono(src / f"{name}.wav")
                cache[name] = (x, hits(x) if source in ("drums", "mixture") else [],
                               voicing(x) if source == "vocals" else None)
            x, positions, voiced = cache[name]
            y = mono(out / method / f"{name}.wav")
            lag = best_lag(x, y)
            lags.append(lag)
            if lag > 0:
                y = y[lag:]
            elif lag < 0:
                y = np.concatenate([np.zeros(-lag), y])
            r[source]["lsd"].append(spectral_distance(x, y))
            if positions:
                pre, attack = hit_measures(x, y, positions)
                r[source]["pre"] += pre
                r[source]["attack"] += attack
            if source == "vocals":
                e = pitch_errors(x, y, voiced)
                near = e[np.abs(e) <= 100]
                if len(near) > 20:
                    r["vocals"]["cents"].append(float(np.median(np.abs(near))))
                    r["vocals"]["spread"].append(float(np.std(near)))
                    r["vocals"]["slips"].append(float(np.mean(np.abs(e) > 100) * 100))
        r["lag_ms"] = float(np.median(lags) / SR * 1000)
        results[method] = r
        print(method, "done", file=sys.stderr)

    def med(v):
        v = [a for a in v if np.isfinite(a)]
        return f"{np.median(v):.2f}" if v else "-"

    print(f"Speed {SPEED}x. Medians over clips (spectral distance, pitch) or over hits (pre-echo, attack).")
    print("| method | spectral distance, dB: vocals / drums / other / mix | pre-echo, dB: drums / mix "
          "| attack, x original: drums / mix | vocal pitch, cents: error / spread; % slips | lag, ms |")
    print("|---|---|---|---|---|---|")
    for method, r in results.items():
        lsd = " / ".join(med(r[s]["lsd"]) for s in SOURCES)
        pre = f"{med(r['drums']['pre'])} / {med(r['mixture']['pre'])}"
        att = f"{med(r['drums']['attack'])} / {med(r['mixture']['attack'])}"
        cents = f"{med(r['vocals']['cents'])} / {med(r['vocals']['spread'])}; {med(r['vocals']['slips'])}"
        print(f"| {method} | {lsd} | {pre} | {att} | {cents} | {r['lag_ms']:.1f} |")
    first = next(iter(results.values()))
    print(f"Hits: {len(first['drums']['pre'])} on drums, {len(first['mixture']['pre'])} in mixes; "
          f"{len(first['vocals']['cents'])} vocal clips with enough voiced frames.")
    (out / "scores.json").write_text(json.dumps(results, indent=1, default=float))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "prepare":
        prepare(*args)
    elif cmd == "references":
        references(args[0], args[1], args[2] if len(args) > 2 else None)
    elif cmd == "score":
        score(args[0], args[1], args[2:])
    else:
        print(__doc__)
        sys.exit(2)
