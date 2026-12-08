"""BS-RoFormer inference in native half precision, with the per-band layers batched.

The vendored `BSRoformer` (vendor/msst/bs_roformer.py) runs its 62 band projections and its
6 x 62 mask estimators one small layer at a time, under fp16 autocast with fp32 weights. For
inference on CUDA this module runs the same network:

- with fp16 weights and activations (no autocast), the STFT and iSTFT, the complex masking
  and the rotary position angles kept in fp32 (fp16 angles lose a radian at position 1,024);
- with the 62 band projections as 7 batched matrix products (one per run of equal-width
  bands) and each part's 62 mask MLPs as one batched product for the first layer and 7 for the
  second, instead of 62 + 6 x 124 separate launches;
- with the RMS norms as `F.rms_norm` (one fused kernel, statistics accumulated in fp32).

The arithmetic is the network's own: same weights (rounded to fp16), same operations, only
grouped. `bfloat16` is not used: it measured a 0.44 maximum error on the outputs (v0.3.1 audit).
Measured on 50 MUSDB18 clips, see docs/justification/engine.md (v0.4 section).
"""

from __future__ import annotations

import torch
import torch.nn.functional as F
from einops import pack, rearrange, unpack
from torch import nn

from .vendor.msst.bs_roformer import BSRoformer, RMSNorm


def _rms_forward(norm: RMSNorm):
    """`RMSNorm.forward` as one fused kernel: F.normalize(x) * sqrt(d) * gamma is x / rms(x) * gamma."""
    shape = (norm.gamma.shape[-1],)

    def forward(x: torch.Tensor) -> torch.Tensor:
        return F.rms_norm(x, shape, weight=norm.gamma, eps=1e-12)

    return forward


