"""Command line (see CONTRACT.md):

    music-encoder-engine process <file-or-link> --out <dir> [--device ...] [--model ...] [--json]
    music-encoder-engine rework <run folder> (--redo PART --model M | --split PART --model M |
                                              --bleed PART --amount S | --undo | --reset) [--json]
    music-encoder-engine models [--json]
    music-encoder-engine resolve <link> [--json] [--no-thumbnails]
    music-encoder-engine search <artist or title> [--json] [--limit N] [--no-thumbnails]
    music-encoder-engine version [--json]
    music-encoder-engine chords <run-dir> [--sheet FILE] [--model none|chordnet] [--v3|--no-v3] [--json]
    music-encoder-engine tab <run-dir> --part guitar|bass [--json]
    music-encoder-engine lyrics <run-dir> [--artist A] [--title T] [--source auto|lrclib|transcribe] [--device ...] [--json]

`resolve`, `search`, `version` and `models` never import PyTorch, so they answer in about a second
(`models` reads the separators' catalogue and asks the NVIDIA driver directly).
`chords`, `tab` and `lyrics` (play along) work on a folder `process` has finished."""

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

# The separators import PyTorch (2 to 5 s, 500 MB): only `process` and `rework` load them (their
# --model choices come from the registry). `models` lists them from a catalogue without it.
_SEPARATION_COMMANDS = ("process", "rework")


def build_parser(with_models: bool = True) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="music-encoder-engine",
                                     description="Separate a track into stems and describe it.")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("process", help="[fetch,] decode, separate, describe")
    p.add_argument("input", help="audio or video file ffmpeg can read, or a link (YouTube, Deezer, SoundCloud...)")
    p.add_argument("--out", type=Path, required=True, help="output directory")
    p.add_argument("--device", choices=["auto", "cuda", "mps", "cpu"], default="auto",
                   help="auto: CUDA, else the Apple GPU (mps), else the processor")
    if with_models:
        from .separation import CPU_DEFAULT_MODEL, DEFAULT_MODEL, REGISTRY

        p.add_argument("--model", choices=sorted(REGISTRY), default=None,
                       help=f"separator (default: {DEFAULT_MODEL} with CUDA, {CPU_DEFAULT_MODEL} on the CPU)")
    else:
        p.add_argument("--model", default=None, help="separator (see the models command)")
    p.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")
    w = sub.add_parser("rework", help="change the parts of a finished run: redo one with another model, "
                                      "split one with a specialist, less bleed or more complete, undo")
    w.add_argument("run", type=Path, help="the run folder (the --out of process)")
    action = w.add_mutually_exclusive_group(required=True)
    action.add_argument("--redo", metavar="PART", help="replace PART with --model's estimate of it, from the mix")
    action.add_argument("--split", metavar="PART", help="run --model on PART; what it finds moves to the parts of those names")
    action.add_argument("--bleed", metavar="PART", help="move sound in or out of PART: --amount below 0 less bleed, above 0 more complete")
    action.add_argument("--undo", action="store_true", help="go back one change")
    action.add_argument("--reset", action="store_true", help="back to the parts as first separated")
    if with_models:
        from .separation import REGISTRY

        w.add_argument("--model", choices=sorted(REGISTRY), default=None)
    else:
        w.add_argument("--model", default=None)
    w.add_argument("--amount", type=float, default=None, help="-1 to 1, for --bleed")
    w.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    w.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")
    m = sub.add_parser("models", help="list the separators this engine can run")
    m.add_argument("--json", action="store_true", help="one JSON object on stdout")
    r = sub.add_parser("resolve", help="what a link would fetch (title, artist, duration, matched page), "
                                       "without downloading")
    r.add_argument("link", help="a Deezer, YouTube, YouTube Music, SoundCloud or Bandcamp link (or any page yt-dlp reads)")
    r.add_argument("--json", action="store_true", help="one JSON object on stdout")
    r.add_argument("--no-thumbnails", action="store_true", help="do not embed thumbnails as data: URIs")
    s = sub.add_parser("search", help="find a song by artist or title (Deezer), without downloading")
    s.add_argument("query", nargs="+", help="words of the artist's name, the title, or both")
    s.add_argument("--json", action="store_true", help="one JSON object on stdout")
    s.add_argument("--limit", type=int, default=10, help="how many results (1 to 25, default 10)")
    s.add_argument("--no-thumbnails", action="store_true", help="do not embed album covers as data: URIs")
    v = sub.add_parser("version", help="versions of the engine and of yt-dlp")
    v.add_argument("--json", action="store_true", help="one JSON object on stdout")
    add_playalong_commands(sub)
    return parser


