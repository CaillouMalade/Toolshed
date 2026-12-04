"""Combine several separators into one (an ensemble), behind the same Separator interface.

Why: two networks with different designs make partly different mistakes. Averaging their
estimates of the same stem keeps what they agree on and halves what only one of them got
wrong, so the average is usually closer to the truth than either. The cost is the sum of
their run times.

How the stems are combined (`EnsembleSeparator`):
- The `primary` model defines the output stems (for example six: drums, bass, other, vocals,
  guitar, piano).
- Each `partner` is a multi-stem model. Every stem it shares by name with the primary (vocals,
  drums, bass) is averaged with the primary's. Its "everything else" (its stems the primary
  does not average directly: `other` for a 4-stem partner) is averaged with the primary's
  everything else (other + guitar + piano), and the change goes into the primary's `other`
  stem, so guitar and piano stay as the primary made them.
- `guitar_partner` is a guitar-only model. Its guitar is averaged with the primary's guitar,
  and what that adds to or removes from the guitar stem is taken from or returned to `other`.

In every case the sum of the output stems equals the sum of the averaged estimates, so the
stems still add up to (approximately) the mix. Weights are equal; nothing is tuned.

`CascadeSeparator` is the other classic combination: a specialist for one part (vocals) runs
first, its estimate is subtracted from the mix, and a multi-stem model separates what is left.
The idea is that the second model has an easier job without the voice. The specialist's stem
is the output for that part; whatever the second model still calls by that name in the
remainder is added to it, so the stems again add up to the mix.

Only one network is on the GPU at a time: each member is moved there, run, and moved back,
so peak GPU memory is that of the largest member, not their sum.
"""

from __future__ import annotations

import numpy as np

from .base import ProgressFn, Separator

VBD = ("vocals", "drums", "bass")


def _park(member: Separator) -> None:
    """Move a member's network off the accelerator and release its cached memory."""
    model = getattr(member, "model", None)
    if model is not None and getattr(member, "device", "cpu") != "cpu":
        import torch

        model.to("cpu")
        member.device = "cpu"
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


class _Combination(Separator):
    """Shared by the combinations: members are built on the CPU and visit the GPU one at a time."""

    members: list[Separator]

    @property
    def sample_rate(self) -> int:
        return self.members[0].sample_rate

    def load(self, device: str) -> None:
        # Build every member on the CPU now, so a missing download fails in the load stage.
        for member in self.members:
            member.on_download = self.on_download
            member.load("cpu")
        self.device = device

    def peak_memory_mb(self) -> float | None:
        return self._peak_mb

    def _info(self, main: Separator) -> dict:
        """`main`'s settings plus the member list. Members rest on the CPU between runs, so
        the precision is asked for the device they run on, not the one they are parked on."""
        info = {**main.info(), "members": [m.name for m in self.members]}
        if hasattr(main, "precision_on"):
            info["precision"] = main.precision_on(self.device)
        return info

    def _run(self, member: Separator, mix: np.ndarray, progress: ProgressFn | None, index: int) -> dict:
        count = len(self.members)

        def report(fraction: float, message: str) -> None:
            if progress:
                progress((index + fraction) / count, f"{member.name} ({index + 1}/{count}): {message}")

        member.load(self.device)
        try:
            stems = member.separate(mix, report)
        finally:
            peak = member.peak_memory_mb()
            if peak is not None:
                self._peak_mb = max(self._peak_mb or 0.0, peak)
            _park(member)
        return stems


class EnsembleSeparator(_Combination):
    def __init__(self, name: str, primary: Separator, partners: list[Separator] | None = None,
                 guitar_partner: Separator | None = None):
        self.name = name
        self.primary = primary
        self.partners = list(partners or [])
        self.guitar_partner = guitar_partner
        self.device = "cpu"
        self._peak_mb: float | None = None
        for partner in self.partners:
            if not set(VBD) <= set(partner.sources) or not set(VBD) <= set(primary.sources):
                raise ValueError("ensemble members need vocals, drums and bass stems")
        if guitar_partner is not None and "guitar" not in primary.sources:
            raise ValueError("a guitar partner needs a primary model with a guitar stem")

    @property
    def members(self) -> list[Separator]:
        return [self.primary, *self.partners, *([self.guitar_partner] if self.guitar_partner else [])]

    @property
    def sources(self) -> list[str]:
        return self.primary.sources

    def info(self) -> dict:
        return self._info(self.primary)

    def separate(self, mix: np.ndarray, progress: ProgressFn | None = None) -> dict[str, np.ndarray]:
        self._peak_mb = None
        out = self._run(self.primary, mix, progress, 0)
        rest_names = [n for n in self.primary.sources if n not in VBD]  # other, guitar, piano

        if self.partners:
            count = 1 + len(self.partners)
            total = {n: out[n].astype(np.float64) for n in VBD}
            rest_primary = sum(out[n] for n in rest_names).astype(np.float64)
            rest_total = rest_primary.copy()
            for i, partner in enumerate(self.partners, start=1):
                stems = self._run(partner, mix, progress, i)
                for n in VBD:
                    total[n] += stems[n]
                rest_total += sum(v for k, v in stems.items() if k not in VBD)
                del stems
            for n in VBD:
                out[n] = (total[n] / count).astype(np.float32)
            out["other"] = (out["other"] + (rest_total / count - rest_primary)).astype(np.float32)

        if self.guitar_partner is not None:
            stems = self._run(self.guitar_partner, mix, progress, len(self.members) - 1)
            guitar = 0.5 * (out["guitar"] + stems["guitar"])
            out["other"] = (out["other"] - (guitar - out["guitar"])).astype(np.float32)
            out["guitar"] = guitar.astype(np.float32)

        return {name: out[name] for name in self.sources}


class CascadeSeparator(_Combination):
    def __init__(self, name: str, specialist: Separator, target: str, rest: Separator):
        if target not in specialist.sources or target not in rest.sources:
            raise ValueError(f"both members need a {target!r} stem")
        self.name = name
        self.specialist, self.target, self.rest = specialist, target, rest
        self.members = [specialist, rest]
        self.device = "cpu"
        self._peak_mb: float | None = None

    @property
    def sources(self) -> list[str]:
        return self.rest.sources

    def info(self) -> dict:
        return self._info(self.rest)

    def separate(self, mix: np.ndarray, progress: ProgressFn | None = None) -> dict[str, np.ndarray]:
        self._peak_mb = None
        target = self._run(self.specialist, mix, progress, 0)[self.target]
        out = self._run(self.rest, (mix - target).astype(np.float32), progress, 1)
        out[self.target] = (out[self.target] + target).astype(np.float32)
        return {name: out[name] for name in self.sources}
