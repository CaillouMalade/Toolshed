"""Change the parts of a finished run without separating the whole track again.

    music-encoder-engine rework <run folder> --redo PART --model M     M's estimate of PART replaces it
    music-encoder-engine rework <run folder> --split PART --model M    M runs on PART; what it finds goes
                                                                       to the parts of those names
    music-encoder-engine rework <run folder> --bleed PART --amount S   S < 0: less bleed, S > 0: more complete
    music-encoder-engine rework <run folder> --undo | --reset

The rules that make these safe to try (docs/justification/engine.md, section 15):

- **The parts add up to what they added up to before.** Whatever one part gains, the others
  lose, and the other way round, cell by cell of the spectrogram (`redistribute`). So a backing
  track made by muting a part never gets louder or quieter as a whole, and nothing disappears.
- **The first separation is never overwritten.** An edit writes new files
  (`stems/<part>.e<N>.wav`, or `.flac` in a FLAC run: storage.py) and points `result.json` at
  them; `edits` in `result.json` keeps, for each edit, the stem list as it was before, so
  `--undo` and `--reset` go back exactly.
- **Only what undo needs is kept**, in a FLAC run: the first
  separation (for `--reset`), the parts now, and the parts before the last change (for one
  `--undo`). The files of the steps in between are removed and their edits marked
  `"undoable": false`, so a long session of changes does not pile up a copy of every part at
  every step (UNDO_STEPS). A float WAV run (every song made before 0.5.0-beta.1) keeps every
  step, as v0.4.1 did, so v0.4.1 can still open and undo it.
- **Only what changed is computed.** A bleed change is a few seconds of arithmetic on the
  stems; a redo or a split runs one model, on the mix or on one part, never the whole run.
"""

from __future__ import annotations

import json
import logging
import os
import time
import uuid
from pathlib import Path

import numpy as np

from . import storage
from .describe import stem_activity, summary
from .errors import EngineError
from .progress import Reporter

log = logging.getLogger(__name__)

# Spectrogram used to decide, cell by cell, where moved sound goes. 4096 points at 44.1 kHz:
# 10.8 Hz bins (a bass note and its neighbour apart), 93 ms windows, a quarter-window hop.
N_FFT = 4096
HOP = 1024
# Long tracks are done in blocks so memory stays flat (about 16 MB per part and channel).
BLOCK = 1 << 20
MARGIN = 2 * N_FFT
EPS = 1e-12
# A part whose samples moved by less than this (-120 dBFS) keeps its file.
UNCHANGED = 1e-6
EDIT_FILE = storage.EDIT_FILE
# How many changes can be undone one after the other (their earlier parts stay on disk);
# `--reset` always works, since the first separation is never removed.
UNDO_STEPS = 1


# ---------- spectral helpers (pure: arrays in, arrays out) ----------

def gate(share):
    """How clearly a part owns a cell, from its share of the cell's energy (0..1): 0.5 at an
    even share, about 0.16 at 30 %, 0.84 at 70 %. Smooth, so a small change of the setting
    never switches sound on or off abruptly. Works on tensors and on numbers."""
    return share ** 2 / (share ** 2 + (1 - share) ** 2 + EPS)


def shares_of_others(energies, part: int):
    """Each other part's share of the cell's energy among the other parts (they sum to 1 in
    every cell). Where the others are all silent, an equal share each."""
    import torch

    others = [i for i in range(energies.shape[0]) if i != part]
    e = energies[others]
    total = e.sum(dim=0, keepdim=True)
    weights = torch.where(total > EPS, e / total.clamp_min(EPS), torch.full_like(e, 1.0 / len(others)))
    return others, weights


def redistribute(specs, part: int, delta):
    """Deltas for every part when `part` changes by `delta` (complex spectrogram): the others
    take `-delta` between them, in proportion to their energy in each cell. The deltas sum to
    zero in every cell."""
    import torch

    deltas = torch.zeros_like(specs)
    deltas[part] = delta
    if specs.shape[0] < 2:
        return deltas
    energies = specs.abs() ** 2
    others, weights = shares_of_others(energies, part)
    for k, i in enumerate(others):
        deltas[i] = -delta * weights[k]
    return deltas


