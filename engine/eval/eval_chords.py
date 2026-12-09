"""Chord accuracy benchmark: the app's own `chords` command against annotated songs, scored with
mir_eval (the MIREX chord metrics).

    uv run --group eval python eval/eval_chords.py stream   --sets rwc-htdemucs_6s [--method engine] \
        [--variants '[{"label": "v3", "options": {"v3": true}}]'] [--out eval/results/chords-<date>.json]
    uv run --group eval python eval/eval_chords.py prepare  --sets gs --limit 3
    uv run --group eval python eval/eval_chords.py sep      --sets rwc-htdemucs_6s --limit 3 [--min-free-gb 12]
    uv run --group eval python eval/eval_chords.py run      [--sets ...] [--method engine] \
        [--out eval/results/chords-<date>.json] [--workers 2]

Disk (since 2026-12-09, when the work folder had grown to 173 GB of WAV stems): `stream` is
the way to measure a whole set. It takes one song at a time: builds its run folder (separating
it when the set is separated), scores it, appends the scores to `<out>.partial.jsonl`, then
deletes that song's audio (`drop_audio`: the stems, the mix and the generated parts; the JSON
and .npz files stay). `prepare` and `sep` write audio and keep it, so they refuse more than
MAX_AUDIO_ITEMS songs; `run` scores run folders that still have their stems. Before anything
writes audio, `disk_guard` stops the script when the disk has less than MIN_FREE_DISK_GB free
or `$MUSIC_ENCODER_EVAL/work` holds more than MAX_WORK_GB. A separated song is written straight
into its run folder under work/chords-bench (no second copy of its stems).

Everything heavy lives outside the repository, under `$MUSIC_ENCODER_EVAL` (default
`~/.cache/music-encoder-eval`): the downloaded datasets and the run folders this script builds.
Only scores are written into the repository. How to rebuild every set from nothing is in
docs/justification/engine.md, section 24 ("The chord benchmark").

Sets (each item is a run folder like `process` writes, plus `reference.json`):

- `gs` GuitarSet `comp` takes (Xi et al. 2018, CC BY 4.0, Zenodo 3371780): 180 real
  recordings of an acoustic guitar playing chords, 6 players, 5 styles. The recording is the
  run's only stem, `guitar`. Reference: the "performed" chord annotation (what was played,
  Harte labels with sevenths, sus, slash chords...). Needs `guitarset/audio_mono-mic/*.wav` and
  `guitarset/annotation/*.jams`.
- `aam` Tiny AAM (Ostermann et al. 2023, CC BY 4.0, Zenodo 6771120): 20 songs of about two
  minutes built from real instrument samples (guitars, pianos, basses, winds, strings, drums),
  major and minor chords on the beat. `aam` uses the true instrument tracks as the stems (a
  perfect separation); `aam-htdemucs_6s` and `aam-bs_roformer_sw` use the app's real
  separation of the mix (run first with `process`, see section 24), so the difference between
  them is what stem bleed costs.
- `syn-*` generated songs (`playalong/testsignals.py`, never real songs): `syn-rich` (sevenths,
  sus, slash chords, changes pushed an eighth early), `syn-detuned` (the same, 40 cents sharp),
  `syn-power` (distorted power chords), `syn-walk` (a bass that moves: walking, runs,
  arpeggios, root and fifth, a pedal note; `walking_song`).
- `gs-walk` the GuitarSet takes again, with a generated bass line added as a `bass` stem: it
  follows the take's written lead sheet on the annotated beats and moves like `syn-walk`'s
  (the style cycles over the takes). Real guitar, a bass that leaves the root. In every other
  set the bass plays the chord's root on more than 99 % of the beats.
- `syn-walk-<model>`, `gs-walk-<model>`: the same songs mixed down and separated again by the
  app's real separation (`sep` action, then `prepare`), so the bass bleeds into the other
  stems; every third take of `gs-walk`.
- `rwc-<model>` RWC Popular (Goto et al. 2002, re-released 2026 under CC BY-NC 4.0, Zenodo
  17177919; annotations github.com/rwc-music/rwc-annotations, CC BY-NC 4.0): 100 real studio
  songs with chords, beats and the bass line (aligned MIDI), separated by the app. Non-commercial:
  used here only to measure, never to choose a setting and never shipped.

Every run folder gets its description from the engine's `describe` (key, tempo, beats), as
`process` does, so the chords see what they would see in the app.

Scores: mir_eval.chord `root`, `majmin`, `thirds`, `sevenths`, `mirex` and the segmentation
score (`seg`, 1 - max(over-, under-segmentation)), weighted by duration. Per set: pooled over
all its items (total right time / total scorable time) and the median item. `majmin` leaves
out reference chords that are neither major nor minor (sus, power, diminished...); `sevenths`
leaves out those outside maj, min, 7, maj7, min7; `N` in the reference counts (the right answer
is "no chord").
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import shutil
import statistics
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

ROOT = Path(os.environ.get("MUSIC_ENCODER_EVAL", Path.home() / ".cache" / "music-encoder-eval"))
WORK = ROOT / "work" / "chords-bench"
SR = 44100
MIN_FREE_DISK_GB = 50.0  # no audio is written with less free on the disk holding ROOT
MAX_WORK_GB = 10.0  # ... or with more than this under ROOT/work
MAX_AUDIO_ITEMS = 3  # songs `prepare` and `sep` may leave with their audio on disk
AUDIO_SUFFIXES = (".wav", ".flac", ".mp3")


class DiskGuardError(RuntimeError):
    """Not enough disk to write audio: the run stops (it is not one song's failure)."""


def dir_size_gb(path: Path) -> float:
    if not path.exists():
        return 0.0
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file()) / 2**30


