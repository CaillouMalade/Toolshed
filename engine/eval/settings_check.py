"""Compare inference settings of one band-split model on a ~3-minute file, in process.

Usage: python eval/settings_check.py <musdb_dir> <model> [<model> ...] [--pause SECONDS]

The 7-second clips fit in a single window, so they say nothing about how windows should
overlap. This joins 26 MUSDB test clips (3:02) and, for each model, runs:
  overlap 0.5 fp16 (the engine's setting), overlap 0.25 fp16, overlap 0.5 fp32
and prints time, peak GPU memory and the SDR per stem (energy of the true stem over energy of
the error per 1-second frame, median over frames, which is how museval's default SDR is
defined; guitar + piano + other are summed into "other"). The joins every 7 s are abrupt,
which real songs are not, so use the rows to compare settings, not as a quality figure.

The model runs on the raw joined audio, not through AAC, so absolute values differ slightly
from the CLI evaluation. `--pause` sleeps between runs so a laptop GPU can cool down; without
it the later rows are slowed by the heat of the earlier ones and the times cannot be compared.
"""
import sys
import time

import musdb
import numpy as np
import torch

from music_encoder_engine.separation.msst_separator import MsstSeparator

TARGETS = ["vocals", "drums", "bass", "other"]


def plain_sdr(reference: np.ndarray, estimate: np.ndarray) -> float:
    values = []
    for start in range(0, reference.shape[-1] - 44099, 44100):
        s, e = reference[:, start:start + 44100], estimate[:, start:start + 44100]
        num, den = float(np.sum(s ** 2)), float(np.sum((s - e) ** 2))
        if num > 1e-7 and den > 0:
            values.append(10 * np.log10(num / den))
    return float(np.median(values))


def main() -> None:
    pause = 0.0
    if "--pause" in sys.argv:
        at = sys.argv.index("--pause")
        pause = float(sys.argv[at + 1])
        del sys.argv[at:at + 2]
    tracks = musdb.DB(root=sys.argv[1], subsets="test").tracks[:26]
    mix = np.concatenate([t.audio for t in tracks]).T.astype(np.float32)
    refs = {k: np.concatenate([t.targets[k].audio for t in tracks]).T for k in TARGETS}
    print(f"audio {mix.shape[1] / 44100:.1f} s")
    for name in sys.argv[2:]:
        for overlap, half in ((0.5, True), (0.25, True), (0.5, False)):
            time.sleep(pause)
            sep = MsstSeparator(name, overlap=overlap, half_precision=half)
            sep.load("cuda")
            sep.separate(mix[:, : sep.spec.chunk_size])  # warm-up: CUDA start-up is not the model's cost
            torch.cuda.synchronize()
            t0 = time.perf_counter()
            stems = sep.separate(mix)
            seconds = time.perf_counter() - t0
            est = {"vocals": stems["vocals"], "drums": stems["drums"], "bass": stems["bass"],
                   "other": sum(stems[k] for k in ("other", "guitar", "piano") if k in stems)}
            sdr = " ".join(f"{k}={plain_sdr(refs[k], est[k]):5.2f}" for k in TARGETS)
            print(f"{name:22s} overlap {overlap:<4} {'fp16' if half else 'fp32'}  {seconds:6.1f} s "
                  f"({mix.shape[1] / 44100 / seconds:4.1f}x real time)  peak {sep.peak_memory_mb():5.0f} MB  {sdr}",
                  flush=True)
            sep.model.to("cpu")
            del sep
            torch.cuda.empty_cache()


if __name__ == "__main__":
    main()