def add_playalong_commands(sub) -> None:
    """`chords`, `tab`, `drums` and `lyrics`: play-along results for a finished run (CONTRACT.md)."""
    c = sub.add_parser("chords", help="the chords of a separated track, synced to it")
    c.add_argument("run_dir", type=Path, help="a folder `process` has finished")
    c.add_argument("--sheet", type=Path, default=None, metavar="FILE",
                   help="a chord sheet (text): line its chords up with the song instead (chord-sheet.json)")
    c.add_argument("--model", choices=["none", "chordnet"], default="none",
                   help="chordnet: also listen with a learned chord model (27.5 MB download on first use; "
                        "personal use only, see THIRD_PARTY_NOTICES.md)")
    c.add_argument("--v3", action=argparse.BooleanOptionalAction, default=None,
                   help="chords v3 (prototype, on unless MUSIC_ENCODER_CHORDS_V3=0): hear the chord without "
                        "the bass, the bass only for the root; --no-v3 gives chords v2")
    c.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")
    t = sub.add_parser("tab", help="a draft tab of the guitar or bass part of a separated track")
    t.add_argument("run_dir", type=Path, help="a folder `process` has finished")
    t.add_argument("--source", choices=["auto", "guitar", "other", "mix"], default="auto")
    t.add_argument("--part", choices=["guitar", "bass"], required=True)
    t.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")
    dr = sub.add_parser("drums", help="a draft drum sheet (kick, snare, hi-hat) of a separated track")
    dr.add_argument("run_dir", type=Path, help="a folder `process` has finished")
    dr.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")
    ly = sub.add_parser("lyrics", help="lyrics synced to a separated track (lrclib.net, else transcribed)")
    ly.add_argument("run_dir", type=Path, help="a folder `process` has finished")
    ly.add_argument("--artist", default=None, help="the artist, to look the lyrics up")
    ly.add_argument("--title", default=None, help="the title, to look the lyrics up")
    ly.add_argument("--source", choices=["auto", "lrclib", "transcribe"], default="auto",
                    help="auto: lrclib.net when artist and title are known, else transcribe the vocals")
    ly.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    ly.add_argument("--json", action="store_true", help="newline-delimited JSON events on stdout")


_PLAYALONG_COMMANDS = ("chords", "tab", "drums", "lyrics")


def run_playalong(args) -> int:
    """One play-along command, with the same event stream as `process` (its own stages)."""
    stream = _reserve_stdout_for_events() if args.json else sys.stdout
    from .playalong.common import make_reporter

    reporter = make_reporter(stream, args.json)
    t0 = time.perf_counter()
    try:
        if args.command == "chords":
            if args.sheet is not None:
                from .playalong.sheet import run_sheet

                path = run_sheet(args.run_dir, args.sheet, reporter)
            else:
                from .playalong.chords import run_chords

                path = run_chords(args.run_dir, reporter, args.model, v3=args.v3)
        elif args.command == "tab":
            from .playalong.tab import run_tab

            path = run_tab(args.run_dir, args.part, reporter, args.source)
        elif args.command == "drums":
            from .playalong.drums import run_drums

            path = run_drums(args.run_dir, reporter)
        else:
            if args.device == "cpu":
                os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
            from .playalong.lyrics import run_lyrics

            path = run_lyrics(args.run_dir, reporter, args.artist, args.title, args.source, args.device)
    except EngineError as exc:
        reporter.error(exc.stage or reporter.stage, exc.message, exc.error_type, exc.reason)
        print(f"error: {exc.message}", file=sys.stderr)
        return 1
    except Exception as exc:
        logging.exception("unexpected failure")
        reporter.error(reporter.stage, f"internal error: {exc}", "internal")
        return 1
    else:
        reporter.done(str(path), f"Finished in {time.perf_counter() - t0:.1f} s")
        return 0
    finally:
        if args.json:
            stream.close()


# Optional display fields copied from `separation.MODEL_INFO` when the engine has that table
# (name -> dict). Each is left out when absent or of the wrong type.
_DISPLAY_FIELDS = (("label", str), ("download_mb", (int, float)), ("licence", str))


def _display_info() -> dict:
    from . import separation

    info = getattr(separation, "MODEL_INFO", None)
    return info if isinstance(info, dict) else {}


def cuda_available() -> bool:
    """For the listing: the quick check (no PyTorch import), which falls back to PyTorch."""
    from .separation import cuda_available_quick as check

    return check()


def mps_available() -> bool:
    from .separation import mps_available_quick as check

    return check()


