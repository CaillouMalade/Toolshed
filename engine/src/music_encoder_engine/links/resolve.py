"""`resolve`: what a link would fetch, without downloading the audio; and `search`.

- Deezer track: details from Deezer's API, then a YouTube search ranked against them
  (ranking.py); returns the best match and the alternatives.
- Deezer album or playlist, or any playlist yt-dlp can list: the tracks, for the user to pick.
- Anything else yt-dlp supports (YouTube, YouTube Music, SoundCloud, Bandcamp...): that page.
- Spotify, Apple Music, TIDAL, Amazon Music: refused at once (DRM), with a plain message.

`search` (an artist or a title, not a link) lists Deezer tracks; the app resolves the one picked.

The returned dict is what `resolve --json` prints (CONTRACT.md, "Links").
"""

from __future__ import annotations

import base64
import logging
import re
from concurrent.futures import ThreadPoolExecutor

from . import deezer
from .errors import LinkError
from .http import Http
from .ranking import Candidate, Scored, Target, rank, search_query
from .urls import SITE_NAMES, drm_site_name, looks_like_link, normalize, site_of, youtube_id
from .ytdlp import YtDlp, version as ytdlp_version

log = logging.getLogger(__name__)

SCHEMA_VERSION = 1
SEARCH_COUNT = 5
MAX_ALTERNATIVES = 4
MAX_PLAYLIST_ENTRIES = 200
THUMBNAIL_MAX_BYTES = 400_000
# Links to anything longer are refused before download (process) or flagged (resolve):
# a 30-minute track already needs about 4 GB of memory for six float stems.
MAX_LINK_DURATION_S = 30 * 60
_IMAGE_TYPES = ("image/jpeg", "image/png", "image/webp", "image/gif")


def _site_from_extractor(info: dict, url: str) -> str:
    site = site_of(info.get("webpage_url") or url)
    if site != "other":
        return site
    key = (info.get("extractor_key") or info.get("ie_key") or "").lower()
    for name in ("soundcloud", "bandcamp", "youtube"):
        if key.startswith(name):
            return name
    return "other"


def _source(site: str, info: dict | None = None) -> dict:
    name = SITE_NAMES.get(site)
    if site == "other" and info:
        name = info.get("extractor_key") or info.get("extractor") or info.get("ie_key") or "the web"
    return {"site": site, "name": name or site}


def _clean_artist(name: str | None) -> str | None:
    return re.sub(r"\s*-\s*Topic\s*$", "", name).strip() if name else None


def _small_thumbnail(info: dict) -> str | None:
    vid = youtube_id(info.get("webpage_url") or info.get("url") or "") or (
        info.get("id") if (info.get("extractor_key") or info.get("ie_key") or "").lower().startswith("youtube") else None)
    if vid:
        return f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg"
    thumbs = [t for t in info.get("thumbnails") or [] if isinstance(t, dict) and t.get("url")]
    sized = [t for t in thumbs if isinstance(t.get("width"), int) and 120 <= t["width"] <= 500]
    if sized:
        return max(sized, key=lambda t: t["width"])["url"]
    return info.get("thumbnail") or (thumbs[-1]["url"] if thumbs else None)


def _duration(value) -> float | None:
    return float(value) if isinstance(value, (int, float)) and value > 0 else None


def _entry_url(e: dict) -> str | None:
    url = e.get("webpage_url") or e.get("url")
    if url and not url.startswith("http"):
        vid = e.get("id")
        if (e.get("ie_key") or "").lower().startswith("youtube") and vid:
            return f"https://www.youtube.com/watch?v={vid}"
        return None
    return url


