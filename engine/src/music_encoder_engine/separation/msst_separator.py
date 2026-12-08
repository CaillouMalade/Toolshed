"""Band-split separators (BS-RoFormer, Mel-Band RoFormer, SCNet) behind the Separator interface.

The network definitions are vendored from ZFTurbo's Music-Source-Separation-Training (MIT, see
`vendor/msst/README.md`), because the community checkpoints were trained with exactly that
code. Each model is one `MsstSpec`: architecture, constructor arguments (copied from the
checkpoint's published YAML config), the pinned weight file, and how to window the track.

Checkpoints are plain state dicts and are loaded with `torch.load(weights_only=True)`, so a
checkpoint cannot run code on load. Licences and training data of every checkpoint are in
docs/justification/engine.md (V2 section); none of them is cleared for commercial use.
"""

from __future__ import annotations

import logging

import numpy as np
import torch

from ..errors import EngineError
from .base import ProgressFn, Separator
from .chunking import overlap_add
# The specifications live in a module without PyTorch (the model listing reads them); they are
# re-exported here for the code and tests that import them from this module.
from .msst_specs import CANONICAL_ORDER, SAMPLE_RATE, SPECS, MsstSpec, weights_cached  # noqa: F401
from .weights import evict_if_corrupt, fetch

log = logging.getLogger(__name__)


def _build(spec: MsstSpec) -> torch.nn.Module:
    if spec.arch == "bs_roformer":
        from .vendor.msst.bs_roformer import BSRoformer

        return BSRoformer(**spec.model_kwargs)
    if spec.arch == "mel_band_roformer":
        from .vendor.msst.mel_band_roformer import MelBandRoformer

        return MelBandRoformer(**spec.model_kwargs)
    if spec.arch == "scnet":
        from .vendor.msst.scnet import SCNet

        return SCNet(**spec.model_kwargs)
    raise ValueError(f"unknown architecture {spec.arch}")


def _state_dict(checkpoint) -> dict:
    for key in ("state", "state_dict", "model_state_dict"):
        if isinstance(checkpoint, dict) and key in checkpoint:
            checkpoint = checkpoint[key]
    return checkpoint


class MsstSeparator(Separator):
    """One band-split network, windowed with the shared overlap-add chunker.

    `half_precision`: on CUDA the network runs in half precision, as the checkpoints' configs
    prescribe (`use_amp: true`): in native fp16 with batched band layers for the specs marked
    `fast_fp16` (fast_roformer.py), else under fp16 autocast. The CPU and the Apple GPU run fp32.
    """

    def __init__(self, spec: MsstSpec | str, overlap: float | None = None, batch_size: int = 1,
                 half_precision: bool = True):
        self.spec = SPECS[spec] if isinstance(spec, str) else spec
        self.name = self.spec.name
        self.overlap = self.spec.overlap if overlap is None else overlap
        self.batch_size = batch_size
        self.half_precision = half_precision
        self.model: torch.nn.Module | None = None
        self.fast = False  # self.model is a FastBSRoformer (fp16, CUDA only)
        self.device = "cpu"
        self._peak_mb: float | None = None
        names = list(self.spec.outputs) + ([self.spec.residual] if self.spec.residual else [])
        self._sources = sorted(names, key=lambda n: CANONICAL_ORDER.index(n)
                               if n in CANONICAL_ORDER else len(CANONICAL_ORDER))
        if len(self.spec.outputs) == 1:  # target first, then the rest
            self._sources = names

    @property
    def sources(self) -> list[str]:
        return list(self._sources)

    @property
    def sample_rate(self) -> int:
        return SAMPLE_RATE

    def _wants_fast(self, device: str) -> bool:
        return self.spec.fast_fp16 and self.half_precision and device.startswith("cuda")

    def load(self, device: str) -> None:
        if self.model is not None and self.fast and not self._wants_fast(device):
            # The fast model holds fp16 weights for CUDA; anywhere else (the CPU retry after an
            # out-of-memory error) the network is built again from the checkpoint, in fp32.
            self.model, self.fast = None, False
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        if self.model is None:
            for attempt in (1, 2):
                path = fetch(self.spec.weight, self.on_download)
                try:
                    model = _build(self.spec)
                    state = _state_dict(torch.load(path, map_location="cpu", weights_only=True))
                    model.load_state_dict(state, strict=True)
                    break
                except EngineError:
                    raise
                except Exception as exc:
                    # A cached file is trusted by its size; if it does not load, check it
                    # against the pinned hash and fetch it again once when it is damaged.
                    if attempt == 1 and evict_if_corrupt(self.spec.weight):
                        log.warning("cached %s was damaged; downloading it again", self.spec.weight.filename)
                        continue
                    raise EngineError(f"could not load model {self.name}: {exc}", "model", "load_model") from exc
            model = model.eval()
            if self._wants_fast(device):
                from .fast_roformer import FastBSRoformer, supports

                if supports(model):
                    # Built on the CPU, so only the fp16 copy ever reaches the GPU.
                    model, self.fast = FastBSRoformer(model), True
            self.model = model
        self.model.to(device)
        self.device = device

    def info(self) -> dict:
        return {"segment_s": round(self.spec.chunk_size / SAMPLE_RATE, 3), "overlap": self.overlap,
                "batch_size": self.batch_size, "shifts": None,
                "precision": self.precision_on(self.device)}

    def precision_on(self, device: str) -> str:
        return "fp16" if self.half_precision and device.startswith("cuda") else "fp32"

    def peak_memory_mb(self) -> float | None:
        return self._peak_mb

    def _amp(self) -> bool:
        return self.precision_on(self.device) == "fp16"

    def run(self, mix: np.ndarray, progress: ProgressFn | None = None) -> torch.Tensor:
        """Network outputs for `mix` (channels, samples): tensor (len(spec.outputs), channels,
        samples) on the CPU, in the network's own output order."""
        if self.model is None:
            raise RuntimeError("call load() first")
        wav = torch.from_numpy(np.ascontiguousarray(mix, dtype=np.float32))
        segment = self.spec.chunk_size
        amp = self._amp() and not self.fast

        def process(batch: torch.Tensor) -> torch.Tensor:
            # Half precision only ever runs on CUDA; elsewhere this is a no-op on the CPU type, so a
            # Mac without CUDA gets no "CUDA is not available" warning. The fast model is fp16 itself.
            with torch.autocast(device_type="cuda" if amp else "cpu", dtype=torch.float16, enabled=amp):
                out = self.model(batch)
            if out.ndim == 3:  # single-target models return (batch, channels, time)
                out = out.unsqueeze(1)
            if out.shape[-1] < segment:  # mel-band iSTFT can come back a few samples short
                out = torch.nn.functional.pad(out, (0, segment - out.shape[-1]))
            return out[..., :segment]

        cuda = self.device.startswith("cuda")
        if cuda:
            torch.cuda.reset_peak_memory_stats()
        out = overlap_add(process, wav, len(self.spec.outputs), segment, self.overlap, self.device,
                          self.batch_size, progress, reflect_pad=True)
        if cuda:
            torch.cuda.synchronize()
            self._peak_mb = torch.cuda.max_memory_reserved() / 2**20
        return out

    def separate(self, mix: np.ndarray, progress: ProgressFn | None = None) -> dict[str, np.ndarray]:
        out = self.run(mix, progress).numpy()
        stems = {name: out[i] for i, name in enumerate(self.spec.outputs)}
        if self.spec.residual:
            stems[self.spec.residual] = (mix - out.sum(axis=0)).astype(np.float32)
        return {name: np.ascontiguousarray(stems[name], dtype=np.float32) for name in self._sources}
