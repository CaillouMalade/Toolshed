"""Checks that result.json and the event stream follow CONTRACT.md. Used by the tests and by
scripts/e2e.py; returns a list of problems (empty = conforms)."""

from __future__ import annotations

import json
import re
from pathlib import Path

import soundfile as sf

EVENT_TYPES = {"progress", "done", "error"}
STAGES = ["start", "fetch", "decode", "load_model", "separate", "write", "describe", "done"]
ERROR_TYPES = {"input", "decode", "device", "model", "separation", "io", "internal", "network", "source"}
LINK_REASONS = {"network", "private", "unavailable", "age_restricted", "geo_blocked", "login_required", "drm",
                "drm_site", "unsupported", "live", "too_long", "not_found", "no_match", "collection",
                "rate_limited", "site_changed"}
STEM_FIELDS = {"name": str, "path": str, "present": bool, "energy_share": (int, float),
               "rms_dbfs": (int, float), "active_seconds": (int, float), "active_ranges": list}
NUMBER = (int, float)


def check_events(lines: list[str]) -> list[str]:
    problems: list[str] = []
    events = []
    for i, line in enumerate(lines):
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            problems.append(f"line {i} is not JSON: {line[:80]!r}")
    if problems or not events:
        return problems or ["no events"]
    last_pct, last_stage = -1.0, 0
    for i, ev in enumerate(events):
        for field, kind in (("event", str), ("stage", str), ("percent", NUMBER), ("message", str)):
            if not isinstance(ev.get(field), kind):
                problems.append(f"event {i} field {field} missing or wrong type")
        if ev.get("event") not in EVENT_TYPES:
            problems.append(f"event {i} unknown event type {ev.get('event')}")
        if ev.get("stage") not in STAGES:
            problems.append(f"event {i} unknown stage {ev.get('stage')}")
            continue
        pct = ev.get("percent", -1)
        if not 0 <= pct <= 100 or pct < last_pct:
            problems.append(f"event {i} percent {pct} out of range or decreasing")
        stage_idx = STAGES.index(ev["stage"])
        if ev.get("event") == "progress" and stage_idx < last_stage:
            problems.append(f"event {i} stage {ev['stage']} goes backwards")
        last_pct, last_stage = max(last_pct, pct), max(last_stage, stage_idx)
    final = events[-1]
    terminal = [e for e in events if e.get("event") in ("done", "error")]
    if len(terminal) != 1 or terminal[0] is not final:
        problems.append("there must be exactly one done/error event and it must be last")
    if final.get("event") == "done" and (final.get("percent") != 100 or not isinstance(final.get("result_path"), str)):
        problems.append("done event needs percent 100 and result_path")
    if final.get("event") == "error" and final.get("error_type") not in ERROR_TYPES:
        problems.append(f"error event has bad error_type {final.get('error_type')}")
    if final.get("event") == "error" and "reason" in final and final["reason"] not in LINK_REASONS:
        problems.append(f"error event has unknown reason {final.get('reason')}")
    return problems


