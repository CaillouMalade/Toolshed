"""Export HT Demucs 6's network as an ONNX graph *without its weights*, for the Android app.

The phone app never contains the model (docs/mobile/MOBILE-PLAN.md): the user downloads the same
pinned safetensors file the desktop engine uses, and the app writes its fp16 tensors out as fp32
next to this graph (toolshed-sep, `weights.rs`). This script makes the two files the app ships:

- `htdemucs_6s.graph.onnx`: the network with every weight stored as ONNX "external data" in a
  file named `htdemucs_6s.weights`, which does not exist until the phone writes it;
- `htdemucs_6s.manifest.json`: for each external tensor, the safetensors key it comes from and
  where it goes in the weights file, plus the download's pinned URL, size and SHA-256.

What is exported is the network between the STFT and the inverse STFT, with the two
standardisation steps also left out (they run on the host, next to the STFT). That cut is
Gemini's `HTDemucsNormCore` from docs/mobile/proofs/gemini/proof2_onnx_mobile.py: the network
then never counts the spectrogram's 2.75 million elements, which is what overflowed in fp16.

Run with the engine's Python (PyTorch and demucs) plus the `onnx` package, on a machine where the
desktop engine has the weights cached (they are read only to check the export):

    python app/src-tauri/sep/export/export_graph.py --out <folder> [--check]

`--check` writes the weights file the way the phone does, runs the graph with ONNX Runtime on a
generated window and compares it with PyTorch.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import struct
import sys
import tempfile
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

REPO = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO / "engine" / "src"))

from music_encoder_engine.separation.demucs_separator import _load_pinned  # noqa: E402
from music_encoder_engine.separation.demucs_weights import MODELS  # noqa: E402

MODEL = "htdemucs_6s"
WEIGHTS_FILE = f"{MODEL}.weights"
SR = 44100
ALIGN = 64  # bytes: every tensor starts on a 64-byte boundary in the weights file


class HTDemucsNormCore(nn.Module):
    """HTDemucs between the STFT and the inverse STFT, standardisation on the host.

    Inputs: `xt` (1, 2, L) the standardised waveform, `x` (1, 4, F, T) the standardised
    complex-as-channels spectrogram. Outputs: `x_spec` (1, S, 4, F, T) and `x_time` (1, S, 2, L),
    both still standardised. Copied from Gemini's proof (see the module docstring).
    """

    def __init__(self, m: nn.Module, freq_bins_after_enc0: int = 512):
        super().__init__()
        self.encoder = m.encoder
        self.tencoder = m.tencoder
        self.freq_emb = m.freq_emb
        self.freq_emb_scale = m.freq_emb_scale
        self.crosstransformer = m.crosstransformer
        self.bottom_channels = m.bottom_channels
        self.channel_upsampler = getattr(m, "channel_upsampler", None)
        self.channel_downsampler = getattr(m, "channel_downsampler", None)
        self.channel_upsampler_t = getattr(m, "channel_upsampler_t", None)
        self.channel_downsampler_t = getattr(m, "channel_downsampler_t", None)
        self.decoder = m.decoder
        self.tdecoder = m.tdecoder
        self.depth = m.depth
        self.num_sources = len(m.sources)
        self.register_buffer("frs", torch.arange(freq_bins_after_enc0, dtype=torch.long), persistent=False)

    def forward(self, xt: torch.Tensor, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        b, _, fq, t_len = x.shape
        length = xt.shape[-1]
        saved, saved_t, lengths, lengths_t = [], [], [], []
        for idx, encode in enumerate(self.encoder):
            lengths.append(x.shape[-1])
            inject = None
            if idx < len(self.tencoder):
                lengths_t.append(xt.shape[-1])
                tenc = self.tencoder[idx]
                xt = tenc(xt)
                if not tenc.empty:
                    saved_t.append(xt)
                else:
                    inject = xt
            x = encode(x, inject)
            if idx == 0 and self.freq_emb is not None:
                emb = self.freq_emb(self.frs).t().unsqueeze(0).unsqueeze(-1).expand_as(x)
                x = x + self.freq_emb_scale * emb
            saved.append(x)
        if self.crosstransformer:
            if self.bottom_channels:
                bf, cf, ff, tf = x.shape
                x = self.channel_upsampler(x.reshape(bf, cf, ff * tf)).reshape(bf, -1, ff, tf)
                xt = self.channel_upsampler_t(xt)
            x, xt = self.crosstransformer(x, xt)
            if self.bottom_channels:
                bf, cf, ff, tf = x.shape
                x = self.channel_downsampler(x.reshape(bf, cf, ff * tf)).reshape(bf, -1, ff, tf)
                xt = self.channel_downsampler_t(xt)
        for idx, decode in enumerate(self.decoder):
            skip = saved.pop(-1)
            x, pre = decode(x, skip, lengths.pop(-1))
            offset = self.depth - len(self.tdecoder)
            if idx >= offset:
                tdec = self.tdecoder[idx - offset]
                length_t = lengths_t.pop(-1)
                if tdec.empty:
                    xt, _ = tdec(pre[:, :, 0], None, length_t)
                else:
                    xt, _ = tdec(xt, saved_t.pop(-1), length_t)
        return x.view(b, self.num_sources, 4, fq, t_len), xt.view(b, self.num_sources, 2, length)


def safetensors_header(path: Path) -> tuple[dict, int]:
    with open(path, "rb") as fh:
        n = struct.unpack("<Q", fh.read(8))[0]
        header = json.loads(fh.read(n))
    header.pop("__metadata__", None)
    return header, 8 + n


def weights_path() -> tuple[Path, str]:
    from huggingface_hub import hf_hub_download
    import yaml

    repo, revision, yaml_name, _ = MODELS[MODEL]
    with open(hf_hub_download(repo, yaml_name, revision=revision)) as fh:
        bag = yaml.safe_load(fh)
    assert len(bag["models"]) == 1, "htdemucs_6s is a bag of one network"
    name = f"{bag['models'][0]}.safetensors"
    return Path(hf_hub_download(repo, name, revision=revision)), name


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def export(out: Path) -> dict:
    import onnx
    from onnx import numpy_helper

    torch.backends.mha.set_fastpath_enabled(False)
    bag = _load_pinned(MODEL)
    m = copy.deepcopy(bag.models[0]).cpu().eval().float()
    seg = int(m.segment * SR)
    le = math.ceil(seg / m.hop_length)
    core = HTDemucsNormCore(m).eval()
    xt = torch.zeros(1, 2, seg)
    x = torch.zeros(1, 4, m.nfft // 2, le)

    st_path, st_name = weights_path()
    header, data_start = safetensors_header(st_path)
    state = {k: v.detach().float().numpy() for k, v in core.state_dict().items()}

    with tempfile.TemporaryDirectory() as tmp:
        full = Path(tmp) / "full.onnx"
        with torch.inference_mode():
            torch.onnx.export(core, (xt, x), str(full), dynamo=False, opset_version=17,
                              do_constant_folding=False, input_names=["xt", "x"],
                              output_names=["x_spec", "x_time"])
        model = onnx.load(str(full))

    tensors, inline_bytes, offset = [], 0, 0
    for init in model.graph.initializer:
        value = numpy_helper.to_array(init)
        key = init.name
        if key not in header:
            inline_bytes += value.nbytes
            continue
        info = header[key]
        if list(value.shape) != info["shape"] or info["dtype"] != "F16" or value.dtype != np.float32:
            raise SystemExit(f"{key}: graph {value.dtype}{list(value.shape)}, file {info['dtype']}{info['shape']}")
        if not np.array_equal(value, state[key]):
            raise SystemExit(f"{key}: the graph's copy differs from the model's")
        begin, end = info["data_offsets"]
        length = value.size * 4
        tensors.append({"name": init.name, "key": key, "shape": info["shape"],
                        "source_offset": data_start + begin, "source_length": end - begin,
                        "offset": offset, "length": length})
        init.ClearField("raw_data")
        del init.float_data[:]
        init.data_location = onnx.TensorProto.EXTERNAL
        del init.external_data[:]
        for k, v in (("location", WEIGHTS_FILE), ("offset", str(offset)), ("length", str(length))):
            entry = init.external_data.add()
            entry.key, entry.value = k, v
        offset += (length + ALIGN - 1) // ALIGN * ALIGN

    unused = sorted(set(header) - {t["key"] for t in tensors})
    out.mkdir(parents=True, exist_ok=True)
    graph_path = out / f"{MODEL}.graph.onnx"
    onnx.save(model, str(graph_path))
    repo, revision, _, sources = MODELS[MODEL]
    manifest = {
        "format": 1,
        "model": MODEL,
        "sources": sources,
        "sample_rate": SR,
        "segment_samples": seg,
        "nfft": m.nfft,
        "hop": m.hop_length,
        "frames": le,
        "download": {
            "url": f"https://huggingface.co/{repo}/resolve/{revision}/{st_name}",
            "file": st_name,
            "size": st_path.stat().st_size,
            "sha256": sha256(st_path),
        },
        "weights_file": WEIGHTS_FILE,
        "weights_size": offset,
        "graph_sha256": sha256(graph_path),
        "tensors": tensors,
    }
    (out / f"{MODEL}.manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    print(f"graph: {graph_path.stat().st_size / 1e6:.2f} MB, {len(tensors)} external tensors "
          f"({offset / 1e6:.1f} MB as fp32), {inline_bytes / 1e3:.1f} kB of constants inline, "
          f"{len(unused)} file tensors unused{': ' + ', '.join(unused[:5]) if unused else ''}")
    return manifest


def write_weights(manifest: dict, safetensors: Path, dest: Path) -> None:
    """What the phone does (toolshed-sep weights.rs), in Python: fp16 out of the file, fp32 in."""
    buf = bytearray(manifest["weights_size"])
    with open(safetensors, "rb") as fh:
        for t in manifest["tensors"]:
            fh.seek(t["source_offset"])
            half = np.frombuffer(fh.read(t["source_length"]), dtype="<f2")
            buf[t["offset"]: t["offset"] + t["length"]] = half.astype("<f4").tobytes()
    dest.write_bytes(bytes(buf))


def check(out: Path, manifest: dict) -> None:
    """Graph + phone-written weights through ONNX Runtime against PyTorch, on one generated window."""
    import onnxruntime as ort

    st_path, _ = weights_path()
    write_weights(manifest, st_path, out / WEIGHTS_FILE)
    bag = _load_pinned(MODEL)
    m = bag.models[0].cpu().eval().float()
    seg = manifest["segment_samples"]
    t = np.arange(seg) / SR
    rng = np.random.default_rng(7)
    mono = (0.3 * np.sin(2 * np.pi * 110 * t) + 0.2 * np.sin(2 * np.pi * 440 * t) * (t % 0.5 < 0.25)
            + 0.05 * rng.standard_normal(seg) * (t % 0.25 < 0.02))
    window = torch.from_numpy(np.stack([mono, 0.8 * mono]).astype(np.float32))[None]
    with torch.inference_mode():
        ref = m(window)[0].numpy()
        z = m._spec(window)
        mag = m._magnitude(z)
        mean, std = mag.mean(dim=(1, 2, 3), keepdim=True), mag.std(dim=(1, 2, 3), keepdim=True)
        meant, stdt = window.mean(dim=(1, 2), keepdim=True), window.std(dim=(1, 2), keepdim=True)
        x = ((mag - mean) / (1e-5 + std)).numpy()
        xt = ((window - meant) / (1e-5 + stdt)).numpy()
    opts = ort.SessionOptions()
    opts.enable_cpu_mem_arena = False
    opts.enable_mem_pattern = False
    opts.intra_op_num_threads = 4
    sess = ort.InferenceSession(str(out / f"{MODEL}.graph.onnx"), opts, providers=["CPUExecutionProvider"])
    xs, xtime = sess.run(None, {"xt": xt, "x": x})
    with torch.inference_mode():
        xs = torch.from_numpy(xs) * std[:, None] + mean[:, None]
        xtime = torch.from_numpy(xtime) * stdt[:, None] + meant[:, None]
        got = (xtime + m._ispec(m._mask(z, xs), seg))[0].numpy()
    err = np.sum((got - ref) ** 2) / max(np.sum(ref ** 2), 1e-20)
    print(f"check: ONNX Runtime {ort.__version__} against PyTorch, {10 * math.log10(1 / max(err, 1e-30)):.1f} dB")
    (out / WEIGHTS_FILE).unlink()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    manifest = export(args.out)
    if args.check:
        check(args.out, manifest)


if __name__ == "__main__":
    main()
