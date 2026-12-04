"""Describe a track from its mix and stems: tempo, key, loudness, per-stem activity, summary.

Every threshold is a named constant; docs/justification/engine.md explains each one and
whether it was measured.
"""

from __future__ import annotations

import math

import librosa
import numpy as np
import pyloudnorm

ANALYSIS_SR = 22050  # tempo and key run at librosa's default rate (enough below 11 kHz)
SILENCE_DBFS = -120.0

# Stem activity
FRAME_S = 0.10  # level window
HOP_S = 0.05  # one level value every 50 ms
ACTIVE_ABS_DBFS = -55.0  # a stem frame quieter than this is inactive whatever the mix does
ACTIVE_REL_DB = 20.0  # ... and so is one more than 20 dB below the mix (< 1 % of its power)
MERGE_GAP_S = 1.0  # rests shorter than this do not split an active range
MIN_RANGE_S = 0.5  # isolated blips shorter than this are dropped
PRESENT_MIN_S = 2.0  # a stem is "present" with at least this much active time

# Tempo and key
MIN_BEATS = 4
TEMPO_HOP = 256  # 11.6 ms onset frames at 22.05 kHz
KEY_MIN_DBFS = -60.0  # mix quieter than this (RMS): no key
KEY_MIN_PEAKINESS = 0.3  # std/mean of the 12-bin chroma profile; flatter = noise-like, no key
KEY_MIN_CORRELATION = 0.5  # below this the summary says "no clear key"

# Krumhansl-Kessler key profiles (Krumhansl 1990), index 0 = tonic.
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
PITCH_CLASSES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")


def db(power: float | np.ndarray) -> float | np.ndarray:
    """Power (mean square) to dBFS, floored at SILENCE_DBFS."""
    return np.maximum(10 * np.log10(np.maximum(power, 1e-30)), SILENCE_DBFS)


def to_mono(audio: np.ndarray) -> np.ndarray:
    return audio.mean(axis=0) if audio.ndim == 2 else audio


# --- loudness -------------------------------------------------------------------------

def loudness_lufs(mix: np.ndarray, sr: int) -> float | None:
    """Integrated loudness, ITU-R BS.1770-4 (K-weighting + gating), via pyloudnorm."""
    if mix.shape[-1] < int(0.4 * sr):
        return None
    value = pyloudnorm.Meter(sr).integrated_loudness(mix.T.astype(np.float64))
    return None if not math.isfinite(value) else round(float(value), 1)


# --- tempo ----------------------------------------------------------------------------

def tempo(mono: np.ndarray, sr: int) -> tuple[float | None, int]:
    """(BPM, beat count). librosa tracks beats; the BPM is the slope of beat time vs beat
    index (least squares), which is finer than librosa's own tempo grid."""
    y = librosa.resample(mono, orig_sr=sr, target_sr=ANALYSIS_SR) if sr != ANALYSIS_SR else mono
    if not np.any(np.abs(y) > 1e-6):
        return None, 0
    # Onset envelope averaged over mel bands (librosa's onset_strength default). beat_track(y=...)
    # would use the median over bands instead, which halved the tempo of the synthetic band.
    envelope = librosa.onset.onset_strength(y=y, sr=ANALYSIS_SR, hop_length=TEMPO_HOP)
    _, beats = librosa.beat.beat_track(onset_envelope=envelope, sr=ANALYSIS_SR, hop_length=TEMPO_HOP,
                                       units="time")
    beats = np.asarray(beats, dtype=float)
    if len(beats) < MIN_BEATS:
        return None, int(len(beats))
    slope = np.polyfit(np.arange(len(beats)), beats, 1)[0]
    return round(60.0 / slope, 1), int(len(beats))


# --- key ------------------------------------------------------------------------------

def key_profiles() -> list[tuple[str, str, np.ndarray]]:
    out = []
    for tonic in range(12):
        out.append((PITCH_CLASSES[tonic], "major", np.roll(MAJOR_PROFILE, tonic)))
        out.append((PITCH_CLASSES[tonic], "minor", np.roll(MINOR_PROFILE, tonic)))
    return out