def bleed_deltas(specs, part: int, amount: float):
    """`amount` in -1..1. Below 0 (less bleed): the part gives away, in each cell, up to
    `-amount` of the sound it does not clearly own (`1 - gate`); the others take it in
    proportion to their energy there. Above 0 (more complete): the part takes, in each cell,
    up to `amount` of the other parts' sound where it clearly owns the cell (`gate`).
    0 changes nothing."""
    import torch

    amount = float(max(-1.0, min(1.0, amount)))
    deltas = torch.zeros_like(specs)
    if amount == 0 or specs.shape[0] < 2:
        return deltas
    energies = specs.abs() ** 2
    share = energies[part] / (energies.sum(dim=0) + EPS)
    owns = gate(share)
    if amount < 0:
        return redistribute(specs, part, (-amount) * (1 - owns) * -specs[part])
    taken = amount * owns
    for i in range(specs.shape[0]):
        if i != part:
            deltas[i] = -taken * specs[i]
            deltas[part] += taken * specs[i]
    return deltas


def cellwise(signals: list[np.ndarray], fn) -> list[np.ndarray]:
    """Apply `fn` to the spectrograms of `signals` and return the time-domain *changes* it asks
    for, one per signal. `fn` takes a complex tensor shaped (signals, channels, bins, frames)
    and returns one of the same shape. Done in overlapping blocks: each block keeps only the
    samples whose windows lie inside it, so the result equals one pass over the whole track."""
    import torch

    channels, n = signals[0].shape
    window = torch.hann_window(N_FFT)
    out = [np.zeros((channels, n), dtype=np.float32) for _ in signals]
    for start in range(0, n, BLOCK):
        stop = min(n, start + BLOCK)
        lo, hi = max(0, start - MARGIN), min(n, stop + MARGIN)
        width = max(hi - lo, N_FFT)  # a very short track is padded with silence
        block = np.zeros((len(signals), channels, width), dtype=np.float32)
        for i, s in enumerate(signals):
            block[i, :, : hi - lo] = s[:, lo:hi]
        flat = torch.from_numpy(block.reshape(-1, width))
        spec = torch.stft(flat, N_FFT, HOP, window=window, return_complex=True)
        spec = spec.reshape(len(signals), channels, *spec.shape[-2:])
        deltas = fn(spec)
        back = torch.istft(deltas.reshape(-1, *spec.shape[-2:]), N_FFT, HOP, window=window, length=width)
        back = back.reshape(len(signals), channels, width).numpy()
        for i in range(len(signals)):
            out[i][:, start:stop] = back[i, :, start - lo: stop - lo]
    return out


# ---------- the run folder ----------

def _read_result(run_dir: Path) -> dict:
    path = run_dir / "result.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise EngineError(f"no result.json in {run_dir}: not a finished run", "input", "start") from None
    except (OSError, ValueError) as exc:
        raise EngineError(f"cannot read {path}: {exc}", "input", "start") from exc


def _write_result(run_dir: Path, result: dict) -> None:
    """Replace result.json in one step, so a run stopped half-way never leaves it broken."""
    path = run_dir / "result.json"
    tmp = run_dir / "result.json.tmp"
    try:
        tmp.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False), encoding="utf-8")
        os.replace(tmp, path)
    except (OSError, ValueError) as exc:
        raise EngineError(f"could not write result.json: {exc}", "io", "describe") from exc


def _safe_path(run_dir: Path, relative: str) -> Path:
    if not relative or "\\" in relative or relative.startswith("/") or ".." in relative.split("/"):
        raise EngineError(f"bad path in result.json: {relative!r}", "input", "decode")
    return run_dir / relative


def _referenced(result: dict) -> set[str]:
    paths = {s["path"] for s in result["stems"]}
    for edit in result.get("edits", []):
        paths.update(s["path"] for s in edit.get("previous_stems") or [])
    return paths


