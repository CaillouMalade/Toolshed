"""Describe a track from its mix and stems: tempo, key, loudness, per-stem activity, summary.

Every threshold is a named constant; docs/justification/engine.md explains each one and
whether it was measured.
"""

from __future__ import annotations

import math
import os
import threading
from concurrent.futures import ThreadPoolExecutor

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
# Time signature (meter, since engine 0.3.2): see meter().
METER_CANDIDATES = (4, 3)  # beats per bar the engine can say; anything else is "unclear"
METER_MIN_BARS = 8  # full bars of the candidate needed before saying anything
METER_MIN_T = 4.0  # the winning downbeat accent, in standard errors above the bar's other beats
METER_MARGIN = 1.6  # ...and this many times the other candidate's
METER_LOW_HZ = 150.0  # the kick drum and the bass: where a bar's first beat is usually heard
TEMPO_HOP = 256  # 11.6 ms onset frames at 22.05 kHz
KEY_MIN_DBFS = -60.0  # mix quieter than this (RMS): no key
KEY_MIN_PEAKINESS = 0.3  # std/mean of the 12-bin chroma profile; flatter = noise-like, no key
KEY_MIN_CORRELATION = 0.5  # below this the summary says "no clear key"
# Parts left out of the key: drums smear the pitch picture and a voice (sung, shouted or
# spoken) adds notes outside the harmony; on dense, distorted songs the whole mix was too flat
# for any key (v0.2: "Key not found"). The rest (bass, guitar, piano, other) carry the harmony.
UNPITCHED_PARTS = ("drums", "vocals")

# Krumhansl-Kessler key profiles (Krumhansl 1990), index 0 = tonic.
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
PITCH_CLASSES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")

# Speed (docs/justification/engine.md, "Making describe fast"). None of this changes what is
# computed: the same numbers come out with one thread or many.
WORKERS = max(1, min(8, os.cpu_count() or 1))  # threads for the leaf work (filters, levels)
HPSS_KERNEL = 31  # librosa.decompose.hpss default median length, in frames and in bins
HPSS_ROW_BLOCK = 32  # CQT rows per task for the median along time
HPSS_COL_BLOCK = 1024  # CQT frames per task for the median along frequency
POWER_BLOCK_HOPS = 64  # hops squared at a time in float64 (about 2 MB, stays in the CPU cache)

_leaf_pool: ThreadPoolExecutor | None = None
_pool_lock = threading.Lock()


def leaf_pool() -> ThreadPoolExecutor:
    """Shared pool for leaf tasks only (tasks that never submit more tasks, so no deadlock).
    NumPy and SciPy release the interpreter lock inside these loops, so threads run in parallel."""
    global _leaf_pool
    with _pool_lock:
        if _leaf_pool is None:
            _leaf_pool = ThreadPoolExecutor(WORKERS, thread_name_prefix="describe")
        return _leaf_pool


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


# --- tempo and meter --------------------------------------------------------------------

def analysis_signal(mono: np.ndarray, sr: int) -> np.ndarray:
    """The mono mix at ANALYSIS_SR. describe() computes it once and shares it between tempo
    and key (each used to resample on its own)."""
    return librosa.resample(mono, orig_sr=sr, target_sr=ANALYSIS_SR) if sr != ANALYSIS_SR else mono


def tempo(mono: np.ndarray, sr: int) -> tuple[float | None, int]:
    """(BPM, beat count): see tempo_and_beats."""
    bpm, count, _ = tempo_and_beats(mono, sr)
    return bpm, count


