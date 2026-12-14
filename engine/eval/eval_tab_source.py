"""One synthetic input per invocation. Use a dedicated scratch directory.
Run once with --separate and again against the same stems with another engine on PYTHONPATH.
Generated inputs only. Power has intended string/fret labels. No model fitting.
"""
import argparse
import io
import json
from pathlib import Path

import numpy as np
import soundfile as sf

from eval_playalong import note_scores
from music_encoder_engine import pipeline
from music_encoder_engine.playalong import common, testsignals as ts
from music_encoder_engine.playalong.fretting import GUITAR_TUNING
from music_encoder_engine.playalong.tab import run_tab
from music_encoder_engine.progress import Reporter


def fixture(case):
    if case == "power":
        # A six-bar rhythm part with explicit low-E/A-string fifths.
        from scipy.signal import butter, sosfilt

        band = ts.chord_song(93, duration=12)
        rng = np.random.default_rng(93)
        x = np.zeros(12 * ts.SR, dtype=np.float32)
        truth = []
        for i, fret in enumerate([0, 0, 3, 5, 0, 0, 5, 3] * 3):
            start = .1 + i * .5
            for string, pos in enumerate([fret, fret + 2]):
                midi = GUITAR_TUNING[string] + pos
                ts.place(x, ts.pluck(ts.midi_to_hz(midi), .38, brightness=.9, rng=rng), start, ts.SR, 1.)
                truth.append((start, start + .38, midi))
        amp = sosfilt(butter(3, [100, 4200], fs=ts.SR, btype="bandpass", output="sos"), np.tanh(10 * x))
        return amp + .55 * band.parts["drums"] + .5 * band.parts["bass"], truth
    seed = {"riff": 17, "poly": 29, "strum": 73, "rhythm": 47, "lead": 83, "pad": 51}[case]
    band = ts.chord_song(seed, duration=12, sevenths=case == "strum")
    backing = .45 * band.parts["drums"] + .35 * band.parts["bass"]
    if case in ("rhythm", "pad"):
        return backing + (band.parts["piano"] if case == "pad" else 0), []
    if case == "strum":
        return sum(band.parts.values()), band.notes["guitar"]
    riff = ts.riff_song(seed, duration=12, polyphonic=case == "poly")
    guitar = riff.parts["guitar"]
    if case == "lead":
        guitar = np.tanh(4 * guitar)  # soft clipping
    return guitar + .45 * band.parts["drums"] + .35 * band.parts["bass"], riff.notes["guitar"]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("case", choices=["riff", "poly", "lead", "power", "rhythm", "pad", "strum"])
    p.add_argument("run", type=Path)
    modes = p.add_mutually_exclusive_group()
    modes.add_argument("--separate", action="store_true")
    modes.add_argument("--present", action="store_true", help="clean, known guitar control without separation")
    p.add_argument("--model", default="htdemucs_6s")
    p.add_argument("--source", choices=["auto", "guitar", "other", "mix"])
    args = p.parse_args()
    signal, truth = fixture(args.case)
    if args.separate:
        args.run.mkdir(parents=True, exist_ok=False)
        path = args.run / "fixture.wav"
        sf.write(path, signal / np.max(np.abs(signal)) * .8, ts.SR, subtype="FLOAT")
        pipeline.process(path, args.run, "cpu", args.model, Reporter(io.StringIO(), True))
    if args.present:
        if args.case != "riff":
            p.error("use --present with riff")
        args.run.mkdir(parents=True, exist_ok=False)
        song = ts.riff_song(17, duration=12)
        song.parts["other"] = signal - song.parts["guitar"]
        ts.write_run(song, args.run)
        result = common.load_run(args.run).result
        result["separator"] = {"name": "true-stems"}
        powers = [float(np.mean(song.parts[s["name"]] ** 2)) for s in result["stems"]]
        for stem, power in zip(result["stems"], powers):
            stem["energy_share"] = round(power / sum(powers), 4)
        common.write_json(args.run / "result.json", result)
    run = common.load_run(args.run)
    options = {"source": args.source} if args.source else {}
    out = json.loads(run_tab(args.run, "guitar", common.make_reporter(io.StringIO(), True),
                             **options).read_text(encoding="utf8"))
    notes = out["notes"]
    _, recall, f1 = note_scores(truth, notes)
    hits = round(recall * len(truth))
    overlaps = invalid = 0
    ends = [0.] * 6
    for n in sorted(notes, key=lambda n: n["start"]):
        s = n["string"]
        invalid += int(n["midi"] != GUITAR_TUNING[s] + n["fret"] or not 0 <= n["fret"] <= out["instrument"]["frets"])
        overlaps += int(n["start"] < ends[s])
        ends[s] = max(n["end"], ends[s])
    if args.case == "power":
        correct = sum(any(abs(n["start"] - start) <= .05 and n["midi"] == midi and
                          n["string"] == i % 2 and n["fret"] == midi - GUITAR_TUNING[i % 2]
                          for n in notes) for i, (start, _, midi) in enumerate(truth))
        print("known string/fret hits", correct, "/", len(truth))
    print(args.case, run.result["separator"]["name"],
          [(s["name"], s["present"], s["energy_share"]) for s in run.stems if s["name"] in ("guitar", "other")],
          out["stem"], dict(truth=len(truth), hits=hits, extras=len(notes)-hits, misses=len(truth)-hits,
                            f1=round(f1, 4) if truth else None, invalid=invalid, overlaps=overlaps))


if __name__ == "__main__":
    main()
