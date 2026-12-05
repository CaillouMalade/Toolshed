"""`resolve` with yt-dlp and HTTP faked: links, Deezer, collections, errors, thumbnails."""

import socket
import ssl
import urllib.error

import pytest

from music_encoder_engine.contract import check_resolve
from music_encoder_engine.links import LinkError, looks_like_link
from music_encoder_engine.links.http import Response, http_status_error, network_error
from music_encoder_engine.links.resolve import Resolver, error_object
from music_encoder_engine.links.urls import deezer_target, find_deezer_link, normalize, site_of, youtube_id
from music_encoder_engine.links.ytdlp import map_error

from .link_fakes import JPEG, SEA_GLASS_RESULTS, FakeHttp, FakeYtDlp, deezer_album, deezer_search, deezer_track, yt

API = "https://api.deezer.com"


def resolver(http_routes=None, **yt_kwargs):
    http = FakeHttp({"https://i.ytimg.com/*": JPEG, "https://cdn-images.dzcdn.net/*": JPEG, **(http_routes or {})})
    return Resolver(http=http, ytdlp=FakeYtDlp(**yt_kwargs)), http


# ---------- telling links from paths ----------

@pytest.mark.parametrize("text", ["https://www.youtube.com/watch?v=abc", "http://example.com/x", "youtu.be/abcdef",
                                  "www.deezer.com/track/1", "deezer.page.link/xyz", "  <https://soundcloud.com/a/b>  ",
                                  "music.youtube.com/watch?v=abc"])
def test_links_are_recognised(text):
    assert looks_like_link(text)


@pytest.mark.parametrize("text", [r"C:\music\song.mp3", "song.mp3", "./clips/a.wav", "/home/me/a.flac",
                                  r"\\server\share\a.wav", "notes.txt/x"])
def test_paths_are_not_links(text):
    assert not looks_like_link(text)


def test_sites_and_ids():
    assert normalize(" youtu.be/abc ") == "https://youtu.be/abc"
    assert site_of("https://music.youtube.com/watch?v=x") == "youtube_music"
    assert site_of("https://m.youtube.com/watch?v=x") == "youtube"
    assert site_of("https://artist.bandcamp.com/track/a") == "bandcamp"
    assert site_of("https://open.spotify.com/track/1") == "drm"
    assert site_of("https://link.deezer.com/s/abc") == "deezer"
    assert deezer_target("https://www.deezer.com/fr/track/3135556?utm=1") == ("track", 3135556)
    assert deezer_target("https://www.deezer.com/en-gb/album/55") == ("album", 55)
    assert deezer_target("https://deezer.page.link/xyz") == ("short", None)
    assert youtube_id("https://youtu.be/abcdef?t=3") == "abcdef"
    assert youtube_id("https://www.youtube.com/watch?list=L&v=abcdefg") == "abcdefg"
    assert youtube_id("https://www.youtube.com/shorts/abcdefg") == "abcdefg"
    assert find_deezer_link('<a href="https://www.deezer.com/us/track/42?x">') == "https://www.deezer.com/us/track/42"


# ---------- Deezer ----------

def test_a_deezer_track_is_matched_on_youtube_with_alternatives():
    r, http = resolver({f"{API}/track/1001": deezer_track()}, searches={"Sea Glass": SEA_GLASS_RESULTS})
    out = r.resolve("https://www.deezer.com/en/track/1001")
    assert check_resolve(out) == []
    assert (out["kind"], out["source"]["site"], out["title"], out["artist"], out["duration_s"]) == \
        ("track", "deezer", "Sea Glass", "Paper Lanterns", 214)
    assert out["deezer"]["isrc"] == "QZFAKE2600001"
    assert out["page_url"] == "https://www.youtube.com/watch?v=topic000001"
    assert out["match"]["query"] == "Paper Lanterns - Sea Glass"
    assert len(out["match"]["alternatives"]) == 4
    assert out["match"]["best"]["confidence"] == "high"
    # Thumbnails are embedded, so the app never loads them from the network itself.
    assert out["thumbnail_data"].startswith("data:image/jpeg;base64,")
    assert all(c["thumbnail_data"].startswith("data:image/jpeg") for c in [out["match"]["best"], *out["match"]["alternatives"]])
    # Nothing is ever requested from Deezer's audio servers: the API and the cover only.
    assert all(u.startswith((API, "https://cdn-images.dzcdn.net", "https://i.ytimg.com")) for u in http.calls)