def estimate_key_from_chroma(chroma_sum: np.ndarray) -> dict:
    """Correlate a 12-bin pitch-class profile with the 24 rotated key templates."""
    scored = sorted(((float(np.corrcoef(chroma_sum, prof)[0, 1]), t, m) for t, m, prof in key_profiles()),
                    reverse=True)
    (r1, t1, m1), (r2, t2, m2) = scored[0], scored[1]
    return {
        "tonic": t1,
        "mode": m1,
        "label": f"{t1} {m1}",
        "correlation": round(r1, 3),
        "confidence": round(min(max(r1 - r2, 0.0), 1.0), 3),
        "runner_up": {"label": f"{t2} {m2}", "correlation": round(r2, 3)},
    }


def key(mono: np.ndarray, sr: int) -> dict | None:
    """Key from the pitched part of the mix.

    1. Constant-Q transform (CQT): 7 octaves from C1, 36 bins per octave, so every bin sits
       on a musical pitch. 2. Harmonic/percussive median filtering on the CQT magnitude
       removes drum hits (vertical lines) and keeps sustained notes (horizontal lines).
       Doing it on the 252-bin CQT instead of a 1025-bin STFT gave the same keys 3x faster.
    3. Fold into 12 pitch classes and sum over the whole track. 4. Krumhansl-Schmuckler:
       correlate with the 24 key templates.
    """
    y = librosa.resample(mono, orig_sr=sr, target_sr=ANALYSIS_SR) if sr != ANALYSIS_SR else mono
    if db(np.mean(y.astype(np.float64) ** 2)) < KEY_MIN_DBFS:
        return None
    cqt = np.abs(librosa.cqt(y, sr=ANALYSIS_SR, hop_length=512, fmin=librosa.note_to_hz("C1"),
                             n_bins=7 * 36, bins_per_octave=36))
    harmonic, _ = librosa.decompose.hpss(cqt)
    chroma = librosa.feature.chroma_cqt(C=harmonic, sr=ANALYSIS_SR, hop_length=512, bins_per_octave=36)
    profile = chroma.sum(axis=1)
    if profile.mean() <= 0 or profile.std() / profile.mean() < KEY_MIN_PEAKINESS:
        return None  # pitch classes almost equally loud: noise or a cluster, no key
    return estimate_key_from_chroma(profile)


# --- stem activity --------------------------------------------------------------------

def frame_power(audio: np.ndarray, sr: int) -> np.ndarray:
    """Mean-square power per FRAME_S window, one value per HOP_S (channels averaged)."""
    mono_power = (audio.astype(np.float64) ** 2).mean(axis=0) if audio.ndim == 2 else audio.astype(np.float64) ** 2
    hop = int(round(HOP_S * sr))
    n_hops = max(1, math.ceil(len(mono_power) / hop))
    padded = np.zeros(n_hops * hop)
    padded[: len(mono_power)] = mono_power
    per_hop = padded.reshape(n_hops, hop).mean(axis=1)
    per_win = int(round(FRAME_S / HOP_S))
    kernel = np.ones(per_win) / per_win
    return np.convolve(per_hop, kernel, mode="full")[: len(per_hop)]


def active_ranges(active: np.ndarray, duration: float) -> list[list[float]]:
    """Boolean frames -> [[start, end], ...] seconds, merging short gaps, dropping blips."""
    ranges: list[list[float]] = []
    idx = np.flatnonzero(np.diff(np.concatenate([[0], active.astype(int), [0]])))
    for start, end in zip(idx[::2], idx[1::2]):
        s, e = start * HOP_S, min(end * HOP_S, duration)
        if ranges and s - ranges[-1][1] < MERGE_GAP_S:
            ranges[-1][1] = e
        else:
            ranges.append([s, e])
    return [[round(s, 2), round(e, 2)] for s, e in ranges if e - s >= MIN_RANGE_S]


