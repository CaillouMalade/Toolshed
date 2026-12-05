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
from dataclasses import dataclass, field

import numpy as np
import torch

from ..errors import EngineError
from .base import ProgressFn, Separator
from .chunking import overlap_add
from .weights import WeightFile, evict_if_corrupt, fetch, is_cached

log = logging.getLogger(__name__)

SAMPLE_RATE = 44100
# Stem order used for every multi-stem model, so the app's mixer looks the same whichever
# model produced the stems (it is htdemucs_6s' order).
CANONICAL_ORDER = ["drums", "bass", "other", "vocals", "guitar", "piano"]

# 62 bands over 1025 STFT bins: narrow at the bottom (2 bins = 43 Hz), wide at the top.
_BS_BANDS = (2,) * 24 + (4,) * 12 + (12,) * 8 + (24,) * 8 + (48,) * 8 + (128, 129)
_MULTI_STFT = dict(multi_stft_resolution_loss_weight=1.0,
                   multi_stft_resolutions_window_sizes=(4096, 2048, 1024, 512, 256),
                   multi_stft_hop_size=147, multi_stft_normalized=False)


@dataclass(frozen=True)
class MsstSpec:
    name: str
    arch: str  # "bs_roformer" | "mel_band_roformer" | "scnet"
    weight: WeightFile
    model_kwargs: dict
    outputs: tuple[str, ...]  # the network's own output order
    chunk_size: int  # samples per window = the length the checkpoint was trained on
    overlap: float = 0.5
    residual: str | None = None  # single-target models: name of (mix - target)
    extra: dict = field(default_factory=dict)


