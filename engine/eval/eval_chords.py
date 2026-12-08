"""Chord accuracy benchmark: the app's own `chords` command against annotated songs, scored with
mir_eval (the MIREX chord metrics).

    uv run --group eval python eval/eval_chords.py prepare  [--sets ...] [--workers 2]
    uv run --group eval python eval/eval_chords.py run      [--sets ...] [--method engine] \
        [--out eval/results/chords-<date>.json] [--workers 2]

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
  `syn-power` (distorted power chords).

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
    if (run / "reference.json").is_file():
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
    if (run / "reference.json").is_file():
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
        src = ROOT / "work" / f"aam-{source}" / track
        if not (src / "result.json").is_file():
            raise FileNotFoundError(f"{src} has no separation yet (section 24)")
        if run.exists():
            shutil.rmtree(run)
        shutil.copytree(src, run, ignore=shutil.ignore_patterns("mix.wav", "playalong"))
    (run / "reference.json").write_text(json.dumps(aam_reference(track)), encoding="utf-8")


# Generated -----------------------------------------------------------------------------------------

def prepare_syn(kind: str, seed: int) -> None:
    from music_encoder_engine.playalong import testsignals as ts

    run = WORK / f"syn-{kind}" / f"{seed:03d}"
    if (run / "reference.json").is_file():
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


SETS = {
    "gs": lambda: [("gs", (t,)) for t in gs_items()],
    "aam": lambda: [("aam", (t, "reference")) for t in aam_items()],
    "aam-htdemucs_6s": lambda: [("aam", (t, "htdemucs_6s")) for t in aam_items()],
    "aam-bs_roformer_sw": lambda: [("aam", (t, "bs_roformer_sw")) for t in aam_items()],
    "syn-rich": lambda: [("syn", ("rich", s)) for s in range(SYN_SONGS)],
    "syn-detuned": lambda: [("syn", ("detuned", s)) for s in range(SYN_SONGS)],
    "syn-power": lambda: [("syn", ("power", s)) for s in range(SYN_SONGS)],
}
PREPARE = {"gs": prepare_gs, "aam": prepare_aam, "syn": prepare_syn}


def item_dir(set_name: str, args: tuple) -> Path:
    if set_name == "gs":
        return WORK / "gs" / args[0]
    if set_name.startswith("aam"):
        return WORK / set_name / args[0]
    return WORK / set_name / f"{args[1]:03d}"


def _prepare(kind: str, args: tuple) -> str:
    PREPARE[kind](*args)
    return f"{kind} {args}"


# --- methods ----------------------------------------------------------------------------------------

def method_engine(run: Path, options: dict) -> list[dict]:
    """The app's path: `chords` on the run folder, exactly as the command runs it."""
    from music_encoder_engine.playalong import common
    from music_encoder_engine.playalong.chords import run_chords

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


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("action", choices=["prepare", "run"])
    p.add_argument("--sets", nargs="+", default=["gs", "aam", "aam-htdemucs_6s", "aam-bs_roformer_sw",
                                                 "syn-rich", "syn-detuned", "syn-power"])
    p.add_argument("--method", default="engine", choices=sorted(METHODS))
    p.add_argument("--options", default="{}", help="JSON keyword arguments for the method")
    p.add_argument("--reference", default="chords", help="which reference: chords, or leadsheet (gs)")
    p.add_argument("--workers", type=int, default=2)
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--out", type=Path, default=None)
    p.add_argument("--label", default=None, help="a name for this run in the output")
    a = p.parse_args()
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
