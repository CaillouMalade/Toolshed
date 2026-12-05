"""Telling a link from a file path, and which site a link points to. No network here."""

from __future__ import annotations

import re
from urllib.parse import urlsplit

# Hosts written without "https://" that are still taken as links (people paste them like that).
_BARE_HOSTS = ("www.", "m.", "music.youtube.com", "youtube.com", "youtu.be", "deezer.com", "deezer.page.link",
               "link.deezer.com", "dzr.page.link", "soundcloud.com", "on.soundcloud.com", "bandcamp.com")

# Sites whose music is DRM-protected: never fetched, and said plainly instead of a generic
# "unsupported site". Deezer is handled separately (metadata + a YouTube match).
DRM_SITES = {
    "open.spotify.com": "Spotify", "spotify.link": "Spotify", "music.apple.com": "Apple Music",
    "tidal.com": "TIDAL", "listen.tidal.com": "TIDAL", "music.amazon.com": "Amazon Music",
    "music.amazon.co.uk": "Amazon Music", "music.amazon.fr": "Amazon Music", "music.amazon.de": "Amazon Music",
}

SITE_NAMES = {"deezer": "Deezer", "youtube": "YouTube", "youtube_music": "YouTube Music",
              "soundcloud": "SoundCloud", "bandcamp": "Bandcamp", "other": "the web"}

_DEEZER_PATH = re.compile(r"^/(?:[a-z]{2}(?:-[a-z]{2})?/)?(track|album|playlist)/(\d+)", re.I)
_DEEZER_SHORT_HOSTS = ("deezer.page.link", "dzr.page.link", "link.deezer.com")


def looks_like_link(text: str) -> bool:
    """True for http(s) URLs and for bare links to the supported sites ("youtu.be/abc")."""
    t = text.strip().strip("<>\"'")
    if re.match(r"^https?://\S+$", t, re.I):
        return True
    if re.match(r"^[a-z]:[\\/]", t, re.I) or t.startswith(("\\", "/", ".")):
        return False  # a Windows or Unix path
    return bool(re.match(r"^[\w.-]+\.[a-z]{2,}/\S*$", t, re.I)) and t.lower().startswith(_BARE_HOSTS + ("deezer.", "youtube."))


def normalize(text: str) -> str:
    """The link as a full https URL: surrounding spaces, quotes and angle brackets removed."""
    t = text.strip().strip("<>\"'").strip()
    if not re.match(r"^https?://", t, re.I):
        t = "https://" + t
    return t


def host_of(url: str) -> str:
    host = (urlsplit(url).hostname or "").lower()
    return host[4:] if host.startswith("www.") else host


def site_of(url: str) -> str:
    """deezer, youtube, youtube_music, soundcloud, bandcamp, drm or other."""
    host = host_of(url)
    if host in DRM_SITES or host.endswith(".spotify.com"):
        return "drm"
    if host == "deezer.com" or host.endswith(".deezer.com") or host in _DEEZER_SHORT_HOSTS:
        return "deezer"
    if host == "music.youtube.com":
        return "youtube_music"
    if host in ("youtube.com", "m.youtube.com", "youtu.be", "youtube-nocookie.com") or host.endswith(".youtube.com"):
        return "youtube"
    if host == "soundcloud.com" or host.endswith(".soundcloud.com"):
        return "soundcloud"
    if host == "bandcamp.com" or host.endswith(".bandcamp.com"):
        return "bandcamp"
    return "other"


def drm_site_name(url: str) -> str:
    host = host_of(url)
    return DRM_SITES.get(host, "Spotify" if "spotify" in host else host)


def deezer_target(url: str) -> tuple[str, int | None]:
    """("track" | "album" | "playlist", id) for a deezer.com link, ("short", None) for a short
    link that has to be followed first, ("unknown", None) otherwise."""
    host = host_of(url)
    if host in _DEEZER_SHORT_HOSTS:
        return "short", None
    m = _DEEZER_PATH.match(urlsplit(url).path)
    if m:
        return m.group(1).lower(), int(m.group(2))
    return "unknown", None


def find_deezer_link(text: str) -> str | None:
    """The first deezer.com track/album/playlist URL inside a page (a short link's landing page)."""
    m = re.search(r"https?://(?:www\.)?deezer\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?(?:track|album|playlist)/\d+", text, re.I)
    return m.group(0) if m else None


def youtube_id(url: str) -> str | None:
    """The video id of a YouTube watch/short/youtu.be link, if there is one."""
    parts = urlsplit(url)
    host = host_of(url)
    if host == "youtu.be":
        vid = parts.path.strip("/").split("/")[0]
        return vid or None
    m = re.search(r"(?:^|&)v=([\w-]{6,})", parts.query or "")
    if m:
        return m.group(1)
    m = re.match(r"^/(?:shorts|embed|live)/([\w-]{6,})", parts.path or "")
    return m.group(1) if m else None
