"""Export the optional chord model (ChordNet 2E1D, ChordMini, MIT) as an ONNX graph *without its
weights*, for the Android app.

As for HT Demucs (export_graph.py), the phone app never contains the weights: when the user turns
the chord model on, it downloads the same pinned checkpoint the desktop engine downloads
(engine/src/music_encoder_engine/playalong/chordmodel.py: WEIGHTS) and lays its float32 tensors
out next to this graph (toolshed-sep, `chordnet.rs`). The checkpoint is a PyTorch zip file whose
entries are stored uncompressed, so every tensor is a run of bytes at a fixed place in it. This
script makes the two files the app ships:

- `chordnet.graph.onnx`: the network and ChordMini's smoothing of its logits over 9 frames, for
  one window of 108 frames, with every weight stored as ONNX "external data" in a file named
  `chordnet.weights`, which does not exist until the phone writes it;
- `chordnet.manifest.json`: where each weight is in the checkpoint and where it goes, where the
  checkpoint keeps the input's mean and standard deviation, and the download's pinned URL, size
  and SHA-256.

Run with the engine's Python (PyTorch) plus the `onnx` package, on a machine where the desktop
engine has downloaded the chord model (`music-encoder-engine chords <run> --model chordnet`):

    python app/src-tauri/sep/export/export_chordnet.py --out <folder> [--check]

`--check` writes the weights file the way the phone does, runs the graph with ONNX Runtime on
generated input and compares it with PyTorch.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
import tempfile
import zipfile
from pathlib import Path

import numpy as np
import torch
from torch import nn

REPO = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO / "engine" / "src"))

from music_encoder_engine.playalong import chordmodel  # noqa: E402
from music_encoder_engine.playalong.vendor import chordnet as cn  # noqa: E402
from music_encoder_engine.separation.weights import cache_dir, is_cached  # noqa: E402

NAME = "chordnet"
WEIGHTS_FILE = f"{NAME}.weights"
ALIGN = 64


class Smoothed(nn.Module):
    """One window: ChordNet's logits, smoothed as chordmodel.frame_probabilities smooths them."""

    def __init__(self, model: nn.Module):
        super().__init__()
        self.model = model

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # (1, 108, 144) -> (1, 108, 170)
        return cn.smooth(self.model(x))


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def stored_entries(path: Path) -> dict[str, tuple[int, int]]:
    """Each zip entry's (offset of its bytes in the file, length); every entry must be stored
    uncompressed, as PyTorch writes them."""
    out = {}
    with zipfile.ZipFile(path) as z, open(path, "rb") as fh:
        for info in z.infolist():
            if info.compress_type != zipfile.ZIP_STORED:
                raise SystemExit(f"{info.filename} is compressed: the phone cannot read it in place")
            fh.seek(info.header_offset)
            header = fh.read(30)
            name_len, extra_len = struct.unpack("<HH", header[26:30])
            out[info.filename] = (info.header_offset + 30 + name_len + extra_len, info.file_size)
    return out


def find_once(data: bytes, needle: bytes, what: str) -> int:
    at = data.find(needle)
    if at < 0 or data.find(needle, at + 1) >= 0:
        raise SystemExit(f"{what} is not found exactly once in the checkpoint")
    return at


def scalar_place(data: bytes, by_content: dict[bytes, int], value, what: str) -> dict:
    """Where a number is in the checkpoint: a one-element tensor's storage (little-endian float32
    or float64), or a Python float pickled as BINFLOAT ("G", then the double big-endian)."""
    if isinstance(value, torch.Tensor):
        if value.numel() != 1 or value.dtype not in (torch.float32, torch.float64):
            raise SystemExit(f"{what} is a {value.dtype} tensor of {value.numel()} values")
        start = by_content.get(hashlib.sha256(bytes(value.untyped_storage())).digest())
        if start is None:
            raise SystemExit(f"{what}: its storage is not found in the checkpoint")
        size = 4 if value.dtype == torch.float32 else 8
        return {"offset": start + value.storage_offset() * size, "encoding": "f32le" if size == 4 else "f64le"}
    if not isinstance(value, float):
        raise SystemExit(f"{what} is a {type(value).__name__}, not a float: the exporter needs to learn it")
    return {"offset": find_once(data, b"G" + struct.pack(">d", value), what) + 1, "encoding": "f64be"}


