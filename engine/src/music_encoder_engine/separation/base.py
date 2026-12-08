"""The model-agnostic separator interface.

A separator takes a mixture as a NumPy array shaped (channels, samples) at its own
`sample_rate` and returns one array of the same shape per source. Nothing outside this
package knows which model is used: the pipeline only reads `name`, `sources`,
`sample_rate`, `channels` and `info()`. A future SCNet-based model implements the same
four members and registers itself in `separation/__init__.py`.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:  # annotations only: the model listing imports this without NumPy's 0.15 s
    import numpy as np

# progress(fraction within the separation stage 0..1, short message)
ProgressFn = Callable[[float, str], None]


class Separator(ABC):
    name: str = "separator"
    # Optional, shown by `music-encoder-engine models` and in the app's model list.
    description: str = ""  # one short sentence for a person choosing a model
    development_only: bool = False  # True hides the model from users (test/dev helpers)
    # Set by the pipeline before load(): called as on_download(fraction, message) while a
    # weight file downloads. Separators that cannot report downloads ignore it.
    on_download: ProgressFn | None = None

    @property
    @abstractmethod
    def sources(self) -> list[str]:
        """Output names, in output order. Used as stem file names."""

    @property
    @abstractmethod
    def sample_rate(self) -> int:
        """Sample rate the separator expects and returns."""

    @property
    def channels(self) -> int:
        return 2

    @property
    def uses_accelerator(self) -> bool:
        """False for CPU-only separators; the pipeline then reports and uses device "cpu"."""
        return True

    @abstractmethod
    def load(self, device: str) -> None:
        """Prepare the model on `device` ("cuda" or "cpu"). May download weights."""

    @abstractmethod
    def separate(self, mix: np.ndarray, progress: ProgressFn | None = None) -> dict[str, np.ndarray]:
        """Return {source name: (channels, samples) float32}, same length as `mix`."""

    def info(self) -> dict:
        """Settings recorded in result.json under `separator` (besides name/device/sources)."""
        return {}

    def peak_memory_mb(self) -> float | None:
        """Peak accelerator memory used by the last `separate` call, if measurable."""
        return None