def prune_history(result: dict, keep: int | None = None) -> int:
    """Forget the parts before every change but the first (for `--reset`) and the last `keep`
    (for `--undo`): their `previous_stems` go and the edit is marked `"undoable": false`, so
    `remove_orphans` can delete files nothing needs. Returns how many edits were pruned."""
    keep = UNDO_STEPS if keep is None else keep
    edits = result.get("edits") or []
    pruned = 0
    for e in edits[1: max(1, len(edits) - keep)]:
        if e.get("previous_stems") is not None:
            e["previous_stems"] = None
            e["undoable"] = False
            pruned += 1
    return pruned


def remove_orphans(run_dir: Path, result: dict) -> list[str]:
    """Delete edit files nothing points to (left by a rework that was stopped before it wrote
    result.json, or by an undo). Never touches the first separation's files."""
    keep = _referenced(result)
    removed = []
    for f in storage.edit_files(run_dir / "stems"):
        rel = f"stems/{f.name}"
        if rel not in keep:
            try:
                f.unlink()
                removed.append(rel)
            except OSError as exc:
                log.warning("could not remove %s: %s", f, exc)
    return removed


def _load_stems(run_dir: Path, result: dict, reporter: Reporter) -> tuple[dict[str, np.ndarray], int]:
    stems: dict[str, np.ndarray] = {}
    sr = int(result["audio"]["sample_rate"])
    gain = storage.stem_gain(result)
    entries = result["stems"]
    for i, s in enumerate(entries):
        path = _safe_path(run_dir, s["path"])
        try:
            audio, rate = storage.read_part(path, gain)
        except Exception as exc:
            raise EngineError(f"cannot read the {s['name']} part ({path.name}): {exc}", "input", "decode") from exc
        if rate != sr:
            raise EngineError(f"{path.name} is at {rate} Hz, expected {sr} Hz", "input", "decode")
        stems[s["name"]] = audio
        reporter.update("decode", (i + 1) / (len(entries) + 1), f"Read the {s['name']} part")
    n = min(a.shape[1] for a in stems.values())
    return {k: v[:, :n] for k, v in stems.items()}, sr


def _load_mix(run_dir: Path, result: dict, stems: dict[str, np.ndarray]) -> tuple[np.ndarray, bool]:
    """The original mix when the run kept it (`mix.wav` since 2026-12-05, `mix.flac` in a FLAC
    run), else the sum of the parts. Returns (mix, is_original)."""
    n = next(iter(stems.values())).shape[1]
    mix_info = result.get("mix")
    if isinstance(mix_info, dict) and isinstance(mix_info.get("path"), str):
        path = _safe_path(run_dir, mix_info["path"])
        if path.is_file():
            audio, _ = storage.read_part(path, storage.mix_gain(result))
            if audio.shape[1] >= n:
                return audio[:, :n], True
    return np.sum(np.stack(list(stems.values())), axis=0), False


def next_edit_id(run_dir: Path, result: dict) -> int:
    used = [int(e.get("id", 0)) for e in result.get("edits", [])]
    for f in storage.edit_files(run_dir / "stems"):
        used.append(int(EDIT_FILE.match(f.name).group("id")))
    return max(used, default=0) + 1


# ---------- the actions ----------

PART_LABELS = {"other": "the rest"}


def _part_words(name: str) -> str:
    return PART_LABELS.get(name, f"the {name}")


def describe_action(action: str, part: str | None, model: str | None, amount: float | None,
                    target: str | None = None) -> str:
    """One short line for the list of changes, safe to display. (The app writes its own from
    the structured fields; this is for a reader of result.json.)"""
    words = _part_words(part or "")
    if action == "bleed":
        how = "less bleed" if (amount or 0) < 0 else "more complete"
        return f"{words.capitalize()}: {how} ({abs(amount or 0):.0%})"
    if action == "redo":
        return f"{words.capitalize()} redone with {model}"
    found = target or "parts"
    return f"{found.capitalize()} found in {words} with {model}"