def export(out: Path) -> dict:
    import onnx
    from onnx import numpy_helper

    if not is_cached(chordmodel.WEIGHTS):
        raise SystemExit("the chord model is not downloaded: run `music-encoder-engine chords <run> --model chordnet` once")
    torch.backends.mha.set_fastpath_enabled(False)
    path = cache_dir() / chordmodel.WEIGHTS.filename
    ck = torch.load(path, map_location="cpu", weights_only=True)
    state = ck["model_state_dict"]
    model = Smoothed(cn.from_state(state)).eval()
    raw = path.read_bytes()
    entries = stored_entries(path)

    # Each storage's bytes, to find where a weight is.
    by_content: dict[bytes, int] = {}
    for name, (offset, length) in entries.items():
        if "/data/" in name:
            by_content.setdefault(hashlib.sha256(raw[offset:offset + length]).digest(), offset)

    with tempfile.TemporaryDirectory() as tmp:
        full = Path(tmp) / "full.onnx"
        with torch.inference_mode():
            torch.onnx.export(model, (torch.zeros(1, cn.SEQ_LEN, cn.N_BINS),), str(full), dynamo=False, opset_version=17,
                              do_constant_folding=False, input_names=["x"], output_names=["logits"])
        graph = onnx.load(str(full))

    tensors, inline_bytes, offset = [], 0, 0
    weights = {f"model.{k}": v for k, v in state.items()}
    for init in graph.graph.initializer:
        value = numpy_helper.to_array(init)
        source = weights.get(init.name)
        if source is None:
            if any(v.shape == value.shape and np.array_equal(v.numpy(), value) for v in state.values() if v.numel() > 1):
                raise SystemExit(f"{init.name} is one of the checkpoint's tensors under another name")
            inline_bytes += value.nbytes
            continue
        if source.dtype != torch.float32 or value.dtype != np.float32 or not source.is_contiguous():
            raise SystemExit(f"{init.name}: {source.dtype}, contiguous {source.is_contiguous()}")
        if not np.array_equal(value, source.numpy()):
            raise SystemExit(f"{init.name}: the graph's copy differs from the checkpoint's")
        storage = bytes(source.untyped_storage())
        start = by_content.get(hashlib.sha256(storage).digest())
        if start is None:
            raise SystemExit(f"{init.name}: its storage is not found in the checkpoint")
        begin = start + source.storage_offset() * 4
        length = value.size * 4
        if raw[begin:begin + length] != value.astype("<f4").tobytes():
            raise SystemExit(f"{init.name}: the bytes found are not the tensor's")
        tensors.append({"name": init.name, "key": init.name.removeprefix("model."), "shape": list(value.shape),
                        "source_offset": begin, "source_length": length, "offset": offset, "length": length})
        init.ClearField("raw_data")
        del init.float_data[:]
        init.data_location = onnx.TensorProto.EXTERNAL
        del init.external_data[:]
        for k, v in (("location", WEIGHTS_FILE), ("offset", str(offset)), ("length", str(length))):
            entry = init.external_data.add()
            entry.key, entry.value = k, v
        offset += (length + ALIGN - 1) // ALIGN * ALIGN

    # What stays in the graph is the network's own arithmetic (the positional encodings, shapes):
    # none of it may be a copy of the checkpoint's weights.
    constants = 0
    for node in graph.graph.node:
        for attr in node.attribute:
            if attr.type == onnx.AttributeProto.TENSOR:
                value = numpy_helper.to_array(attr.t)
                constants += value.nbytes
                if value.size > 1 and any(v.shape == value.shape and np.array_equal(v.numpy(), value) for v in state.values()):
                    raise SystemExit(f"a constant of {node.name} is one of the checkpoint's tensors")
    inline_bytes += constants

    norm = ck["normalization"]
    out.mkdir(parents=True, exist_ok=True)
    graph_path = out / f"{NAME}.graph.onnx"
    onnx.save(graph, str(graph_path))
    w = chordmodel.WEIGHTS
    manifest = {
        "format": 1,
        "model": chordmodel.NAME,
        "download": {"url": w.url, "file": w.filename, "size": w.size, "sha256": w.sha256},
        "weights_file": WEIGHTS_FILE,
        "weights_size": offset,
        "graph_sha256": sha256(graph_path),
        "seq_len": cn.SEQ_LEN,
        "n_bins": cn.N_BINS,
        "classes": cn.N_INDEX + 1,
        "mean": scalar_place(raw, by_content, norm["mean"], "the input's mean"),
        "std": scalar_place(raw, by_content, norm["std"], "the input's standard deviation"),
        "tensors": tensors,
    }
    if sha256(path) != w.sha256:
        raise SystemExit("the cached checkpoint is not the pinned one")
    (out / f"{NAME}.manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")
    print(f"graph: {graph_path.stat().st_size / 1e3:.0f} kB, {len(tensors)} external tensors "
          f"({offset / 1e6:.1f} MB), {inline_bytes / 1e3:.1f} kB of constants inline, "
          f"{len(state) - len(tensors)} checkpoint tensors unused")
    return manifest