def check_result(result_path: Path, check_files: bool = True) -> list[str]:
    problems: list[str] = []
    r = json.loads(Path(result_path).read_text(encoding="utf-8"))
    out_dir = Path(result_path).parent

    def need(obj, key, kind, where, nullable=False):
        value = obj.get(key) if isinstance(obj, dict) else None
        if value is None and nullable and isinstance(obj, dict) and key in obj:
            return None
        if not isinstance(value, kind) or (kind is NUMBER and isinstance(value, bool)):
            problems.append(f"{where}.{key} missing or not {kind}")
        return value

    if r.get("schema_version") != 1:
        problems.append("schema_version must be 1")
    need(r, "engine", dict, "")
    inp = need(r, "input", dict, "") or {}
    need(inp, "path", str, "input")
    if "link" in inp:
        link = need(inp, "link", dict, "input") or {}
        for k in ("url", "page_url", "site"):
            need(link, k, str, "input.link")
    audio = need(r, "audio", dict, "") or {}
    sr = need(audio, "sample_rate", int, "audio")
    channels = need(audio, "channels", int, "audio")
    num_samples = need(audio, "num_samples", int, "audio")
    need(audio, "duration_s", NUMBER, "audio")
    sep = need(r, "separator", dict, "") or {}
    need(sep, "name", str, "separator")
    # 16-bit FLAC at `stem_gain` (prototype, storage.py), else 32-bit float WAV
    flac = sep.get("format") == "flac"
    ext, subtype = (".flac", "PCM_16") if flac else (".wav", "FLOAT")
    if flac and not (isinstance(sep.get("stem_gain"), NUMBER) and 0 < sep["stem_gain"] <= 1):
        problems.append("separator.stem_gain must be a number in (0, 1] in a FLAC run")
    if flac and audio.get("sample_format") != "int16":
        problems.append("audio.sample_format must be int16 in a FLAC run")
    if sep.get("device") not in ("cuda", "mps", "cpu"):
        problems.append("separator.device must be cuda, mps or cpu")
    sources = need(sep, "sources", list, "separator") or []
    stems = need(r, "stems", list, "") or []
    edits = r.get("edits") or []
    if not isinstance(edits, list):
        problems.append("edits must be a list")
        edits = []
    names = [s.get("name") for s in stems]
    if not edits and names != sources:
        problems.append("stems order/names must equal separator.sources")
    if edits and names[: len(sources)] != sources and not set(sources) <= set(names):
        problems.append("after edits, stems must still hold every separator source")
    for e in edits:
        # previous_stems is null in an edit that can no longer be undone on its own (prototype:
        # rework.prune_history, "undoable": false)
        pruned = e.get("previous_stems") is None and e.get("undoable") is False
        for k, kind in (("id", int), ("action", str), ("part", str), ("label", str), ("previous_stems", list)):
            if not isinstance(e.get(k), kind) and not (k == "previous_stems" and pruned):
                problems.append(f"edit {e.get('id')}.{k} missing or wrong type")
        if e.get("action") not in ("redo", "split", "bleed"):
            problems.append(f"edit {e.get('id')}: unknown action {e.get('action')}")
    if "mix" in r:
        mix = need(r, "mix", dict, "") or {}
        if need(mix, "path", str, "mix") and check_files:
            wav = out_dir / mix["path"]
            if not wav.is_file():
                problems.append(f"missing mix file {wav}")
            else:
                info = sf.info(str(wav))
                if (info.samplerate, info.channels, info.frames) != (sr, channels, num_samples):
                    problems.append(f"{wav.name}: {info.samplerate} Hz {info.channels} ch {info.frames} frames")
    share_sum = 0.0
    for s in stems:
        for key, kind in STEM_FIELDS.items():
            if not isinstance(s.get(key), kind):
                problems.append(f"stem {s.get('name')}.{key} missing or wrong type")
        share_sum += s.get("energy_share", 0)
        ranges = s.get("active_ranges", [])
        prev_end = -1.0
        for rng in ranges:
            if len(rng) != 2 or not rng[0] < rng[1] or rng[0] < prev_end:
                problems.append(f"stem {s.get('name')} bad or overlapping range {rng}")
            prev_end = rng[1] if len(rng) == 2 else prev_end
        allowed = re.compile(rf"^stems/{re.escape(str(s.get('name')))}(\.e\d+)?\{ext}$" if edits
                             else rf"^stems/{re.escape(str(s.get('name')))}\{ext}$")
        if not allowed.match(str(s.get("path"))):
            problems.append(f"stem {s.get('name')} path should be stems/<name>{ext} "
                            f"(stems/<name>.e<N>{ext} after an edit)")
        if check_files:
            wav = out_dir / s.get("path", "")
            if not wav.is_file():
                problems.append(f"missing stem file {wav}")
            else:
                info = sf.info(str(wav))
                if (info.samplerate, info.channels, info.frames, info.subtype) != (sr, channels, num_samples, subtype):
                    problems.append(f"{wav.name}: {info.samplerate} Hz {info.channels} ch {info.frames} frames "
                                    f"{info.subtype}, expected {sr} Hz {channels} ch {num_samples} {subtype}")
    all_silent = all(s.get("energy_share") == 0 and s.get("rms_dbfs", 0) <= -120 for s in stems)
    if stems and abs(share_sum - 1) > 0.01 and not all_silent:  # all 0 when every stem is digital silence
        problems.append(f"energy shares sum to {share_sum}")
    desc = need(r, "description", dict, "") or {}
    need(desc, "duration_s", NUMBER, "description")
    need(desc, "sample_rate", int, "description")
    need(desc, "tempo_bpm", NUMBER, "description", nullable=True)
    need(desc, "beat_count", int, "description")
    key = need(desc, "key", dict, "description", nullable=True)
    if key:
        for k, kind in (("tonic", str), ("mode", str), ("label", str), ("correlation", NUMBER),
                        ("confidence", NUMBER), ("runner_up", dict)):
            need(key, k, kind, "description.key")
        if key.get("mode") not in ("major", "minor"):
            problems.append("key.mode must be major or minor")
        if not 0 <= key.get("confidence", -1) <= 1:
            problems.append("key.confidence must be within 0..1")
    beats = desc.get("beats")  # optional: results before engine 0.3.0 have none
    if beats is not None and (not isinstance(beats, list) or not all(
            isinstance(b, NUMBER) and not isinstance(b, bool) for b in beats) or beats != sorted(beats)):
        problems.append("description.beats must be an ascending list of numbers")
    meter = desc.get("meter")  # optional: results before engine 0.3.2 have none; null = unclear
    if meter is not None:
        if not isinstance(meter, dict) or meter.get("beats_per_bar") not in (3, 4)                 or meter.get("label") != f"{meter.get('beats_per_bar')}/4"                 or not isinstance(meter.get("confidence"), NUMBER) or not 0 <= meter["confidence"] <= 1                 or not isinstance(meter.get("first_downbeat_s"), NUMBER):
            problems.append("description.meter must be null or {beats_per_bar: 3|4, label, confidence 0..1, first_downbeat_s}")
    if desc.get("key_source") not in (None, "pitched_parts", "mix"):
        problems.append("description.key_source must be pitched_parts, mix or null")
    need(desc, "loudness_lufs", NUMBER, "description", nullable=True)
    need(desc, "peak_dbfs", NUMBER, "description")
    need(desc, "summary", str, "description")
    timings = need(r, "timings", dict, "") or {}
    for k in ("decode_s", "load_model_s", "separate_s", "write_s", "describe_s", "total_s"):
        need(timings, k, NUMBER, "timings")
    res = need(r, "resources", dict, "") or {}
    need(res, "peak_vram_mb", NUMBER, "resources", nullable=True)
    return problems