class Resolver:
    def __init__(self, http: Http | None = None, ytdlp: YtDlp | None = None, thumbnails: bool = True):
        self.http = http or Http()
        self.ytdlp = ytdlp or YtDlp()
        self.thumbnails = thumbnails

    # ---------- public ----------

    def resolve(self, text: str) -> dict:
        if not looks_like_link(text):
            raise LinkError("This is not a link (it should start with https://).", "unsupported")
        url = normalize(text)
        site = site_of(url)
        if site == "drm":
            raise LinkError(f"{drm_site_name(url)} streams are protected against copying (DRM), so they cannot be "
                            f"fetched. Paste a Deezer, YouTube, YouTube Music, SoundCloud or Bandcamp link instead.",
                            "drm_site")
        if site == "deezer":
            out = self._resolve_deezer(url)
        else:
            out = self._resolve_direct(url)
        out = {"schema_version": SCHEMA_VERSION, "ok": True, "input_url": url, **out,
               "fetcher": {"name": "yt-dlp", "version": ytdlp_version()}}
        if self.thumbnails:
            self._embed_thumbnails(out)
        return out

    def best_page_url(self, text: str) -> tuple[str, dict]:
        """For `process`: the page whose audio will be fetched, and the resolved details."""
        url = normalize(text)
        if site_of(url) != "deezer":
            if site_of(url) == "drm":
                self.resolve(text)  # raises the drm_site error
            return url, {}
        out = self._resolve_deezer(url)
        if out["kind"] == "choose_track":
            raise LinkError(f"This Deezer link is {'an album' if out['collection']['type'] == 'album' else 'a playlist'}"
                            f": choose one track first.", "collection")
        return out["page_url"], out

    # ---------- Deezer ----------

    def _resolve_deezer(self, url: str) -> dict:
        found = deezer.resolve(url, self.http)
        if isinstance(found, deezer.DeezerCollection):
            return {
                "kind": "choose_track", "source": _source("deezer"),
                "collection": {
                    "type": found.type, "title": found.title, "artist": found.artist, "page_url": found.link,
                    "thumbnail_url": found.cover_url, "total": found.total,
                    "tracks": [{"index": i, "title": t.title, "artist": t.artist, "duration_s": t.duration_s,
                                "url": t.link} for i, t in enumerate(found.tracks)],
                },
            }
        track = found
        target = Target(title=track.title, artist=track.artist, duration_s=track.duration_s,
                        version=track.title_version, other_artists=track.contributors[1:])
        query = search_query(target)
        ranked = self._search_and_rank(target, query)
        if not ranked or ranked[0].confidence == "low":
            # One more try with a plainer query; results are merged and ranked together.
            second = f"{track.artist} {track.title_short} audio"
            more = self._search_and_rank(target, second, also=[s.candidate for s in ranked])
            if more:
                ranked = more
        if not ranked:
            raise LinkError(f"No YouTube video was found for {track.artist} - {track.title}.", "no_match")
        best = ranked[0]
        if best.score < 20:
            raise LinkError(f"No YouTube video matched {track.artist} - {track.title} closely enough "
                            f"(the closest was \"{best.candidate.title}\").", "no_match")
        return {
            "kind": "track",
            "source": _source("deezer"),
            "title": track.title,
            "artist": track.artist,
            "duration_s": track.duration_s,
            "thumbnail_url": track.cover_url,
            "page_url": best.candidate.url,
            "deezer": track.as_dict(),
            "match": {
                "site": "youtube",
                "query": query,
                "best": best.as_dict(),
                "alternatives": [s.as_dict() for s in ranked[1:1 + MAX_ALTERNATIVES]],
            },
        }

    def _search_and_rank(self, target: Target, query: str, also: list[Candidate] | None = None) -> list[Scored]:
        entries = self.ytdlp.search(query, SEARCH_COUNT)
        candidates = list(also or []) + [Candidate.from_search_entry(e) for e in entries]
        return rank(target, candidates)

    # ---------- everything else (through yt-dlp) ----------

    def _resolve_direct(self, url: str) -> dict:
        info = self.ytdlp.extract(url)
        site = _site_from_extractor(info, url)
        if info.get("_type") == "playlist" or info.get("entries") is not None:
            entries = [e for e in (info.get("entries") or []) if isinstance(e, dict)][:MAX_PLAYLIST_ENTRIES]
            tracks = []
            for i, e in enumerate(entries):
                entry_url = _entry_url(e)
                if not entry_url:
                    continue
                tracks.append({"index": i, "title": e.get("title") or entry_url,
                               "artist": _clean_artist(e.get("artist") or e.get("uploader") or e.get("channel")),
                               "duration_s": _duration(e.get("duration")), "url": entry_url})
            if not tracks:
                raise LinkError("This playlist is empty, or its tracks could not be listed.", "unavailable")
            return {"kind": "choose_track", "source": _source(site, info),
                    "collection": {"type": "playlist" if site != "bandcamp" else "album",
                                   "title": info.get("title") or "", "artist": _clean_artist(info.get("uploader") or info.get("channel")),
                                   "page_url": info.get("webpage_url") or url, "thumbnail_url": _small_thumbnail(info),
                                   "total": len(tracks), "tracks": tracks}}
        if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
            raise LinkError("This is a live stream: only finished videos can be fetched.", "live")
        duration = _duration(info.get("duration"))
        if duration and duration > MAX_LINK_DURATION_S:
            raise LinkError(f"This is {int(duration // 60)} minutes long; links are limited to "
                            f"{MAX_LINK_DURATION_S // 60} minutes.", "too_long")
        page_url = info.get("webpage_url") or url
        return {
            "kind": "track",
            "source": _source(site, info),
            "title": info.get("track") or info.get("title") or page_url,
            "artist": _clean_artist(info.get("artist") or info.get("creator") or info.get("uploader") or info.get("channel")),
            "duration_s": duration,
            "thumbnail_url": _small_thumbnail(info),
            "page_url": page_url,
            "uploader": info.get("uploader") or info.get("channel"),
        }

    # ---------- search ----------

    def search(self, query: str, limit: int = 10) -> dict:
        """`search`: Deezer tracks for an artist or a title. Picking one resolves its Deezer link,
        which finds the recording on YouTube as for a pasted Deezer link."""
        tracks, total = deezer.search(query, self.http, limit)
        out = {
            "schema_version": SCHEMA_VERSION, "ok": True, "kind": "search",
            "query": " ".join(query.split()), "source": _source("deezer"), "total": total,
            "results": [{"index": i, "title": t.title, "artist": t.artist, "album": t.album,
                         "duration_s": t.duration_s, "url": t.link, "thumbnail_url": t.cover_url}
                        for i, t in enumerate(tracks)],
        }
        if self.thumbnails:
            self._embed_thumbnails(out)
        return out

    # ---------- thumbnails ----------

    def _embed_thumbnails(self, out: dict) -> None:
        """Add `thumbnail_data` (a data: URI) next to every `thumbnail_url`, so that the app's
        window never loads anything from the network itself. A thumbnail that fails is left out."""
        holders = [out]
        if out.get("collection"):
            holders.append(out["collection"])
        if out.get("match"):
            holders += [out["match"]["best"], *out["match"]["alternatives"]]
        holders += out.get("results") or []
        holders = [h for h in holders if isinstance(h.get("thumbnail_url"), str) and h["thumbnail_url"].startswith("https://")]
        if not holders:
            return

        def fetch(h: dict) -> None:
            try:
                resp = self.http.get(h["thumbnail_url"], max_bytes=THUMBNAIL_MAX_BYTES)
            except LinkError as exc:
                log.info("thumbnail skipped: %s", exc.message)
                return
            kind = resp.content_type.split(";")[0].strip().lower()
            if kind not in _IMAGE_TYPES:
                kind = _sniff_image(resp.body)
            if kind:
                h["thumbnail_data"] = f"data:{kind};base64,{base64.b64encode(resp.body).decode('ascii')}"

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(fetch, holders))


def _sniff_image(body: bytes) -> str | None:
    if body.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if body.startswith(b"\x89PNG"):
        return "image/png"
    if body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "image/webp"
    return None


def resolve(text: str, **kwargs) -> dict:
    return Resolver(**kwargs).resolve(text)


def search(query: str, limit: int = 10, **kwargs) -> dict:
    return Resolver(**kwargs).search(query, limit)


def error_object(exc: LinkError) -> dict:
    """What `resolve --json` prints when it fails."""
    return {"schema_version": SCHEMA_VERSION, "ok": False, "error_type": exc.error_type, "reason": exc.reason,
            "message": exc.message, "fetcher": {"name": "yt-dlp", "version": ytdlp_version()}}