def write_weights(manifest: dict, checkpoint: Path, dest: Path) -> tuple[float, float]:
    """What the phone does (toolshed-sep chordnet.rs), in Python; also the mean and std."""
    buf = bytearray(manifest["weights_size"])
    data = checkpoint.read_bytes()
    for t in manifest["tensors"]:
        buf[t["offset"]: t["offset"] + t["length"]] = data[t["source_offset"]: t["source_offset"] + t["source_length"]]
    dest.write_bytes(bytes(buf))
    def scalar(p: dict) -> float:
        fmt = {"f64be": ">d", "f64le": "<d", "f32le": "<f"}[p["encoding"]]
        return struct.unpack(fmt, data[p["offset"]: p["offset"] + struct.calcsize(fmt)])[0]

    return scalar(manifest["mean"]), scalar(manifest["std"])


def check(out: Path, manifest: dict) -> None:
    """Graph + phone-written weights through ONNX Runtime against PyTorch, on generated input."""
    import onnxruntime as ort

    path = cache_dir() / chordmodel.WEIGHTS.filename
    mean, std = write_weights(manifest, path, out / WEIGHTS_FILE)
    model, want_mean, want_std = chordmodel.load()
    assert (mean, std) == (want_mean, want_std), ((mean, std), (want_mean, want_std))
    print(f"mean {mean}, std {std}: the desktop's")
    sr = cn.SAMPLE_RATE
    t = np.arange(12 * sr) / sr
    y = sum(0.2 * np.sin(2 * np.pi * f * t) * (t % 3 < 1.5 + k) for k, f in enumerate((220.0, 277.2, 329.6)))
    x = chordmodel.padded(chordmodel.model_input(y.astype(np.float32), mean, std))[: cn.SEQ_LEN][None]
    with torch.inference_mode():
        ref = cn.smooth(model(torch.from_numpy(x))).numpy()
    sess = ort.InferenceSession(str(out / f"{NAME}.graph.onnx"), providers=["CPUExecutionProvider"])
    got = sess.run(None, {"x": x})[0]
    err = float(np.max(np.abs(got - ref)))
    same = float(np.mean(got.argmax(-1) == ref.argmax(-1)))
    print(f"check: ONNX Runtime {ort.__version__} against PyTorch, largest logit difference {err:.2e}, "
          f"same best class on {100 * same:.0f} % of frames")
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