def check_models(listing: dict) -> list[str]:
    """Checks the object printed by `music-encoder-engine models --json`."""
    problems: list[str] = []
    if listing.get("schema_version") != 1:
        problems.append("schema_version must be 1")
    models = listing.get("models")
    if not isinstance(models, list) or not models:
        return problems + ["models must be a non-empty list"]
    names = [m.get("name") for m in models]
    if len(set(names)) != len(names) or not all(isinstance(n, str) and n for n in names):
        problems.append("model names must be unique non-empty strings")
    if listing.get("default") not in names:
        problems.append("default must name one of the models")
    if [m.get("name") for m in models if m.get("default") is True] != [listing.get("default")]:
        problems.append("exactly the default model must have default: true")
    if "default_cpu" in listing and listing["default_cpu"] not in names:
        problems.append("default_cpu must name one of the models")
    if "accelerator" in listing and listing["accelerator"] not in ("cuda", "mps", None):
        problems.append("accelerator must be \"cuda\", \"mps\" or null")
    if "note" in listing and not isinstance(listing["note"], str):
        problems.append("note must be a string")
    for m in models:
        sources = m.get("sources")
        if sources is not None and not (isinstance(sources, list) and all(isinstance(s, str) for s in sources)):
            problems.append(f"model {m.get('name')}.sources must be a list of strings or null")
        if not isinstance(m.get("development_only"), bool):
            problems.append(f"model {m.get('name')}.development_only must be a boolean")
        if not isinstance(m.get("description"), str):
            problems.append(f"model {m.get('name')}.description must be a string")
        for key, kind in (("label", str), ("licence", str), ("download_mb", (int, float))):
            if key in m and (not isinstance(m[key], kind) or isinstance(m[key], bool)):
                problems.append(f"model {m.get('name')}.{key} has the wrong type")
    return problems


