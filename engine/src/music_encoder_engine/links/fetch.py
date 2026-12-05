"""The `fetch` stage of `process <link>`: find the page (a Deezer link is matched on YouTube
first), download its best audio stream into a temporary folder, hand the file to decode."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Callable

from .errors import LinkError
from .resolve import MAX_LINK_DURATION_S, Resolver
from .urls import SITE_NAMES, normalize, site_of
from .ytdlp import version as ytdlp_version

ProgressFn = Callable[[float, str], None]


def fetch(text: str, dest_dir: Path, progress: ProgressFn, resolver: Resolver | None = None) -> tuple[Path, dict]:
    """Download the audio of a link into `dest_dir`. Returns (file, the `input.link` object of
    result.json). `progress(fraction, message)` is called with fractions of the fetch stage."""
    resolver = resolver or Resolver(thumbnails=False)
    url = normalize(text)
    t0 = time.perf_counter()
    try:
        if site_of(url) == "deezer":
            progress(0.0, "Reading the track's details from Deezer")
        else:
            progress(0.0, f"Reading {SITE_NAMES.get(site_of(url), 'the page')}")
        page_url, resolved = resolver.best_page_url(url)
        if resolved:
            best = resolved["match"]["best"]
            progress(0.05, f"Matched on YouTube: {best['title']} ({best['channel']})")

        def on_download(fraction: float, size: str) -> None:
            progress(0.05 + 0.95 * fraction, f"Downloading audio: {size}")

        file, info = resolver.ytdlp.download(page_url, dest_dir, on_download, MAX_LINK_DURATION_S)
    except LinkError as exc:
        raise exc.at("fetch") from None
    site = site_of(info.get("webpage_url") or page_url)
    link = {
        "url": url,
        "page_url": info.get("webpage_url") or page_url,
        "site": site if site != "other" else (info.get("extractor_key") or "other").lower(),
        "title": info.get("track") or info.get("title"),
        "artist": info.get("artist") or info.get("uploader") or info.get("channel"),
        "duration_s": info.get("duration") if isinstance(info.get("duration"), (int, float)) else None,
        "format": info.get("format_id"),
        "audio_codec": info.get("acodec"),
        "fetcher": {"name": "yt-dlp", "version": ytdlp_version()},
        "fetch_s": round(time.perf_counter() - t0, 2),
    }
    if resolved:
        link["matched_from"] = {"site": "deezer", "deezer": resolved["deezer"], "confidence": resolved["match"]["best"]["confidence"]}
    size_mb = file.stat().st_size / 1e6
    progress(1.0, f"Fetched {size_mb:.1f} MB of audio")
    return file, link