def stem_activity(mix: np.ndarray, stems: dict[str, np.ndarray], sr: int) -> list[dict]:
    duration = mix.shape[-1] / sr
    mix_db = db(frame_power(mix, sr))
    energies = {name: float((s.astype(np.float64) ** 2).sum()) for name, s in stems.items()}
    total = sum(energies.values())
    out = []
    for name, stem in stems.items():
        stem_db = db(frame_power(stem, sr))
        active = (stem_db > ACTIVE_ABS_DBFS) & (stem_db > mix_db - ACTIVE_REL_DB)
        ranges = active_ranges(active, duration)
        active_s = round(float(sum(e - s for s, e in ranges)), 2)
        out.append({
            "name": name,
            "present": bool(active_s >= min(PRESENT_MIN_S, 0.25 * duration)),
            "energy_share": round(energies[name] / total, 4) if total > 0 else 0.0,
            "rms_dbfs": round(float(db(energies[name] / stem.size)), 1),
            "active_seconds": active_s,
            "active_ranges": ranges,
        })
    return out


# --- summary --------------------------------------------------------------------------

def clock(seconds: float) -> str:
    seconds = int(round(seconds))
    return f"{seconds // 60}:{seconds % 60:02d}"


def where(stem: dict, duration: float) -> str:
    ranges = stem["active_ranges"]
    if stem["active_seconds"] >= 0.9 * duration:
        return "throughout"
    if len(ranges) == 1:
        return f"{clock(ranges[0][0])} to {clock(ranges[0][1])}"
    return f"in {len(ranges)} sections from {clock(ranges[0][0])}"


def summary(desc: dict, stems: list[dict]) -> str:
    duration = desc["duration_s"]
    parts = [f"{clock(duration)} long"]
    parts.append(f"about {desc['tempo_bpm']:g} BPM" if desc["tempo_bpm"] else "no steady beat found")
    k = desc["key"]
    if k is None or k["correlation"] < KEY_MIN_CORRELATION:
        parts.append("no clear key")
    elif k["confidence"] >= 0.1:
        parts.append(f"likely {k['label']}")
    elif k["confidence"] >= 0.03:
        parts.append(f"probably {k['label']}")
    else:
        parts.append(f"possibly {k['label']} (or {k['runner_up']['label']})")
    text = ", ".join(parts) + "."
    if desc["loudness_lufs"] is not None:
        text += f" Loudness {desc['loudness_lufs']:g} LUFS."
    present = sorted((s for s in stems if s["present"]), key=lambda s: -s["energy_share"])
    absent = [s["name"] for s in stems if not s["present"]]
    if present:
        items = [f"{s['name']} ({round(100 * s['energy_share'])}% of the energy, {where(s, duration)})" for s in present]
        text += " Parts detected: " + "; ".join(items) + "."
    else:
        text += " No separated part is clearly audible."
    if absent:
        text += " Not detected: " + ", ".join(absent) + "."
    return text


# --- entry point ----------------------------------------------------------------------

def describe(mix: np.ndarray, sr: int, stems: dict[str, np.ndarray]) -> tuple[dict, list[dict]]:
    """Return (description dict for result.json, per-stem activity list)."""
    mono = to_mono(mix)
    bpm, beat_count = tempo(mono, sr)
    peak = float(np.max(np.abs(mix))) if mix.size else 0.0
    desc = {
        "duration_s": round(mix.shape[-1] / sr, 2),
        "sample_rate": sr,
        "tempo_bpm": bpm,
        "beat_count": beat_count,
        "key": key(mono, sr),
        "loudness_lufs": loudness_lufs(mix, sr),
        "peak_dbfs": round(float(20 * np.log10(peak)), 1) if peak > 0 else SILENCE_DBFS,
    }
    activity = stem_activity(mix, stems, sr)
    desc["summary"] = summary(desc, activity)
    return desc, activity
