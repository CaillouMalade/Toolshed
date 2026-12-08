"""Separator registry. Add a new model by writing a Separator subclass and one entry here.

`REGISTRY`, `default_model` and `get_separator` are what the CLI uses. `MODEL_INFO` holds
display metadata for each model (stems, download size, licence note); it is there for the
app's model picker and for the docs, and nothing in the pipeline depends on it.
"""

from __future__ import annotations

import ctypes
import importlib.util
import logging
import platform
import re
import sys
from pathlib import Path
from typing import Callable

from .base import ProgressFn, Separator

# Chosen by measurement (docs/justification/engine.md, section 11): best on every MUSDB part and
# on the guitar test, 1.7 GB of GPU memory. htdemucs_6s, the V1 default, is about 6.5x faster.
DEFAULT_MODEL = "bs_roformer_sw"
# What `--model` defaults to when the run will be on the CPU. Measured on a 2:57 file
# (Ryzen 9 8945HS, section 11.7): bs_roformer_sw 777 s, htdemucs_6s 50 s. Same six stems.
CPU_DEFAULT_MODEL = "htdemucs_6s"


def cuda_available() -> bool:
    import torch

    return bool(torch.cuda.is_available())


def _torch_cuda_build() -> str | None:
    """The CUDA version the installed PyTorch was built for ("12.6"), read from its
    `version.py` without importing it; None for a CPU-only build. Raises when it cannot tell."""
    spec = importlib.util.find_spec("torch")
    if spec is None or not spec.origin:
        raise RuntimeError("PyTorch is not installed")
    text = (Path(spec.origin).parent / "version.py").read_text(encoding="utf-8")
    m = re.search(r"""^cuda\b[^=\n]*=\s*(None|'([^']*)'|"([^"]*)")""", text, re.MULTILINE)
    if m is None:
        raise RuntimeError("cannot read the CUDA version of the PyTorch build")
    return m.group(2) or m.group(3) or None


def _cuda_driver_devices() -> int:
    """CUDA devices the NVIDIA driver reports (cuInit + cuDeviceGetCount through the driver
    library, about 20 ms), honouring CUDA_VISIBLE_DEVICES as PyTorch does; 0 without a driver.
    Also 0 when the driver is older than the CUDA major version PyTorch was built for."""
    if sys.platform == "win32":
        names = ("nvcuda.dll",)
    elif sys.platform.startswith("linux"):
        names = ("libcuda.so.1", "libcuda.so")
    else:
        return 0
    lib = None
    for name in names:
        try:
            lib = ctypes.WinDLL(name) if sys.platform == "win32" else ctypes.CDLL(name)
            break
        except OSError:
            continue
    if lib is None:
        return 0
    if lib.cuInit(0) != 0:
        return 0
    count, version = ctypes.c_int(0), ctypes.c_int(0)
    if lib.cuDeviceGetCount(ctypes.byref(count)) != 0 or lib.cuDriverGetVersion(ctypes.byref(version)) != 0:
        return 0
    build = _torch_cuda_build()
    if build and version.value // 1000 < int(build.split(".")[0]):
        return 0
    return count.value


def cuda_available_quick() -> bool:
    """What `cuda_available` answers, without importing PyTorch (2 to 5 s and 500 MB on a CUDA
    build): a CUDA build of PyTorch and a driver that sees a device. Used by the model listing
    only; a run asks PyTorch itself. Falls back to PyTorch when the quick check cannot tell."""
    try:
        if _torch_cuda_build() is None:
            return False
        return _cuda_driver_devices() > 0
    except Exception as exc:  # unreadable install, odd driver: ask PyTorch
        logging.getLogger(__name__).info("quick CUDA check failed (%s); asking PyTorch", exc)
        return cuda_available()


