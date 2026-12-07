"""Accuracy of the play-along pipelines on generated songs with known notes and chords.

    uv run python eval/eval_playalong.py --out eval/results/playalong-<date>.json [--songs 20]

What is measured (docs/justification/engine.md, sections 16 and 17):

- Chords: `chord_song` bands (bass, strummed guitar, pad, drums, a voice) in random keys, run
  through `chords` exactly as on a separated track. Score: the share of the song's duration
  where the root and the major/minor quality are right (MIREX "majmin"), and where the root
  alone is right. Three sets: triads on clean stems; half the chords sevenths (scored as their
  triad); triads with 15 % of the other parts bled into every stem (an imperfect separation).
- Notes: `riff_song` (a plucked guitar or bass riff, mono or with 2-3 note chords) and the
  guitar and bass of `chord_song` (strummed chords, bass on every beat, with and without
  bleed), run through `tab`. Score: note precision, recall and F1, a note being right when its
  pitch is exact and its onset within 50 ms of a true note's (one-to-one).
- Fretting: on the true notes (so transcription errors do not count), the hand travel in frets
  per note of the dynamic-programming rule against "every note at its lowest fret".

Generated audio is written to a temporary folder and deleted at the end.
"""

from __future__ import annotations

import argparse
import io
import json
import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

from music_encoder_engine.playalong import common, testsignals as ts
from music_encoder_engine.playalong.chords import run_chords
from music_encoder_engine.playalong.fretting import INSTRUMENTS, Note, assign, hand_travel, lowest_fret_baseline
from music_encoder_engine.playalong.tab import run_tab

ONSET_TOLERANCE_S = 0.05
GRID_S = 0.01


def chord_accuracy(truth: list[tuple[float, float, int, str]], found: list[dict], duration: float) -> tuple[float, float]:
    """(majmin accuracy, root accuracy) over the annotated duration, on a 10 ms grid."""
    grid = np.arange(0, duration, GRID_S)
    ok = root_ok = total = 0
    for t in grid:
        ref = next((c for c in truth if c[0] <= t < c[1]), None)
        if ref is None:
            continue
        est = next((c for c in found if c["start"] <= t < c["end"]), None)
        total += 1
        if est and est["root"] == ref[2]:
            root_ok += 1
            if est["quality"] == ref[3]:
                ok += 1
    return ok / max(total, 1), root_ok / max(total, 1)


def note_scores(truth: list[tuple[float, float, int]], found: list[dict]) -> tuple[float, float, float]:
    """(precision, recall, F1): exact pitch, onset within ONSET_TOLERANCE_S, one-to-one."""
    used = [False] * len(found)
    hits = 0
    for start, _, midi in sorted(truth):
        best, best_d = None, ONSET_TOLERANCE_S + 1e-9
        for j, n in enumerate(found):
            if used[j] or n["midi"] != midi:
                continue
            d = abs(n["start"] - start)
            if d <= best_d:
                best, best_d = j, d
        if best is not None:
            used[best] = True
            hits += 1
    p = hits / max(len(found), 1)
    r = hits / max(len(truth), 1)
    f = 2 * p * r / max(p + r, 1e-9)
    return p, r, f


