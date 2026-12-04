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
from .separation import CPU_DEFAULT_MODEL, DEFAULT_MODEL, REGISTRY, cuda_available


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="music-encoder-engine",
                                     description="Separate a track into stems and describe it.")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("process", help="decode, separate, describe")
    p.add_argument("input", type=Path, help="audio or video file ffmpeg can read")
    p.add_argument("--out", type=Path, required=True, help="output directory")
    p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    p.add_argument("--model", choices=sorted(REGISTRY), default=None,
                   help=f"separator (default: {DEFAULT_MODEL} with CUDA, {CPU_DEFAULT_MODEL} on the CPU)")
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
    # The default is the one `process` would pick on this machine with `--device auto`.
    has_cuda = cuda_available()
    default = DEFAULT_MODEL if has_cuda else CPU_DEFAULT_MODEL
    for name in REGISTRY:
        entry: dict = {"name": name, "default": name == default}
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
    listing = {"schema_version": 1, "engine": {"name": "music-encoder-engine", "version": __version__},
               "default": default, "default_cpu": CPU_DEFAULT_MODEL,
               "accelerator": "cuda" if has_cuda else None, "models": models}
    if default != DEFAULT_MODEL:
        listing["note"] = _cpu_default_note(display)
    return listing


def _cpu_default_note(display: dict) -> str:
    """Why the default is not DEFAULT_MODEL on this machine; shown as is by the app."""

    def shown(name: str) -> str:
        meta = display.get(name)
        label = meta.get("label") if isinstance(meta, dict) else None
        return label if isinstance(label, str) else name

    return (f"No CUDA graphics card was found, so the default is {shown(CPU_DEFAULT_MODEL)}. "
            f"{shown(DEFAULT_MODEL)} separates better but is very slow without one: measured on one "
            f"laptop processor, about 13 minutes for a 3-minute song against under a minute.")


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
    if not args.json and hasattr(sys.stdout, "reconfigure"):
        # Human mode into a file or pipe uses the console code page on Windows: a file name
        # outside it must not end the run with an encoding error.
        sys.stdout.reconfigure(errors="backslashreplace")
    if args.command == "models":
        return print_models(args.json)
    if args.device == "cpu":
        # Set before torch is imported: a CPU run then never creates a CUDA context (the
        # vendored attention code would query the GPU), so it also works with a broken driver.
        # "-1" and not "": on Windows an empty value deletes the variable instead of setting it.
        os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    stream = _reserve_stdout_for_events() if args.json else sys.stdout
    reporter = Reporter(stream, args.json)

    t0 = time.perf_counter()
    try:
        from .pipeline import process  # inside the try: a broken install still ends with an error event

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