def mps_available_quick() -> bool:
    """What `mps_available` answers on the PyPI builds, without importing PyTorch: an Apple
    Silicon Mac on macOS 12.3 or later (where PyTorch's Metal backend runs)."""
    if sys.platform != "darwin" or platform.machine() != "arm64":
        return False
    try:
        major, minor = (int(x) for x in (platform.mac_ver()[0].split(".") + ["0"])[:2])
    except ValueError:
        return mps_available()
    return (major, minor) >= (12, 3)


def mps_available() -> bool:
    """True on a Mac whose PyTorch can use the Apple GPU (Metal Performance Shaders)."""
    import torch

    backend = getattr(torch.backends, "mps", None)
    try:
        return bool(backend is not None and backend.is_available())
    except Exception:  # an old or broken build: no Apple GPU
        return False


def accelerator() -> str | None:
    """The accelerator `--device auto` uses: "cuda", else "mps" (Apple GPU), else None (CPU)."""
    if cuda_available():
        return "cuda"
    if mps_available():
        return "mps"
    return None


def default_model(device: str = "auto") -> str:
    """The model `process` uses when `--model` is absent, for a `--device` value.

    `DEFAULT_MODEL` when the run will use CUDA, `CPU_DEFAULT_MODEL` when it will not
    (`--device cpu` or `mps`, or `auto` on a machine without CUDA, Apple Silicon included:
    the speed of `DEFAULT_MODEL` on an Apple GPU has not been measured, and the README
    promises the fast model on machines without CUDA). `--device cuda` keeps `DEFAULT_MODEL`:
    without CUDA that run fails with a device error either way.
    """
    if device == "cuda" or (device == "auto" and cuda_available()):
        return DEFAULT_MODEL
    return CPU_DEFAULT_MODEL


def _demucs(name: str) -> Callable[[], Separator]:
    def make() -> Separator:
        from .demucs_separator import DemucsSeparator

        return DemucsSeparator(name)

    return make


def _msst(name: str) -> Callable[[], Separator]:
    def make() -> Separator:
        from .msst_separator import MsstSeparator

        return MsstSeparator(name)

    return make


def _hpss() -> Separator:
    from .hpss_baseline import HpssBaseline

    return HpssBaseline()


# Combinations (separation/combo.py) are not registered: none of the ones measured beat
# bs_roformer_sw alone. To try one, add a factory here, for example
#   CascadeSeparator("name", MsstSeparator("melband_vocals_kj"), "vocals", MsstSeparator("bs_roformer_sw"))
REGISTRY: dict[str, Callable[[], Separator]] = {
    "htdemucs_6s": _demucs("htdemucs_6s"),
    "htdemucs_ft": _demucs("htdemucs_ft"),
    "bs_roformer_sw": _msst("bs_roformer_sw"),
    "bs_roformer_4stems_ft": _msst("bs_roformer_4stems_ft"),
    "scnet_xl_ihf": _msst("scnet_xl_ihf"),
    "melband_guitar": _msst("melband_guitar"),
    "melband_vocals_kj": _msst("melband_vocals_kj"),
    "hpss-baseline": _hpss,
}


_SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"]
_FOUR = ["drums", "bass", "other", "vocals"]
_NC = "No clear licence on the weights: treat as non-commercial, personal use only."

