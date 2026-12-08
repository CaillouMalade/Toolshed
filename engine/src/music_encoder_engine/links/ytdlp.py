"""Everything that touches yt-dlp: reading a page's details, searching YouTube, downloading
the best audio stream, and turning yt-dlp's errors into clear `LinkError`s.

yt-dlp is imported lazily (only link runs pay for it) and wrapped in one class, `YtDlp`, so
the tests can replace it with a fake: the test suite never opens a connection.

YouTube needs a JavaScript runtime to read its pages' audio links (yt-dlp 2025.11 and later,
with the `yt-dlp-ejs` scripts). The engine depends on the `deno` package (official Deno
binaries on PyPI), so an installed app has one without Node or Deno on the machine; Node and
Bun are also enabled when they are installed.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import warnings
from pathlib import Path
from typing import Callable

from .errors import LinkError

log = logging.getLogger(__name__)

UPDATE_HINT = ("Sites change often: updating yt-dlp usually fixes this "
               "(in engine/: uv lock --upgrade-package yt-dlp --upgrade-package yt-dlp-ejs, then uv sync).")


def version() -> str | None:
    try:
        from yt_dlp.version import __version__
    except Exception:  # not installed
        return None
    return __version__


def ejs_version() -> str | None:
    try:
        from importlib.metadata import version as dist_version

        return dist_version("yt-dlp-ejs")
    except Exception:
        return None


def bundled_deno() -> str | None:
    """The Deno executable installed with the engine (the `deno` package), if any."""
    try:
        import deno

        path = deno.find_deno_bin()
    except Exception:  # not installed, or no binary for this platform
        return None
    return str(path) if path and Path(path).is_file() else None


def bundled_quickjs() -> str | None:
    """QuickJS-NG given by `MUSIC_ENCODER_QUICKJS` (the Android app, where Deno does not run)."""
    path = os.environ.get("MUSIC_ENCODER_QUICKJS")
    return path if path and Path(path).is_file() else None


def js_runtimes() -> dict[str, dict]:
    """The JavaScript runtimes yt-dlp may use: Deno (the engine's own when installed, else
    yt-dlp's own search) plus Node and Bun if present, and QuickJS-NG when one is given."""
    deno_path = bundled_deno()
    runtimes: dict[str, dict] = {"deno": {"path": deno_path} if deno_path else {}}
    for name in ("node", "bun"):
        if shutil.which(name):
            runtimes[name] = {}
    if quickjs := bundled_quickjs():
        runtimes["quickjs"] = {"path": quickjs}
    return runtimes


def found_js_runtimes() -> list[str]:
    found = [name for name in ("deno", "node", "bun") if shutil.which(name)]
    if "deno" not in found and bundled_deno():
        found.insert(0, "deno")
    if bundled_quickjs():
        found.append("quickjs")
    return found


def ffmpeg_location() -> str | None:
    """The ffmpeg the engine decodes with when one is set (`MUSIC_ENCODER_FFMPEG`, as the
    installed app sets it), so yt-dlp uses the same one for the rare stream it must convert."""
    path = os.environ.get("MUSIC_ENCODER_FFMPEG")
    return path if path and Path(path).is_file() else None


class _Logger:
    """yt-dlp's messages go to the engine's log (stderr), never to stdout."""

    def debug(self, msg: str) -> None:
        if not msg.startswith("[debug] "):
            log.debug(msg)

    def info(self, msg: str) -> None:
        log.debug(msg)

    def warning(self, msg: str) -> None:
        log.warning("yt-dlp: %s", msg)

    def error(self, msg: str) -> None:
        log.info("yt-dlp: %s", msg)  # raised as an exception right after, and mapped there


# (pattern on the lower-cased message, reason, message for the user). First match wins.
_ERROR_RULES: list[tuple[str, str, str]] = [
    (r"private video|this video is private|video is private", "private",
     "This video is private: only its owner can watch it, so it cannot be fetched."),
    (r"confirm your age|age-restricted|age restricted|inappropriate for some users|age_verification",
     "age_restricted",
     "This video is age-restricted: YouTube only plays it to signed-in adults, and the engine does not sign in."),
    (r"not available in your country|not made this video available in your country|geo.?restrict|"
     r"not available from your location|blocked it in your country|in your country on copyright grounds",
     "geo_blocked", "This video is not available in your country."),
    (r"drm protected|drm-protected|\bdrm\b", "drm",
     "This is protected against copying (DRM), so it cannot be fetched."),
    (r"members.only|join this channel|premium members|requires payment|purchase|rental", "login_required",
     "This is only for paying members or buyers of the channel, so it cannot be fetched."),
    (r"sign in to confirm you.?re not a bot|not a bot", "login_required",
     "YouTube asked to prove this is not a bot before it plays the video. Try again later, or from another network."),
    (r"sign in|log in|login required|registered users|cookies", "login_required",
     "This site asked to sign in before it plays this, and the engine does not sign in."),
    (r"premieres in|this live event will begin|is_upcoming|not currently live|live event", "live",
     "This is a live stream or a premiere that has not finished: only finished videos can be fetched."),
    (r"unsupported url|no suitable extractor|is not a valid url", "unsupported",
     "This site is not supported: no audio was found at this link."),
    (r"getaddrinfo|name or service not known|nodename nor servname|temporary failure in name resolution|"
     r"failed to resolve|no address associated|network is unreachable|connection refused|"
     r"connection reset|timed out|unable to connect|errno 11001|errno 10060|errno 10061|"
     r"remote end closed|connectionerror|max retries exceeded|ssl", "network",
     "No connection to the site. Check the internet connection."),
    (r"http error 429|too many requests", "rate_limited",
     "The site is refusing requests for now (too many). Wait a little and try again."),
    (r"requested format is not available|no video formats found|unable to extract|nsig|signature|"
     r"http error 403|javascript|js runtime|challenge", "site_changed",
     "yt-dlp could not read this page. " + UPDATE_HINT),
    (r"http error 404|not found|does not exist|no longer available|has been removed|been terminated|"
     r"video unavailable|this video is unavailable|is not available|content is not available|"
     r"account associated with this video has been terminated", "unavailable",
     "This video or track is not available (it may have been removed)."),
]


def map_error(exc: BaseException | str) -> LinkError:
    """A yt-dlp failure as a LinkError with a reason and a plain message."""
    text = str(exc)
    original = getattr(exc, "exc_info", None)
    inner = original[1] if original and len(original) > 1 else None
    cls_names = {type(e).__name__ for e in (exc, inner) if e is not None}
    if "GeoRestrictedError" in cls_names:
        return LinkError("This video is not available in your country.", "geo_blocked")
    if "UnsupportedError" in cls_names:
        return LinkError("This site is not supported: no audio was found at this link.", "unsupported")
    # yt-dlp prefixes "ERROR: [youtube] abc: " and may add hints; keep only the first line.
    first = re.sub(r"^\s*(?:error:\s*)?(?:\[[^\]]+\]\s*)?(?:[\w-]+:\s)?", "", text.strip().splitlines()[0] if text.strip() else "",
                   flags=re.I)
    low = text.lower()
    for pattern, reason, message in _ERROR_RULES:
        if re.search(pattern, low):
            return LinkError(message, reason)
    return LinkError(f"yt-dlp could not fetch this link: {first[:200] or 'no reason given'}. {UPDATE_HINT}",
                     "site_changed")


class YtDlp:
    """The few yt-dlp operations the engine needs."""

    def __init__(self, socket_timeout: float = 20):
        self.socket_timeout = socket_timeout

    def _opts(self, **extra) -> dict:
        opts = {
            "quiet": True, "no_warnings": False, "noprogress": True, "logger": _Logger(),
            "socket_timeout": self.socket_timeout, "noplaylist": True, "retries": 3,
            "js_runtimes": js_runtimes(), "skip_download": True, "color": "no_color",
        }
        if location := ffmpeg_location():
            opts["ffmpeg_location"] = location
        opts.update(extra)
        return opts

    def _run(self, opts: dict, fn: Callable):
        try:
            import yt_dlp
        except ImportError:
            raise LinkError("yt-dlp is not installed in the engine's environment (run uv sync in engine/).",
                            "unsupported") from None
        try:
            # yt-dlp's own deprecation notices (about its extractors' fields) say nothing to the user.
            with warnings.catch_warnings():
                warnings.filterwarnings("ignore", category=DeprecationWarning, module=r"yt_dlp(\.|$)")
                with yt_dlp.YoutubeDL(opts) as ydl:
                    return fn(ydl)
        except LinkError:
            raise
        except yt_dlp.utils.YoutubeDLError as exc:
            raise map_error(exc) from None

    def extract(self, url: str) -> dict:
        """A page's details without downloading. A playlist comes back with flat entries."""
        info = self._run(self._opts(extract_flat="in_playlist"), lambda y: y.extract_info(url, download=False, process=False))
        if not isinstance(info, dict):
            raise LinkError("No audio was found at this link.", "unsupported")
        return info

    def search(self, query: str, count: int = 5) -> list[dict]:
        """`ytsearch<count>:<query>`: flat entries (title, channel, duration, views), fast."""
        info = self._run(self._opts(extract_flat="in_playlist"),
                         lambda y: y.extract_info(f"ytsearch{count}:{query}", download=False))
        return [e for e in (info or {}).get("entries") or [] if isinstance(e, dict)]

    def download(self, url: str, dest_dir: Path, on_progress: Callable[[float, str], None],
                 max_duration_s: float | None = None) -> tuple[Path, dict]:
        """Best audio stream of one page into dest_dir. Returns (file, info). The duration is
        checked before anything is downloaded."""
        state = {"last": -1.0}

        def hook(d: dict) -> None:
            if d.get("status") != "downloading":
                return
            done = d.get("downloaded_bytes") or 0
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            fraction = done / total if total else 0.0
            if fraction - state["last"] >= 0.02 or (fraction >= 1.0 > state["last"]):
                state["last"] = fraction
                # A stream in pieces (HLS) starts with a size estimate of a few bytes: not worth showing.
                size = f"{done / 1e6:.1f} of {total / 1e6:.1f} MB" if total >= 100_000 else f"{done / 1e6:.1f} MB"
                on_progress(fraction, size)

        opts = self._opts(skip_download=False, format="bestaudio/best", progress_hooks=[hook],
                          outtmpl={"default": str(dest_dir / "fetched.%(ext)s")},
                          overwrites=True, nopart=False, writethumbnail=False, postprocessors=[],
                          concurrent_fragment_downloads=4)

        def go(ydl):
            info = ydl.extract_info(url, download=False)
            if not isinstance(info, dict):
                raise LinkError("No audio was found at this link.", "unsupported")
            if info.get("_type") == "playlist" or info.get("entries") is not None:
                raise LinkError("This link is a playlist or an album: choose one track first.", "collection")
            if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
                raise LinkError("This is a live stream: only finished videos can be fetched.", "live")
            duration = info.get("duration")
            if max_duration_s and isinstance(duration, (int, float)) and duration > max_duration_s:
                raise LinkError(f"This is {_hms(duration)} long; links are limited to {_hms(max_duration_s)} "
                                f"(a long video would need several GB of memory to separate).", "too_long")
            info = ydl.process_ie_result(info, download=True)
            return info

        info = self._run(opts, go)
        files = sorted((p for p in dest_dir.iterdir() if p.is_file() and not p.name.endswith((".part", ".ytdl"))),
                       key=lambda p: p.stat().st_size, reverse=True)
        if not files:
            raise LinkError("yt-dlp finished without writing an audio file. " + UPDATE_HINT, "site_changed")
        return files[0], info


def _hms(seconds: float) -> str:
    seconds = int(round(seconds))
    h, rest = divmod(seconds, 3600)
    m, s = divmod(rest, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"