def list_models() -> dict:
    """What `models --json` prints. Built from the separator registry, so a separator added
    there appears here (and in the app's model list) with no other change. What each one is
    comes from `separation.CATALOG` (no PyTorch); a registered separator missing from it is
    constructed to ask it, as before."""
    from .separation import CATALOG, CPU_DEFAULT_MODEL, DEFAULT_MODEL, REGISTRY, weights_downloaded

    models = []
    display = _display_info()
    # The default is the one `process` would pick on this machine with `--device auto`.
    has_cuda = cuda_available()
    default = DEFAULT_MODEL if has_cuda else CPU_DEFAULT_MODEL
    # The accelerator `process --device auto` would use: CUDA, else the Apple GPU, else none.
    accelerator = "cuda" if has_cuda else ("mps" if mps_available() else None)
    for name in REGISTRY:
        entry: dict = {"name": name, "default": name == default}
        try:
            known = CATALOG.get(name)
            if known is not None:
                entry["sources"] = list(known["sources"])
                entry["uses_accelerator"] = bool(known["uses_accelerator"])
                entry["development_only"] = bool(known["development_only"])
                entry["description"] = str(known["description"])
            else:
                separator = REGISTRY[name]()  # constructing never loads or downloads weights
                entry["sources"] = list(separator.sources)
                entry["uses_accelerator"] = bool(separator.uses_accelerator)
                entry["development_only"] = bool(getattr(separator, "development_only", False))
                entry["description"] = str(getattr(separator, "description", "") or "")
            entry["downloaded"] = weights_downloaded(name)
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
               "accelerator": accelerator, "models": models}
    if default != DEFAULT_MODEL:
        listing["note"] = _cpu_default_note(display, accelerator)
    return listing


def _cpu_default_note(display: dict, accelerator: str | None = None) -> str:
    """Why the default is not DEFAULT_MODEL on this machine; shown as is by the app."""
    from .separation import CPU_DEFAULT_MODEL, DEFAULT_MODEL

    def shown(name: str) -> str:
        meta = display.get(name)
        label = meta.get("label") if isinstance(meta, dict) else None
        return label if isinstance(label, str) else name

    if accelerator == "mps":
        # One measurement with engine 0.4.0 on an Apple Silicon Mac: one song from YouTube, start to finish.
        return (f"On a Mac, the default is {shown(CPU_DEFAULT_MODEL)}, run on the Apple GPU. "
                f"{shown(DEFAULT_MODEL)} separates better and also runs on the Apple GPU. In one test it "
                f"took 119.6 s for one song, from start to finish.")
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


def version_info() -> dict:
    """What `version --json` prints. Imports neither PyTorch nor the separators."""
    from .links import ytdlp

    return {"schema_version": 1, "engine": {"name": "music-encoder-engine", "version": __version__},
            "python": sys.version.split()[0],
            "yt_dlp": {"version": ytdlp.version(), "ejs_version": ytdlp.ejs_version(),
                       "js_runtimes": ytdlp.found_js_runtimes(),
                       "update": "cd engine && uv lock --upgrade-package yt-dlp --upgrade-package yt-dlp-ejs && uv sync"}}


def print_version(as_json: bool) -> int:
    info = version_info()
    if as_json:
        print(json.dumps(info, ensure_ascii=True))
    else:
        y = info["yt_dlp"]
        runtimes = ", ".join(y["js_runtimes"]) or "none found (YouTube needs Deno, Node or Bun)"
        print(f"music-encoder-engine {__version__} (Python {info['python']})")
        print(f"yt-dlp {y['version'] or 'not installed'}, yt-dlp-ejs {y['ejs_version'] or 'not installed'}, "
              f"JavaScript runtimes: {runtimes}")
        print(f"update yt-dlp: {y['update']}")
    return 0


def run_resolve(link: str, as_json: bool, thumbnails: bool, query: str | None = None, limit: int = 10) -> int:
    """`resolve` (or `search` when `query` is given): exactly one JSON object on stdout; exit 0
    when it worked, 1 when not."""
    from .links import LinkError
    from .links.resolve import error_object, resolve, search

    stream = _reserve_stdout_for_events() if as_json else sys.stdout
    try:
        try:
            if query is not None:
                out, code = search(query, limit, thumbnails=thumbnails), 0
            else:
                out, code = resolve(link, thumbnails=thumbnails), 0
        except LinkError as exc:
            out, code = error_object(exc), 1
        except Exception as exc:  # still one JSON object, never a traceback on stdout
            logging.exception("resolve failed")
            out, code = {"schema_version": 1, "ok": False, "error_type": "internal", "reason": None,
                         "message": f"internal error: {exc}"}, 1
        if as_json:
            print(json.dumps(out, ensure_ascii=True), file=stream)
        elif out["ok"]:
            _print_resolved(out, stream)
        else:
            print(f"error ({out.get('reason') or out['error_type']}): {out['message']}", file=stream)
        stream.flush()
        return code
    finally:
        if as_json:
            stream.close()


