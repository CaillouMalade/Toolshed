"""Fakes for the links tests: an HTTP client and a yt-dlp wrapper that answer from fixture data.
All artists, titles and channels here are invented; nothing is fetched."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from music_encoder_engine import synth
from music_encoder_engine.links.errors import LinkError
from music_encoder_engine.links.http import Response

from .conftest import write_wav

# A 1x1 JPEG header is enough for the sniffing code; the app never decodes it in these tests.
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 60


def deezer_track(track_id=1001, title="Sea Glass", artist="Paper Lanterns", duration=214, version="",
                 isrc="QZFAKE2600001", album="Harbour Lights"):
    full = f"{title} {version}".strip()
    return {
        "id": track_id, "readable": True, "title": full, "title_short": title, "title_version": version,
        "isrc": isrc, "link": f"https://www.deezer.com/track/{track_id}", "duration": duration,
        "artist": {"id": 7, "name": artist},
        "contributors": [{"id": 7, "name": artist}],
        "album": {"id": 55, "title": album,
                  "cover_medium": "https://cdn-images.dzcdn.net/images/cover/fake/250x250.jpg"},
    }


def deezer_album(album_id=55, n=3):
    return {
        "id": album_id, "title": "Harbour Lights", "link": f"https://www.deezer.com/album/{album_id}",
        "cover_medium": "https://cdn-images.dzcdn.net/images/cover/fake/250x250.jpg", "nb_tracks": n,
        "artist": {"name": "Paper Lanterns"},
        "tracks": {"data": [{"id": 1000 + i, "title": f"Song {i}", "duration": 180 + i,
                             "link": f"https://www.deezer.com/track/{1000 + i}",
                             "artist": {"name": "Paper Lanterns"}} for i in range(n)]},
    }


def deezer_search(*tracks, total=None):
    """What api.deezer.com/search/track answers: the track objects, without contributors or ISRC."""
    data = []
    for t in tracks:
        item = {k: v for k, v in t.items() if k not in ("contributors", "isrc")}
        item["album"] = {**t["album"], "cover_small": "https://cdn-images.dzcdn.net/images/cover/fake/56x56.jpg"}
        data.append(item)
    return {"data": data, "total": len(data) if total is None else total}


def yt(vid, title, channel, duration, views=1000, verified=False, description="", live_status=None):
    return {"_type": "url", "ie_key": "Youtube", "id": vid, "url": f"https://www.youtube.com/watch?v={vid}",
            "title": title, "channel": channel, "duration": duration, "view_count": views,
            "channel_is_verified": verified or None, "description": description, "live_status": live_status}


SEA_GLASS_RESULTS = [
    yt("live0000001", "Paper Lanterns - Sea Glass (Live at the Harbour Hall)", "Paper Lanterns", 262, 90_000, True),
    yt("video000001", "Paper Lanterns - Sea Glass (Official Video)", "PaperLanternsVEVO", 231, 2_000_000, True),
    yt("topic000001", "Sea Glass", "Paper Lanterns - Topic", 214, 40_000,
       description="Provided to YouTube by Harbour Records Sea Glass · Paper Lanterns"),
    yt("lyrics00001", "Paper Lanterns - Sea Glass (Lyrics)", "Lyric Hub", 213, 500_000),
    yt("cover000001", "Sea Glass - Paper Lanterns (cover by Mia)", "Mia Sings", 205, 3_000),
]


class FakeHttp:
    """Answers GET requests from a dict url -> dict (JSON), bytes, Response or exception."""

    def __init__(self, routes: dict):
        self.routes = routes
        self.calls: list[str] = []

    def _answer(self, url: str):
        self.calls.append(url)
        for key, value in self.routes.items():
            if url == key or (key.endswith("*") and url.startswith(key[:-1])):
                if isinstance(value, BaseException):
                    raise value
                return value
        raise LinkError(f"Nothing was found at this link (fake 404 for {url}).", "not_found")

    def get(self, url: str, max_bytes: int = 2_000_000) -> Response:
        value = self._answer(url)
        if isinstance(value, Response):
            return value
        if isinstance(value, (bytes, bytearray)):
            return Response(url, "image/jpeg", bytes(value))
        return Response(url, "application/json", json.dumps(value).encode())

    def get_json(self, url: str) -> dict:
        value = self._answer(url)
        if isinstance(value, Response):
            return json.loads(value.body)
        return value


class FakeYtDlp:
    """search(query) -> entries, extract(url) -> info, download(url) -> a generated WAV."""

    def __init__(self, searches=None, pages=None, download_error: LinkError | None = None, seconds=3.0):
        self.searches = searches or {}
        self.pages = pages or {}
        self.download_error = download_error
        self.seconds = seconds
        self.queries: list[str] = []
        self.downloaded: list[tuple[str, Path]] = []

    def search(self, query: str, count: int = 5):
        self.queries.append(query)
        for key, entries in self.searches.items():
            if key in query:
                return entries[:count]
        return []

    def extract(self, url: str) -> dict:
        value = self.pages.get(url)
        if isinstance(value, BaseException):
            raise value
        if value is None:
            raise LinkError("This site is not supported: no audio was found at this link.", "unsupported")
        return value

    def download(self, url, dest_dir: Path, on_progress, max_duration_s=None):
        if self.download_error:
            raise self.download_error
        for i in range(1, 5):
            on_progress(i / 4, f"{i} of 4 MB")
        band = synth.band_mix(self.seconds, 44100)
        file = write_wav(dest_dir / "fetched.wav", synth.to_stereo(sum(band.values())).astype(np.float32))
        self.downloaded.append((url, file))
        return file, {"webpage_url": url, "title": "Fetched (fake)", "uploader": "Fake Channel",
                      "duration": self.seconds, "format_id": "251", "acodec": "opus"}