def check_resolve(obj: dict) -> list[str]:
    """Checks the object printed by `resolve --json` or `search --json` (CONTRACT.md, Links)."""
    problems: list[str] = []
    if obj.get("schema_version") != 1:
        problems.append("schema_version must be 1")
    if obj.get("ok") is False:
        if obj.get("error_type") not in ERROR_TYPES:
            problems.append(f"bad error_type {obj.get('error_type')}")
        if obj.get("reason") is not None and obj.get("reason") not in LINK_REASONS:
            problems.append(f"unknown reason {obj.get('reason')}")
        if not isinstance(obj.get("message"), str) or not obj.get("message"):
            problems.append("message must be a non-empty string")
        return problems
    if obj.get("ok") is not True:
        return problems + ["ok must be true or false"]
    src = obj.get("source")
    if not (isinstance(src, dict) and isinstance(src.get("site"), str) and isinstance(src.get("name"), str)):
        problems.append("source must have site and name")
    kind = obj.get("kind")
    if kind == "track":
        for key in ("title", "page_url"):
            if not isinstance(obj.get(key), str) or not obj.get(key):
                problems.append(f"{key} must be a non-empty string")
        for key, kind_ in (("artist", str), ("duration_s", NUMBER), ("thumbnail_url", str), ("thumbnail_data", str)):
            if obj.get(key) is not None and (not isinstance(obj[key], kind_) or isinstance(obj[key], bool)):
                problems.append(f"{key} has the wrong type")
        if isinstance(obj.get("thumbnail_data"), str) and not obj["thumbnail_data"].startswith("data:image/"):
            problems.append("thumbnail_data must be a data:image/ URI")
        match = obj.get("match")
        if match is not None:
            best = match.get("best") if isinstance(match, dict) else None
            alts = match.get("alternatives") if isinstance(match, dict) else None
            if not isinstance(best, dict) or not isinstance(alts, list):
                problems.append("match needs best and alternatives")
            else:
                if best.get("url") != obj.get("page_url"):
                    problems.append("page_url must be the best match's url")
                for c in [best, *alts]:
                    if not isinstance(c.get("url"), str) or not isinstance(c.get("title"), str):
                        problems.append("every candidate needs url and title")
                    if c.get("confidence") not in ("high", "medium", "low"):
                        problems.append(f"bad confidence {c.get('confidence')}")
    elif kind == "search":
        results = obj.get("results")
        if not isinstance(obj.get("query"), str) or not isinstance(obj.get("total"), int):
            problems.append("search needs query and total")
        if not isinstance(results, list):
            problems.append("results must be a list")
        else:
            for r in results:
                if not isinstance(r.get("url"), str) or not isinstance(r.get("title"), str) or not isinstance(r.get("index"), int):
                    problems.append("every result needs index, title and url")
                if isinstance(r.get("thumbnail_data"), str) and not r["thumbnail_data"].startswith("data:image/"):
                    problems.append("thumbnail_data must be a data:image/ URI")
    elif kind == "choose_track":
        col = obj.get("collection")
        tracks = col.get("tracks") if isinstance(col, dict) else None
        if not isinstance(tracks, list) or not tracks:
            problems.append("collection.tracks must be a non-empty list")
        else:
            for t in tracks:
                if not isinstance(t.get("url"), str) or not isinstance(t.get("title"), str) or not isinstance(t.get("index"), int):
                    problems.append("every track needs index, title and url")
    else:
        problems.append(f"unknown kind {kind}")
    return problems