def test_a_weak_first_search_tries_a_plainer_query():
    weak = [yt("c1", "Sea Glass - Paper Lanterns (cover by Mia)", "Mia Sings", 205)]
    r, _ = resolver({f"{API}/track/1001": deezer_track()},
                    searches={"Paper Lanterns - Sea Glass": weak, "Sea Glass audio": SEA_GLASS_RESULTS})
    out = r.resolve("https://www.deezer.com/track/1001")
    assert r.ytdlp.queries == ["Paper Lanterns - Sea Glass", "Paper Lanterns Sea Glass audio"]
    assert out["match"]["best"]["url"].endswith("topic000001")


def test_no_youtube_result_is_a_no_match_error():
    r, _ = resolver({f"{API}/track/1001": deezer_track()})
    with pytest.raises(LinkError) as err:
        r.resolve("https://www.deezer.com/track/1001")
    assert (err.value.reason, err.value.error_type) == ("no_match", "source")


def test_a_deezer_album_asks_to_pick_a_track():
    r, _ = resolver({f"{API}/album/55": deezer_album()})
    out = r.resolve("https://www.deezer.com/album/55")
    assert check_resolve(out) == []
    assert out["kind"] == "choose_track" and out["collection"]["type"] == "album"
    assert [t["url"] for t in out["collection"]["tracks"]] == [f"https://www.deezer.com/track/{1000 + i}" for i in range(3)]
    assert r.ytdlp.queries == [], "nothing is searched before a track is chosen"


def test_deezer_short_links_are_followed():
    landing = Response("https://deezer.page.link/xyz", "text/html",
                       b'<html><a href="https://www.deezer.com/us/track/1001?utm=x">open</a></html>')
    r, _ = resolver({"https://deezer.page.link/xyz": landing, f"{API}/track/1001": deezer_track()},
                    searches={"Sea Glass": SEA_GLASS_RESULTS})
    assert r.resolve("deezer.page.link/xyz")["deezer"]["id"] == 1001
    redirected = Response("https://www.deezer.com/fr/track/1001", "text/html", b"")
    r, _ = resolver({"https://link.deezer.com/s/abc": redirected, f"{API}/track/1001": deezer_track()},
                    searches={"Sea Glass": SEA_GLASS_RESULTS})
    assert r.resolve("https://link.deezer.com/s/abc")["deezer"]["id"] == 1001


def test_deezer_api_errors_are_clear():
    r, _ = resolver({f"{API}/track/9": {"error": {"type": "DataException", "message": "no data", "code": 800}}})
    with pytest.raises(LinkError) as err:
        r.resolve("https://www.deezer.com/track/9")
    assert err.value.reason == "not_found" and "Deezer has no track" in err.value.message
    r, _ = resolver({f"{API}/track/9": {"error": {"type": "Exception", "message": "Quota limit exceeded", "code": 4}}})
    with pytest.raises(LinkError) as err:
        r.resolve("https://www.deezer.com/track/9")
    assert err.value.reason == "rate_limited"


def test_drm_sites_are_refused_without_any_request():
    r, http = resolver()
    with pytest.raises(LinkError) as err:
        r.resolve("https://open.spotify.com/track/abc")
    assert err.value.reason == "drm_site" and "Spotify" in err.value.message and "YouTube" in err.value.message
    assert http.calls == [] and r.ytdlp.queries == []


# ---------- direct pages ----------

def test_a_youtube_link_resolves_to_its_own_page():
    page = {"id": "abcdefghijk", "title": "Sea Glass", "uploader": "Paper Lanterns - Topic", "duration": 214,
            "webpage_url": "https://www.youtube.com/watch?v=abcdefghijk", "extractor_key": "Youtube",
            "artist": "Paper Lanterns", "track": "Sea Glass"}
    r, _ = resolver(pages={"https://youtu.be/abcdefghijk": page})
    out = r.resolve("youtu.be/abcdefghijk")
    assert check_resolve(out) == []
    assert (out["source"]["name"], out["title"], out["artist"], out["page_url"]) == \
        ("YouTube", "Sea Glass", "Paper Lanterns", "https://www.youtube.com/watch?v=abcdefghijk")
    assert out["thumbnail_url"] == "https://i.ytimg.com/vi/abcdefghijk/mqdefault.jpg"
    assert "match" not in out