class _Rotary(nn.Module):
    """`RotaryEmbedding.rotate_queries_or_keys` for the vendored attention (interleaved pairs, no
    xpos scaling), as one complex multiplication in fp32: (x1 + i x2) e^(i pos f). The library
    computes the same rotation in fp32 too, but in about ten passes over q and k (cos, sin,
    rotate_half's negation and stack, two scales, the sum, a concatenation, the cast back);
    that was the largest share of the network's time on the GPU."""

    def __init__(self, rotary: nn.Module):
        super().__init__()
        if getattr(rotary, "use_xpos", False) or getattr(rotary, "freqs_for", "lang") != "lang":
            raise ValueError("only the plain rotary embedding is supported")
        self.register_buffer("freqs", rotary.freqs.detach().float().clone(), persistent=False)
        self.interpolate_factor = float(getattr(rotary, "interpolate_factor", 1.0))
        self._table: torch.Tensor | None = None

    def _rotation(self, n: int, device: torch.device) -> torch.Tensor:
        table = self._table
        if table is None or table.shape[0] < n or table.device != device:
            pos = torch.arange(n, device=device, dtype=torch.float32) / self.interpolate_factor
            angles = torch.outer(pos, self.freqs.to(device))
            table = torch.polar(torch.ones_like(angles), angles)  # (n, d/2) complex64
            self._table = table
        return table[:n]

    def rotate_queries_or_keys(self, t: torch.Tensor) -> torch.Tensor:
        n, d = t.shape[-2], t.shape[-1]
        pairs = torch.view_as_complex(t.float().reshape(*t.shape[:-1], d // 2, 2))
        return torch.view_as_real(pairs * self._rotation(n, t.device)).reshape(t.shape).to(t.dtype)


def _runs(widths: tuple[int, ...]) -> list[tuple[int, int, int]]:
    """Contiguous runs of equal width: [(first band, number of bands, width), ...]."""
    runs: list[tuple[int, int, int]] = []
    for i, w in enumerate(widths):
        if runs and runs[-1][2] == w and runs[-1][0] + runs[-1][1] == i:
            runs[-1] = (runs[-1][0], runs[-1][1] + 1, w)
        else:
            runs.append((i, 1, w))
    return runs


class _BandSplit(nn.Module):
    """The model's BandSplit (per band: RMSNorm over its bins, then Linear to `dim`) as one
    batched product per run of equal-width bands."""

    def __init__(self, band_split: nn.Module, dtype: torch.dtype):
        super().__init__()
        widths = tuple(band_split.dim_inputs)
        self.runs = _runs(widths)
        self.gammas = nn.ParameterList()
        self.weights = nn.ParameterList()
        self.biases = nn.ParameterList()
        for first, count, width in self.runs:
            nets = band_split.to_features[first:first + count]
            norms = [net[0] for net in nets]
            linears = [net[1] for net in nets]
            gamma = torch.stack([n.gamma.detach() * n.scale for n in norms])  # (count, width)
            weight = torch.stack([lin.weight.detach().t() for lin in linears])  # (count, width, dim)
            bias = torch.stack([lin.bias.detach() for lin in linears])  # (count, dim)
            self.gammas.append(nn.Parameter(gamma.to(dtype), requires_grad=False))
            self.weights.append(nn.Parameter(weight.to(dtype), requires_grad=False))
            self.biases.append(nn.Parameter(bias.to(dtype), requires_grad=False))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b, t, _ = x.shape
        outs = []
        offset = 0
        for (first, count, width), gamma, weight, bias in zip(self.runs, self.gammas, self.weights, self.biases):
            xs = x[..., offset:offset + count * width].reshape(b * t, count, width)
            offset += count * width
            # F.normalize(x) * sqrt(width) * gamma, per band (gamma already holds the sqrt).
            xs = F.normalize(xs.float(), dim=-1).to(x.dtype) * gamma
            y = torch.baddbmm(bias.unsqueeze(1), xs.transpose(0, 1), weight)  # (count, b*t, dim)
            outs.append(y)
        y = torch.cat(outs, dim=0)  # (bands, b*t, dim)
        return y.transpose(0, 1).reshape(b, t, y.shape[0], y.shape[-1])


class _MaskEstimators(nn.Module):
    """All the parts' MaskEstimators (per band: Linear, Tanh, Linear, GLU). Per part: the first
    layer of all 62 bands as one batched product, the second as one per run of equal widths."""

    def __init__(self, estimators: nn.ModuleList, dtype: torch.dtype):
        super().__init__()
        widths = tuple(estimators[0].dim_inputs)
        self.runs = _runs(widths)
        self.w1 = nn.ParameterList()
        self.b1 = nn.ParameterList()
        self.w2 = nn.ParameterList()
        self.b2 = nn.ParameterList()
        for est in estimators:
            mlps = [seq[0] for seq in est.to_freqs]  # Sequential(MLP, GLU) -> MLP
            first = [m[0] for m in mlps]
            if any(len(m) != 3 or not isinstance(m[1], nn.Tanh) for m in mlps):
                raise ValueError("only depth-2 mask estimators are batched")
            self.w1.append(nn.Parameter(torch.stack([lin.weight.detach().t() for lin in first]).to(dtype), requires_grad=False))
            self.b1.append(nn.Parameter(torch.stack([lin.bias.detach() for lin in first]).to(dtype), requires_grad=False))
            for start, count, _ in self.runs:
                second = [m[2] for m in mlps[start:start + count]]
                self.w2.append(nn.Parameter(torch.stack([lin.weight.detach().t() for lin in second]).to(dtype), requires_grad=False))
                self.b2.append(nn.Parameter(torch.stack([lin.bias.detach() for lin in second]).to(dtype), requires_grad=False))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        """x (b, t, bands, dim) -> masks (b, parts, t, sum of widths)."""
        b, t, bands, dim = x.shape
        xb = x.permute(2, 0, 1, 3).reshape(bands, b * t, dim)
        masks = []
        n_runs = len(self.runs)
        for part, (w1, b1) in enumerate(zip(self.w1, self.b1)):
            hidden = torch.tanh(torch.baddbmm(b1.unsqueeze(1), xb, w1))  # (bands, b*t, hidden)
            outs = []
            for r, (start, count, width) in enumerate(self.runs):
                w2, b2 = self.w2[part * n_runs + r], self.b2[part * n_runs + r]
                y = torch.baddbmm(b2.unsqueeze(1), hidden[start:start + count], w2)  # (count, b*t, 2*width)
                y = F.glu(y, dim=-1)  # (count, b*t, width)
                outs.append(y.transpose(0, 1).reshape(b * t, count * width))
            masks.append(torch.cat(outs, dim=-1).reshape(b, t, -1))
        return torch.stack(masks, dim=1)


def supports(model: nn.Module) -> bool:
    """The configurations this module reproduces exactly (the shipped BS-RoFormer checkpoints)."""
    if not isinstance(model, BSRoformer) or model.skip_connection or model.use_torch_checkpoint:
        return False
    if any(len(block) != 2 for block in model.layers):  # a linear transformer: not batched here
        return False
    try:
        return all(len(seq[0]) == 3 for est in model.mask_estimators for seq in est.to_freqs)
    except TypeError:
        return False


class FastBSRoformer(nn.Module):
    """Inference-only BS-RoFormer in fp16 on CUDA. Built from a loaded `BSRoformer` (whose
    transformer layers it shares and converts to fp16 in place: build it once, after loading,
    and use this module instead of the original afterwards)."""

    def __init__(self, model: BSRoformer, dtype: torch.dtype = torch.float16):
        super().__init__()
        if not supports(model):
            raise ValueError("this BS-RoFormer configuration is not supported by the fast path")
        self.dtype = dtype
        self.audio_channels = model.audio_channels
        self.zero_dc = model.zero_dc
        self.stft_kwargs = dict(model.stft_kwargs)
        self.stft_window_fn = model.stft_window_fn
        self.band_split = _BandSplit(model.band_split, dtype)
        self.mask_estimators = _MaskEstimators(model.mask_estimators, dtype)
        self.layers = model.layers
        self.final_norm = model.final_norm
        self.layers.to(dtype)
        self.final_norm.to(dtype)
        for module in [*self.layers.modules(), self.final_norm]:
            if isinstance(module, RMSNorm):
                module.forward = _rms_forward(module)
        # Rotary angles in fp32 (position x frequency reaches 1,151 rad on the time axis, where
        # fp16 is only accurate to a radian), applied as one complex product. The time and the
        # frequency transformers each share one embedding across layers; so do the replacements.
        fast_rotary: dict[int, _Rotary] = {}
        for module in self.layers.modules():
            embed = getattr(module, "rotary_embed", None)
            if embed is not None:
                if id(embed) not in fast_rotary:
                    fast_rotary[id(embed)] = _Rotary(embed)
                module.rotary_embed = fast_rotary[id(embed)]
        self.eval()

    @torch.inference_mode()
    def forward(self, raw_audio: torch.Tensor) -> torch.Tensor:
        """(batch, channels, samples) fp32 -> (batch, parts, channels, samples) fp32."""
        device = raw_audio.device
        raw_audio, packed = pack([raw_audio.float()], "* t")
        window = self.stft_window_fn(device=device)
        spec = torch.view_as_real(torch.stft(raw_audio, **self.stft_kwargs, window=window, return_complex=True))
        spec = unpack(spec, packed, "* f t c")[0]
        spec = rearrange(spec, "b s f t c -> b (f s) t c")
        x = rearrange(spec, "b f t c -> b t (f c)").to(self.dtype)

        x = self.band_split(x)
        for time_transformer, freq_transformer in self.layers:
            x = rearrange(x, "b t f d -> b f t d")
            x, ps = pack([x], "* t d")
            x = time_transformer(x)
            x, = unpack(x, ps, "* t d")
            x = rearrange(x, "b f t d -> b t f d")
            x, ps = pack([x], "* f d")
            x = freq_transformer(x)
            x, = unpack(x, ps, "* f d")
        x = self.final_norm(x)

        mask = self.mask_estimators(x).float()
        mask = rearrange(mask, "b n t (f c) -> b n f t c", c=2)
        spec = torch.view_as_complex(rearrange(spec, "b f t c -> b 1 f t c").contiguous())
        out = spec * torch.view_as_complex(mask.contiguous())
        out = rearrange(out, "b n (f s) t -> (b n s) f t", s=self.audio_channels)
        if self.zero_dc:
            out[:, 0] = 0.0
        audio = torch.istft(out, **self.stft_kwargs, window=window, return_complex=False, length=raw_audio.shape[-1])
        return rearrange(audio, "(b n s) t -> b n s t", s=self.audio_channels, n=mask.shape[1])


__all__ = ["FastBSRoformer", "supports"]
