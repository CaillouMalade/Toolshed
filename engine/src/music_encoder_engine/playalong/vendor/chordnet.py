"""ChordNet (2E1D), the chord recogniser of ChordMini, for inference only.

Ported from ChordMini (https://github.com/ptnghia-j/ChordMini, commit aa6e3a8d, files
`src/models/chord_net.py`, `src/models/common/base_transformer.py`,
`src/models/common/temporal_smoothing.py`, `src/utils/chords.py`), MIT License,
Copyright (c) 2026 ChordMini contributors (full text in THIRD_PARTY_NOTICES.md). Changes: the
training code, dropout and loss are left out; the vocabulary is written out here.

The weights are NOT part of Toolshed: they are downloaded only when the user asks for them
(`playalong/chordmodel.py`), with a notice, because the data they were trained on is not all
licensed for commercial use (THIRD_PARTY_NOTICES.md).

Input: log-magnitude CQT, 144 bins from C1 at 24 bins per octave, hop 2048 at 22,050 Hz
(0.0929 s frames), normalised with the checkpoint's mean and std, in windows of 108 frames.
Output: per frame, logits over 170 classes: 12 roots x 14 qualities, then X (168) and N (169).
"""

from __future__ import annotations

import torch
import torch.nn.functional as F
from torch import nn

SAMPLE_RATE = 22050
HOP = 2048
N_BINS = 144
BINS_PER_OCTAVE = 24
SEQ_LEN = 108
QUALITIES = ("min", "maj", "dim", "aug", "min6", "maj6", "min7", "minmaj7", "maj7", "7", "dim7", "hdim7",
             "sus2", "sus4")
X_INDEX, N_INDEX = 168, 169

_pe_cache: dict = {}


def positional_encoding(batch: int, n_time: int, n_feature: int) -> torch.Tensor:
    key = (n_time, n_feature)
    if key not in _pe_cache:
        pos = torch.arange(n_time, dtype=torch.float32).reshape(-1, 1)
        enc = pos / torch.pow(10000, 2 * torch.arange(0, n_feature, dtype=torch.float32) / n_feature)
        enc[:, 0::2] = torch.sin(enc[:, 0::2])
        enc[:, 1::2] = torch.cos(enc[:, 1::2])
        _pe_cache[key] = enc
    return _pe_cache[key].unsqueeze(0).expand(batch, -1, -1)


class FeedForward(nn.Module):
    def __init__(self, n_feature: int):
        super().__init__()
        self.linear1 = nn.Linear(n_feature, n_feature * 4)
        self.linear2 = nn.Linear(n_feature * 4, n_feature)
        self.norm = nn.LayerNorm(n_feature * 4)
        self.norm_layer = nn.LayerNorm(n_feature)
        self.alpha = nn.Parameter(torch.zeros(1))

    def forward(self, x):
        y = self.linear2(F.relu(self.norm(self.linear1(x))))
        return self.norm_layer(x + self.alpha * y)


class EncoderF(nn.Module):
    """Attention across groups of frequency bins, within each frame."""

    def __init__(self, n_freq: int, n_group: int, n_head: int, n_layer: int, pr: float = 0.01):
        super().__init__()
        self.d_model, self.n_freq, self.n_group, self.pr = n_freq // n_group, n_freq, n_group, pr
        self.attn_layer = nn.ModuleList(nn.MultiheadAttention(self.d_model, n_head, batch_first=True) for _ in range(n_layer))
        self.ff_layer = nn.ModuleList(FeedForward(self.d_model) for _ in range(n_layer))
        self.attn_alphas = nn.ParameterList(nn.Parameter(torch.zeros(1)) for _ in range(n_layer))
        self.fc = nn.Linear(n_freq, n_freq)
        self.norm_layer = nn.LayerNorm(n_freq)

    def forward(self, x):
        b, t, _ = x.shape
        x = x.reshape(b * t, self.n_group, self.d_model)
        x = x + positional_encoding(x.shape[0], x.shape[1], x.shape[2]).to(x.device) * self.pr
        for i, (attn, ff) in enumerate(zip(self.attn_layer, self.ff_layer)):
            out, _ = attn(x, x, x, need_weights=False)
            x = ff(x + self.attn_alphas[i] * out)
        return self.norm_layer(self.fc(x.reshape(b, t, self.n_freq)))


class EncoderT(nn.Module):
    """Attention across frames."""

    def __init__(self, n_freq: int, n_head: int, n_layer: int, pr: float = 0.02):
        super().__init__()
        self.pr = pr
        self.attn_layer = nn.ModuleList(nn.MultiheadAttention(n_freq, n_head, batch_first=True) for _ in range(n_layer))
        self.ff_layer = nn.ModuleList(FeedForward(n_freq) for _ in range(n_layer))
        self.attn_alphas = nn.ParameterList(nn.Parameter(torch.zeros(1)) for _ in range(n_layer))
        self.fc = nn.Linear(n_freq, n_freq)
        self.norm_layer = nn.LayerNorm(n_freq)

    def forward(self, x):
        b, t, f = x.shape
        x = x + positional_encoding(b, t, f).to(x.device) * self.pr
        for i, (attn, ff) in enumerate(zip(self.attn_layer, self.ff_layer)):
            out, _ = attn(x, x, x, need_weights=False)
            x = ff(x + self.attn_alphas[i] * out)
        return self.norm_layer(self.fc(x))