def free_disk_gb(path: Path) -> float:
    while not path.exists() and path != path.parent:
        path = path.parent
    return shutil.disk_usage(path).free / 2**30


def disk_guard(what: str) -> None:
    """Raise DiskGuardError before `what` writes audio, when the disk is short or work/ too big."""
    free, work = free_disk_gb(ROOT), dir_size_gb(ROOT / "work")
    if free < MIN_FREE_DISK_GB:
        raise DiskGuardError(f"{what}: {free:.1f} GB free on the disk, under {MIN_FREE_DISK_GB:.0f} GB; nothing written")
    if work > MAX_WORK_GB:
        raise DiskGuardError(f"{what}: {ROOT / 'work'} holds {work:.1f} GB, over {MAX_WORK_GB:.0f} GB; nothing written")


def has_audio(run: Path) -> bool:
    return (run / "stems").is_dir() and any(f.suffix in AUDIO_SUFFIXES for f in (run / "stems").iterdir())


def drop_audio(path: Path) -> float:
    """Delete the audio files in a run folder (or one audio file) the eval made; the JSON and
    .npz files stay. Returns the GB freed."""
    files = [path] if path.is_file() else (list(path.rglob("*")) if path.is_dir() else [])
    freed = 0
    for f in files:
        if f.is_file() and f.suffix.lower() in AUDIO_SUFFIXES:
            freed += f.stat().st_size
            f.unlink()
    return freed / 2**30
METRICS = ("root", "majmin", "thirds", "sevenths", "mirex")
SYN_SONGS = 12

# --- labels -----------------------------------------------------------------------------------

# Engine quality -> Harte shorthand (the engine's vocabulary, chords.py QUALITIES).
HARTE = {"maj": "maj", "min": "min", "5": "(1,5)", "7": "7", "maj7": "maj7", "min7": "min7",
         "sus2": "sus2", "sus4": "sus4", "dim": "dim", "aug": "aug", "6": "maj6", "min6": "min6",
         "dim7": "dim7", "hdim7": "hdim7", "9": "9", "add9": "maj(9)", "maj6": "maj6",
         "minmaj7": "minmaj7"}
NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")


def to_harte(seg: dict) -> str:
    """An engine chord segment as a Harte label ("C:maj", "A:min/b3", "N")."""
    if seg.get("root") is None or seg.get("quality") is None:
        return "N"
    label = f"{NAMES[seg['root'] % 12]}:{HARTE[seg['quality']]}"
    bass = seg.get("bass")
    if bass is not None and bass % 12 != seg["root"] % 12:
        label += "/" + interval_name((bass - seg["root"]) % 12)
    return label


def interval_name(semitones: int) -> str:
    return ("1", "b2", "2", "b3", "3", "4", "b5", "5", "b6", "6", "b7", "7")[semitones % 12]


# --- scoring ----------------------------------------------------------------------------------

def score(ref: list[tuple[float, float, str]], est: list[dict]) -> dict:
    """mir_eval scores of one item: per metric (right seconds, scorable seconds), plus seg."""
    import mir_eval

    ref_int = np.array([[s, e] for s, e, _ in ref])
    ref_lab = [lab for _, _, lab in ref]
    est = sorted((c for c in est if c["end"] > c["start"] + 1e-6), key=lambda c: c["start"])
    if est:
        est_int, est_lab = contiguous(np.array([[c["start"], c["end"]] for c in est]), [to_harte(c) for c in est])
    else:
        est_int, est_lab = np.array([[ref_int.min(), ref_int.max()]]), ["N"]
    est_int, est_lab = mir_eval.util.adjust_intervals(est_int, est_lab, ref_int.min(), ref_int.max(),
                                                      mir_eval.chord.NO_CHORD, mir_eval.chord.NO_CHORD)
    est_int, est_lab = contiguous(est_int, est_lab)
    est_int[0, 0], est_int[-1, 1] = ref_int.min(), ref_int.max()
    intervals, r, e = mir_eval.util.merge_labeled_intervals(ref_int, ref_lab, est_int, est_lab)
    dur = mir_eval.util.intervals_to_durations(intervals)
    out = {}
    for m in METRICS:
        comp = np.asarray(getattr(mir_eval.chord, m)(r, e), dtype=float)
        ok = comp >= 0
        out[m] = [float(np.sum(comp[ok] * dur[ok])), float(np.sum(dur[ok]))]
    over = mir_eval.chord.overseg(ref_int, est_int)
    under = mir_eval.chord.underseg(ref_int, est_int)
    out["seg"] = float(min(over, under))
    return out


def contiguous(intervals: np.ndarray, labels: list[str]) -> tuple[np.ndarray, list[str]]:
    """Each interval starting where the one before ended, with no empty interval."""
    out, labs = [], []
    for (s, e), lab in zip(intervals, labels):
        if out:
            s = out[-1][1]
        if e > s + 1e-9:
            out.append([s, e])
            labs.append(lab)
    return np.array(out), labs


def summarise(rows: list[dict]) -> dict:
    out: dict = {"items": len(rows)}
    for m in METRICS:
        right = sum(r["scores"][m][0] for r in rows)
        total = sum(r["scores"][m][1] for r in rows)
        per = [r["scores"][m][0] / r["scores"][m][1] for r in rows if r["scores"][m][1] > 0]
        out[m] = {"pooled": round(right / total, 4) if total else None,
                  "median": round(statistics.median(per), 4) if per else None, "seconds": round(total, 1)}
    out["seg"] = {"median": round(statistics.median(r["scores"]["seg"] for r in rows), 4)} if rows else None
    return out


# --- run folders --------------------------------------------------------------------------------

