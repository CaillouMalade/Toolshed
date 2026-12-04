"""Weight download: pinned by SHA-256, cached per user, never a half-written file.
Uses file:// URLs to a temp directory, so no network."""

import hashlib

import pytest

from music_encoder_engine.errors import EngineError
from music_encoder_engine.separation import weights
from music_encoder_engine.separation.weights import WeightFile


@pytest.fixture
def cache(tmp_path, monkeypatch):
    monkeypatch.setenv("MUSIC_ENCODER_CACHE", str(tmp_path / "cache"))
    return tmp_path / "cache" / "models"


def make_remote(tmp_path, data: bytes, sha: str | None = None) -> WeightFile:
    src = tmp_path / "remote.bin"
    src.write_bytes(data)
    return WeightFile("model.ckpt", src.as_uri(), sha or hashlib.sha256(data).hexdigest(), len(data))


def test_fetch_downloads_verifies_and_caches(tmp_path, cache):
    w = make_remote(tmp_path, b"weights" * 1000)
    assert not weights.is_cached(w)
    path = weights.fetch(w)
    assert path == cache / "model.ckpt" and path.read_bytes() == b"weights" * 1000
    assert weights.is_cached(w) and weights.sha256_of(path) == w.sha256
    (tmp_path / "remote.bin").unlink()  # a cached file needs no network
    assert weights.fetch(w) == path


def test_fetch_reports_download_progress_once_per_percent(tmp_path, cache):
    w = make_remote(tmp_path, bytes(3 * (1 << 20) + 5))  # three and a bit 1 MiB blocks
    calls = []
    weights.fetch(w, lambda fraction, message: calls.append((fraction, message)))
    fractions = [f for f, _ in calls]
    assert fractions == sorted(set(fractions)) and fractions[-1] == 1.0 and len(fractions) == 4
    assert calls[-1][1] == "Downloading model.ckpt: 3 of 3 MB"
    calls.clear()
    weights.fetch(w, lambda fraction, message: calls.append(fraction))  # cached: nothing to report
    assert calls == []


def test_fetch_rejects_a_file_with_the_wrong_hash(tmp_path, cache):
    w = make_remote(tmp_path, b"tampered", sha="0" * 64)
    with pytest.raises(EngineError) as err:
        weights.fetch(w)
    assert err.value.error_type == "model" and "SHA-256" in err.value.message
    assert not list(cache.glob("*"))  # neither the file nor a .part is left behind


def test_fetch_reports_a_failed_download_as_a_model_error(tmp_path, cache):
    w = WeightFile("model.ckpt", (tmp_path / "missing.bin").as_uri(), "0" * 64, 10)
    with pytest.raises(EngineError) as err:
        weights.fetch(w)
    assert err.value.error_type == "model" and err.value.stage == "load_model"


def test_default_cache_is_in_the_user_home_not_the_repo(monkeypatch):
    monkeypatch.delenv("MUSIC_ENCODER_CACHE", raising=False)
    from pathlib import Path

    assert weights.cache_dir() == Path.home() / ".cache" / "music-encoder" / "models"
