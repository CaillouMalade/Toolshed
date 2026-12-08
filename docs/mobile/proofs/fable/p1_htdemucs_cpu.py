"""Proof 1: HT Demucs 6 on the processor only, with a limited number of threads.

What it settles: how much work one 7.8 s window of htdemucs_6s is on a CPU, as the anchor for
phone estimates (a phone has no CUDA; its CPU path is the safe baseline every runtime has).

Run (from engine/, with the engine's CPU environment; weights come from the Hugging Face cache,
nothing is written into the repository):
    python ../docs/mobile/proofs/fable/p1_htdemucs_cpu.py <threads> [full]
Prints one JSON line. Audio is generated (synth.band_mix), never a recording.
"""
import json, os, sys, time
import numpy as np, psutil, torch

threads = int(sys.argv[1]); full = len(sys.argv) > 2
torch.set_num_threads(threads); torch.set_num_interop_threads(1)
from music_encoder_engine.separation.demucs_separator import DemucsSeparator
from music_encoder_engine.synth import band_mix, to_stereo

proc = psutil.Process()
sep = DemucsSeparator("htdemucs_6s"); sep.load("cpu")
m = sep.model.models[0]
params = sum(p.numel() for p in m.parameters())
out = {"threads": threads, "params_million": round(params / 1e6, 2),
       "fp32_mb": round(params * 4 / 2**20, 1), "fp16_mb": round(params * 2 / 2**20, 1),
       "rss_after_load_mb": round(proc.memory_info().rss / 2**20)}
sr = 44100
seg = int(sep._segment * sr)
mix = to_stereo(sum(band_mix(180.0 if full else 24.0, sr).values())).astype(np.float32)
if full:
    t = time.perf_counter(); stems = sep.separate(mix); dt = time.perf_counter() - t
    out.update(song_s=180, separate_s=round(dt, 1), realtime_factor=round(180 / dt, 2))
else:
    x = torch.from_numpy(mix[:, :seg])[None]
    from demucs.apply import apply_model
    times = []
    with torch.inference_mode():
        for i in range(4):
            t = time.perf_counter(); apply_model(sep.model, x, shifts=0, split=False)
            times.append(time.perf_counter() - t)
    per = min(times[1:])
    # a 180 s song at 25 % overlap is 31 windows (chunking.chunk_offsets)
    out.update(window_s=7.8, per_window_s=round(per, 2), all=[round(v, 2) for v in times],
               extrapolated_180s_song_s=round(per * 31, 1))
out["peak_rss_mb"] = round(proc.memory_info().peak_wset / 2**20)
print(json.dumps(out))