def write_run(run: Path, stems: dict[str, np.ndarray], name: str, separator: str = "reference") -> None:
    """A run folder like `process` writes: stems (stereo float WAV) and result.json with the
    engine's own description."""
    from music_encoder_engine.decode import write_wav
    from music_encoder_engine.describe import describe

    disk_guard(f"writing {run.name}")

    n = max(len(x) for x in stems.values())
    stems = {k: np.pad(v, (0, n - len(v))).astype(np.float32) for k, v in stems.items()}
    mix = sum(stems.values())
    peak = float(np.max(np.abs(mix))) or 1.0
    gain = min(1.0, 0.95 / peak)
    stereo = {k: np.stack([v * gain, v * gain]) for k, v in stems.items()}
    mix2 = np.stack([mix * gain, mix * gain])
    desc, activity = describe(mix2, SR, stereo, parallel=False)
    (run / "stems").mkdir(parents=True, exist_ok=True)
    rows = []
    for (k, v), act in zip(stereo.items(), activity):
        write_wav(run / "stems" / f"{k}.wav", v, SR)
        rows.append({"name": k, "path": f"stems/{k}.wav"} | act)
    result = {
        "schema_version": 1, "engine": {"name": "music-encoder-engine", "version": "eval"},
        "input": {"path": name},
        "audio": {"sample_rate": SR, "channels": 2, "sample_format": "float32", "duration_s": n / SR, "num_samples": n},
        "separator": {"name": separator, "device": "cpu", "sources": list(stems)},
        "stems": rows, "description": desc,
    }
    (run / "result.json").write_text(json.dumps(result), encoding="utf-8")


def read_audio(path: Path) -> np.ndarray:
    """Mono float32 at 44.1 kHz from any file librosa reads (WAV, MP3)."""
    import librosa

    y, _ = librosa.load(str(path), sr=SR, mono=True)
    return y.astype(np.float32)


# GuitarSet ----------------------------------------------------------------------------------------

def gs_items() -> list[str]:
    ann = ROOT / "guitarset" / "annotation"
    return sorted(p.stem for p in ann.glob("*_comp.jams"))


def gs_rows(annotation: dict) -> list[dict]:
    data = annotation["data"]
    if isinstance(data, list):
        return data
    return [dict(zip(data.keys(), values)) for values in zip(*data.values())]


def prepare_gs(take: str) -> None:
    run = WORK / "gs" / take
    if (run / "reference.json").is_file() and has_audio(run):
        return
    j = json.loads((ROOT / "guitarset" / "annotation" / f"{take}.jams").read_text(encoding="utf-8"))
    chords = [a for a in j["annotations"] if a["namespace"] == "chord"]
    beats = [a for a in j["annotations"] if a["namespace"] == "beat_position"]
    performed, sheet = chords[-1], chords[0]
    ref = [(float(r["time"]), float(r["time"]) + float(r["duration"]), r["value"]) for r in gs_rows(performed)]
    leadsheet = [(float(r["time"]), float(r["time"]) + float(r["duration"]), r["value"]) for r in gs_rows(sheet)]
    beat_rows = gs_rows(beats[0]) if beats else []
    ref_beats = [float(r["time"]) for r in beat_rows]
    downbeats = [float(r["time"]) for r in beat_rows if int(r["value"]["position"]) == 1]
    key = next((gs_rows(a)[0]["value"] for a in j["annotations"] if a["namespace"] == "key_mode"), None)
    y = read_audio(ROOT / "guitarset" / "audio_mono-mic" / f"{take}_mic.wav")
    write_run(run, {"guitar": y}, take)
    (run / "reference.json").write_text(json.dumps({
        "chords": ref, "leadsheet": leadsheet, "beats": ref_beats, "downbeats": downbeats, "key": key,
        "style": re.match(r"[A-Za-z]+", take.split("_")[1]).group(0)}), encoding="utf-8")


WALK_STYLES = ("walk", "runs", "arp", "fifths")


def harte_tones(label: str) -> tuple[int, tuple[int, ...]] | None:
    """(root, intervals above it) of a Harte label, None for N or X."""
    import mir_eval

    root, bitmap, _ = mir_eval.chord.encode(label)
    if root < 0:
        return None
    ivs = tuple(int(i) for i in np.flatnonzero(bitmap))
    return int(root), ivs if 0 in ivs else (0, *ivs)


def prepare_gs_walk(take: str) -> None:
    """The take of `gs` with a bass line (`testsignals.moving_bass`) on its written chords."""
    from music_encoder_engine.playalong import testsignals as ts

    run = WORK / "gs-walk" / take
    if (run / "reference.json").is_file() and has_audio(run):
        return
    prepare_gs(take)
    ref = json.loads((WORK / "gs" / take / "reference.json").read_text(encoding="utf-8"))
    beats = ref["beats"]
    y = read_audio(ROOT / "guitarset" / "audio_mono-mic" / f"{take}_mic.wav")
    index = gs_items().index(take)
    style = WALK_STYLES[index % len(WALK_STYLES)]
    rng = np.random.default_rng(1000 + index)
    downs = {round(d, 3) for d in ref["downbeats"]}
    positions, pos = [], 0
    for b in beats:
        pos = 1 if round(b, 3) in downs else pos + 1
        positions.append(pos)

    def chord_at(t: float):
        for s, e, lab in ref["leadsheet"]:
            if s - 1e-3 <= t < e - 1e-3:
                return harte_tones(lab)
        return None

    line = ts.moving_bass([chord_at(b) for b in beats], style, rng, positions=positions)
    kind = "upright" if rng.random() < 0.5 else "pluck"
    bass = np.zeros(len(y), np.float32)
    step = float(np.median(np.diff(beats)))
    notes = []
    for at, length, m in line:
        i = int(at)
        nxt = beats[i + 1] if i + 1 < len(beats) else beats[i] + step
        start = beats[i] + (at - i) * (nxt - beats[i])
        seconds = length * (nxt - beats[i])
        ts.place(bass, ts.bass_note(m, seconds, kind, rng), start, SR)
        notes.append([round(start, 4), round(start + seconds, 4), int(m)])
    loud = np.abs(y) > 0.1 * np.max(np.abs(y))
    level = float(np.sqrt(np.mean(y[loud] ** 2))) if loud.any() else 0.1
    bass *= level / max(float(np.sqrt(np.mean(bass[np.abs(bass) > 1e-4] ** 2))), 1e-9)
    write_run(run, {"guitar": y, "bass": bass}, f"{take}+bass")
    (run / "reference.json").write_text(json.dumps(ref | {"bass_notes": notes, "bass_style": style}), encoding="utf-8")


