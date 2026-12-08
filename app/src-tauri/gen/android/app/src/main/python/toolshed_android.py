"""The desktop engine's links code (engine/src/music_encoder_engine/links), called from the
Android app through Chaquopy (ToolshedPlugin.kt). Each function returns the one JSON object the
engine's command line prints (`resolve --json`, `search --json`), so the Rust core reads it with
the desktop's own parser (runner::parse_resolve).

`analysis` runs the engine's analyses themselves (describe.py) on NumPy, with
engine/android/phone_compat standing in for librosa, SciPy, pyloudnorm and soundfile.

YouTube needs a JavaScript runtime: QuickJS-NG, built for Android and shipped as libqjs.so in
the app's native library folder (gen/android/quickjs). `setup` points yt-dlp at it.
"""

from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path

logging.basicConfig(level=logging.WARNING, format="%(name)s: %(message)s")
log = logging.getLogger("toolshed")

_cancelled: set[str] = set()
_lock = threading.Lock()


def setup(cache_dir: str, quickjs: str) -> None:
    """Once, before anything else: where temporary files and yt-dlp's cache go, and the runtime."""
    os.environ.setdefault("TMPDIR", cache_dir)
    os.environ.setdefault("XDG_CACHE_HOME", cache_dir)
    if Path(quickjs).is_file():
        os.environ["MUSIC_ENCODER_QUICKJS"] = quickjs
    try:
        import certifi

        os.environ.setdefault("SSL_CERT_FILE", certifi.where())
    except ImportError:
        pass


def _answer(fn) -> str:
    """As `cli.run_resolve`: one JSON object, never a traceback."""
    from music_encoder_engine.links import LinkError
    from music_encoder_engine.links.resolve import error_object

    try:
        out = fn()
    except LinkError as exc:
        out = error_object(exc)
    except Exception as exc:
        log.exception("links failed")
        out = {"schema_version": 1, "ok": False, "error_type": "internal", "reason": None, "message": f"internal error: {exc}"}
    return json.dumps(out, ensure_ascii=True)


def resolve(url: str) -> str:
    from music_encoder_engine.links.resolve import resolve as resolve_link

    return _answer(lambda: resolve_link(url, thumbnails=True))


def search(query: str, limit: int = 10) -> str:
    from music_encoder_engine.links.resolve import search as search_songs

    return _answer(lambda: search_songs(query, limit, thumbnails=True))


class _Cancelled(BaseException):
    """Not an Exception, so `_answer` lets it through to `fetch`."""


def fetch(job: str, text: str, dest_dir: str, progress) -> str:
    """Download a link's audio into `dest_dir` (the engine's `fetch` stage). `progress` is a
    Kotlin object with `update(fraction, message)`. Answers {"ok": true, "file", "link"} (the
    `input.link` object of result.json), or the error object; "cancelled" when `cancel(job)`."""
    from music_encoder_engine.links.fetch import fetch as fetch_link

    def report(fraction: float, message: str) -> None:
        with _lock:
            stop = job in _cancelled
        if stop:
            raise _Cancelled()
        progress.update(float(fraction), message)

    def go() -> dict:
        try:
            file, link = fetch_link(text, Path(dest_dir), report)
        except Exception:
            with _lock:
                if job in _cancelled:
                    raise _Cancelled() from None
            raise
        return {"ok": True, "file": str(file), "link": link}

    try:
        return _answer(go)
    except _Cancelled:
        return json.dumps({"ok": False, "error_type": "cancelled", "reason": None, "message": "Stopped."})
    finally:
        with _lock:
            _cancelled.discard(job)


def cancel(job: str) -> None:
    with _lock:
        _cancelled.add(job)


def _raw(path: Path):
    """A work folder's raw part (interleaved little-endian float32 stereo) as the engine's
    (2, n) array, mapped rather than read: a long track's six parts and mix stay on disk."""
    import numpy as np

    return np.memmap(path, dtype="<f4", mode="c").reshape(-1, 2).T


def _describe(args: dict) -> dict:
    """describe.describe on the separation's raw mix and parts, as the desktop pipeline calls it."""
    from music_encoder_engine.describe import describe

    work = Path(args["work"])
    mix = _raw(work / "mix.f32")
    stems = {name: _raw(work / f"{name}.f32") for name in args["names"]}
    description, activity = describe(mix, int(args["sr"]), stems)
    return {"ok": True, "description": description, "stems": activity}


_ANALYSES = {"describe": _describe}


def analysis(op: str, args_json: str, progress=None) -> str:
    """Run one of the engine's analyses; one JSON object back, {"ok": false, "message"} when it fails."""
    import phone_compat

    phone_compat.install()
    try:
        out = _ANALYSES[op](json.loads(args_json))
    except Exception as exc:
        log.exception("%s failed", op)
        out = {"ok": False, "message": f"{type(exc).__name__}: {exc}"}
    return json.dumps(out, ensure_ascii=True, allow_nan=False)
