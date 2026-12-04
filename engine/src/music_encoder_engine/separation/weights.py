"""Download model weights at runtime into a per-user cache, pinned by URL and SHA-256.

Nothing here writes inside the repository. Every file is described by a `WeightFile`: an
immutable URL (a Hugging Face commit or a GitHub release asset), its size and its SHA-256.
A download goes to `<name>.part`, is hashed, and is renamed only when the hash matches, so
a half-finished or tampered file is never loaded.

Cache location: `$MUSIC_ENCODER_CACHE/models` if the variable is set, else
`~/.cache/music-encoder/models`.
"""

from __future__ import annotations

import hashlib
import logging
import os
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


def fetch(weight: WeightFile, progress: Callable[[float, str], None] | None = None) -> Path:
    """Return the cached path of `weight`, downloading and verifying it first if needed.

    `progress(fraction, message)` is called about once per percent while downloading, so the
    app can show that a large first-run download is moving."""
    path = cache_dir() / weight.filename
    if is_cached(weight):
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    log.info("downloading %s (%.0f MB) to %s", weight.filename, weight.size / 2**20, path.parent)
    digest = hashlib.sha256()
    done, reported = 0, -1
    try:
        request = urllib.request.Request(weight.url, headers={"User-Agent": "music-encoder-engine"})
        with urllib.request.urlopen(request, timeout=60) as response, open(part, "wb") as out:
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
    os.replace(part, path)
    return path