# RWC Popular ---------------------------------------------------------------------------------------

def midi_tracks(path: Path) -> list[tuple[str, int | None, list[tuple[float, float, int]]]]:
    """(track name, first program, notes as (start s, end s, midi)) per track of a standard
    MIDI file, drums (channel 10) left out. Small on purpose: no MIDI package in the engine."""
    data = path.read_bytes()
    assert data[:4] == b"MThd"
    division = int.from_bytes(data[12:14], "big")
    pos = 14
    raw: list[tuple[str, int | None, list[tuple[int, int, int]]]] = []
    tempos: list[tuple[int, int]] = []
    while pos < len(data):
        length = int.from_bytes(data[pos + 4:pos + 8], "big")
        chunk, pos = data[pos + 8:pos + 8 + length], pos + 8 + length
        i, tick, status, name, program = 0, 0, 0, "", None
        on: dict[tuple[int, int], int] = {}
        notes: list[tuple[int, int, int]] = []
        while i < len(chunk):
            delta = 0
            while True:
                b = chunk[i]
                i += 1
                delta = (delta << 7) | (b & 0x7F)
                if b < 0x80:
                    break
            tick += delta
            if chunk[i] & 0x80:
                status = chunk[i]
                i += 1
            if status == 0xFF or status in (0xF0, 0xF7):
                kind = chunk[i] if status == 0xFF else None
                i += status == 0xFF
                n = 0
                while True:
                    b = chunk[i]
                    i += 1
                    n = (n << 7) | (b & 0x7F)
                    if b < 0x80:
                        break
                body, i = chunk[i:i + n], i + n
                if kind == 0x51:
                    tempos.append((tick, int.from_bytes(body, "big")))
                elif kind == 0x03 and not name:
                    name = body.decode("latin-1").strip()
                continue
            kind, channel = status & 0xF0, status & 0x0F
            if kind in (0xC0, 0xD0):
                if kind == 0xC0 and program is None:
                    program = chunk[i]
                i += 1
                continue
            a, b = chunk[i], chunk[i + 1]
            i += 2
            if channel == 9:
                continue
            if kind == 0x90 and b > 0:
                on.setdefault((channel, a), tick)
            elif kind == 0x80 or (kind == 0x90 and b == 0):
                start = on.pop((channel, a), None)
                if start is not None:
                    notes.append((start, tick, a))
        raw.append((name, program, notes))
    tempos = sorted(tempos) or [(0, 500000)]
    if tempos[0][0] > 0:
        tempos.insert(0, (0, 500000))
    ticks = np.array([t for t, _ in tempos])
    usec = np.array([u for _, u in tempos], dtype=float)
    at = np.concatenate([[0.0], np.cumsum(np.diff(ticks) * usec[:-1] / division / 1e6)])

    def seconds(tick: int) -> float:
        k = int(np.searchsorted(ticks, tick, side="right") - 1)
        return float(at[k] + (tick - ticks[k]) * usec[k] / division / 1e6)

    return [(name, program, [(seconds(a), seconds(b), n) for a, b, n in notes]) for name, program, notes in raw]


def rwc_items() -> list[str]:
    return sorted(p.stem for p in (ROOT / "rwc" / "rwc-annotations" / "01_annotations_preprocessed" / "chords"
                                   / "RWC-P").glob("RWC_P*.csv"))


def rwc_reference(track: str) -> dict:
    """Chords, beats, downbeats and the bass line (from the aligned MIDI) of an RWC Popular song."""
    ann = ROOT / "rwc" / "rwc-annotations" / "01_annotations_preprocessed"
    chords = []
    for line in (ann / "chords" / "RWC-P" / f"{track}.csv").read_text(encoding="utf-8").splitlines()[1:]:
        if line.strip():
            s, e, lab = line.split(";")
            chords.append([float(s), float(e), lab.strip()])
    beats, downs = [], []
    for line in (ann / "beats" / "RWC-P" / f"{track}.csv").read_text(encoding="utf-8").splitlines()[1:]:
        if line.strip():
            t, b = line.split(";")
            beats.append(float(t))
            if int(float(b)) == 1:
                downs.append(float(t))
    bass = []
    midi = ann / "MIDI_aligned" / "RWC-P" / f"{track}.mid"
    if midi.is_file():
        for name, program, notes in midi_tracks(midi):
            if "BASS" in name.upper() or (program is not None and 32 <= program <= 39):
                bass += [[round(s, 3), round(e, 3), int(n)] for s, e, n in notes]
    return {"chords": chords, "beats": beats, "downbeats": downs, "bass_notes": sorted(bass)}


# Separated again ------------------------------------------------------------------------------------

SEPARATED = ("syn-walk", "gs-walk", "rwc")  # sets that also exist as "<set>-<model>"
GS_WALK_SEPARATED = 3  # every third take of gs-walk is separated (60 takes)


def separated_items(base: str) -> list[str]:
    if base == "rwc":
        return rwc_items()
    if base == "gs-walk":
        return gs_items()[::GS_WALK_SEPARATED]
    return [f"{s:03d}" for s in range(SYN_WALK_SONGS)]


