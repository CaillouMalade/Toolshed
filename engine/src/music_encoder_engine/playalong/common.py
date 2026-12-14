"""What the three play-along commands share: reading a finished run folder, mixing some of its
stems, the beat grid, progress events with their own stages, and writing the result file.

A play-along result lives next to the stems, in `<run>/playalong/`, so it is kept, opened again
and deleted together with the track (CONTRACT.md, "Play along").
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import TextIO

import numpy as np

from .. import __version__
from ..errors import EngineError
from ..progress import Reporter

SCHEMA_VERSION = 1
FOLDER = "playalong"
ANALYSIS_SR = 22050

# Overall percent range of each stage of a play-along command (CONTRACT.md).
STAGES: dict[str, tuple[float, float]] = {
    "start": (0.0, 0.0),
    "fetch": (0.0, 10.0),  # lyrics only: the LRCLIB lookup
    "load_model": (10.0, 25.0),  # a first run downloads the model here
    "analyse": (25.0, 95.0),
    "write": (95.0, 99.0),
    "done": (100.0, 100.0),
}


class PlayAlongReporter(Reporter):
    """The progress stream of `process`, with the play-along stages."""

    def update(self, stage: str, fraction: float, message: str) -> None:
        lo, hi = STAGES[stage]
        pct = lo + (hi - lo) * min(max(fraction, 0.0), 1.0)
        self.percent = round(max(self.percent, pct), 1)
        self.stage = stage
        self._emit({"event": "progress", "stage": stage, "percent": self.percent, "message": message})


def make_reporter(stream: TextIO, json_mode: bool) -> PlayAlongReporter:
    return PlayAlongReporter(stream, json_mode)


@dataclass
class Run:
    """A finished run folder, as `process` wrote it."""

    dir: Path
    result: dict

    @property
    def stems(self) -> list[dict]:
        return list(self.result.get("stems") or [])

    @property
    def stem_names(self) -> list[str]:
        return [s["name"] for s in self.stems]

    @property
    def duration_s(self) -> float:
        return float(self.result.get("audio", {}).get("duration_s") or 0.0)

    @property
    def key(self) -> dict | None:
        return (self.result.get("description") or {}).get("key")

    @property
    def key_source(self) -> str | None:
        """What the run's key was read from: "pitched_parts" (engine 0.3.0 on), "mix", or None."""
        return (self.result.get("description") or {}).get("key_source")

    @property
    def tempo_bpm(self) -> float | None:
        return (self.result.get("description") or {}).get("tempo_bpm")

    def stem_path(self, name: str) -> Path:
        for s in self.stems:
            if s["name"] == name:
                return self.dir / s["path"]
        raise KeyError(name)

    def stem_present(self, name: str) -> bool:
        return any(s["name"] == name and s.get("present", True) for s in self.stems)

    @property
    def revision(self) -> str | None:
        return self.result.get("stem_revision") or ("legacy-edited" if self.result.get("edits") else None)

    def header(self, kind: str) -> dict:
        # Capture the revision at read time, even if repair races the analysis.
        revision = self.revision
        return header(kind) | ({"stem_revision": revision} if revision else {})

    def out_path(self, filename: str) -> Path:
        return self.dir / FOLDER / filename


def load_run(run_dir: Path) -> Run:
    """Read `<run>/result.json`; a clear `input` error when the folder is not a finished run."""
    path = Path(run_dir) / "result.json"
    try:
        result = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise EngineError(f"{run_dir} is not a finished run: it has no result.json", "input", "start") from None
    except (OSError, ValueError) as exc:
        raise EngineError(f"could not read {path}: {exc}", "input", "start") from exc
    if not isinstance(result, dict) or result.get("schema_version") != 1 or not result.get("stems"):
        raise EngineError(f"{path} is not a result this engine can read", "input", "start")
    run = Run(Path(run_dir), result)
    for s in run.stems:
        if not (run.dir / s["path"]).is_file():
            raise EngineError(f"the stem {s['name']} is missing from {run_dir}", "input", "start")
    return run


def load_mono(run: Run, names: list[str], sr: int = ANALYSIS_SR) -> np.ndarray:
    """The sum of the named stems, as one mono signal at `sr`."""
    import librosa

    from ..storage import read_part, stem_gain

    total: np.ndarray | None = None
    native_sr = None
    gain = stem_gain(run.result)  # 16-bit FLAC parts are stored at the run's gain (storage.py)
    for name in names:
        audio, native_sr = read_part(run.stem_path(name), gain)
        mono = audio.mean(axis=0)
        if total is None:
            total = mono.astype(np.float32)
        else:
            n = min(len(total), len(mono))
            total = total[:n] + mono[:n]
    if total is None:
        return np.zeros(0, np.float32)
    if native_sr != sr:
        total = librosa.resample(total, orig_sr=native_sr, target_sr=sr)
    return total.astype(np.float32)


def beat_times(mono: np.ndarray, sr: int = ANALYSIS_SR) -> list[float]:
    """Beat times in seconds from a mono mix (the same onset envelope as `describe.tempo`)."""
    import librosa

    from ..describe import TEMPO_HOP

    if len(mono) == 0 or not np.any(np.abs(mono) > 1e-6):
        return []
    envelope = librosa.onset.onset_strength(y=mono, sr=sr, hop_length=TEMPO_HOP)
    _, beats = librosa.beat.beat_track(onset_envelope=envelope, sr=sr, hop_length=TEMPO_HOP, units="time")
    return [round(float(b), 3) for b in np.asarray(beats, dtype=float)]


# The beats of a run are the same for chords, tab and drums: worked out once, kept next to their
# results, and used again while the stems are unchanged (same names, sizes and times), since v0.4.
BEATS_FILE = "beats.json"
BEATS_METHOD = "onset-strength+beat-track/1"


def _stems_signature(run: Run) -> list[list]:
    sig = []
    for name in run.stem_names:
        st = run.stem_path(name).stat()
        sig.append([name, st.st_size, st.st_mtime_ns])
    return sig


def run_beats(run: Run, mix: np.ndarray | None = None) -> list[float]:
    """`beat_times` of the mix of every stem, from `<run>/playalong/beats.json` when it was made
    from these same stems; otherwise worked out (from `mix` when the caller has read it already)
    and saved for the next command. A missing or unreadable file is never an error."""
    path = run.out_path(BEATS_FILE)
    try:
        sig = _stems_signature(run)
    except OSError:
        sig = None
    if sig is not None:
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if (isinstance(saved, dict) and saved.get("method") == BEATS_METHOD and saved.get("stems") == sig
                    and isinstance(saved.get("beats"), list)):
                return [float(b) for b in saved["beats"]]
        except (OSError, ValueError, TypeError):
            pass
    if mix is None:
        mix = load_mono(run, run.stem_names)
    beats = beat_times(mix)
    if sig is not None:
        try:
            write_json(path, {"method": BEATS_METHOD, "stems": sig, "beats": beats})
        except EngineError:
            pass
    return beats


def header(kind: str) -> dict:
    return {"schema_version": SCHEMA_VERSION, "kind": kind,
            "engine": {"name": "music-encoder-engine", "version": __version__}}


def write_json(path: Path, payload: dict) -> Path:
    """Write atomically (temporary file, then rename), so a reader never sees half a file."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".part", dir=path.parent)
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    except OSError as exc:
        raise EngineError(f"could not write {path}: {exc}", "io", "write") from exc
    return path.resolve()
