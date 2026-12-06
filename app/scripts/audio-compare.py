"""Compare the mixes scripts/audio-check.mjs rendered with the parts they were made from.

    python scripts/audio-compare.py <render folder> <parts folder>

Needs numpy, scipy and soundfile. At the parts' own rate the mix must be their plain sum
(sample-exact but for float rounding and the limiter above -0.45 dBFS). At another rate it is
compared with the sum converted by scipy's polyphase resampler, an independent reference. Its
default filter is short (about 20 taps per phase) and already rolls off above 10 kHz, so it is
given a long one instead (256 taps per phase, Kaiser beta 10: flat to 21.5 kHz, 100 dB). The
difference is reported over the whole band and up to 20 kHz, the app's passband.
"""

import json
import math
import sys
from fractions import Fraction
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import firwin, resample_poly

THRESHOLD = 0.95


def db(x: float) -> float:
    return 20 * math.log10(x) if x > 0 else -math.inf


def band_snr(ref: np.ndarray, err: np.ndarray, rate: int, top_hz: float) -> float:
    r = np.fft.rfft(ref, axis=0)
    e = np.fft.rfft(err, axis=0)
    f = np.fft.rfftfreq(ref.shape[0], 1 / rate)
    keep = f <= top_hz
    return 10 * math.log10(np.sum(np.abs(r[keep]) ** 2) / max(np.sum(np.abs(e[keep]) ** 2), 1e-300))


def main() -> None:
    render_dir, parts_dir = Path(sys.argv[1]), Path(sys.argv[2])
    summary = json.loads((render_dir / "cases.json").read_text())
    total = None
    file_rate = None
    for name in summary["stems"]:
        data, file_rate = sf.read(parts_dir / f"{name}.wav", dtype="float64", always_2d=True)
        total = data if total is None else total + data
    report = []
    for case in summary["cases"]:
        rate = case["sampleRate"]
        got = np.stack([np.fromfile(render_dir / f"{case['name']}.ch{c}.f32", dtype="<f4") for c in (0, 1)], axis=1).astype(np.float64)
        if rate == file_rate:
            ref = total * case["gain"]
        else:
            q = Fraction(rate, file_rate)
            up, down = q.numerator, q.denominator
            taps = firwin(2 * 128 * max(up, down) + 1, 1 / max(up, down), window=("kaiser", 10.0))
            ref = resample_poly(total * case["gain"], up, down, axis=0, window=taps)
        start = case["scheduled"]["when"] * rate
        offset = case["scheduled"]["offset"] * rate
        s, o = round(start), round(offset)
        n = min(got.shape[0] - s, ref.shape[0] - o)
        want = ref[o : o + n]
        have = got[s : s + n]
        err = have - want
        loud = float(np.mean(np.abs(want) > THRESHOLD))
        quiet = np.abs(want) <= THRESHOLD
        row = {
            "case": case["name"],
            "rate": rate,
            "gain": case["gain"],
            "output_peak": float(np.max(np.abs(got))),
            "reference_peak": float(np.max(np.abs(want))),
            "start_frame": start,
            "offset_frame": offset,
            "whole_frames": abs(start - s) < 1e-6 and abs(offset - o) < 1e-6,
            "before_start_peak": float(np.max(np.abs(got[:s]))) if s > 0 else 0.0,
            "compared_frames": n,
            "max_abs_error": float(np.max(np.abs(err))),
            "max_abs_error_below_limiter": float(np.max(np.abs(err[quiet]))) if quiet.any() else 0.0,
            "error_rms_dbfs": db(float(np.sqrt(np.mean(err**2)))),
            "snr_db": db(float(np.sqrt(np.mean(want**2)) / max(np.sqrt(np.mean(err**2)), 1e-300))),
            "snr_to_20k_db": band_snr(want, err, rate, 20000.0),
            "samples_over_limiter_threshold": loud,
            "corrector_in_path": case["correctorInPath"],
            "limiter": case["limiter"],
        }
        report.append(row)
        print(json.dumps(row))
    (render_dir / "report.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
