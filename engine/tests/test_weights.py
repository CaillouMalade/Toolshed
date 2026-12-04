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


def test_two_downloads_of_the_same_model_do_not_share_a_temporary_file(tmp_path, cache):
    """Another engine process may be downloading the same model: its file is left alone."""
    w = make_remote(tmp_path, b"weights" * 1000)
    cache.mkdir(parents=True)
    other = cache / "model.ckpt.part"  # the fixed name every process used before
    with open(other, "wb") as held_open:
        held_open.write(b"half a download")
        held_open.flush()
        path = weights.fetch(w)
        assert weights.sha256_of(path) == w.sha256
    assert other.read_bytes() == b"half a download"
    assert sorted(p.name for p in cache.iterdir()) == ["model.ckpt", "model.ckpt.part"]


def test_losing_the_race_to_store_a_file_is_not_an_error(tmp_path, cache, monkeypatch):
    w = make_remote(tmp_path, b"weights" * 1000)

    def someone_else_was_first(src, dst):
        (cache / "model.ckpt").write_bytes(b"weights" * 1000)
        raise PermissionError("[WinError 32] the file is being used by another process")

    monkeypatch.setattr(weights.os, "replace", someone_else_was_first)
    assert weights.fetch(w) == cache / "model.ckpt"
    assert [p.name for p in cache.iterdir()] == ["model.ckpt"]  # the temporary file is gone

    (cache / "model.ckpt").unlink()
    monkeypatch.setattr(weights.os, "replace", lambda src, dst: (_ for _ in ()).throw(PermissionError("denied")))
    with pytest.raises(EngineError) as err:
        weights.fetch(w)
    assert err.value.error_type == "model" and not list(cache.iterdir())


def test_a_damaged_cached_file_is_found_by_its_hash_and_removed(tmp_path, cache):
    w = make_remote(tmp_path, b"weights" * 1000)
    assert weights.evict_if_corrupt(w) is False  # nothing cached
    path = weights.fetch(w)
    assert weights.evict_if_corrupt(w) is False and path.is_file()  # the pinned file stays
    path.write_bytes(bytes(w.size))  # same size, other content: `is_cached` cannot tell
    assert weights.is_cached(w)
    assert weights.evict_if_corrupt(w) is True and not path.exists()
    assert weights.sha256_of(weights.fetch(w)) == w.sha256


def test_fetch_reports_a_failed_download_as_a_model_error(tmp_path, cache):
    w = WeightFile("model.ckpt", (tmp_path / "missing.bin").as_uri(), "0" * 64, 10)
    with pytest.raises(EngineError) as err:
        weights.fetch(w)
    assert err.value.error_type == "model" and err.value.stage == "load_model"


def test_default_cache_is_in_the_user_home_not_the_repo(monkeypatch):
    monkeypatch.delenv("MUSIC_ENCODER_CACHE", raising=False)
    from pathlib import Path

    assert weights.cache_dir() == Path.home() / ".cache" / "music-encoder" / "models"