def tempo_and_beats(mono: np.ndarray, sr: int) -> tuple[float | None, int, list[float]]:
    """(BPM, beat count, beat times in seconds). librosa tracks beats; the BPM is the slope of
    beat time vs beat index (least squares), which is finer than librosa's own tempo grid. The
    beat times are the app's metronome grid (rounded to the millisecond)."""
    y = analysis_signal(mono, sr)
    if not np.any(np.abs(y) > 1e-6):
        return None, 0, []
    # Onset envelope averaged over mel bands (librosa's onset_strength default). beat_track(y=...)
    # would use the median over bands instead, which halved the tempo of the synthetic band.
    envelope = librosa.onset.onset_strength(y=y, sr=ANALYSIS_SR, hop_length=TEMPO_HOP)
    _, beats = librosa.beat.beat_track(onset_envelope=envelope, sr=ANALYSIS_SR, hop_length=TEMPO_HOP,
                                       units="time")
    beats = np.asarray(beats, dtype=float)
    times = [round(float(b), 3) for b in beats]
    if len(beats) < MIN_BEATS:
        return None, int(len(beats)), times
    slope = np.polyfit(np.arange(len(beats)), beats, 1)[0]
    return round(60.0 / slope, 1), int(len(beats)), times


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


def harmonic_part(magnitude: np.ndarray) -> np.ndarray:
    """The harmonic output of `librosa.decompose.hpss(magnitude)`, computed on several threads.

    hpss runs two median filters over the whole spectrogram: along time (keeps sustained
    notes) and along frequency (keeps drum hits), then weights each cell by
    harm^2 / (harm^2 + perc^2). The filter along time treats every row on its own and the one
    along frequency every column on its own, so blocks of rows / columns can be filtered on
    different threads and stitched back: the values are identical, only the wall time changes.
    """
    from scipy.ndimage import median_filter

    rows, cols = magnitude.shape
    harm, perc = np.empty_like(magnitude), np.empty_like(magnitude)

    def along_time(start: int) -> None:
        block = slice(start, min(start + HPSS_ROW_BLOCK, rows))
        median_filter(magnitude[block], size=(1, HPSS_KERNEL), mode="reflect", output=harm[block])

    def along_frequency(start: int) -> None:
        block = slice(start, min(start + HPSS_COL_BLOCK, cols))
        median_filter(magnitude[:, block], size=(HPSS_KERNEL, 1), mode="reflect", output=perc[:, block])

    pool = leaf_pool()
    tasks = [pool.submit(along_time, r) for r in range(0, rows, HPSS_ROW_BLOCK)]
    tasks += [pool.submit(along_frequency, c) for c in range(0, cols, HPSS_COL_BLOCK)]
    for task in tasks:
        task.result()
    mask = librosa.util.softmask(harm, perc, power=2.0, split_zeros=True)
    return magnitude * mask


def key(mono: np.ndarray, sr: int) -> dict | None:
    """Key from the pitched part of the mix.

    1. Constant-Q transform (CQT): 7 octaves from C1, 36 bins per octave, so every bin sits
       on a musical pitch. 2. Harmonic/percussive median filtering on the CQT magnitude
       removes drum hits (vertical lines) and keeps sustained notes (horizontal lines).
       Doing it on the 252-bin CQT instead of a 1025-bin STFT gave the same keys 3x faster.
    3. Fold into 12 pitch classes and sum over the whole track. 4. Krumhansl-Schmuckler:
       correlate with the 24 key templates.
    """
    y = analysis_signal(mono, sr)
    if db(np.mean(y.astype(np.float64) ** 2)) < KEY_MIN_DBFS:
        return None
    cqt = np.abs(librosa.cqt(y, sr=ANALYSIS_SR, hop_length=512, fmin=librosa.note_to_hz("C1"),
                             n_bins=7 * 36, bins_per_octave=36))
    harmonic = harmonic_part(cqt)
    chroma = librosa.feature.chroma_cqt(C=harmonic, sr=ANALYSIS_SR, hop_length=512, bins_per_octave=36)
    profile = chroma.sum(axis=1)
    if profile.mean() <= 0 or profile.std() / profile.mean() < KEY_MIN_PEAKINESS:
        return None  # pitch classes almost equally loud: noise or a cluster, no key
    return estimate_key_from_chroma(profile)


