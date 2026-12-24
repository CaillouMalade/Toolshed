"""Download model weights at runtime into a per-user cache, pinned by URL and SHA-256.

Nothing here writes inside the repository. Every file is described by a `WeightFile`: an
immutable URL (a Hugging Face commit or a GitHub release asset), its size and its SHA-256.
A download goes to a temporary file of its own (so two engine processes can fetch the same
model at once), is hashed, and is renamed only when the hash matches, so a half-finished or
tampered download never enters the cache. A file already in the cache is recognised by its
size alone, which keeps a normal start fast; if such a file then fails to load, `evict_if_corrupt`
hashes it and removes it when it is not the pinned file, and it is downloaded again.

Cache location: `$MUSIC_ENCODER_CACHE/models` if the variable is set, else
`~/.cache/music-encoder/models`.
"""

from __future__ import annotations

import hashlib
import logging
import os
import tempfile
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from ..errors import EngineError

log = logging.getLogger(__name__)
_CHUNK = 1 << 20


@dataclass(frozen=True)
class WeightFile:
    filename: str  # name in the cache
    url: str  # immutable: pinned commit or release asset
    sha256: str
    size: int  # bytes


def cache_dir() -> Path:
    root = os.environ.get("MUSIC_ENCODER_CACHE")
    base = Path(root) if root else Path.home() / ".cache" / "music-encoder"
    return base / "models"


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while block := fh.read(_CHUNK):
            digest.update(block)
    return digest.hexdigest()


def is_cached(weight: WeightFile) -> bool:
    """True if the file is in the cache with the expected size (no network, no hashing)."""
    path = cache_dir() / weight.filename
    return path.is_file() and path.stat().st_size == weight.size


def fetch(weight: WeightFile, progress: Callable[[float, str], None] | None = None, *, timeout: float = 60) -> Path:
    """Return the cached path of `weight`, downloading and verifying it first if needed.

    `progress(fraction, message)` is called about once per percent while downloading, so the
    app can show that a large first-run download is moving."""
    path = cache_dir() / weight.filename
    if is_cached(weight):
        return path
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        # A name of its own: another engine process downloading the same model must not write
        # into, or rename away, this one's file.
        handle, part_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".part", dir=path.parent)
    except OSError as exc:
        raise EngineError(f"cannot write to the model cache {path.parent}: {exc}", "model", "load_model") from exc
    part = Path(part_name)
    log.info("downloading %s (%.0f MB) to %s", weight.filename, weight.size / 2**20, path.parent)
    digest = hashlib.sha256()
    done, reported = 0, -1
    try:
        request = urllib.request.Request(weight.url, headers={"User-Agent": "music-encoder-engine"})
        with os.fdopen(handle, "wb") as out, urllib.request.urlopen(request, timeout=timeout) as response:
            while block := response.read(_CHUNK):
                out.write(block)
                digest.update(block)
                done += len(block)
                if progress and (percent := min(100 * done // max(weight.size, 1), 100)) > reported:
                    reported = percent
                    progress(percent / 100, f"Downloading {weight.filename}: "
                                            f"{done / 1e6:.0f} of {weight.size / 1e6:.0f} MB")
    except Exception as exc:  # network, disk
        part.unlink(missing_ok=True)
        raise EngineError(f"could not download {weight.filename}: {exc}", "model", "load_model") from exc
    if digest.hexdigest() != weight.sha256:
        part.unlink(missing_ok=True)
        raise EngineError(f"{weight.filename}: downloaded file does not match its pinned SHA-256; "
                          "refusing to load it", "model", "load_model")
    try:
        os.replace(part, path)
    except OSError as exc:
        part.unlink(missing_ok=True)
        if is_cached(weight):  # another process put the same verified file there first
            return path
        raise EngineError(f"could not store {weight.filename} in the model cache: {exc}",
                          "model", "load_model") from exc
    return path


def evict_if_corrupt(weight: WeightFile) -> bool:
    """Hash the cached file; delete it and return True if it is not the pinned file."""
    path = cache_dir() / weight.filename
    try:
        if not path.is_file() or sha256_of(path) == weight.sha256:
            return False
        log.warning("%s in the model cache does not match its pinned SHA-256; removing it", path)
        path.unlink()
        return True
    except OSError as exc:
        log.warning("could not check or remove %s: %s", path, exc)
        return False