def _print_resolved(out: dict, stream) -> None:
    def mmss(s):
        return f"{int(s) // 60}:{int(s) % 60:02d}" if s else "?"

    if out["kind"] == "search":
        print(f"{out['total']} found on Deezer for \"{out['query']}\":", file=stream)
        for r in out["results"]:
            print(f"  {r['index'] + 1:3d}. {r.get('artist') or ''} - {r['title']} [{mmss(r.get('duration_s'))}] {r['url']}",
                  file=stream)
        return
    if out["kind"] == "choose_track":
        c = out["collection"]
        print(f"{out['source']['name']} {c['type']}: {c['title']} ({c['total']} tracks). Pick one:", file=stream)
        for t in c["tracks"]:
            print(f"  {t['index'] + 1:3d}. {t.get('artist') or ''} - {t['title']} [{mmss(t.get('duration_s'))}] {t['url']}",
                  file=stream)
        return
    print(f"{out.get('artist') or '?'} - {out['title']} [{mmss(out.get('duration_s'))}] from {out['source']['name']}",
          file=stream)
    match = out.get("match")
    if match:
        b = match["best"]
        print(f"Matched on YouTube ({b['confidence']} confidence): {b['title']} | {b['channel']} "
              f"[{mmss(b.get('duration_s'))}] {b['url']}", file=stream)
        for a in match["alternatives"]:
            print(f"  or: {a['title']} | {a['channel']} [{mmss(a.get('duration_s'))}] {a['url']}", file=stream)
    print(f"Would fetch: {out['page_url']}", file=stream)


# Warnings that are known to be harmless and only alarm whoever reads the log. torch 2.4+ says
# the vendored attention's `torch.backends.cuda.sdp_kernel()` is deprecated (FutureWarning); it
# still works, and the attention runs the same.
HARMLESS_WARNINGS = (
    (FutureWarning, r"`?torch\.backends\.cuda\.sdp_kernel\(\)`? is deprecated"),
)


def quiet_harmless_warnings() -> None:
    """Show every warning once (the default), except the HARMLESS_WARNINGS."""
    warnings.simplefilter("default")
    for category, message in HARMLESS_WARNINGS:
        warnings.filterwarnings("ignore", message=message, category=category)


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    command = next((a for a in argv if not a.startswith("-")), None)
    args = build_parser(with_models=command in _SEPARATION_COMMANDS).parse_args(argv)  # exit 2 on bad usage
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(name)s: %(message)s")
    quiet_harmless_warnings()
    if not args.json and hasattr(sys.stdout, "reconfigure"):
        # Human mode into a file or pipe uses the console code page on Windows: a file name
        # outside it must not end the run with an encoding error.
        sys.stdout.reconfigure(errors="backslashreplace")
    if args.command == "models":
        return print_models(args.json)
    if args.command == "version":
        return print_version(args.json)
    if args.command == "resolve":
        return run_resolve(args.link, args.json, not args.no_thumbnails)
    if args.command == "search":
        return run_resolve("", args.json, not args.no_thumbnails, query=" ".join(args.query), limit=args.limit)
    if args.command == "rework" and (args.redo or args.split) and not args.model:
        build_parser().error("--redo and --split need --model")
    if args.command == "rework" and args.bleed and (args.amount is None or not -1 <= args.amount <= 1):
        build_parser().error("--bleed needs --amount between -1 and 1")
    if args.command in _PLAYALONG_COMMANDS:
        return run_playalong(args)
    if sys.platform == "darwin" and args.device != "cpu":
        # Set before torch is imported: an operation the Apple GPU lacks then runs on the
        # processor for that step instead of failing the whole run.
        os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    if args.device == "cpu":
        # Set before torch is imported: a CPU run then never creates a CUDA context (the
        # vendored attention code would query the GPU), so it also works with a broken driver.
        # "-1" and not "": on Windows an empty value deletes the variable instead of setting it.
        os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    stream = _reserve_stdout_for_events() if args.json else sys.stdout
    reporter = Reporter(stream, args.json)

    t0 = time.perf_counter()
    try:
        if args.command == "rework":
            from .rework import rework

            action, part = next((a, p) for a, p in (("redo", args.redo), ("split", args.split), ("bleed", args.bleed),
                                                    ("undo", args.undo), ("reset", args.reset)) if p)
            result_path = rework(args.run, action, reporter, part=part if isinstance(part, str) else None,
                                 model=args.model, amount=args.amount, requested_device=args.device)
        else:
            from .pipeline import process  # inside the try: a broken install still ends with an error event

            from .links import looks_like_link

            source = args.input if looks_like_link(args.input) else Path(args.input)
            result_path = process(source, args.out, args.device, args.model, reporter)
    except EngineError as exc:
        reporter.error(exc.stage or reporter.stage, exc.message, exc.error_type, exc.reason)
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