class Decoder(nn.Module):
    def __init__(self, d_model: int, n_head: int, n_layer: int, pr: float = 0.01):
        super().__init__()
        self.pr = pr
        self.attn_layer1 = nn.ModuleList(nn.MultiheadAttention(d_model, n_head, batch_first=True) for _ in range(n_layer))
        self.attn_layer2 = nn.ModuleList(nn.MultiheadAttention(d_model, n_head, batch_first=True) for _ in range(n_layer))
        self.ff_layer = nn.ModuleList(FeedForward(d_model) for _ in range(n_layer))
        self.attn1_alphas = nn.ParameterList(nn.Parameter(torch.zeros(1)) for _ in range(n_layer))
        self.attn2_alphas = nn.ParameterList(nn.Parameter(torch.zeros(1)) for _ in range(n_layer))
        self.fc = nn.Linear(d_model, d_model)
        self.norm_layer = nn.LayerNorm(d_model)

    def forward(self, x1, x2):
        y = x1 + x2
        y = y + positional_encoding(y.shape[0], y.shape[1], y.shape[2]).to(y.device) * self.pr
        for i in range(len(self.attn_layer1)):
            out1, _ = self.attn_layer1[i](y, y, y, need_weights=False)
            y = self.norm_layer(y + self.attn1_alphas[i] * out1)
            out2, _ = self.attn_layer2[i](y, x2, x2, need_weights=False)
            y = self.norm_layer(y + self.attn2_alphas[i] * out2)
            y = self.ff_layer[i](y)
        # ChordMini's decoder also returns fc(y), which ChordNet does not use: the class layer
        # reads y itself. `fc` is kept so the checkpoint's weights load as they are.
        return y


class Transformer(nn.Module):
    def __init__(self, n_freq: int, n_group: int, f_layer: int, t_layer: int, d_layer: int, heads: int):
        super().__init__()
        self.encoder_f = nn.ModuleList([EncoderF(n_freq, n_group, heads, f_layer)])
        self.encoder_t = nn.ModuleList([EncoderT(n_freq, heads, t_layer)])
        self.decoder = Decoder(n_freq, heads, d_layer)

    def forward(self, x):
        return self.decoder(self.encoder_f[0](x), self.encoder_t[0](x))


class ChordNet(nn.Module):
    def __init__(self, n_freq: int = N_BINS, n_classes: int = 170, n_group: int = 2, f_layer: int = 5,
                 t_layer: int = 5, d_layer: int = 5, heads: int = 8):
        super().__init__()
        self.transformer = Transformer(n_freq, n_group, f_layer, t_layer, d_layer, heads)
        self.fc = nn.Linear(n_freq, n_classes)

    def forward(self, x):  # (batch, frames, 144) -> (batch, frames, 170)
        return self.fc(self.transformer(x))


def count_layers(state: dict, prefix: str, marker: str) -> int:
    found = set()
    for key in state:
        if key.startswith(prefix):
            parts = key[len(prefix):].split(".")
            if parts[0] == marker and parts[1].isdigit():
                found.add(int(parts[1]))
    return max(found) + 1


def from_state(state: dict) -> ChordNet:
    """A ChordNet shaped like the checkpoint's weights (layer counts read from their names)."""
    n_freq = state["fc.weight"].shape[1]
    d_model_f = state["transformer.encoder_f.0.attn_layer.0.out_proj.weight"].shape[0]
    model = ChordNet(n_freq=n_freq, n_classes=state["fc.weight"].shape[0], n_group=n_freq // d_model_f,
                     f_layer=count_layers(state, "transformer.encoder_f.0.", "attn_layer"),
                     t_layer=count_layers(state, "transformer.encoder_t.0.", "attn_layer"),
                     d_layer=count_layers(state, "transformer.decoder.", "attn_layer1"))
    model.load_state_dict(state)
    return model.eval()


def smooth(logits: torch.Tensor, kernel: int = 9) -> torch.Tensor:
    """Average each class's logits over `kernel` frames (ChordMini's test-time smoothing)."""
    x = logits.transpose(1, 2)
    return F.avg_pool1d(x, kernel_size=kernel, stride=1, padding=kernel // 2, count_include_pad=True).transpose(1, 2)


def label(index: int) -> tuple[int | None, str | None]:
    """(root pitch class, quality) of a class index; (None, None) for N and X."""
    if index >= X_INDEX:
        return None, None
    return index // len(QUALITIES), QUALITIES[index % len(QUALITIES)]