def _first_download(model_name: str) -> bool:
    """Whether running `model_name` will download its weights first."""
    from .separation import weights_downloaded

    return weights_downloaded(model_name) is False


def _run_model(model_name: str, audio: np.ndarray, requested_device: str, reporter: Reporter):
    """Load `model_name` and separate `audio`, with the same download progress and
    out-of-memory fallback as `process`. Returns (stems, separator, device)."""
    import torch

    from .pipeline import _cpu_fallback, _release_gpu, _separate, resolve_device
    from .separation import REGISTRY, get_separator

    if model_name not in REGISTRY:
        raise EngineError(f"unknown model {model_name!r}", "model", "load_model")
    separator = get_separator(model_name)
    device = resolve_device(requested_device) if separator.uses_accelerator else "cpu"
    reporter.update("load_model", 0.0, f"Loading {separator.name} on {device}")
    separator.on_download = lambda fraction, message: reporter.update("load_model", 0.9 * fraction, message)
    out_of_memory = False
    try:
        separator.load(device)
    except torch.cuda.OutOfMemoryError:
        if requested_device != "auto" or device == "cpu":
            raise EngineError("GPU ran out of memory while loading the model", "device", "load_model") from None
        out_of_memory = True
    except EngineError:
        raise
    except Exception as exc:
        raise EngineError(f"could not load {model_name}: {exc}", "model", "load_model") from exc
    if out_of_memory:
        separator = _cpu_fallback(separator, False, reporter, "load_model")
        device = "cpu"
        _release_gpu()
    reporter.update("load_model", 1.0, f"{separator.name} ready")
    try:
        out, device, separator = _separate(separator, audio, device, requested_device, reporter)
    except EngineError:
        raise
    except Exception as exc:
        raise EngineError(f"separation failed: {exc}", "separation", "separate") from exc
    broken = [k for k, v in out.items() if not np.isfinite(v).all()]
    if broken:
        raise EngineError("the separator produced invalid audio (not-a-number samples) in: " + ", ".join(broken),
                          "separation", "separate")
    return out, separator, device


def _fit(audio: np.ndarray, n: int) -> np.ndarray:
    audio = audio[:, :n]
    if audio.shape[1] < n:
        audio = np.pad(audio, ((0, 0), (0, n - audio.shape[1])))
    return audio.astype(np.float32, copy=False)


def compute_redo(stems: dict[str, np.ndarray], part: str, new_part: np.ndarray) -> dict[str, np.ndarray]:
    """`part` becomes `new_part`; the difference is taken from (or given to) the other parts in
    proportion to their energy in each cell. Returns every changed part."""
    names = list(stems)
    p = names.index(part)
    n = stems[part].shape[1]
    diff = _fit(new_part, n) - stems[part]

    def fn(spec):
        # spec[:-1] are the parts, spec[-1] the change to `part`
        return _pad_last(redistribute(spec[:-1], p, spec[-1]))

    deltas = cellwise([*stems.values(), diff], fn)
    out = {name: stems[name] + deltas[i] for i, name in enumerate(names) if name != part}
    out[part] = _fit(new_part, n)  # exact: the part is the model's estimate
    return out


def _pad_last(deltas):
    """`cellwise` wants one result per input; the extra input (a change) gets none."""
    import torch

    return torch.cat([deltas, torch.zeros_like(deltas[:1])], dim=0)


def compute_bleed(stems: dict[str, np.ndarray], part: str, amount: float) -> dict[str, np.ndarray]:
    names = list(stems)
    p = names.index(part)
    deltas = cellwise(list(stems.values()), lambda spec: bleed_deltas(spec, p, amount))
    return {name: stems[name] + deltas[i] for i, name in enumerate(names)}