def free_commit_gb() -> float:
    """Free commit memory on Windows (what is left before the machine runs out); a large
    number elsewhere."""
    if sys.platform != "win32":
        return 1e9
    import ctypes

    class Status(ctypes.Structure):
        _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
            (n, ctypes.c_ulonglong) for n in ("total_phys", "avail_phys", "total_page", "avail_page",
                                              "total_virtual", "avail_virtual", "avail_extended")]

    st = Status()
    st.length = ctypes.sizeof(st)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))
    return st.avail_page / 2 ** 30


def legacy_separation(name: str, item: str) -> Path:
    """Where `separate` wrote before 2026-12-09 (then copied into work/chords-bench)."""
    return ROOT / "work" / name / item


def adopt_legacy(name: str, item: str) -> None:
    """Move (never copy) a separation left at its old place into its run folder."""
    old, run = legacy_separation(name, item), WORK / name / item
    if (old / "result.json").is_file() and not (run / "result.json").is_file():
        run.parent.mkdir(parents=True, exist_ok=True)
        if run.exists():
            shutil.rmtree(run)
        shutil.move(str(old), str(run))


def separate(base: str, item: str, model: str, min_free_gb: float = 0.0, gate_cmd: str | None = None) -> Path:
    """The app's real separation of one song, straight into its run folder
    work/chords-bench/<base>-<model>/<item>: `process` on the song's file (rwc) or on the sum of
    the true stems (the generated sets), so the parts carry the bleed a user's track has. The mix
    made for a generated song is temporary and deleted at once; so is `process`'s own mix.wav.
    One song at a time; waits while memory is short; stops when the disk is (disk_guard).
    Returns the temporary audio still to delete once the song is scored (the base run)."""
    import subprocess

    from music_encoder_engine.decode import load_wav, write_wav

    out = WORK / f"{base}-{model}" / item
    adopt_legacy(f"{base}-{model}", item)
    base_run = WORK / base / item
    if (out / "result.json").is_file() and has_audio(out):
        return base_run
    disk_guard(f"separating {item}")
    mix = None
    if base == "rwc":
        song = ROOT / "rwc" / "audio" / f"{item}.wav"
    else:
        mix = ROOT / "work" / f"{base}-mix" / f"{item}.wav"
        if not mix.is_file():
            total = None
            for f in sorted((base_run / "stems").glob("*.wav")):
                audio, sr = load_wav(f)
                total = audio if total is None else total + audio
            if total is None:
                raise FileNotFoundError(f"{base_run} has no stems to mix (prepare {base} first)")
            mix.parent.mkdir(parents=True, exist_ok=True)
            write_wav(mix, total, sr)
        song = mix
    while free_commit_gb() < min_free_gb or (gate_cmd and subprocess.run(gate_cmd, shell=True).returncode != 0):
        time.sleep(30)
    disk_guard(f"separating {item}")
    try:
        subprocess.run([sys.executable, "-m", "music_encoder_engine", "process", str(song), "--model", model,
                        "--out", str(out)], check=True, stdout=subprocess.DEVNULL)
    finally:
        if mix is not None:
            drop_audio(mix)
        drop_audio(out / "mix.wav")
    return base_run


def prepare_separated(base: str, item: str, model: str) -> None:
    """The run folder `separate` made, with the reference of the song it came from (written
    beside the stems; nothing is copied)."""
    run = WORK / f"{base}-{model}" / item
    adopt_legacy(f"{base}-{model}", item)
    if (run / "reference.json").is_file():
        return
    if not (run / "result.json").is_file():
        raise FileNotFoundError(f"{run} has no separation yet (the `stream` or `sep` action)")
    ref = rwc_reference(item) if base == "rwc" else json.loads((WORK / base / item / "reference.json").read_text(encoding="utf-8"))
    (run / "reference.json").write_text(json.dumps(ref), encoding="utf-8")


# AAM -----------------------------------------------------------------------------------------------

AAM_BASS = {"ElectricBass", "DoubleBassPizz", "DoubleBassArco", "OrganBass"}
AAM_GUITAR = {"AcousticGuitar", "ElectricGuitarClean", "ElectricGuitarCrunch", "ElectricGuitarLead",
              "Ukulele", "Balalaika"}
AAM_PIANO = {"Piano", "BrightPiano", "ElectricPiano"}


def aam_items() -> list[str]:
    return sorted(p.name.split("_")[0] for p in (ROOT / "tinyaam" / "audio-mixes-mp3").glob("*_mix.mp3"))


def aam_reference(track: str) -> dict:
    """Chords per beat from `<id>_beatinfo.arff`, the end from `<id>_segments.arff`."""
    ann = ROOT / "tinyaam" / "annotations"
    beats = []
    for line in (ann / f"{track}_beatinfo.arff").read_text(encoding="utf-8").splitlines():
        if line and line[0].isdigit():
            t, bar, quarter, chord = line.split(",", 3)
            beats.append((float(t), int(quarter), chord.strip().strip("'")))
    end = None
    for line in (ann / f"{track}_segments.arff").read_text(encoding="utf-8").splitlines():
        if "'end'" in line:
            end = float(line.split(",")[0])
    chords = []
    for i, (t, _, chord) in enumerate(beats):
        nxt = beats[i + 1][0] if i + 1 < len(beats) else end
        m = re.fullmatch(r"([A-G]#?)(maj|min)", chord)
        lab = f"{m.group(1)}:{m.group(2)}" if m else "N"
        if chords and chords[-1][2] == lab:
            chords[-1][1] = nxt
        else:
            chords.append([t, nxt, lab])
    return {"chords": chords, "beats": [b[0] for b in beats], "downbeats": [b[0] for b in beats if b[1] == 1]}


