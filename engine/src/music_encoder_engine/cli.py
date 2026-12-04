"""Command line: `music-encoder-engine process <input> --out <dir> [--device ...] [--json]`."""

from __future__ import annotations

import argparse
import logging
import os
import sys
import time
import warnings
from pathlib import Path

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
    return parser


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
