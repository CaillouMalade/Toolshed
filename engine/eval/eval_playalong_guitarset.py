"""Accuracy of the play-along pipelines on real guitar recordings with reference answers (GuitarSet).

    uv run python eval/eval_playalong_guitarset.py <audio_mono-mic dir> <annotation dir> \
        --out eval/results/playalong-guitarset-<date>.json [--workers 8] [--limit N]

GuitarSet (Xi et al., ISMIR 2018; https://zenodo.org/records/3371780, CC BY 4.0): 360 takes,
about 30 s each, of 6 players on a hexaphonic-pickup acoustic guitar, 5 styles (bossa nova
`BN`, funk, jazz, rock, singer-songwriter `SS`) times 3 progressions times 2 tempos, each
played twice: `comp` (chords, accompaniment) and `solo` (a melody improvised over it). This
script uses the microphone recordings (`audio_mono-mic`, `*_mic.wav`) and the JAMS
annotations (`annotation`, `*.jams`, read as plain JSON). Both stay outside the repository;
only scores are written. All 360 takes are run.

Each take goes through the app's path, with no separation (the recording is one guitar):

1. The recording, as stereo 44.1 kHz like a decoded input, is described with the engine's
   own `describe` (tempo, key), exactly as `process` describes the mix.
2. A run folder is written with that description and the recording as its only stem,
   `guitar`, exactly where a separated guitar stem would be; then `run_chords` and
   `run_tab(..., "guitar")` run on it unchanged. There is no bass stem, so the chords get
   no bass bonus (as on a song where the model found no bass).

What is scored, against the JAMS annotations:

- Chords, on the 180 `comp` takes. GuitarSet has two chord annotations per take: the first is
  the lead sheet the player was given (`maj`, `min`, `7`, `hdim7` only); the second is the
  "performed" chords, a semi-automatic transcription of what was actually played, built from
  the per-string notes and checked by hand (its `annotation_rules` say so). The headline uses
  the performed chords, because that is what is in the recording (a player voicing D# as
  `D#:sus2(7)` did not play the third the lead sheet asks for); the lead sheet is scored too.
  Labels are Harte syntax (`root:shorthand(extensions,*omissions)/bass`). Mapping, as
  mir_eval's `majmin` and `root` comparisons do: the chord's intervals are built from its
  shorthand plus its extensions minus its omissions; it counts as `maj` when it holds the
  major third and the perfect fifth and not the minor third, `min` when it holds the minor
  third and the fifth and not the major third. So sevenths and added notes are scored as
  their triad (C:7 and C:maj7 as C, A:min7 as Am), and chords with no clear triad (`hdim7`,
  `dim`, `aug`, `sus2`, `sus4`, power chords `(1,5)`, a triad whose fifth is omitted) are left
  out of `majmin` (a take with no major or minor chord at all is left out of the `majmin`
  summary, so its `n` can be under 180). The bass after `/` is ignored. `N` and `X` are left out of both. Root
  accuracy counts every reference chord with a root. Scoring is `eval_playalong.chord_accuracy`
  (share of the annotated time on a 10 ms grid; the app's "N" counts as wrong). The share of
  each take's annotated time that `majmin` could score is reported as `majmin_coverage`.
- Notes, on all 360 takes. The truth is the six per-string `note_midi` annotations (each
  note's pitch is a float; rounded to the nearest semitone). `eval_playalong.note_scores`
  (exact MIDI pitch, onset within 50 ms, one-to-one) is the headline; looser variants explain
  the errors: onset within 100 ms; octave-tolerant (same pitch class, onset 50 ms); onset only
  (any pitch, 50 ms). The false notes of the exact match are sorted by what sits under them:
  a true note an octave away (12 or 24 semitones), one semitone away, another interval, or no
  true note starting within 50 ms.
- Fretting. GuitarSet knows the string of every note (hexaphonic pickup), so the fret the
  player used is `round(pitch) - open string`. (a) On the notes the tab got right (exact
  match), the share placed on the player's string. (b) On the true notes (so transcription
  errors do not count): the share the tab's rule (`fretting.assign`) and "every note at its
  lowest fret" put on the player's string, and the hand travel per note of the rule, of
  lowest-fret and of the player's own fingering (`fretting.hand_travel`, as eval_playalong.py).
- Key, on all 360 takes: the key `describe` found against the `key_mode` annotation. Exact
  share, and the MIREX weighted score (1 same key, 0.5 a fifth above, 0.3 relative, 0.2
  parallel, as `mir_eval.key.weighted_score`).

Run folders are written to a temporary folder and deleted at the end.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import shutil
import statistics
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))  # eval_playalong, also under `python -I`

from eval_playalong import ONSET_TOLERANCE_S, chord_accuracy, note_scores, summary  # noqa: E402

PITCHES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
# Harte (2005) shorthands as interval sets in semitones.
SHORTHANDS = {
    "maj": {0, 4, 7}, "min": {0, 3, 7}, "dim": {0, 3, 6}, "aug": {0, 4, 8},
    "maj7": {0, 4, 7, 11}, "min7": {0, 3, 7, 10}, "7": {0, 4, 7, 10}, "dim7": {0, 3, 6, 9},
    "hdim7": {0, 3, 6, 10}, "minmaj7": {0, 3, 7, 11}, "maj6": {0, 4, 7, 9}, "min6": {0, 3, 7, 9},
    "9": {0, 4, 7, 10, 2}, "maj9": {0, 4, 7, 11, 2}, "min9": {0, 3, 7, 10, 2},
    "11": {0, 4, 7, 10, 2, 5}, "maj11": {0, 4, 7, 11, 2, 5}, "min11": {0, 3, 7, 10, 2, 5},
    "13": {0, 4, 7, 10, 2, 9}, "maj13": {0, 4, 7, 11, 2, 9}, "min13": {0, 3, 7, 10, 2, 9},
    "sus2": {0, 2, 7}, "sus4": {0, 5, 7}, "1": {0}, "5": {0, 7},
}
DEGREES = {1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 11, 9: 2, 11: 5, 13: 9}
GUITAR_TUNING = (40, 45, 50, 55, 59, 64)  # GuitarSet is in standard tuning; string 0 = low E
WIDE_ONSET_S = 0.1


def pitch_class(name: str) -> int:
    pc = PITCHES[name[0]]
    for c in name[1:]:
        pc += 1 if c == "#" else -1 if c == "b" else 0
    return pc % 12


def degree(token: str) -> int:
    m = re.fullmatch(r"([b#]*)(\d+)", token)
    if not m:
        raise ValueError(token)
    shift = m.group(1).count("#") - m.group(1).count("b")
    return (DEGREES[int(m.group(2))] + shift) % 12


def parse_chord(label: str) -> tuple[int | None, str | None]:
    """(root pitch class, 'maj' / 'min' / None for a chord outside major-minor); (None, None) for N/X."""
    label = label.strip()
    if label in ("N", "X", ""):
        return None, None
    label = label.split("/")[0]
    root_name, _, rest = label.partition(":")
    root = pitch_class(root_name)
    m = re.fullmatch(r"([^()]*)(?:\(([^)]*)\))?", rest)
    short, mods = (m.group(1), m.group(2)) if m else (rest, None)
    if short:
        intervals = set(SHORTHANDS[short])
    else:
        intervals = set() if mods is not None else set(SHORTHANDS["maj"])
    for tok in (mods or "").split(","):
        tok = tok.strip()
        if not tok:
            continue
        if tok.startswith("*"):
            intervals.discard(degree(tok[1:]))
        else:
            intervals.add(degree(tok))
    intervals.add(0)
    if 7 in intervals and 4 in intervals and 3 not in intervals:
        return root, "maj"
    if 7 in intervals and 3 in intervals and 4 not in intervals:
        return root, "min"
    return root, None


def rows(annotation: dict) -> list[dict]:
    data = annotation["data"]
    if isinstance(data, list):
        return data
    return [dict(zip(data.keys(), values)) for values in zip(*data.values())]


def read_jams(path: Path) -> dict:
    j = json.loads(path.read_text(encoding="utf-8"))
    out: dict = {"duration": float(j["file_metadata"]["duration"]), "notes": [], "chords": []}
    for a in j["annotations"]:
        ns = a["namespace"]
        if ns == "note_midi":
            string = int(a["annotation_metadata"]["data_source"])
            for r in rows(a):
                out["notes"].append((float(r["time"]), float(r["time"]) + float(r["duration"]),
                                     int(round(float(r["value"]))), string))
        elif ns == "chord":
            out["chords"].append([(float(r["time"]), float(r["time"]) + float(r["duration"]), r["value"])
                                  for r in rows(a)])
        elif ns == "key_mode":
            out["key"] = rows(a)[0]["value"]
    out["notes"].sort()
    return out


def chord_truth(chords: list[tuple[float, float, str]]) -> tuple[list, list]:
    """(rooted chords for root accuracy, major/minor chords for majmin), as eval_playalong tuples."""
    rooted, majmin = [], []
    for start, end, label in chords:
        root, quality = parse_chord(label)
        if root is None:
            continue
        rooted.append((start, end, root, quality or "other"))
        if quality:
            majmin.append((start, end, root, quality))
    return rooted, majmin


def match_notes(truth: list[tuple], found: list[dict], tol: float, same) -> list[tuple[int, int]]:
    """eval_playalong.note_scores' greedy one-to-one matching with a pitch rule and a tolerance:
    pairs (truth index, found index)."""
    used = [False] * len(found)
    pairs = []
    order = sorted(range(len(truth)), key=lambda i: truth[i][:3])
    for i in order:
        start, midi = truth[i][0], truth[i][2]
        best, best_d = None, tol + 1e-9
        for j, n in enumerate(found):
            if used[j] or not same(n["midi"], midi):
                continue
            d = abs(n["start"] - start)
            if d <= best_d:
                best, best_d = j, d
        if best is not None:
            used[best] = True
            pairs.append((i, best))
    return pairs


def prf(hits: int, n_truth: int, n_found: int) -> tuple[float, float, float]:
    p = hits / max(n_found, 1)
    r = hits / max(n_truth, 1)
    return p, r, 2 * p * r / max(p + r, 1e-9)


def false_note_kinds(truth: list[tuple], found: list[dict], matched_found: set[int]) -> dict[str, int]:
    kinds = {"octave": 0, "semitone": 0, "other_interval": 0, "no_true_onset": 0}
    for j, n in enumerate(found):
        if j in matched_found:
            continue
        near = [t[2] for t in truth if abs(t[0] - n["start"]) <= ONSET_TOLERANCE_S]
        diffs = {abs(n["midi"] - m) for m in near}
        if not near:
            kinds["no_true_onset"] += 1
        elif diffs & {12, 24, 36}:
            kinds["octave"] += 1
        elif 1 in diffs:
            kinds["semitone"] += 1
        else:
            kinds["other_interval"] += 1
    return kinds


def key_score(est: dict | None, ref: str) -> tuple[float, float]:
    """(exact 0/1, MIREX weighted score) of a describe key against a GuitarSet 'Eb:major'."""
    if not est:
        return 0.0, 0.0
    tonic, mode = ref.split(":")
    r, e = pitch_class(tonic), pitch_class(est["tonic"])
    if (e, est["mode"]) == (r, mode):
        return 1.0, 1.0
    if est["mode"] == mode and e == (r + 7) % 12:
        return 0.0, 0.5
    if mode == "major" and est["mode"] == "minor" and e == (r + 9) % 12:
        return 0.0, 0.3
    if mode == "minor" and est["mode"] == "major" and e == (r + 3) % 12:
        return 0.0, 0.3
    if e == r:
        return 0.0, 0.2
    return 0.0, 0.0


def same_string_share(placed, strings_by_note: dict) -> tuple[int, int]:
    hits = total = 0
    for p in placed:
        options = strings_by_note.get((p.start, p.midi))
        if options:
            total += 1
            hits += p.string in options
    return hits, total


def evaluate_take(wav: str, jams: str, work: str) -> dict:
    """Runs in a worker process: one take through describe, chords and tab, then scored."""
    import soundfile as sf

    from music_encoder_engine.decode import write_wav
    from music_encoder_engine.describe import describe
    from music_encoder_engine.playalong import common
    from music_encoder_engine.playalong.chords import run_chords
    from music_encoder_engine.playalong.fretting import GUITAR, Note, Placed, assign, hand_travel, lowest_fret_baseline
    from music_encoder_engine.playalong.tab import run_tab

    t0 = time.perf_counter()
    name = Path(jams).stem
    ann = read_jams(Path(jams))
    mono, sr = sf.read(wav, dtype="float32")
    assert sr == 44100 and mono.ndim == 1, (wav, sr, mono.shape)
    stereo = np.stack([mono, mono])
    desc, activity = describe(stereo, sr, {"guitar": stereo})
    run = Path(work) / name
    (run / "stems").mkdir(parents=True)
    write_wav(run / "stems" / "guitar.wav", stereo, sr)
    result = {
        "schema_version": 1, "engine": {"name": "music-encoder-engine", "version": "eval"},
        "input": {"path": "guitarset"},
        "audio": {"sample_rate": sr, "channels": 2, "sample_format": "float32",
                  "duration_s": len(mono) / sr, "num_samples": len(mono)},
        "separator": {"name": "none", "device": "cpu", "sources": ["guitar"]},
        "stems": [{"name": "guitar", "path": "stems/guitar.wav", "present": True} | activity[0]],
        "description": desc,
    }
    (run / "result.json").write_text(json.dumps(result), encoding="utf-8")
    rep = common.make_reporter(io.StringIO(), True)
    tab = json.loads(Path(run_tab(run, "guitar", rep)).read_text(encoding="utf-8"))
    out: dict = {"take": name, "mode": name.split("_")[-1], "player": name[:2],
                 "style": re.match(r"[A-Za-z]+", name.split("_")[1]).group(0),
                 "duration_s": round(ann["duration"], 2)}
    if out["mode"] == "comp":
        chords = json.loads(Path(run_chords(run, rep)).read_text(encoding="utf-8"))["chords"]
        for tag, sheet in (("performed", ann["chords"][-1]), ("leadsheet", ann["chords"][0])):
            rooted, majmin = chord_truth(sheet)
            mm, _ = chord_accuracy(majmin, chords, ann["duration"])
            _, root = chord_accuracy(rooted, chords, ann["duration"])
            covered = sum(e - s for s, e, *_ in majmin) / max(sum(e - s for s, e, *_ in rooted), 1e-9)
            # A take whose every chord is outside major-minor has nothing to score: None, not 0.
            out[f"chords_{tag}"] = {"majmin": mm if majmin else None, "root": root, "majmin_coverage": covered}
        out["n_chord_segments"] = sum(1 for c in chords if c["label"] != "N")
    shutil.rmtree(run, ignore_errors=True)

    # --- notes ---------------------------------------------------------------------------
    truth, found = ann["notes"], tab["notes"]
    p, r, f = note_scores([t[:3] for t in truth], found)
    exact = match_notes(truth, found, ONSET_TOLERANCE_S, lambda a, b: a == b)
    assert len(exact) == round(r * max(len(truth), 1)), "match_notes must agree with note_scores"
    out["notes_exact"] = {"precision": p, "recall": r, "f1": f}
    for tag, tol, same in (("onset100ms", WIDE_ONSET_S, lambda a, b: a == b),
                           ("octave_tolerant", ONSET_TOLERANCE_S, lambda a, b: (a - b) % 12 == 0),
                           ("onset_only", ONSET_TOLERANCE_S, lambda a, b: True)):
        hits = len(match_notes(truth, found, tol, same))
        out[f"notes_{tag}"] = dict(zip(("precision", "recall", "f1"), prf(hits, len(truth), len(found))))
    out["n_true_notes"], out["n_tab_notes"] = len(truth), len(found)
    out["false_note_kinds"] = false_note_kinds(truth, found, {j for _, j in exact})

    # --- fretting ------------------------------------------------------------------------
    same = sum(1 for i, j in exact if found[j]["string"] == truth[i][3])
    out["tab_same_string"] = {"hits": same, "n": len(exact)}
    played = [t for t in truth if 0 <= t[2] - GUITAR_TUNING[t[3]] <= GUITAR.frets]
    out["true_notes_off_fretboard"] = len(truth) - len(played)
    strings_by_note: dict = {}
    for s, e, m, st in played:
        strings_by_note.setdefault((s, m), set()).add(st)
    notes = [Note(s, e, m) for s, e, m, _ in played]
    dp, _ = assign(notes, GUITAR)
    low = lowest_fret_baseline(notes, GUITAR)
    player = [Placed(s, e, m, 1.0, st, m - GUITAR_TUNING[st]) for s, e, m, st in played]
    out["rule_same_string"] = dict(zip(("hits", "n"), same_string_share(dp, strings_by_note)))
    out["lowest_same_string"] = dict(zip(("hits", "n"), same_string_share(low, strings_by_note)))
    n = max(len(played), 1)
    out["travel_per_note"] = {"rule": hand_travel(dp) / n, "lowest_fret": hand_travel(low) / n,
                              "player": hand_travel(player) / n}

    # --- key -----------------------------------------------------------------------------
    exact_key, weighted = key_score(desc.get("key"), ann["key"])
    out["key"] = {"reference": ann["key"], "found": (desc.get("key") or {}).get("label"),
                  "exact": exact_key, "weighted": weighted}
    out["elapsed_s"] = round(time.perf_counter() - t0, 2)
    return out


def summarise(takes: list[dict]) -> dict:
    res: dict = {"takes": len(takes)}
    comp = [t for t in takes if "chords_performed" in t]
    if comp:
        for tag in ("performed", "leadsheet"):
            res[f"chords_{tag}"] = {k: summary([t[f"chords_{tag}"][k] for t in comp if t[f"chords_{tag}"][k] is not None])
                                    for k in ("majmin", "root", "majmin_coverage")}
    for v in ("exact", "onset100ms", "octave_tolerant", "onset_only"):
        res[f"notes_{v}"] = {k: summary([t[f"notes_{v}"][k] for t in takes]) for k in ("precision", "recall", "f1")}
    kinds = {k: sum(t["false_note_kinds"][k] for t in takes) for k in takes[0]["false_note_kinds"]}
    total_false = max(sum(kinds.values()), 1)
    res["false_notes"] = {"total": sum(kinds.values()), "share": {k: round(v / total_false, 3) for k, v in kinds.items()}}
    res["notes_counts"] = {"true": sum(t["n_true_notes"] for t in takes), "tab": sum(t["n_tab_notes"] for t in takes)}
    for k in ("tab_same_string", "rule_same_string", "lowest_same_string"):
        hits, n = sum(t[k]["hits"] for t in takes), sum(t[k]["n"] for t in takes)
        res[k] = {"share_pooled": round(hits / max(n, 1), 3), "notes": n,
                  "per_take": summary([t[k]["hits"] / t[k]["n"] for t in takes if t[k]["n"]])}
    res["travel_per_note"] = {k: summary([t["travel_per_note"][k] for t in takes]) for k in ("rule", "lowest_fret", "player")}
    res["true_notes_off_fretboard"] = sum(t["true_notes_off_fretboard"] for t in takes)
    res["key"] = {"exact_share": round(statistics.fmean(t["key"]["exact"] for t in takes), 3),
                  "weighted_mean": round(statistics.fmean(t["key"]["weighted"] for t in takes), 3),
                  "no_key": sum(1 for t in takes if t["key"]["found"] is None)}
    return res


def rounded(x):
    """Floats to 3 decimals, in nested dicts and lists (the per-take part of the results)."""
    if isinstance(x, float):
        return round(x, 3)
    if isinstance(x, dict):
        return {k: rounded(v) for k, v in x.items()}
    if isinstance(x, list):
        return [rounded(v) for v in x]
    return x


def dump(results: dict) -> str:
    """The results as JSON: the summaries indented, one line per take."""
    head = json.dumps({k: v for k, v in results.items() if k != "per_take"}, indent=1)
    takes = ",\n  ".join(json.dumps(t, separators=(",", ":")) for t in results["per_take"])
    return head[:-2] + ',\n "per_take": [\n  ' + takes + "\n ]\n}\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("audio", type=Path, help="GuitarSet audio_mono-mic folder (*_mic.wav)")
    ap.add_argument("annotations", type=Path, help="GuitarSet annotation folder (*.jams)")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--limit", type=int, default=0, help="first N takes only (a quick check)")
    args = ap.parse_args()
    jams = sorted(args.annotations.glob("*.jams"))
    pairs = [(args.audio / f"{j.stem}_mic.wav", j) for j in jams]
    missing = [str(w) for w, _ in pairs if not w.is_file()]
    if missing:
        raise SystemExit(f"{len(missing)} recordings missing, e.g. {missing[0]}")
    if args.limit:
        pairs = pairs[: args.limit]
    work = Path(tempfile.mkdtemp(prefix="playalong-guitarset-"))
    t0 = time.perf_counter()
    takes: list[dict] = []
    try:
        with ProcessPoolExecutor(args.workers) as pool:
            futures = [pool.submit(evaluate_take, str(w), str(j), str(work)) for w, j in pairs]
            for fut in as_completed(futures):
                t = fut.result()
                takes.append(t)
                print(f"{len(takes)}/{len(pairs)} {t['take']} F1 {t['notes_exact']['f1']:.3f}"
                      + (f" root {t['chords_performed']['root']:.3f}" if "chords_performed" in t else ""),
                      flush=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    takes.sort(key=lambda t: t["take"])
    results: dict = {"date": time.strftime("%Y-%m-%d"), "dataset": "GuitarSet, zenodo.org/records/3371780 (audio_mono-mic, annotation), CC BY 4.0",
                     "onset_tolerance_s": ONSET_TOLERANCE_S, "workers": args.workers,
                     "all": summarise(takes),
                     "by_mode": {m: summarise([t for t in takes if t["mode"] == m]) for m in ("comp", "solo")},
                     "by_style": {s: summarise([t for t in takes if t["style"] == s])
                                  for s in sorted({t["style"] for t in takes})},
                     "by_player": {p: summarise([t for t in takes if t["player"] == p])
                                   for p in sorted({t["player"] for t in takes})},
                     "per_take": [rounded(t) for t in takes]}
    results["elapsed_s"] = round(time.perf_counter() - t0, 1)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(dump(results), encoding="utf-8")
    print(f"wrote {args.out} in {results['elapsed_s']} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
