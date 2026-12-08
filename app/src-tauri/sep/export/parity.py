"""The phone's separation (toolshed-sep) against the desktop engine, on a generated mix.

    python parity.py make <folder> [seconds]     # writes <folder>/mix.wav (synth.band_mix, no real music)
    python parity.py desktop <folder>            # the desktop engine's HT Demucs 6 -> <folder>/desktop/*.npy
    (run the Rust example: cargo run --release -p toolshed-sep --example separate -- ... <folder>/mix.wav <folder>/phone)
    python parity.py compare <folder>            # SNR of each phone part against the desktop's, and sums against the mix

Each step runs alone (one heavy job at a time on the shared laptop). Nothing here is committed
output: the folder is scratch space.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

REPO = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO / "engine" / "src"))
SR = 44100


def snr(ref: np.ndarray, got: np.ndarray) -> float:
    noise = float(np.sum((ref.astype(np.float64) - got) ** 2))
    return round(10 * math.log10(max(float(np.sum(ref.astype(np.float64) ** 2)), 1e-30) / max(noise, 1e-30)), 2)


def make(folder: Path, seconds: float) -> None:
    from music_encoder_engine.synth import band_mix

    parts = band_mix(seconds, SR, seed=3)
    mix = sum(parts.values())
    mix = mix if mix.ndim == 2 else np.stack([mix, mix])
    mix = (0.8 * mix / np.abs(mix).max()).astype(np.float32)
    folder.mkdir(parents=True, exist_ok=True)
    sf.write(folder / "mix.wav", mix.T, SR, subtype="FLOAT")
    print(f"mix.wav: {mix.shape[1] / SR:.1f} s, parts in the generator: {', '.join(parts)}")


def desktop(folder: Path) -> None:
    from music_encoder_engine.separation.demucs_separator import DemucsSeparator

    mix, sr = sf.read(folder / "mix.wav", dtype="float32", always_2d=True)
    sep = DemucsSeparator("htdemucs_6s")
    sep.load("cpu")
    out = sep.separate(mix.T)
    (folder / "desktop").mkdir(exist_ok=True)
    for name, part in out.items():
        np.save(folder / "desktop" / f"{name}.npy", part)
    print("desktop parts:", ", ".join(out))


def compare(folder: Path) -> None:
    mix, _ = sf.read(folder / "mix.wav", dtype="float32", always_2d=True)
    result = json.loads((folder / "phone" / "result.json").read_text(encoding="utf-8"))
    gain = result["separator"].get("stem_gain", 1.0)
    rows, total_ref, total_got = {}, 0, 0
    for stem in result["stems"]:
        got, _ = sf.read(folder / "phone" / stem["path"], dtype="float64", always_2d=True)
        got = got.T / gain
        ref = np.load(folder / "desktop" / f"{stem['name']}.npy")
        rows[stem["name"]] = {"snr_vs_desktop_db": snr(ref, got), "present": stem["present"],
                              "energy_share": stem["energy_share"]}
        total_ref = total_ref + ref
        total_got = total_got + got
    report = {
        "seconds": round(mix.shape[0] / SR, 2),
        "parts": rows,
        "all_parts_snr_vs_desktop_db": snr(np.stack([np.load(folder / "desktop" / f"{s['name']}.npy") for s in result["stems"]]),
                                           np.stack([sf.read(folder / "phone" / s["path"], dtype="float64", always_2d=True)[0].T / gain
                                                     for s in result["stems"]])),
        "phone_sum_vs_mix_db": snr(mix.T, total_got),
        "desktop_sum_vs_mix_db": snr(mix.T, total_ref),
        "phone_reported_sum_vs_mix_db": result["checks"]["sum_vs_mix_db"],
        "stem_gain": gain,
        "timings": result["timings"],
    }
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    cmd, folder = sys.argv[1], Path(sys.argv[2])
    if cmd == "make":
        make(folder, float(sys.argv[3]) if len(sys.argv) > 3 else 30.0)
    elif cmd == "desktop":
        desktop(folder)
    elif cmd == "compare":
        compare(folder)
    else:
        raise SystemExit(__doc__)