def test_soundcloud_and_bandcamp_pages_and_playlists():
    sc = {"id": "1", "title": "Tide", "uploader": "Oda", "duration": 120.5, "extractor_key": "Soundcloud",
          "webpage_url": "https://soundcloud.com/oda/tide",
          "thumbnails": [{"url": "https://i1.sndcdn.com/a-t50x50.jpg", "width": 50},
                         {"url": "https://i1.sndcdn.com/a-t300x300.jpg", "width": 300}]}
    album = {"_type": "playlist", "title": "Tides", "uploader": "Oda", "extractor_key": "Bandcamp",
             "webpage_url": "https://oda.bandcamp.com/album/tides",
             "entries": [{"url": "https://oda.bandcamp.com/track/one", "title": "One", "duration": 100},
                         {"url": "https://oda.bandcamp.com/track/two", "title": "Two"}]}
    r, _ = resolver({"https://i1.sndcdn.com/*": JPEG},
                    pages={"https://soundcloud.com/oda/tide": sc, "https://oda.bandcamp.com/album/tides": album})
    out = r.resolve("https://soundcloud.com/oda/tide")
    assert out["source"]["site"] == "soundcloud" and out["thumbnail_url"].endswith("t300x300.jpg")
    out = r.resolve("https://oda.bandcamp.com/album/tides")
    assert check_resolve(out) == []
    assert out["kind"] == "choose_track" and out["collection"]["type"] == "album"
    assert [t["title"] for t in out["collection"]["tracks"]] == ["One", "Two"]


def test_long_videos_and_live_streams_are_refused_before_any_download():
    long = {"title": "Ten hours", "duration": 36000, "webpage_url": "https://www.youtube.com/watch?v=long0000000"}
    live = {"title": "Radio", "is_live": True, "webpage_url": "https://www.youtube.com/watch?v=live0000000"}
    r, _ = resolver(pages={"https://www.youtube.com/watch?v=long0000000": long,
                           "https://www.youtube.com/watch?v=live0000000": live})
    for url, reason in (("https://www.youtube.com/watch?v=long0000000", "too_long"),
                        ("https://www.youtube.com/watch?v=live0000000", "live")):
        with pytest.raises(LinkError) as err:
            r.resolve(url)
        assert err.value.reason == reason


# ---------- search by artist or title ----------

def test_search_lists_deezer_tracks_with_covers_and_never_touches_youtube():
    found = deezer_search(deezer_track(), deezer_track(1002, "Sea Glass", "Paper Lanterns", 262, version="(Live)"),
                          {**deezer_track(1003), "readable": False}, total=40)
    r, http = resolver({f"{API}/search/track?q=paper%20lanterns%20sea%20glass&limit=10": found})
    out = r.search("  paper   lanterns sea glass ")
    assert check_resolve(out) == []
    assert (out["kind"], out["query"], out["source"]["site"], out["total"]) == ("search", "paper lanterns sea glass", "deezer", 40)
    # The unreadable one is left out; the rest keep Deezer's order.
    assert [(x["index"], x["title"], x["artist"], x["album"], x["duration_s"], x["url"]) for x in out["results"]] == [
        (0, "Sea Glass", "Paper Lanterns", "Harbour Lights", 214, "https://www.deezer.com/track/1001"),
        (1, "Sea Glass (Live)", "Paper Lanterns", "Harbour Lights", 262, "https://www.deezer.com/track/1002"),
    ]
    assert all(x["thumbnail_data"].startswith("data:image/jpeg;base64,") for x in out["results"])
    assert r.ytdlp.queries == []
    assert all(u.startswith((API, "https://cdn-images.dzcdn.net")) for u in http.calls)


def test_search_limits_and_errors():
    r, http = resolver({f"{API}/search/track*": deezer_search()})
    out = r.search("nothing like this", limit=99)
    assert (out["results"], out["total"]) == ([], 0) and check_resolve(out) == []
    assert http.calls[-1].endswith("&limit=25")
    with pytest.raises(LinkError) as exc:
        r.search("   ")
    assert exc.value.reason == "unsupported"
    r, _ = resolver({f"{API}/search/track*": {"error": {"code": 4, "message": "Quota limit exceeded"}}})
    with pytest.raises(LinkError) as exc:
        r.search("sea glass")
    assert exc.value.reason == "rate_limited"
    r, _ = resolver({f"{API}/search/track*": LinkError("No connection to api.deezer.com", "network")})
    with pytest.raises(LinkError) as exc:
        r.search("sea glass")
    assert exc.value.reason == "network"