def prepare_aam(track: str, source: str) -> None:
    """`source` is "reference" (the instrument tracks as stems) or a model name (the run folder
    `process` wrote for the mix, under work/aam-<model>/<id>)."""
    name = "aam" if source == "reference" else f"aam-{source}"
    run = WORK / name / track
    if (run / "reference.json").is_file() and (source != "reference" or has_audio(run)):
        return
    if source == "reference":
        groups: dict[str, np.ndarray] = {}
        for f in sorted((ROOT / "tinyaam" / "audio-multitracks-mp3").glob(f"{track}_*.mp3")):
            inst = f.stem.split("_", 1)[1]
            stem = ("drums" if inst == "Drums" else "bass" if inst in AAM_BASS else "guitar" if inst in AAM_GUITAR
                    else "piano" if inst in AAM_PIANO else "other")
            y = read_audio(f)
            if stem in groups:
                n = max(len(groups[stem]), len(y))
                groups[stem] = np.pad(groups[stem], (0, n - len(groups[stem]))) + np.pad(y, (0, n - len(y)))
            else:
                groups[stem] = y
        write_run(run, groups, f"aam/{track}")
    else:
        adopt_legacy(name, track)  # `process` of the mix, moved into place (never copied)
        if not (run / "result.json").is_file():
            raise FileNotFoundError(f"{run} has no separation yet (section 24)")
        drop_audio(run / "mix.wav")
    (run / "reference.json").write_text(json.dumps(aam_reference(track)), encoding="utf-8")


# Generated -----------------------------------------------------------------------------------------

def prepare_syn(kind: str, seed: int) -> None:
    from music_encoder_engine.playalong import testsignals as ts

    run = WORK / f"syn-{kind}" / f"{seed:03d}"
    if (run / "reference.json").is_file() and has_audio(run):
        return
    if kind == "power":
        song = ts.power_song(seed + 300, duration=40.0)
        ref = [(s, e, f"{NAMES[r]}:(1,5)") for s, e, r, _ in song.chords]
    else:
        song = ts.rich_song(seed + (100 if kind == "rich" else 200), duration=40.0,
                            detune_cents=40.0 if kind == "detuned" else 0.0)
        ref = song.harte
    write_run(run, dict(song.parts), f"generated/{kind}/{seed}")
    (run / "reference.json").write_text(json.dumps({"chords": ref, "beats": song.beats, "downbeats": song.downbeats}),
                                        encoding="utf-8")


SYN_WALK = ("walk", "walk", "runs", "arp", "fifths", "pedal")
SYN_WALK_SONGS = 36


def prepare_syn_walk(seed: int) -> None:
    from music_encoder_engine.playalong import testsignals as ts

    run = WORK / "syn-walk" / f"{seed:03d}"
    if (run / "reference.json").is_file() and has_audio(run):
        return
    style = SYN_WALK[seed % len(SYN_WALK)]
    song = ts.walking_song(seed + 400, duration=40.0, style=style)
    write_run(run, dict(song.parts), f"generated/walk/{seed}")
    (run / "reference.json").write_text(json.dumps({
        "chords": song.harte, "beats": song.beats, "downbeats": song.downbeats, "bass_style": style,
        "bass_notes": [list(n) for n in song.notes["bass"]], "key": f"{song.key[0]}:{song.key[1]}"}), encoding="utf-8")


SETS = {
    "gs": lambda: [("gs", (t,)) for t in gs_items()],
    "aam": lambda: [("aam", (t, "reference")) for t in aam_items()],
    "aam-htdemucs_6s": lambda: [("aam", (t, "htdemucs_6s")) for t in aam_items()],
    "aam-bs_roformer_sw": lambda: [("aam", (t, "bs_roformer_sw")) for t in aam_items()],
    "syn-rich": lambda: [("syn", ("rich", s)) for s in range(SYN_SONGS)],
    "syn-detuned": lambda: [("syn", ("detuned", s)) for s in range(SYN_SONGS)],
    "syn-power": lambda: [("syn", ("power", s)) for s in range(SYN_SONGS)],
    "syn-walk": lambda: [("syn-walk", (s,)) for s in range(SYN_WALK_SONGS)],
    "gs-walk": lambda: [("gs-walk", (t,)) for t in gs_items()],
}
MODELS = ("htdemucs_6s", "bs_roformer_sw")
for _base in SEPARATED:
    for _model in MODELS:
        SETS[f"{_base}-{_model}"] = (lambda b=_base, m=_model: [("separated", (b, t, m)) for t in separated_items(b)])
PREPARE = {"gs": prepare_gs, "aam": prepare_aam, "syn": prepare_syn, "syn-walk": prepare_syn_walk,
           "gs-walk": prepare_gs_walk, "separated": prepare_separated}


def item_dir(set_name: str, args: tuple) -> Path:
    if len(args) == 3 and args[0] in SEPARATED:
        return WORK / set_name / args[1]
    if set_name.startswith(("gs", "aam")):
        return WORK / set_name / args[0]
    return WORK / set_name / f"{args[-1]:03d}"


def _prepare(kind: str, args: tuple) -> str:
    PREPARE[kind](*args)
    return f"{kind} {args}"


# --- methods ----------------------------------------------------------------------------------------

def method_engine(run: Path, options: dict) -> list[dict]:
    """The app's path: `chords` on the run folder, exactly as the command runs it."""
    from music_encoder_engine.playalong import common
    from music_encoder_engine.playalong.chords import run_chords

    from music_encoder_engine.playalong import chords

    options = dict(options)
    for name in [k for k in options if k.isupper()]:  # a module constant, for an A/B ("HEAR_WITHOUT_BASS")
        setattr(chords, name, options.pop(name))
    rep = common.make_reporter(io.StringIO(), True)
    return json.loads(Path(run_chords(run, rep, **options)).read_text(encoding="utf-8"))["chords"]


