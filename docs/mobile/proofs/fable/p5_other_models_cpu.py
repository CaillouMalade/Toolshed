"""Proof 5: CPU cost of another engine separator (default: SCNet XL, the 4-part model whose
author states its checkpoints are MIT) on 30 s of generated audio, with limited threads.
The 3-minute figure is that time multiplied by 6: an extrapolation, labelled as such.

Run (from engine/): python ../docs/mobile/proofs/fable/p5_other_models_cpu.py <threads> [model]
"""
import json, sys, time
import numpy as np, psutil, torch

threads = int(sys.argv[1]); name = sys.argv[2] if len(sys.argv) > 2 else "scnet_xl_ihf"
torch.set_num_threads(threads); torch.set_num_interop_threads(1)
from music_encoder_engine.separation import get_separator
from music_encoder_engine.synth import band_mix, to_stereo
sep = get_separator(name); sep.load("cpu")
net = getattr(sep, "model", None)
params = sum(p.numel() for p in net.parameters()) if net is not None else 0
mix = to_stereo(sum(band_mix(30.0, 44100).values())).astype(np.float32)
t = time.perf_counter(); stems = sep.separate(mix); dt = time.perf_counter() - t
print(json.dumps({"model": name, "threads": threads, "params_million": round(params / 1e6, 1),
                  "fp16_mb": round(params * 2 / 2**20), "parts": sorted(stems), "info": sep.info(),
                  "audio_s": 30, "separate_s": round(dt, 1), "x_realtime": round(30 / dt, 2),
                  "extrapolated_180s_song_s": round(dt * 6),
                  "peak_rss_mb": round(psutil.Process().memory_info().peak_wset / 2**20)}))
