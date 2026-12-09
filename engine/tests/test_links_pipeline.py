"""`process <link>`: the fetch stage, the event stream, result.json and the clean-up of the
fetched file, with yt-dlp and HTTP faked. The CLI tests at the end use links that need no
network (refused sites, text that is not a link)."""

import io
import json
import subprocess
import sys

import pytest

from music_encoder_engine import pipeline
from music_encoder_engine.contract import check_events, check_resolve, check_result
from music_encoder_engine.errors import EngineError
from music_encoder_engine.links import LinkError
from music_encoder_engine.links.fetch import fetch
from music_encoder_engine.links.resolve import Resolver
from music_encoder_engine.progress import Reporter

from .conftest import needs_ffmpeg
from .link_fakes import JPEG, SEA_GLASS_RESULTS, FakeHttp, FakeYtDlp, deezer_album, deezer_track

API = "https://api.deezer.com"


def run(link, tmp_path, ytdlp, http_routes=None):
    http = FakeHttp({"https://i.ytimg.com/*": JPEG, **(http_routes or {})})
    resolver = Resolver(http=http, ytdlp=ytdlp, thumbnails=False)
    out = io.StringIO()
    reporter = Reporter(out, json_mode=True)

    def fetcher(url, dest, progress):
        return fetch(url, dest, progress, resolver=resolver)

    try:
        result_path = pipeline.process(link, tmp_path / "out", "cpu", "hpss-baseline", reporter, fetcher=fetcher)
    except EngineError as exc:
        reporter.error(exc.stage or reporter.stage, exc.message, exc.error_type, exc.reason)
        result_path = None
    else:
        reporter.done(str(result_path), "done")
    return result_path, [json.loads(line) for line in out.getvalue().splitlines()], out.getvalue().splitlines()


@needs_ffmpeg
def test_a_youtube_link_is_fetched_then_separated_and_the_fetched_file_deleted(tmp_path):
    yt = FakeYtDlp(seconds=3.0)
    result_path, events, lines = run("https://www.youtube.com/watch?v=abcdefghijk", tmp_path, yt)
    assert check_events(lines) == []
    stages = [e["stage"] for e in events]
    assert stages.index("fetch") < stages.index("decode")
    fetch_events = [e for e in events if e["stage"] == "fetch"]
    assert max(e["percent"] for e in fetch_events) == 4.0
    assert any("Downloading audio" in e["message"] for e in fetch_events)
    assert check_result(result_path) == []
    result = json.loads(result_path.read_text(encoding="utf-8"))
    assert result["input"]["path"] == "https://www.youtube.com/watch?v=abcdefghijk"
    link = result["input"]["link"]
    assert (link["site"], link["page_url"], link["fetcher"]["name"]) == ("youtube", "https://www.youtube.com/watch?v=abcdefghijk", "yt-dlp")
    assert result["timings"]["fetch_s"] >= 0
    # The downloaded audio is gone; the stems stay in the run folder.
    (_, fetched), = yt.downloaded
    assert not fetched.exists() and not fetched.parent.exists()
    # 16-bit FLAC parts, as every new run since the storage prototype (storage.py)
    assert sorted(p.name for p in (tmp_path / "out" / "stems").iterdir()) == ["bass.flac", "drums.flac", "other.flac"]


@needs_ffmpeg
def test_the_describe_warm_up_starts_only_after_the_fetch(tmp_path, monkeypatch):
    # Found in the live check from the desktop app: the warm-up imports numba, which calls
    # colorama.init() and swaps sys.stdout; yt-dlp starting up at that moment raised a KeyError.
    started = []
    monkeypatch.setattr(pipeline, "warm_up", lambda: started.append(True))

    class WatchingYtDlp(FakeYtDlp):
        def download(self, *args, **kwargs):
            assert started == [], "the warm-up thread started before the download"
            return super().download(*args, **kwargs)

    result_path, events, _ = run("https://www.youtube.com/watch?v=abcdefghijk", tmp_path, WatchingYtDlp(seconds=2.0))
    assert result_path is not None, events[-1]
    assert started == [True]


@needs_ffmpeg
def test_a_deezer_link_fetches_the_best_youtube_match(tmp_path):
    yt = FakeYtDlp(searches={"Sea Glass": SEA_GLASS_RESULTS})
    result_path, events, lines = run("https://www.deezer.com/track/1001", tmp_path, yt,
                                     {f"{API}/track/1001": deezer_track()})
    assert check_events(lines) == []
    assert yt.downloaded[0][0] == "https://www.youtube.com/watch?v=topic000001"
    assert any(e["message"].startswith("Matched on YouTube: Sea Glass (Paper Lanterns - Topic)") for e in events)
    link = json.loads(result_path.read_text(encoding="utf-8"))["input"]["link"]
    assert link["matched_from"]["deezer"]["isrc"] == "QZFAKE2600001" and link["matched_from"]["confidence"] == "high"