SHEET_SUFFIX = {"maj": "", "min": "m", "7": "7", "maj7": "maj7", "min7": "m7", "hdim7": "m7b5", "dim": "dim",
                "dim7": "dim7", "aug": "aug", "sus4": "sus4", "sus2": "sus2", "maj6": "6", "min6": "m6",
                "minmaj7": "m(maj7)", "9": "9", "(1,5)": "5", "(1)": "5", "1": "5", "5": "5"}


def sheet_text(ref: list, kind: str, duration: float, seed: int = 0) -> str:
    """A chord sheet a user could paste, made from a reference annotation: chord names, four to
    a line. `full`: every chord in order; `half`: only the chords of the song's first half (a
    sheet that writes the verse and chorus once); `noisy`: one chord in ten wrong (a fifth away)."""
    import mir_eval

    names = []
    for start, end, lab in ref:
        if lab in ("N", "X") or (kind == "half" and start > duration / 2):
            continue
        root_name, _, rest = lab.partition(":")
        shorthand, _, bass = (rest or "maj").partition("/")
        base = shorthand.split("(")[0] if not shorthand.startswith("(") else shorthand
        suffix = SHEET_SUFFIX.get(base, "")
        name = root_name + suffix
        if bass and mir_eval.chord.scale_degree_to_semitone(bass) % 12:
            root = mir_eval.chord.pitch_class_to_semitone(root_name)
            name += "/" + NAMES[(root + mir_eval.chord.scale_degree_to_semitone(bass)) % 12]
        if not names or names[-1] != name:
            names.append(name)
    if kind == "noisy":
        rng = np.random.default_rng(seed)
        for i in range(len(names)):
            if rng.random() < 0.1:
                m = re.match(r"([A-G][#b]?)(.*)", names[i])
                root = mir_eval.chord.pitch_class_to_semitone(m.group(1))
                names[i] = NAMES[(root + 7) % 12] + m.group(2).split("/")[0]
    return chr(10).join("  ".join(names[i:i + 4]) for i in range(0, len(names), 4))


def method_sheet(run: Path, options: dict) -> list[dict]:
    """"Paste chords": a sheet made from the reference (options: sheet = full, half, noisy;
    source = chords or leadsheet), lined up with the song by `chords --sheet`."""
    from music_encoder_engine.playalong import common
    from music_encoder_engine.playalong import sheet
    from music_encoder_engine.playalong.sheet import run_sheet

    for name in ("JUMP_PENALTY", "CHANGE_PENALTY", "KEEP_AS_WRITTEN", "NO_CHORD_SCORE"):  # tuning only
        if name.lower() in options:
            setattr(sheet, name, options[name.lower()])
    ref = json.loads((run / "reference.json").read_text(encoding="utf-8"))
    duration = json.loads((run / "result.json").read_text(encoding="utf-8"))["audio"]["duration_s"]
    text = sheet_text(ref[options.get("source", "chords")], options.get("sheet", "full"), duration,
                      seed=sum(map(ord, run.name)))
    path = run / "playalong" / "sheet-input.txt"
    path.parent.mkdir(exist_ok=True)
    path.write_text(text, encoding="utf-8")
    rep = common.make_reporter(io.StringIO(), True)
    out = json.loads(Path(run_sheet(run, path, rep)).read_text(encoding="utf-8"))
    return out["chords"]


def method_v040(run: Path, options: dict) -> list[dict]:
    """v0.4.0's chords (only while measuring the baseline: needs playalong/_chords_v040.py, the
    file as it was at v0.4.0, `git show v0.4.0:engine/src/music_encoder_engine/playalong/chords.py`)."""
    from music_encoder_engine.playalong import _chords_v040, common

    rep = common.make_reporter(io.StringIO(), True)
    return json.loads(Path(_chords_v040.run_chords(run, rep)).read_text(encoding="utf-8"))["chords"]


METHODS = {"engine": method_engine, "sheet": method_sheet, "v0.4.0": method_v040}


def evaluate(set_name: str, run_dir: str, method: str, options: dict, reference: str) -> dict:
    run = Path(run_dir)
    ref = json.loads((run / "reference.json").read_text(encoding="utf-8"))
    t0 = time.perf_counter()
    est = METHODS[method](run, options)
    took = time.perf_counter() - t0
    scores = score([tuple(c) for c in ref[reference]], est)
    return {"set": set_name, "item": run.name, "seconds": round(took, 2), "scores": scores,
            "style": ref.get("style"), "segments": len(est)}