SPECS: dict[str, MsstSpec] = {
    # 6 stems. Config: BS-Rofo-SW-Fixed.yaml next to the checkpoint.
    "bs_roformer_sw": MsstSpec(
        name="bs_roformer_sw",
        arch="bs_roformer",
        weight=WeightFile(
            filename="BS-Rofo-SW-Fixed.ckpt",
            url="https://huggingface.co/enerjazzer/BS-ROFO-SW-Fixed/resolve/"
                "a443a2985534b3bc815ef54a5d446c6a0390f974/BS-Rofo-SW-Fixed.ckpt",
            sha256="24e7d35ee9c64415673d3fd33e06a67cac2c103c5df6267ba1576459c775916e",
            size=699412152),
        model_kwargs=dict(dim=256, depth=12, stereo=True, num_stems=6, time_transformer_depth=1,
                          freq_transformer_depth=1, linear_transformer_depth=0,
                          freqs_per_bands=_BS_BANDS, dim_head=64, heads=8, attn_dropout=0.1,
                          ff_dropout=0.1, flash_attn=True, dim_freqs_in=1025, stft_n_fft=2048,
                          stft_hop_length=512, stft_win_length=2048, stft_normalized=False,
                          mask_estimator_depth=2, mlp_expansion_factor=4, **_MULTI_STFT),
        outputs=("bass", "drums", "other", "vocals", "guitar", "piano"),
        chunk_size=588800),
    # 4 stems. Config: config.yaml in SYH99999/bs_roformer_4stems_ft.
    "bs_roformer_4stems_ft": MsstSpec(
        name="bs_roformer_4stems_ft",
        arch="bs_roformer",
        weight=WeightFile(
            filename="bs_roformer_4stems_ft.pth",
            url="https://huggingface.co/SYH99999/bs_roformer_4stems_ft/resolve/"
                "4502cc033600fed252c370857f2452518e137047/bs_roformer_4stems_ft.pth",
            sha256="a64c61c5972fe3fdf331d98f06bb4d6e237147c83a4bc71fd4e00e254c9b7652",
            size=527245586),
        model_kwargs=dict(dim=384, depth=8, stereo=True, num_stems=4, time_transformer_depth=1,
                          freq_transformer_depth=1, linear_transformer_depth=0,
                          freqs_per_bands=_BS_BANDS, dim_head=64, heads=8, attn_dropout=0.1,
                          ff_dropout=0.1, flash_attn=True, dim_freqs_in=1025, stft_n_fft=2048,
                          stft_hop_length=441, stft_win_length=2048, stft_normalized=False,
                          mask_estimator_depth=2, mlp_expansion_factor=2, **_MULTI_STFT),
        outputs=("drums", "bass", "other", "vocals"),
        chunk_size=485100),
    # 4 stems, trained on MUSDB18-HQ only. Config: config_musdb18_scnet_xl_more_wide_v5.yaml
    # (ZFTurbo release v1.0.15).
    "scnet_xl_ihf": MsstSpec(
        name="scnet_xl_ihf",
        arch="scnet",
        weight=WeightFile(
            filename="model_scnet_ep_36_sdr_10.0891.ckpt",
            url="https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/"
                "v1.0.15/model_scnet_ep_36_sdr_10.0891.ckpt",
            sha256="ac25975f0f5704f3d1a3c3c251505b7a0f417a22eafe82773440ee4f7e14b74f",
            size=214063778),
        model_kwargs=dict(sources=["drums", "bass", "other", "vocals"], audio_channels=2,
                          dims=[4, 64, 128, 256], nfft=4096, hop_size=1024, win_size=4096,
                          normalized=True, band_SR=[0.230, 0.370, 0.400], band_stride=[1, 4, 4],
                          band_kernel=[3, 4, 4], conv_depths=[3, 3, 3], compress=4, conv_kernel=3,
                          num_dplayer=8, expand=1),
        outputs=("drums", "bass", "other", "vocals"),
        chunk_size=485100),
    # Guitar only (the rest is mix - guitar). Config: config_guitar_becruily.yaml.
    "melband_guitar": MsstSpec(
        name="melband_guitar",
        arch="mel_band_roformer",
        weight=WeightFile(
            filename="becruily_guitar.ckpt",
            url="https://huggingface.co/becruily/mel-band-roformer-guitar/resolve/"
                "e9624f565871f933ac48b7b2af3fbadf763bf438/becruily_guitar.ckpt",
            sha256="83472bbf125774af5282d2e0b86df89eaf2dd45e8a4ec8d68e820ebf3e42a83c",
            size=45142183),
        model_kwargs=dict(dim=256, depth=4, stereo=True, num_stems=1, time_transformer_depth=1,
                          freq_transformer_depth=1, num_bands=60, dim_head=64, heads=8,
                          attn_dropout=0.0, ff_dropout=0.0, flash_attn=True, dim_freqs_in=1025,
                          sample_rate=44100, stft_n_fft=2048, stft_hop_length=441,
                          stft_win_length=2048, stft_normalized=False, mask_estimator_depth=2,
                          mlp_expansion_factor=1, **_MULTI_STFT),
        outputs=("guitar",),
        chunk_size=485100,
        residual="other"),
    # Vocals only (the rest is mix - vocals). Config: config_vocals_mel_band_roformer_kj.yaml.
    "melband_vocals_kj": MsstSpec(
        name="melband_vocals_kj",
        arch="mel_band_roformer",
        weight=WeightFile(
            filename="MelBandRoformer.ckpt",
            url="https://huggingface.co/KimberleyJSN/melbandroformer/resolve/"
                "ac9b0614ab3cd7f77219e18ba494dfd93956c348/MelBandRoformer.ckpt",
            sha256="87201f4d31afb5bc79993230fc49446918425574db48c01c405e44f365c7559e",
            size=913106900),
        model_kwargs=dict(dim=384, depth=6, stereo=True, num_stems=1, time_transformer_depth=1,
                          freq_transformer_depth=1, num_bands=60, dim_head=64, heads=8,
                          attn_dropout=0.0, ff_dropout=0.0, flash_attn=True, dim_freqs_in=1025,
                          sample_rate=44100, stft_n_fft=2048, stft_hop_length=441,
                          stft_win_length=2048, stft_normalized=False, mask_estimator_depth=2,
                          **_MULTI_STFT),
        outputs=("vocals",),
        chunk_size=352800,
        residual="other"),
}


def weights_cached(name: str) -> bool:
    return is_cached(SPECS[name].weight)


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

    `half_precision`: on CUDA the network runs under fp16 autocast, as the checkpoints'
    configs prescribe (`use_amp: true`). The CPU always runs fp32.
    """

    def __init__(self, spec: MsstSpec | str, overlap: float | None = None, batch_size: int = 1,
                 half_precision: bool = True):
        self.spec = SPECS[spec] if isinstance(spec, str) else spec
        self.name = self.spec.name
        self.overlap = self.spec.overlap if overlap is None else overlap
        self.batch_size = batch_size
        self.half_precision = half_precision
        self.model: torch.nn.Module | None = None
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

    def load(self, device: str) -> None:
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
            self.model = model.eval()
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
        amp = self._amp()

        def process(batch: torch.Tensor) -> torch.Tensor:
            # Half precision only ever runs on CUDA; elsewhere this is a no-op on the CPU type, so a
            # Mac without CUDA gets no "CUDA is not available" warning.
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
