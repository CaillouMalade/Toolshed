"""How a run keeps its audio on disk: the parts, the original and the rework edits.

Prototype (branch proto-storage, 2026-12-09; docs/ideas/STORAGE.md, "Prototype"). New runs keep
every audio file as **16-bit FLAC**, as the Android build does: one gain per run
(`separator.stem_gain` in result.json) scales the parts so the loudest sample of any part or of
the original fits under full scale, and every reader divides it back out, so what the app plays
and what the analysis reads is at the track's level. One gain for the whole run, never one per
part, so the parts still add up to the mix exactly as well as the float parts did.

Runs made before keep their 32-bit float WAV files and still open: `read_part` reads either,
and a run with no `stem_gain` has a gain of 1. A rework writes the run's own format, so an old
run never ends up with a mix of the two.

`MUSIC_ENCODER_STEM_FORMAT=wav` makes new runs float WAV again (for measuring, and as a way
back while this is a prototype).
"""

from __future__ import annotations

import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import soundfile as sf

log = logging.getLogger(__name__)

FORMAT_ENV = "MUSIC_ENCODER_STEM_FORMAT"
FLAC = "flac"
WAV = "wav"
# The loudest sample after the gain: a hair under full scale, as on Android (sep/pipeline.rs).
HEADROOM = 0.999
# FLAC writing runs in a few threads (libsndfile releases the GIL while it encodes).
WRITE_THREADS = 4
# An edit file: stems/<part>.e<N>.wav or .flac.
EDIT_FILE = re.compile(r"^(?P<name>.+)\.e(?P<id>\d+)\.(?:wav|flac)$")
AUDIO_SUFFIXES = (".wav", ".flac")


def new_run_format() -> str:
    """The format new runs are written in: FLAC unless MUSIC_ENCODER_STEM_FORMAT=wav."""
    return WAV if os.environ.get(FORMAT_ENV, "").strip().lower() == WAV else FLAC


def run_format(result: dict) -> str:
    """The format a finished run keeps its parts in (`separator.format`; float WAV before)."""
    return FLAC if (result.get("separator") or {}).get("format") == FLAC else WAV


def suffix(fmt: str) -> str:
    return ".flac" if fmt == FLAC else ".wav"


def gain_for(*arrays: np.ndarray) -> float:
    """The run's gain: 1 when every sample already fits, else what brings the loudest to HEADROOM."""
    peak = max((float(np.max(np.abs(a), initial=0.0)) for a in arrays), default=0.0)
    return HEADROOM / peak if peak > HEADROOM else 1.0


def stem_gain(result: dict) -> float:
    """The gain the parts are stored at (1 for float WAV runs and runs made before)."""
    g = (result.get("separator") or {}).get("stem_gain")
    return float(g) if isinstance(g, (int, float)) and not isinstance(g, bool) and g > 0 else 1.0


def mix_gain(result: dict) -> float:
    """The gain the kept original is stored at: `mix.gain` when it has its own (an original shared
    with an earlier version of the song), else the parts'."""
    g = (result.get("mix") or {}).get("gain")
    return float(g) if isinstance(g, (int, float)) and not isinstance(g, bool) and g > 0 else stem_gain(result)


def to_int16(audio: np.ndarray, gain: float) -> tuple[np.ndarray, int]:
    """(channels, samples) float at the track's level -> (samples, channels) int16 at `gain`,
    rounded, as Android's `to_i16` (full scale 32768). Also returns how many samples clipped."""
    # float32 is exact enough here (24-bit mantissa for 16-bit steps) and halves the memory of
    # the float64 copy each writer thread would otherwise make.
    scaled = np.rint(np.asarray(audio, dtype=np.float32).T * np.float32(gain * 32768.0))
    clipped = int(np.count_nonzero((scaled > 32767) | (scaled < -32768)))
    return np.clip(scaled, -32768, 32767).astype(np.int16), clipped


def unchanged_below(fmt: str, gain: float) -> float:
    """A change smaller than this leaves a stored part as it is: half a 16-bit step at the run's
    gain in a FLAC run (it would round to the same file), else -120 dBFS."""
    return max(1e-6, 0.5 / (32768.0 * gain)) if fmt == FLAC else 1e-6


def write_part(path: Path, audio: np.ndarray, sample_rate: int, fmt: str, gain: float = 1.0) -> int:
    """Write one (channels, samples) float32 signal at the track's level. FLAC: 16-bit at `gain`.
    WAV: 32-bit float as it is (`gain` must be 1). Returns the number of clipped samples."""
    if fmt == FLAC:
        ints, clipped = to_int16(audio, gain)
        if clipped:
            log.warning("%s: %d samples clipped at 16 bits", Path(path).name, clipped)
        tmp = Path(str(path) + ".tmp")
        sf.write(str(tmp), ints, sample_rate, subtype="PCM_16", format="FLAC")
        os.replace(tmp, path)
        return clipped
    sf.write(str(path), np.ascontiguousarray(np.asarray(audio, dtype=np.float32).T), sample_rate,
             subtype="FLOAT", format="WAV")
    return 0


def write_parts(jobs: list[tuple[Path, np.ndarray]], sample_rate: int, fmt: str, gain: float,
                on_done=None) -> int:
    """`write_part` for several files, FLAC in a few threads. `on_done(path)` after each, in the
    order they finish. Returns the clipped samples over all files."""
    if fmt != FLAC or len(jobs) < 2:
        total = 0
        for path, audio in jobs:
            total += write_part(path, audio, sample_rate, fmt, gain)
            if on_done:
                on_done(path)
        return total
    total = 0
    with ThreadPoolExecutor(max_workers=min(WRITE_THREADS, len(jobs))) as pool:
        futures = {pool.submit(write_part, path, audio, sample_rate, fmt, gain): path for path, audio in jobs}
        for future, path in futures.items():
            total += future.result()
            if on_done:
                on_done(path)
    return total


def read_part(path: Path, gain: float = 1.0) -> tuple[np.ndarray, int]:
    """Read a part or an original, WAV or FLAC, at the track's level: (channels, samples)
    float32 and the sample rate. `gain` is the one it was stored at."""
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    audio = np.ascontiguousarray(data.T)
    if gain != 1.0:
        audio *= np.float32(1.0 / gain)
    return audio, int(sr)


def edit_files(stems_dir: Path) -> list[Path]:
    """The rework edit files in a run's stems folder, both formats."""
    if not stems_dir.is_dir():
        return []
    return sorted(f for f in stems_dir.iterdir() if f.is_file() and EDIT_FILE.match(f.name))


def kept_original_of(path: Path) -> tuple[Path, dict] | None:
    """When `path` is the original another run kept (its `mix.path`), that run's folder and
    result: a song separated again from it ("Try the other model"). Else None."""
    import json

    path = Path(path)
    result_path = path.parent / "result.json"
    if not result_path.is_file():
        return None
    try:
        result = json.loads(result_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    mix = (result.get("mix") or {}).get("path") if isinstance(result, dict) else None
    if isinstance(mix, str) and mix == path.name:
        return path.parent, result
    return None


def link_or_copy(source: Path, dest: Path) -> str:
    """Put `source` at `dest` as a hard link (both folders stay complete; deleting either keeps
    the other's file), or a copy where the file system cannot link. Returns "link" or "copy"."""
    import shutil

    try:
        os.link(source, dest)
        return "link"
    except OSError as exc:
        log.info("could not hard-link %s (%s): copying it", source.name, exc)
        shutil.copyfile(source, dest)
        return "copy"
