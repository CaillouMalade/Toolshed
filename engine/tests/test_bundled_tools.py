"""The tools an installed app relies on without anything else on the machine: the Deno binary
that comes with the engine (YouTube needs a JavaScript runtime) and the ffmpeg the app sets."""

from pathlib import Path

from music_encoder_engine.links import ytdlp


def test_the_engine_brings_its_own_deno():
    path = ytdlp.bundled_deno()
    assert path and Path(path).is_file(), "the deno package is an engine dependency"
    assert ytdlp.js_runtimes()["deno"] == {"path": path}
    assert "deno" in ytdlp.found_js_runtimes()


def test_without_the_deno_package_yt_dlp_searches_for_deno_itself(monkeypatch):
    monkeypatch.setattr(ytdlp, "bundled_deno", lambda: None)
    assert ytdlp.js_runtimes()["deno"] == {}


def test_yt_dlp_uses_the_ffmpeg_the_app_set(monkeypatch, tmp_path):
    monkeypatch.delenv("MUSIC_ENCODER_FFMPEG", raising=False)
    assert "ffmpeg_location" not in ytdlp.YtDlp()._opts()
    fake = tmp_path / "ffmpeg.exe"
    fake.write_bytes(b"")
    monkeypatch.setenv("MUSIC_ENCODER_FFMPEG", str(fake))
    assert ytdlp.YtDlp()._opts()["ffmpeg_location"] == str(fake)
    monkeypatch.setenv("MUSIC_ENCODER_FFMPEG", str(tmp_path / "missing.exe"))
    assert "ffmpeg_location" not in ytdlp.YtDlp()._opts()