def pitched_parts(stems: dict[str, np.ndarray]) -> list[str]:
    """The parts the key is read from: every part but the drums and the vocals."""
    return [name for name in stems if name.lower() not in UNPITCHED_PARTS]


def key_of_track(mix: np.ndarray, sr: int, stems: dict[str, np.ndarray],
                 mix_analysis: np.ndarray | None = None) -> tuple[dict | None, str | None]:
    """(key, where it was read): from the pitched parts summed ("pitched_parts"), else, when
    there are none or they are too flat to tell, from the whole mix ("mix"). (None, None) when
    neither has a clear key: the app then says "Key unclear" and can take the chords' key."""
    names = pitched_parts(stems)
    if names:
        pitched = to_mono(sum(stems[n].astype(np.float32) for n in names))
        found = key(pitched, sr)
        if found:
            return found, "pitched_parts"
    found = key(mix_analysis, ANALYSIS_SR) if mix_analysis is not None else key(to_mono(mix), sr)
    return (found, "mix") if found else (None, None)


# --- stem activity --------------------------------------------------------------------

def hop_energy(audio: np.ndarray, sr: int) -> np.ndarray:
    """Sum of squared samples (all channels) in each HOP_S slice of the track, in float64.

    One pass over the audio gives both the level over time and the stem's total energy. The
    float32 samples are converted to float64 a small block at a time: converting a whole stem
    at once (127 MB for 3 minutes) spent most of its time moving memory.
    """
    x = audio if audio.ndim == 2 else audio[None, :]
    channels, n = x.shape
    hop = int(round(HOP_S * sr))
    full = n // hop
    sums = np.zeros(max(1, math.ceil(n / hop)))
    for start in range(0, full, POWER_BLOCK_HOPS):
        end = min(start + POWER_BLOCK_HOPS, full)
        block = x[:, start * hop: end * hop].astype(np.float64).reshape(channels, end - start, hop)
        sums[start:end] = np.einsum("chk,chk->h", block, block)
    if full * hop < n:  # last, shorter slice
        tail = x[:, full * hop:].astype(np.float64)
        sums[full] = float(np.einsum("ck,ck->", tail, tail))
    return sums


def frame_power(audio: np.ndarray, sr: int, sums: np.ndarray | None = None) -> np.ndarray:
    """Mean-square power per FRAME_S window, one value per HOP_S (channels averaged).
    Pass `sums` (from hop_energy) to reuse a pass already made over the audio."""
    channels = audio.shape[0] if audio.ndim == 2 else 1
    if sums is None:
        sums = hop_energy(audio, sr)
    per_hop = sums / (channels * int(round(HOP_S * sr)))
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
    # One pass per array (mix + every stem), each on its own thread.
    arrays = [mix, *stems.values()]
    mix_sums, *stem_sums = leaf_pool().map(lambda a: hop_energy(a, sr), arrays)
    mix_db = db(frame_power(mix, sr, mix_sums))
    energies = {name: float(sums.sum()) for name, sums in zip(stems, stem_sums)}
    total = sum(energies.values())
    out = []
    for (name, stem), sums in zip(stems.items(), stem_sums):
        stem_db = db(frame_power(stem, sr, sums))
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

