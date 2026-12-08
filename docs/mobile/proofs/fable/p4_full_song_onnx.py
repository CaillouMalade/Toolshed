"""Proof 4: a whole generated 3-minute song through the exported graph, the way a phone would do
it: host STFT -> ONNX Runtime (CPU) -> host inverse STFT -> overlap-add, one window at a time.
Reports wall time and the process's peak memory, with ONNX Runtime's memory arena on or off
(the arena is what a published phone port had to switch off to stay under the memory limit).

Run (from engine/): python ../docs/mobile/proofs/fable/p4_full_song_onnx.py <onnx_dir> <threads> <arena:0|1> [model_file]
"""
import json, sys, time
from pathlib import Path
import numpy as np, onnxruntime as ort, psutil, torch

d, threads, arena = Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3] == "1"
name = sys.argv[4] if len(sys.argv) > 4 else "htdemucs_6s_core.onnx"
from music_encoder_engine.separation.chunking import overlap_add
from music_encoder_engine.separation.demucs_separator import DemucsSeparator
from music_encoder_engine.synth import band_mix, to_stereo
torch.set_num_threads(threads)
sep = DemucsSeparator("htdemucs_6s"); sep.load("cpu"); m = sep.model.models[0].eval()
SR = 44100; SEG = int(m.segment * SR)
so = ort.SessionOptions(); so.intra_op_num_threads = threads
so.enable_cpu_mem_arena = arena; so.enable_mem_pattern = arena
s = ort.InferenceSession(str(d / name), so, providers=["CPUExecutionProvider"])
wav = torch.from_numpy(to_stereo(sum(band_mix(180.0, SR).values())).astype(np.float32))
n = [0]


def process(batch):
    z = m._spec(batch); mag = m._magnitude(z)
    x, xt = s.run(None, {"mag": mag.numpy(), "mix": batch.numpy()})
    n[0] += 1
    return torch.from_numpy(xt) + m._ispec(m._mask(z, torch.from_numpy(x)), SEG)


t = time.perf_counter()
out = overlap_add(process, wav, 6, SEG, 0.25, "cpu", 1, None)
dt = time.perf_counter() - t
pm = psutil.Process().memory_info()
print(json.dumps({"model": name, "threads": threads, "arena": arena, "song_s": 180, "windows": n[0],
                  "separate_s": round(dt, 1), "x_realtime": round(180 / dt, 2),
                  "peak_rss_mb": round(pm.peak_wset / 2**20),
                  "of_which_song_buffers_mb": round((wav.numel() + out.numel()) * 4 / 2**20),
                  "note": "the process also holds the PyTorch copy of the model (about 105 MB) for the STFT helpers"}))