def stream(set_names: list[str], method: str, variants: list[dict], reference: str, limit: int | None,
           out: Path | None, min_free_gb: float, gate_cmd: str | None) -> list[dict]:
    """One song at a time: build (and separate) its run folder, score every variant, append the
    rows to `<out>.partial.jsonl`, then delete the song's audio before the next one."""
    partial = (out or Path("chords-stream.json")).with_suffix(".partial.jsonl")
    rows: list[dict] = []
    for s in set_names:
        for kind, args in SETS[s]()[:limit]:
            run = item_dir(s, args)
            temporary = [run]
            try:
                if kind == "separated":
                    base, item, model = args
                    if base == "syn-walk":
                        prepare_syn_walk(int(item))
                    elif base == "gs-walk":
                        prepare_gs_walk(item)
                        temporary.append(WORK / "gs" / item)
                    temporary.append(separate(base, item, model, min_free_gb, gate_cmd))
                PREPARE[kind](*args)
                for v in variants:
                    row = evaluate(s, str(run), method, v["options"], reference) | {"variant": v["label"]}
                    rows.append(row)
                    with partial.open("a", encoding="utf-8") as fh:
                        fh.write(json.dumps(row) + "\n")
            except DiskGuardError:
                raise
            except Exception as exc:  # noqa: BLE001 - report and go on
                print("FAILED", s, run.name, repr(exc), file=sys.stderr, flush=True)
            finally:
                freed = sum(drop_audio(t) for t in temporary)
            print(f"{s} {run.name}: scored, {freed:.2f} GB of audio deleted", file=sys.stderr, flush=True)
    return rows


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("action", choices=["prepare", "run", "sep", "stream"])
    p.add_argument("--sets", nargs="+", default=["gs", "aam", "aam-htdemucs_6s", "aam-bs_roformer_sw",
                                                 "syn-rich", "syn-detuned", "syn-power"])
    p.add_argument("--method", default="engine", choices=sorted(METHODS))
    p.add_argument("--options", default="{}", help="JSON keyword arguments for the method")
    p.add_argument("--variants", default=None,
                   help='stream: a JSON list of {"label", "options"}, each scored on every song')
    p.add_argument("--reference", default="chords", help="which reference: chords, or leadsheet (gs)")
    p.add_argument("--workers", type=int, default=2)
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--out", type=Path, default=None)
    p.add_argument("--label", default=None, help="a name for this run in the output")
    p.add_argument("--min-free-gb", type=float, default=0.0,
                   help="sep: wait before each song while less commit memory than this is free")
    p.add_argument("--gate-cmd", default=None,
                   help="sep: a shell command run before each song, again every 30 s until it exits 0 "
                        "(a machine's own check that no other heavy job runs)")
    a = p.parse_args()
    if a.action in ("prepare", "sep"):
        n = sum(len(SETS[s]()[: a.limit]) for s in a.sets)
        if n > MAX_AUDIO_ITEMS:
            print(f"{a.action} keeps the audio of {n} songs; at most {MAX_AUDIO_ITEMS} (--limit), "
                  "or use `stream`, which deletes each song's audio once it is scored", file=sys.stderr)
            return 2
    if a.action == "stream":
        variants = json.loads(a.variants) if a.variants else [{"label": a.label, "options": json.loads(a.options)}]
        t0 = time.perf_counter()
        try:
            rows = stream(a.sets, a.method, variants, a.reference, a.limit, a.out, a.min_free_gb, a.gate_cmd)
        except DiskGuardError as exc:
            print("STOPPED", exc, file=sys.stderr)
            return 3
        by = {f"{v['label']}/{s}" if len(variants) > 1 else s:
              summarise([r for r in rows if r["set"] == s and r["variant"] == v["label"]])
              for v in variants for s in a.sets}
        result = {"label": a.label, "method": a.method, "variants": variants, "reference": a.reference,
                  "wall_s": round(time.perf_counter() - t0, 1), "sets": by, "items": rows}
        if a.out:
            a.out.parent.mkdir(parents=True, exist_ok=True)
            a.out.write_text(json.dumps(result, indent=1), encoding="utf-8")
        return 0
    if a.action == "sep":
        for s in a.sets:
            for i, (_, (base, item, model)) in enumerate(SETS[s]()[: a.limit]):
                t0 = time.perf_counter()
                try:
                    separate(base, item, model, a.min_free_gb, a.gate_cmd)
                except DiskGuardError as exc:
                    print("STOPPED", exc, file=sys.stderr)
                    return 3
                except Exception as exc:  # noqa: BLE001 - report and go on
                    print("FAILED", s, item, repr(exc), file=sys.stderr, flush=True)
                print(f"{s} {i + 1} {item} {time.perf_counter() - t0:.0f} s", file=sys.stderr, flush=True)
        return 0
    jobs = []
    for s in a.sets:
        items = SETS[s]()[: a.limit]
        jobs += [(s, kind, args) for kind, args in items]
    t0 = time.perf_counter()
    with ProcessPoolExecutor(a.workers) as pool:
        if a.action == "prepare":
            futures = [pool.submit(_prepare, kind, args) for _, kind, args in jobs]
            for i, f in enumerate(as_completed(futures)):
                try:
                    f.result()
                except Exception as exc:  # noqa: BLE001 - report and go on
                    print("FAILED", exc, file=sys.stderr)
                if i % 20 == 0:
                    print(f"{i + 1}/{len(futures)} prepared", file=sys.stderr)
            return 0
        options = json.loads(a.options)
        futures = {pool.submit(evaluate, s, str(item_dir(s, args)), a.method, options, a.reference): s
                   for s, kind, args in jobs if (item_dir(s, args) / "reference.json").is_file()}
        rows = []
        for f in as_completed(futures):
            try:
                rows.append(f.result())
            except Exception as exc:  # noqa: BLE001
                print("FAILED", futures[f], repr(exc), file=sys.stderr)
    rows.sort(key=lambda r: (r["set"], r["item"]))
    by_set = {s: summarise([r for r in rows if r["set"] == s]) for s in a.sets}
    if "gs" in a.sets:
        for style in sorted({r["style"] for r in rows if r["set"] == "gs"}):
            by_set[f"gs/{style}"] = summarise([r for r in rows if r["set"] == "gs" and r["style"] == style])
    out = {"label": a.label, "method": a.method, "options": options, "reference": a.reference,
           "wall_s": round(time.perf_counter() - t0, 1), "sets": by_set, "items": rows}
    print(f"{'set':22} {'n':>4} " + " ".join(f"{m:>9}" for m in METRICS) + "      seg")
    for s, v in by_set.items():
        if v["items"]:
            print(f"{s:22} {v['items']:>4} " + " ".join(f"{v[m]['pooled']:>9.3f}" if v[m]["pooled"] is not None
                                                        else f"{'-':>9}" for m in METRICS)
                  + f" {v['seg']['median']:>8.3f}")
    if a.out:
        a.out.parent.mkdir(parents=True, exist_ok=True)
        a.out.write_text(json.dumps(out, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