def beat_accents(y: np.ndarray, beats: np.ndarray) -> np.ndarray:
    """How strongly each beat is marked, z-scored: the sum of three cues that a bar starts there,
    each normalised over the track so none dominates by its scale.
      - the onset strength (any instrument hitting) at the beat;
      - the onset strength below METER_LOW_HZ (kick drum, bass note);
      - the harmonic change at the beat: the chroma of the beat before against the beat after
        (chords change on the bar more often than inside it)."""
    hop = TEMPO_HOP
    mel = librosa.feature.melspectrogram(y=y, sr=ANALYSIS_SR, hop_length=hop, n_mels=64, fmax=8000.0)
    log_mel = librosa.power_to_db(mel, ref=np.max)
    low = librosa.mel_frequencies(n_mels=64, fmax=8000.0) < METER_LOW_HZ
    full_env = librosa.onset.onset_strength(S=log_mel, sr=ANALYSIS_SR, hop_length=hop)
    low_env = librosa.onset.onset_strength(S=log_mel[low], sr=ANALYSIS_SR, hop_length=hop)
    chroma = librosa.feature.chroma_stft(y=y, sr=ANALYSIS_SR, hop_length=hop * 2)
    frames = librosa.time_to_frames(beats, sr=ANALYSIS_SR, hop_length=hop)
    n = len(full_env)

    def peak(env: np.ndarray, f: int) -> float:
        return float(np.max(env[max(0, f - 2) : min(n, f + 3)])) if f < n else 0.0

    full = np.array([peak(full_env, f) for f in frames])
    lows = np.array([peak(low_env, f) for f in frames])
    cframes = np.minimum(frames // 2, chroma.shape[1] - 1)
    change = np.zeros(len(beats))
    for i in range(1, len(beats) - 1):
        before = chroma[:, cframes[i - 1] : max(cframes[i], cframes[i - 1] + 1)].mean(axis=1)
        after = chroma[:, cframes[i] : max(cframes[i + 1], cframes[i] + 1)].mean(axis=1)
        denom = float(np.linalg.norm(before) * np.linalg.norm(after))
        change[i] = 1.0 - float(before @ after) / denom if denom > 1e-12 else 0.0

    def z(v: np.ndarray) -> np.ndarray:
        sd = float(np.std(v))
        return (v - float(np.mean(v))) / sd if sd > 1e-9 else np.zeros_like(v)

    return z(full) + z(lows) + z(change)


def downbeat_strength(accents: np.ndarray, per_bar: int) -> tuple[float, int]:
    """(t, phase): how far the best-marked beat of a `per_bar`-beat grouping stands above the
    other beats of its bar, as a t-statistic over the full bars, and which beat of the grouping
    that is (0 = the first tracked beat)."""
    bars = len(accents) // per_bar
    if bars < METER_MIN_BARS:
        return 0.0, 0
    grid = accents[: bars * per_bar].reshape(bars, per_bar)
    best_t, best_phase = 0.0, 0
    for phase in range(per_bar):
        others = np.delete(grid, phase, axis=1).mean(axis=1)
        diff = grid[:, phase] - others
        sd = float(np.std(diff, ddof=1))
        t = float(np.mean(diff)) / (sd / np.sqrt(bars)) if sd > 1e-9 else (float(np.sign(np.mean(diff))) * 1e3)
        if t > best_t:
            best_t, best_phase = t, phase
    return best_t, best_phase


def meter(y: np.ndarray, beat_times: list[float]) -> dict | None:
    """The time signature, from the beats found: 4/4 or 3/4, or None when that is not clear.

    A bar's first beat is usually the most marked: the kick drum or a bass note on it, and the
    chord changing there. For each candidate grouping (4 and 3 beats) the beats are folded into
    bars and the best-marked position measured against the rest of its bar (downbeat_strength).
    The winner must stand METER_MIN_T standard errors above, and METER_MARGIN times the other
    candidate's, over at least METER_MIN_BARS bars; otherwise None ("unclear"): a track with
    even accents, free time, or a meter other than these (5/4, 7/8; a 6/8 counted at the
    eighth note reads as 3/4, counted at the dotted quarter as 4/4) is not guessed at.

    `confidence` is 1 - other/winner (0..1). `first_downbeat_s` is the first beat at the
    winning position: the bar lines are every `beats_per_bar` beats from there."""
    beats = np.asarray(beat_times, dtype=float)
    if len(beats) < METER_MIN_BARS * min(METER_CANDIDATES) or not np.any(np.abs(y) > 1e-6):
        return None
    accents = beat_accents(y, beats)
    scores = {m: downbeat_strength(accents, m) for m in METER_CANDIDATES}
    winner = max(METER_CANDIDATES, key=lambda m: scores[m][0])
    t, phase = scores[winner]
    other = max(scores[m][0] for m in METER_CANDIDATES if m != winner)
    if t < METER_MIN_T or t < METER_MARGIN * max(other, 0.0):
        return None
    return {
        "beats_per_bar": winner,
        "label": f"{winner}/4",
        "confidence": round(float(1.0 - max(other, 0.0) / t), 2),
        "first_downbeat_s": round(float(beats[phase]), 3),
    }


def tempo_meter_and_beats(y: np.ndarray) -> tuple[float | None, int, list[float], dict | None]:
    """tempo_and_beats, then the meter from those beats (one job in describe: the meter needs
    the beats)."""
    bpm, count, times = tempo_and_beats(y, ANALYSIS_SR)
    return bpm, count, times, (meter(y, times) if bpm is not None else None)


def peak_dbfs(mix: np.ndarray) -> float:
    peak = float(np.max(np.abs(mix))) if mix.size else 0.0
    return round(float(20 * np.log10(peak)), 1) if peak > 0 else SILENCE_DBFS


def describe(mix: np.ndarray, sr: int, stems: dict[str, np.ndarray], parallel: bool = True) -> tuple[dict, list[dict]]:
    """Return (description dict for result.json, per-stem activity list).

    The key is read from the pitched parts (no drums, no vocals) when the run has any, else
    from the mix (key_of_track).

    Tempo, key, loudness, peak and stem activity do not depend on each other, so they run at
    the same time on five threads (`parallel=False` runs them one after the other and returns
    exactly the same values; the tests compare the two).
    """
    mono = to_mono(mix)
    y = analysis_signal(mono, sr)
    jobs = {
        "tempo": lambda: tempo_meter_and_beats(y),
        "key": lambda: key_of_track(mix, sr, stems, y),
        "loudness": lambda: loudness_lufs(mix, sr),
        "peak": lambda: peak_dbfs(mix),
        "activity": lambda: stem_activity(mix, stems, sr),
    }
    if parallel:
        # Its own short-lived pool: these jobs hand work to leaf_pool() and wait for it, so
        # they must not occupy leaf_pool's threads themselves.
        with ThreadPoolExecutor(len(jobs), thread_name_prefix="describe-job") as pool:
            futures = {name: pool.submit(job) for name, job in jobs.items()}
            done = {name: future.result() for name, future in futures.items()}
    else:
        done = {name: job() for name, job in jobs.items()}
    bpm, beat_count, beats, found_meter = done["tempo"]
    found_key, key_source = done["key"]
    desc = {
        "duration_s": round(mix.shape[-1] / sr, 2),
        "sample_rate": sr,
        "tempo_bpm": bpm,
        "beat_count": beat_count,
        "beats": beats,
        "meter": found_meter,
        "key": found_key,
        "key_source": key_source,
        "loudness_lufs": done["loudness"],
        "peak_dbfs": done["peak"],
    }
    activity = done["activity"]
    desc["summary"] = summary(desc, activity)
    return desc, activity


def warm_up() -> None:
    """Run describe once on four seconds of generated noise, a tone and clicks.

    The first call in a process pays for importing librosa's submodules, SciPy's filters and
    the resampler, and for loading the compiled (numba) beat tracker: about 2.5 s measured.
    The pipeline calls this on a background thread while the separator is busy, so the real
    describe starts warm. Four seconds is the shortest signal the 7-octave CQT accepts
    without a warning. Never raises: a failed warm-up only means describe starts cold.
    """
    try:
        sr, seconds = 44100, 4
        t = np.arange(sr * seconds, dtype=np.float32) / sr
        rng = np.random.default_rng(0)
        mono = (0.2 * np.sin(2 * np.pi * 220.0 * t) + 0.05 * rng.standard_normal(len(t))).astype(np.float32)
        mono[:: sr // 2] += 0.5  # clicks so the beat tracker has onsets to work on
        stereo = np.stack([mono, mono])
        describe(stereo, sr, {"a": stereo})
    except Exception:  # pragma: no cover - warm-up is best effort
        pass
