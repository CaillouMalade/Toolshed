"""Pretrained Demucs (Hybrid Transformer Demucs v4) behind the Separator interface.

Weights come from the author's Hugging Face repositories at a pinned commit, as safetensors
files, into the user's Hugging Face cache (`~/.cache/huggingface/hub`, or `$HF_HOME/hub`). If
that fails, `demucs.pretrained.get_model` is tried (unpinned Hugging Face, then Meta's legacy
URL). Nothing is written inside the repository. See docs/justification/engine.md for the
licence status of the weights.
"""

from __future__ import annotations

import logging
import os
from fractions import Fraction

import numpy as np
import torch

from ..errors import EngineError
from .base import ProgressFn, Separator
from .chunking import overlap_add

log = logging.getLogger(__name__)

# model name -> (Hugging Face repo, pinned commit, bag definition file, sources)
MODELS = {
    "htdemucs_6s": ("adefossez/HTDemucs-6s", "3c5ee475be622df764938de97e4281a7b07ffa58",
                    "htdemucs_6s.yaml", ["drums", "bass", "other", "vocals", "guitar", "piano"]),
    # A bag of four networks, each fine-tuned for one source; about 4x the compute.
    "htdemucs_ft": ("adefossez/HTDemucs-ft", "d74ac89c3a1e874fc78f152555cf4d8533f06cd4",
                    "htdemucs_ft.yaml", ["drums", "bass", "other", "vocals"]),
}
HF_REPOS = {name: (repo, yaml_name) for name, (repo, _, yaml_name, _) in MODELS.items()}


def weights_cached(model_name: str = "htdemucs_6s") -> bool:
    """True if the model's files are already in the Hugging Face cache (no network)."""
    from huggingface_hub import try_to_load_from_cache

    repo, yaml_name = HF_REPOS[model_name]
    path = try_to_load_from_cache(repo, yaml_name)
    return isinstance(path, str) and os.path.isfile(path)


def _load_pinned(model_name: str):
    """Same as `demucs.hf.get_hf_model`, but at a fixed commit so the weights cannot change
    under us (a commit hash covers the SHA-256 of every weight file)."""
    import yaml
    from demucs.apply import BagOfModels
    from demucs.hf import load_safetensors_model
    from huggingface_hub import hf_hub_download

    repo, revision, yaml_name, _ = MODELS[model_name]
    with open(hf_hub_download(repo, yaml_name, revision=revision)) as fh:
        bag = yaml.safe_load(fh)
    models = [load_safetensors_model(hf_hub_download(repo, f"{sig}.safetensors", revision=revision))
              for sig in bag["models"]]
    return BagOfModels(models, bag.get("weights"), bag.get("segment"))


class DemucsSeparator(Separator):
    def __init__(self, model_name: str = "htdemucs_6s", overlap: float = 0.25, batch_size: int = 1):
        self.name = model_name
        self.overlap = overlap
        self.batch_size = batch_size
        self.model = None
        self.device = "cpu"
        self._peak_mb: float | None = None
        self._sources: list[str] = list(MODELS[model_name][3])
        self._segment = Fraction(39, 5)

    @property
    def sources(self) -> list[str]:
        return list(self._sources)

    @property
    def sample_rate(self) -> int:
        return 44100

    def load(self, device: str) -> None:
        os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
        from demucs.pretrained import get_model

        if self.model is None:
            try:
                self.model = _load_pinned(self.name)
            except Exception as pinned_exc:  # network, cache or format failure
                log.warning("pinned download of %s failed (%s), trying demucs' own loader",
                            self.name, pinned_exc)
                try:
                    self.model = get_model(self.name)
                except Exception as exc:
                    raise EngineError(f"could not load model {self.name}: {exc}", "model", "load_model") from exc
            self.model.eval()
            self._sources = list(self.model.sources)
            # HTDemucs only accepts windows up to its training length (39/5 = 7.8 s) and pads
            # shorter windows up to it, so the training length is the window we use.
            segments = [m.segment for m in self.model.models if getattr(m, "segment", None)]
            if segments:
                self._segment = min(segments)
        self.model.to(device)
        self.device = device

    def info(self) -> dict:
        return {"segment_s": round(float(self._segment), 3), "overlap": self.overlap,
                "batch_size": self.batch_size, "shifts": 0}

    def peak_memory_mb(self) -> float | None:
        return self._peak_mb

    def separate(self, mix: np.ndarray, progress: ProgressFn | None = None) -> dict[str, np.ndarray]:
        from demucs.apply import apply_model

        if self.model is None:
            raise RuntimeError("call load() first")
        wav = torch.from_numpy(np.ascontiguousarray(mix, dtype=np.float32))
        # Same normalisation as demucs.api.Separator: the model was trained on standardised input.
        ref = wav.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8
        wav = (wav - mean) / std

        def process(batch: torch.Tensor) -> torch.Tensor:
            return apply_model(self.model, batch, shifts=0, split=False)

        cuda = self.device.startswith("cuda")
        if cuda:
            torch.cuda.reset_peak_memory_stats()
        segment = int(self._segment * self.sample_rate)
        out = overlap_add(process, wav, len(self._sources), segment, self.overlap, self.device,
                          self.batch_size, progress)
        if cuda:
            torch.cuda.synchronize()
            self._peak_mb = torch.cuda.max_memory_reserved() / 2**20
        # demucs.api adds the full mean back to every source; with a DC offset in the mix that
        # gives silent stems a fake constant level (measured: -49.5 dBFS on a synthetic mix
        # with mean 0.0034). Splitting it equally keeps sum(stems) == mix without that.
        out = out * std + mean / len(self._sources)
        return {name: out[i].numpy() for i, name in enumerate(self._sources)}