def split_targets(found: dict[str, np.ndarray], stems: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """What a split moves. A specialist (its instrument and `other`) moves its instrument, into
    the part of that name when the run has one. A whole-track model looking inside a part (a
    6-part model inside a 4-part run's `other`, for the piano and the guitar) moves only the
    instruments the run has no part for: what it finds of the drums, the bass or the vocals in
    `other` is bleed, which the bleed setting handles, and moving it would change parts the
    user did not ask to change."""
    if len(found) <= 2:
        return found
    return {k: v for k, v in found.items() if k == "other" or k not in stems}


def compute_split(stems: dict[str, np.ndarray], part: str, found: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """`found`: a model's output on `part` alone. Everything it found, except its `other`, moves
    from `part` to the part of the same name (added when the run has none). Returns every
    changed or added part, in the run's order then the new ones."""
    n = stems[part].shape[1]
    moved = {k: _fit(v, n) for k, v in found.items() if k not in ("other", part)}
    if not moved:
        raise EngineError(f"the model found nothing to move out of {part}", "input", "separate")
    out = {part: stems[part] - np.sum(np.stack(list(moved.values())), axis=0)}
    for k, v in moved.items():
        out[k] = (stems[k] + v) if k in stems else v
    return out


# ---------- one rework run ----------

def rework(run_dir: Path, action: str, reporter: Reporter, part: str | None = None, model: str | None = None,
           amount: float | None = None, requested_device: str = "auto") -> Path:
    """Apply one action to the run in `run_dir` and rewrite its result.json. See the module doc."""
    t0 = time.perf_counter()
    run_dir = Path(run_dir).resolve()
    result = _read_result(run_dir)
    edits: list[dict] = list(result.get("edits", []))
    names = [s["name"] for s in result["stems"]]
    reporter.update("start", 0.0, f"Changing the parts of {run_dir.name}")
    remove_orphans(run_dir, result)

    if action in ("undo", "reset"):
        if not edits:
            raise EngineError("nothing to undo: these are the parts as first separated", "input", "start")
        target = edits[0] if action == "reset" else edits[-1]
        if target.get("previous_stems") is None:
            raise EngineError("this change can no longer be undone on its own (only the last change is "
                              "kept for undo): go back to the first separation instead", "input", "start")
        result["stems"] = target["previous_stems"]
        result["edits"] = [] if action == "reset" else edits[:-1]
        return _finish(run_dir, result, reporter, t0, recompute=False)

    if part not in names:
        raise EngineError(f"this track has no part called {part!r} (it has: {', '.join(names)})", "input", "start")
    if action in ("redo", "split") and not model:
        raise EngineError(f"--{action} needs --model", "input", "start")

    # A new amount of bleed for the part whose bleed was just set replaces that setting
    # instead of adding to it: the setting is a position, not a number of nudges.
    replaced = None
    if (action == "bleed" and edits and edits[-1].get("action") == "bleed" and edits[-1].get("part") == part
            and edits[-1].get("previous_stems") is not None):
        replaced = edits.pop()
        result["stems"] = replaced["previous_stems"]
    if action == "bleed" and not amount:
        if replaced is None:
            raise EngineError("an amount of 0 changes nothing", "input", "start")
        result["edits"] = edits
        return _finish(run_dir, result, reporter, t0, recompute=False)

    previous = [dict(s) for s in result["stems"]]
    stems, sr = _load_stems(run_dir, result, reporter)
    mix, original = _load_mix(run_dir, result, stems)
    reporter.update("decode", 1.0, "Read the parts" + ("" if original else " (no original kept: using their sum)"))

    separator_name = None
    target = None
    first_download = False
    if action == "bleed":
        reporter.update("separate", 0.0, f"Moving the bleed of the {part}")
        changed = compute_bleed(stems, part, float(amount))
        reporter.update("separate", 1.0, "Done")
    elif action == "redo":
        first_download = _first_download(model)
        out, separator, _ = _run_model(model, mix, requested_device, reporter)
        if part not in out:
            raise EngineError(f"{model} has no {part} part (it outputs: {', '.join(out)})", "input", "separate")
        separator_name = separator.name
        changed = compute_redo(stems, part, out[part])
    elif action == "split":
        first_download = _first_download(model)
        out, separator, _ = _run_model(model, stems[part], requested_device, reporter)
        out = split_targets(out, stems)
        separator_name = separator.name
        changed = compute_split(stems, part, out)
        target = ", ".join(k for k in changed if k != part)
    else:
        raise EngineError(f"unknown action {action!r}", "input", "start")
    # Parts that hardly changed keep their file (a bleed move into a silent part, for example):
    # in a FLAC run, a change under half a 16-bit step would only write the same file again.
    unchanged = storage.unchanged_below(storage.run_format(result), storage.stem_gain(result))
    changed = {k: v for k, v in changed.items()
               if k not in stems or float(np.max(np.abs(v - stems[k]), initial=0.0)) > unchanged}
    if not changed:
        raise EngineError("this changed nothing audible in the parts", "input", "separate")

    edit_id = next_edit_id(run_dir, result)
    # The run's own format and gain: a float WAV run stays float WAV (storage.py).
    fmt = storage.run_format(result)
    ext = storage.suffix(fmt)
    gain = storage.stem_gain(result) if fmt == storage.FLAC else 1.0
    files = [f"stems/{name}.e{edit_id}{ext}" for name in changed]
    count = [0]

    def wrote(path: Path) -> None:
        count[0] += 1
        reporter.update("write", count[0] / len(changed), f"Wrote stems/{path.name}")

    try:
        storage.write_parts([(run_dir / rel, np.ascontiguousarray(audio, dtype=np.float32))
                             for rel, audio in zip(files, changed.values())], sr, fmt, gain, on_done=wrote)
    except Exception as exc:
        raise EngineError(f"could not write the changed parts: {exc}", "io", "write") from exc
    for rel, (name, audio) in zip(files, changed.items()):
        stems[name] = audio
        entry = next((s for s in result["stems"] if s["name"] == name), None)
        if entry is None:
            result["stems"].append({"name": name, "path": rel})
        else:
            entry["path"] = rel

    edits.append({
        "id": edit_id,
        "action": action,
        "part": part,
        "model": separator_name,
        "amount": float(amount) if action == "bleed" else None,
        "label": describe_action(action, part, separator_name, amount, target),
        "changed": list(changed),
        "files": files,
        "seconds": None,
        # The model's weights were downloaded first: `seconds` includes the download.
        "first_download": first_download,
        "previous_stems": previous,
    })
    result["edits"] = edits
    # Only in a FLAC run, which v0.4.1 cannot open anyway: an older song keeps its whole history,
    # exactly as v0.4.1 writes it (no null previous_stems it would not understand).
    if storage.run_format(result) == storage.FLAC:
        prune_history(result)
    return _finish(run_dir, result, reporter, t0, recompute=True, stems=stems, mix=mix, sr=sr)


def _finish(run_dir: Path, result: dict, reporter: Reporter, t0: float, recompute: bool,
            stems: dict | None = None, mix: np.ndarray | None = None, sr: int | None = None) -> Path:
    reporter.update("describe", 0.0, "Measuring the parts")
    if recompute:
        ordered = {s["name"]: stems[s["name"]] for s in result["stems"]}
        activity = stem_activity(mix, ordered, sr)
        paths = {s["name"]: s["path"] for s in result["stems"]}
        result["stems"] = [{"name": a["name"], "path": paths[a["name"]], **{k: a[k] for k in (
            "present", "energy_share", "rms_dbfs", "active_seconds", "active_ranges")}} for a in activity]
        result["edits"][-1]["seconds"] = round(time.perf_counter() - t0, 2)
    desc = result["description"]
    desc["summary"] = summary(desc, result["stems"])
    # Undo and reset also change the audio. Keep old notation on disk, never serve it.
    result["stem_revision"] = uuid.uuid4().hex
    _write_result(run_dir, result)
    removed = remove_orphans(run_dir, result)
    if removed:
        log.info("removed %s", ", ".join(removed))
    reporter.update("describe", 1.0, "Parts measured")
    return run_dir / "result.json"
