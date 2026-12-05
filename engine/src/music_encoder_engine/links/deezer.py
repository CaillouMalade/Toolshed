"""Deezer links: read the track's details from Deezer's public API, never its audio.

Deezer's full streams are DRM-protected and its API only offers 30-second previews, so the
engine never downloads anything from Deezer. It reads artist, title, duration and ISRC from
`api.deezer.com` (no key needed) and the caller looks for the same recording on YouTube.
Album and playlist links return their track list so that the user can pick one, and `search`
finds tracks by artist or title for the app's one field.
"""

from __future__ import annotations

import urllib.parse
from dataclasses import dataclass, field

from .errors import LinkError
from .http import Http
from .urls import deezer_target, find_deezer_link, host_of

API = "https://api.deezer.com"
MAX_COLLECTION_TRACKS = 200
MAX_SEARCH_RESULTS = 25
MAX_QUERY_CHARS = 200


@dataclass
class DeezerTrack:
    id: int
    title: str               # full title, as Deezer shows it ("Song (feat. X) [Live]")
    title_short: str         # without the version part
    title_version: str       # "(Live)", "(Remastered 2011)"... or ""
    artist: str              # main artist
    contributors: list[str] = field(default_factory=list)
    album: str | None = None
    duration_s: float | None = None
    isrc: str | None = None
    link: str = ""
    cover_url: str | None = None

    def as_dict(self) -> dict:
        return {"id": self.id, "title": self.title, "title_short": self.title_short,
                "title_version": self.title_version, "artist": self.artist,
                "contributors": self.contributors, "album": self.album, "duration_s": self.duration_s,
                "isrc": self.isrc, "link": self.link, "cover_url": self.cover_url}


@dataclass
class DeezerCollection:
    type: str                # album or playlist
    id: int
    title: str
    artist: str | None
    cover_url: str | None
    link: str
    tracks: list[DeezerTrack]
    total: int


def _check(data: dict, what: str) -> dict:
    err = data.get("error")
    if isinstance(err, dict):
        if err.get("code") == 800:  # "no data": wrong id, or removed
            raise LinkError(f"Deezer has no {what} at this link (it may have been removed).", "not_found")
        if err.get("code") == 4:  # quota
            raise LinkError("Deezer is refusing requests for now (too many). Wait a few seconds and try again.",
                            "rate_limited")
        raise LinkError(f"Deezer could not give this {what}: {err.get('message') or err.get('type')}.", "unavailable")
    return data


def parse_track(data: dict, album: dict | None = None) -> DeezerTrack:
    artist = (data.get("artist") or {}).get("name") or ""
    contributors = [c.get("name") for c in data.get("contributors") or [] if c.get("name")]
    alb = data.get("album") or album or {}
    title = data.get("title") or ""
    duration = data.get("duration")
    return DeezerTrack(
        id=int(data.get("id") or 0),
        title=title,
        title_short=data.get("title_short") or title,
        title_version=data.get("title_version") or "",
        artist=artist,
        contributors=contributors,
        album=alb.get("title"),
        duration_s=float(duration) if isinstance(duration, (int, float)) and duration > 0 else None,
        isrc=data.get("isrc") or None,
        link=data.get("link") or f"https://www.deezer.com/track/{data.get('id')}",
        cover_url=alb.get("cover_medium") or alb.get("cover_big") or alb.get("cover"),
    )


def expand_short_link(url: str, http: Http) -> str:
    """deezer.page.link / link.deezer.com short links: follow redirects, else read the landing page."""
    resp = http.get(url)
    if host_of(resp.url).endswith("deezer.com") and deezer_target(resp.url)[0] in ("track", "album", "playlist"):
        return resp.url
    found = find_deezer_link(resp.body.decode("utf-8", "replace"))
    if not found:
        raise LinkError("This Deezer short link does not lead to a track, album or playlist.", "not_found")
    return found


def resolve(url: str, http: Http) -> DeezerTrack | DeezerCollection:
    kind, ident = deezer_target(url)
    if kind == "short":
        url = expand_short_link(url, http)
        kind, ident = deezer_target(url)
    if kind == "track" and ident is not None:
        data = _check(http.get_json(f"{API}/track/{ident}"), "track")
        track = parse_track(data)
        if data.get("readable") is False and not track.title:
            raise LinkError("Deezer lists this track as unavailable.", "unavailable")
        return track
    if kind in ("album", "playlist") and ident is not None:
        data = _check(http.get_json(f"{API}/{kind}/{ident}"), kind)
        items = ((data.get("tracks") or {}).get("data") or [])[:MAX_COLLECTION_TRACKS]
        album = data if kind == "album" else None
        tracks = [parse_track(t, album) for t in items if isinstance(t, dict) and t.get("id")]
        owner = (data.get("artist") or {}).get("name") if kind == "album" else (data.get("creator") or {}).get("name")
        return DeezerCollection(
            type=kind, id=ident, title=data.get("title") or "", artist=owner,
            cover_url=data.get("cover_medium") or data.get("picture_medium"),
            link=data.get("link") or url, tracks=tracks,
            total=int(data.get("nb_tracks") or len(tracks)),
        )
    raise LinkError("This Deezer link is not a track, an album or a playlist.", "unsupported")


def search(query: str, http: Http, limit: int = 10) -> tuple[list[DeezerTrack], int]:
    """Tracks matching `query` (an artist, a title or both), best first as Deezer ranks them,
    and how many Deezer found in all. Results Deezer marks as unreadable are left out."""
    q = " ".join(query.split())[:MAX_QUERY_CHARS]
    if not q:
        raise LinkError("Type an artist or a song title to search.", "unsupported")
    limit = max(1, min(MAX_SEARCH_RESULTS, int(limit)))
    data = _check(http.get_json(f"{API}/search/track?q={urllib.parse.quote(q)}&limit={limit}"), "search")
    items = [t for t in (data.get("data") or []) if isinstance(t, dict) and t.get("id")]
    tracks = [parse_track(t) for t in items if t.get("readable") is not False][:limit]
    total = data.get("total")
    return tracks, int(total) if isinstance(total, int) and total >= len(tracks) else len(tracks)
