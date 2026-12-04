"""Command line: `music-encoder-engine process <input> --out <dir> [--device ...] [--json]`
and `music-encoder-engine models [--json]` (see CONTRACT.md)."""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
import warnings
from pathlib import Path

from . import __version__
from .errors import EngineError
from .progress import Reporter
from .separation import DEFAULT_MODEL, REGISTRY


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="music-encoder-engine",
                                     description="Separate a track into stems and describe it.")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("process", help="decode, separate, describe")
    p.add_argument("input", type=Path, help="audio or video file ffmpeg can read")
    p.add_argument("--out", type=Path, required=True, help="output directory")
    p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    p.add_argument("--model", choices=sorted(REGISTRY), default=DEFAULT_MODEL)
    p.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")
    m = sub.add_parser("models", help="list the separators this engine can run")
    m.add_argument("--json", action="store_true", help="one JSON object on stdout")
    return parser


# Optional display fields copied from `separation.MODEL_INFO` when the engine has that table
# (name -> dict). Each is left out when absent or of the wrong type.
_DISPLAY_FIELDS = (("label", str), ("download_mb", (int, float)), ("licence", str))


def _display_info() -> dict:
    from . import separation

    info = getattr(separation, "MODEL_INFO", None)
    return info if isinstance(info, dict) else {}


def list_models() -> dict:
    """What `models --json` prints. Built from the separator registry, so a separator added
    there appears here (and in the app's model list) with no other change."""
    models = []
    display = _display_info()
    for name in REGISTRY:
        entry: dict = {"name": name, "default": name == DEFAULT_MODEL}
        try:
            separator = REGISTRY[name]()  # constructing never loads or downloads weights
            entry["sources"] = list(separator.sources)
            entry["uses_accelerator"] = bool(separator.uses_accelerator)
            entry["development_only"] = bool(getattr(separator, "development_only", False))
            entry["description"] = str(getattr(separator, "description", "") or "")
        except Exception as exc:  # one broken separator must not hide the others
            logging.getLogger(__name__).warning("could not inspect model %s: %s", name, exc)
            entry.update({"sources": None, "uses_accelerator": None, "development_only": False,
                          "description": "", "problem": str(exc)})
        meta = display.get(name)
        if isinstance(meta, dict):
            for key, kind in _DISPLAY_FIELDS:
                value = meta.get(key)
                if isinstance(value, kind) and not isinstance(value, bool):
                    entry[key] = value
            if meta.get("for_users") is False:
                entry["development_only"] = True
        models.append(entry)
    # Default first, then real models, then development-only ones; names break ties.
    models.sort(key=lambda e: (not e["default"], e["development_only"], e["name"]))
    return {"schema_version": 1, "engine": {"name": "music-encoder-engine", "version": __version__},
            "default": DEFAULT_MODEL, "models": models}


def print_models(as_json: bool) -> int:
    stream = _reserve_stdout_for_events() if as_json else sys.stdout
    try:
        listing = list_models()
        if as_json:
            print(json.dumps(listing, ensure_ascii=True), file=stream)
        else:
            for m in listing["models"]:
                tags = [t for t, on in (("default", m["default"]), ("development only", m["development_only"])) if on]
                suffix = f" ({', '.join(tags)})" if tags else ""
                parts = ", ".join(m["sources"]) if m["sources"] else "unknown parts"
                print(f"{m['name']}{suffix}: {parts}", file=stream)
        stream.flush()
        return 0
    finally:
        if as_json:
            stream.close()


def _reserve_stdout_for_events():
    """Return a text stream on the real stdout and point fd 1 / sys.stdout at stderr, so any
    print or native write from a library cannot corrupt the JSON event stream."""
    sys.stdout.flush()
    events_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return os.fdopen(events_fd, "w", encoding="utf-8", newline="\n", buffering=1)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)  # exits with code 2 on bad usage
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(name)s: %(message)s")
    warnings.simplefilter("default")
    if args.command == "models":
        return print_models(args.json)
    stream = _reserve_stdout_for_events() if args.json else sys.stdout
    reporter = Reporter(stream, args.json)

    from .pipeline import process

    t0 = time.perf_counter()
    try:
        result_path = process(args.input, args.out, args.device, args.model, reporter)
    except EngineError as exc:
        reporter.error(exc.stage or reporter.stage, exc.message, exc.error_type)
        print(f"error: {exc.message}", file=sys.stderr)
        return 1
    except Exception as exc:  # anything unexpected still ends the stream with an error event
        logging.exception("unexpected failure")
        reporter.error(reporter.stage, f"internal error: {exc}", "internal")
        return 1
    else:
        reporter.done(str(result_path), f"Finished in {time.perf_counter() - t0:.1f} s")
        return 0
    finally:
        if args.json:
            stream.close()


if __name__ == "__main__":
    sys.exit(main())
