"""Separator registry. Add a new model by writing a Separator subclass and one entry here."""

from __future__ import annotations

from typing import Callable

from .base import ProgressFn, Separator

DEFAULT_MODEL = "htdemucs_6s"


def _demucs() -> Separator:
    from .demucs_separator import DemucsSeparator

    return DemucsSeparator("htdemucs_6s")


def _hpss() -> Separator:
    from .hpss_baseline import HpssBaseline

    return HpssBaseline()


REGISTRY: dict[str, Callable[[], Separator]] = {
    "htdemucs_6s": _demucs,
    "hpss-baseline": _hpss,
}


def get_separator(name: str) -> Separator:
    return REGISTRY[name]()


__all__ = ["DEFAULT_MODEL", "REGISTRY", "ProgressFn", "Separator", "get_separator"]