@pytest.mark.parametrize("error, reason, error_type", [
    (LinkError("This video is private: only its owner can watch it.", "private"), "private", "source"),
    (LinkError("No connection to the site.", "network"), "network", "network"),
    (LinkError("This video is age-restricted.", "age_restricted"), "age_restricted", "source"),
    (LinkError("This video is not available in your country.", "geo_blocked"), "geo_blocked", "source"),
])
def test_a_failed_fetch_ends_with_an_error_event_at_the_fetch_stage(tmp_path, error, reason, error_type):
    result_path, events, lines = run("https://www.youtube.com/watch?v=abcdefghijk", tmp_path,
                                     FakeYtDlp(download_error=error))
    assert result_path is None and check_events(lines) == []
    final = events[-1]
    assert (final["event"], final["stage"], final["error_type"], final["reason"]) == ("error", "fetch", error_type, reason)


def test_an_album_link_cannot_be_processed_without_choosing_a_track(tmp_path):
    _, events, lines = run("https://www.deezer.com/album/55", tmp_path, FakeYtDlp(), {f"{API}/album/55": deezer_album()})
    assert check_events(lines) == []
    assert (events[-1]["stage"], events[-1]["reason"]) == ("fetch", "collection")


# ---------- through the command line (no network needed for these) ----------

def run_cli(*args):
    return subprocess.run([sys.executable, "-m", "music_encoder_engine", *map(str, args)],
                          capture_output=True, text=True, encoding="utf-8", timeout=600)


def test_resolve_json_prints_one_object_and_exits_1_on_a_refused_link():
    proc = run_cli("resolve", "https://open.spotify.com/track/abc", "--json")
    assert proc.returncode == 1
    lines = proc.stdout.splitlines()
    assert len(lines) == 1
    obj = json.loads(lines[0])
    assert check_resolve(obj) == [] and (obj["ok"], obj["reason"]) == (False, "drm_site")
    assert obj["fetcher"]["name"] == "yt-dlp"

    obj = json.loads(run_cli("resolve", r"C:\music\song.mp3", "--json").stdout)
    assert (obj["ok"], obj["reason"]) == (False, "unsupported")


def test_search_json_prints_one_object_and_refuses_an_empty_query():
    proc = run_cli("search", " ", "--json", "--no-thumbnails")
    assert proc.returncode == 1
    lines = proc.stdout.splitlines()
    assert len(lines) == 1
    obj = json.loads(lines[0])
    assert check_resolve(obj) == [] and (obj["ok"], obj["reason"]) == (False, "unsupported")


def test_process_with_a_refused_link_ends_with_a_fetch_error_event(tmp_path):
    proc = run_cli("process", "https://music.apple.com/album/x", "--out", tmp_path / "o", "--json")
    assert proc.returncode == 1
    lines = proc.stdout.splitlines()
    assert check_events(lines) == []
    final = json.loads(lines[-1])
    assert (final["stage"], final["error_type"], final["reason"]) == ("fetch", "source", "drm_site")
    assert "Apple Music" in final["message"]


def test_version_reports_yt_dlp_and_resolve_never_imports_torch():
    proc = run_cli("version", "--json")
    assert proc.returncode == 0, proc.stderr
    info = json.loads(proc.stdout)
    assert info["yt_dlp"]["version"] and "uv lock --upgrade-package yt-dlp" in info["yt_dlp"]["update"]
    code = ("import sys\nfrom music_encoder_engine.cli import main\n"
            "rc = main(['resolve', 'https://open.spotify.com/track/x', '--json'])\n"
            "rc = main(['search', ' ', '--json'])\n"
            "print('TORCH' if 'torch' in sys.modules else 'NO-TORCH', file=sys.stderr)\n")
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, encoding="utf-8", timeout=120)
    assert "NO-TORCH" in proc.stderr, proc.stderr


def test_process_still_rejects_an_unknown_model_with_exit_code_2(tmp_path):
    proc = run_cli("process", "https://www.youtube.com/watch?v=x", "--out", tmp_path / "o", "--model", "nope")
    assert proc.returncode == 2 and "invalid choice" in proc.stderr