def test_a_thumbnail_that_fails_is_left_out():
    page = {"title": "Tide", "duration": 120, "webpage_url": "https://www.youtube.com/watch?v=abcdefghijk",
            "extractor_key": "Youtube"}
    r, _ = resolver({"https://i.ytimg.com/*": LinkError("No connection", "network")},
                    pages={"https://www.youtube.com/watch?v=abcdefghijk": page})
    out = r.resolve("https://www.youtube.com/watch?v=abcdefghijk")
    assert "thumbnail_data" not in out and check_resolve(out) == []
    r, _ = resolver({"https://i.ytimg.com/*": Response("x", "text/html", b"<html>")},
                    pages={"https://www.youtube.com/watch?v=abcdefghijk": page})
    assert "thumbnail_data" not in r.resolve("https://www.youtube.com/watch?v=abcdefghijk")


# ---------- error mapping ----------

@pytest.mark.parametrize("message, reason", [
    ("ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video", "private"),
    ("ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.", "age_restricted"),
    ("ERROR: [youtube] abc: The uploader has not made this video available in your country", "geo_blocked"),
    ("ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader", "unavailable"),
    ("ERROR: [youtube] abc: Sign in to confirm you\u2019re not a bot. Use --cookies-from-browser", "login_required"),
    ("ERROR: [youtube] abc: Join this channel to get access to members-only content", "login_required"),
    ("ERROR: [generic] This video is DRM protected", "drm"),
    ("ERROR: Unsupported URL: https://example.com/page", "unsupported"),
    ("ERROR: [youtube] abc: Unable to download API page: <urlopen error [Errno 11001] getaddrinfo failed>", "network"),
    ("ERROR: [soundcloud] x: Unable to download JSON metadata: <urlopen error timed out>", "network"),
    ("ERROR: [youtube] abc: Premieres in 3 hours", "live"),
    ("ERROR: [youtube] abc: Requested format is not available", "site_changed"),
    ("ERROR: [youtube] abc: HTTP Error 429: Too Many Requests", "rate_limited"),
    ("something nobody has seen before", "site_changed"),
])
def test_yt_dlp_errors_map_to_a_reason(message, reason):
    err = map_error(message)
    assert err.reason == reason
    assert err.error_type == ("network" if reason == "network" else "source")
    assert "ERROR" not in err.message
    if reason == "site_changed":
        assert "uv lock --upgrade-package yt-dlp" in err.message


def test_yt_dlp_exception_classes_are_mapped():
    from yt_dlp.utils import DownloadError, GeoRestrictedError, UnsupportedError

    geo = GeoRestrictedError("blocked")
    assert map_error(DownloadError("ERROR: blocked", (type(geo), geo, None))).reason == "geo_blocked"
    unsupported = UnsupportedError("https://example.com")
    assert map_error(unsupported).reason == "unsupported"


def test_http_failures_map_to_network_and_source_reasons():
    assert network_error("https://api.deezer.com/x", urllib.error.URLError(socket.gaierror(11001, "x"))).reason == "network"
    assert "timed out" in network_error("https://api.deezer.com/x", urllib.error.URLError(socket.timeout())).message
    assert network_error("https://a.b/x", urllib.error.URLError(ssl.SSLError())).error_type == "network"
    assert http_status_error(404, "https://api.deezer.com/x").reason == "not_found"
    assert http_status_error(429, "https://api.deezer.com/x").reason == "rate_limited"
    assert http_status_error(500, "https://api.deezer.com/x").reason == "unavailable"


def test_the_real_http_client_reports_no_network_as_network():
    """With the network refused (as in this whole test suite), the stdlib client says so plainly."""
    from music_encoder_engine.links.http import Http

    with pytest.raises(LinkError) as err:
        Http(timeout=1).get_json("https://api.deezer.com/track/1")
    assert err.value.reason == "network" and "api.deezer.com" in err.value.message


def test_error_object_follows_the_contract():
    obj = error_object(LinkError("This video is private.", "private"))
    assert check_resolve(obj) == [] and obj["ok"] is False and obj["error_type"] == "source"
    assert check_resolve({**obj, "reason": "made_up"}) != []