def summary(values: list[float]) -> dict:
    return {"median": round(statistics.median(values), 3), "mean": round(statistics.fmean(values), 3),
            "min": round(min(values), 3), "max": round(max(values), 3), "n": len(values)}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--songs", type=int, default=20, help="songs per set")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--only", choices=("chords", "notes"), default=None, help="run one half only")
    args = ap.parse_args()
    tmp = Path(tempfile.mkdtemp(prefix="playalong-eval-"))
    rep = common.make_reporter(io.StringIO(), True)
    results: dict = {"date": time.strftime("%Y-%m-%d"), "songs_per_set": args.songs,
                     "onset_tolerance_s": ONSET_TOLERANCE_S, "chords": {}, "notes": {}, "fretting": {}}
    t0 = time.perf_counter()
    try:
        # --- chords --------------------------------------------------------------------
        chord_sets = (
            ("triads_clean", ts.chord_song, {}, 0.0, True),
            ("sevenths_clean", ts.chord_song, {"sevenths": True}, 0.0, True),
            ("triads_bleed15", ts.chord_song, {}, 0.15, True),
            # v0.3: fast changes (two beats, one beat a chord), a run whose key was not found,
            # and distorted power chords (scored as root + "5").
            ("triads_2_beats", ts.chord_song, {"beats_per_chord": 2}, 0.0, True),
            ("triads_1_beat", ts.chord_song, {"beats_per_chord": 1}, 0.0, True),
            ("triads_no_key", ts.chord_song, {}, 0.0, False),
            ("power_chords", ts.power_song, {}, 0.0, True),
            ("power_chords_2_beats", ts.power_song, {"beats_per_chord": 2}, 0.0, True),
            ("power_chords_no_key", ts.power_song, {}, 0.0, False),
        )
        for name, make, kwargs, bleed, known_key in (chord_sets if args.only != "notes" else ()):
            acc, root = [], []
            for seed in range(args.songs):
                song = make(1000 + seed, **kwargs)
                run = ts.write_run(song, tmp / f"c-{name}-{seed}", bleed=bleed, seed=seed, known_key=known_key)
                out = json.loads(Path(run_chords(run, rep)).read_text(encoding="utf-8"))
                a, r = chord_accuracy(song.chords, out["chords"], song.duration)
                acc.append(a)
                root.append(r)
                shutil.rmtree(run)
            results["chords"][name] = {"majmin": summary(acc), "root": summary(root)}
            print(name, results["chords"][name], flush=True)

        # --- notes ---------------------------------------------------------------------
        sets = [] if args.only == "chords" else [
            ("guitar_riff_mono", lambda s: ts.riff_song(2000 + s, part="guitar"), "guitar", 0.0),
            ("guitar_riff_chords", lambda s: ts.riff_song(3000 + s, part="guitar", polyphonic=True), "guitar", 0.0),
            ("bass_riff", lambda s: ts.riff_song(4000 + s, part="bass"), "bass", 0.0),
            ("band_guitar_strums", lambda s: ts.chord_song(5000 + s), "guitar", 0.0),
            ("band_bass", lambda s: ts.chord_song(5000 + s), "bass", 0.0),
            ("band_guitar_strums_bleed15", lambda s: ts.chord_song(5000 + s), "guitar", 0.15),
            ("band_bass_bleed15", lambda s: ts.chord_song(5000 + s), "bass", 0.15),
        ]
        travel_dp, travel_low = {"guitar": [], "bass": []}, {"guitar": [], "bass": []}
        for name, make, part, bleed in sets:
            ps, rs, fs = [], [], []
            for seed in range(args.songs):
                song = make(seed)
                run = ts.write_run(song, tmp / f"n-{name}-{seed}", bleed=bleed, seed=seed)
                out = json.loads(Path(run_tab(run, part, rep)).read_text(encoding="utf-8"))
                p, r, f = note_scores(song.notes[part], out["notes"])
                ps.append(p)
                rs.append(r)
                fs.append(f)
                shutil.rmtree(run)
                if bleed == 0.0:
                    inst = INSTRUMENTS[part]
                    true_notes = [Note(s, e, m) for s, e, m in song.notes[part]]
                    placed, _ = assign(true_notes, inst)
                    n = max(len(placed), 1)
                    travel_dp[part].append(hand_travel(placed) / n)
                    travel_low[part].append(hand_travel(lowest_fret_baseline(true_notes, inst)) / n)
            results["notes"][name] = {"precision": summary(ps), "recall": summary(rs), "f1": summary(fs)}
            print(name, {k: v["median"] for k, v in results["notes"][name].items()}, flush=True)
        for part in (("guitar", "bass") if sets else ()):
            results["fretting"][part] = {"dp_frets_moved_per_note": summary(travel_dp[part]),
                                         "lowest_fret_frets_moved_per_note": summary(travel_low[part])}
        if sets:
            print("fretting", json.dumps(results["fretting"]), flush=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    results["elapsed_s"] = round(time.perf_counter() - t0, 1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(results, indent=1) + "\n", encoding="utf-8")
    print(f"wrote {args.out} in {results['elapsed_s']} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
