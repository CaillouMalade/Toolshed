"""Proof 1c: peak memory of one HT Demucs 6 window in ONNX Runtime on the CPU, with its default
memory arena and with the arena and graph optimisation off (the setting a published phone
port needed on Android). The process's peak working set includes Python and NumPy (about
30 to 60 MB), so read it as an upper bound for the runtime.

    python docs/mobile/proofs/ort_memory.py <model.onnx> {default|lean}

Run once per setting (a fresh process each time, so the peaks don't mix).
"""

import json
import sys

import numpy as np
import onnxruntime as ort
import psutil

path, mode = sys.argv[1], sys.argv[2]
so = ort.SessionOptions()
so.intra_op_num_threads = 4
if mode == "lean":
    so.enable_cpu_mem_arena = False
    so.enable_mem_pattern = False
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
sess = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
L = 343980
rng = np.random.default_rng(0)
feeds = {"mix": (0.1 * rng.standard_normal((1, 2, L))).astype(np.float32),
         "mag": (0.1 * rng.standard_normal((1, 4, 2048, 336))).astype(np.float32)}
sess.run(None, feeds)
sess.run(None, feeds)
info = psutil.Process().memory_info()
print(json.dumps({"mode": mode, "model": path.replace("\\", "/").split("/")[-1],
                  "peak_working_set_mb": round(info.peak_wset / 1e6)}))