# name -> display metadata. `commercial_use` is False unless the weights carry a licence that
# clearly allows it AND their training data does; today that is true of none of the real models
# (docs/justification/engine.md, V2 section). `for_users` is False for development-only entries.
# `default` marks DEFAULT_MODEL, the default on a machine with CUDA; see `default_model`.
MODEL_INFO: dict[str, dict] = {
    "htdemucs_6s": dict(
        label="HT Demucs (6 parts, fast)", stems=_SIX, download_mb=55, for_users=True,
        commercial_use=False, licence=_NC + " Code MIT; author: weights likely CC BY-NC."),
    "htdemucs_ft": dict(
        label="HT Demucs fine-tuned (4 parts)", stems=_FOUR, download_mb=336, for_users=True,
        commercial_use=False, licence=_NC + " Code MIT; trained on MUSDB18-HQ plus 800 songs."),
    "bs_roformer_sw": dict(
        label="BS-RoFormer SW (6 parts, best quality)", stems=_SIX, download_mb=699, for_users=True,
        commercial_use=False,
        licence="No licence declared, training data unknown, original uploader's account "
                "deleted: non-commercial, personal use only."),
    "bs_roformer_4stems_ft": dict(
        label="BS-RoFormer 4-part fine-tune", stems=_FOUR, download_mb=527, for_users=True,
        commercial_use=False,
        licence="Tagged Apache-2.0 by its uploader, but its base model and training data are "
                "not disclosed: treat as non-commercial."),
    "scnet_xl_ihf": dict(
        label="SCNet XL (4 parts)", stems=_FOUR, download_mb=214, for_users=True,
        commercial_use=False,
        licence="Code MIT; weights trained on MUSDB18-HQ, which is for non-commercial research."),
    "melband_guitar": dict(
        label="Guitar only (guitar / everything else)", stems=["guitar", "other"], download_mb=45,
        for_users=True, commercial_use=False,
        licence="No licence declared, training data unknown: non-commercial, personal use only."),
    "melband_vocals_kj": dict(
        label="Vocals only (vocals / instrumental)", stems=["vocals", "other"], download_mb=913,
        for_users=True, commercial_use=False,
        licence="Tagged MIT by its author, but training data is undisclosed: treat as non-commercial."),
    "hpss-baseline": dict(
        label="Signal-processing baseline (development only)", stems=["drums", "bass", "other"],
        download_mb=0, for_users=False, commercial_use=True, licence="No weights; engine code only."),
}
for _name, _info in MODEL_INFO.items():
    _info["default"] = _name == DEFAULT_MODEL


# What the model listing shows of each registered separator, so that listing never imports
# PyTorch: its parts in output order, whether it runs on the GPU, and the flags a person choosing
# a model sees. tests/test_cli.py checks this table against the separators themselves.
CATALOG: dict[str, dict] = {
    "htdemucs_6s": dict(sources=_SIX, uses_accelerator=True, development_only=False, description=""),
    "htdemucs_ft": dict(sources=_FOUR, uses_accelerator=True, development_only=False, description=""),
    "bs_roformer_sw": dict(sources=_SIX, uses_accelerator=True, development_only=False, description=""),
    "bs_roformer_4stems_ft": dict(sources=_FOUR, uses_accelerator=True, development_only=False, description=""),
    "scnet_xl_ihf": dict(sources=_FOUR, uses_accelerator=True, development_only=False, description=""),
    "melband_guitar": dict(sources=["guitar", "other"], uses_accelerator=True, development_only=False,
                           description=""),
    "melband_vocals_kj": dict(sources=["vocals", "other"], uses_accelerator=True, development_only=False,
                              description=""),
    "hpss-baseline": dict(sources=["drums", "bass", "other"], uses_accelerator=False, development_only=True,
                          description="Fast signal-processing split for development and tests, not a real separator."),
}


def get_separator(name: str) -> Separator:
    return REGISTRY[name]()


def weights_downloaded(name: str) -> bool | None:
    """Whether `name`'s weights are already on this machine (no network, no hashing): True,
    False, or None when unknown. The app adds a first download to its time estimates."""
    try:
        if name in ("htdemucs_6s", "htdemucs_ft"):
            from .demucs_weights import weights_cached

            return bool(weights_cached(name))
        if MODEL_INFO.get(name, {}).get("download_mb", 0) == 0:
            return True
        from .msst_specs import SPECS, weights_cached as msst_cached

        return bool(msst_cached(name)) if name in SPECS else None
    except Exception:  # an unreadable cache must not break the listing
        return None


__all__ = ["CATALOG", "CPU_DEFAULT_MODEL", "DEFAULT_MODEL", "MODEL_INFO", "REGISTRY", "ProgressFn", "Separator",
           "accelerator", "cuda_available", "cuda_available_quick", "default_model", "get_separator",
           "mps_available", "mps_available_quick", "weights_downloaded"]
