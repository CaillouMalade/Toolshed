"""What chords do in real songs, counted from the McGill Billboard annotations (CC0): how the
root moves from one chord to the next, on which beat of the bar chords change, how long they
last, and which chords a key uses. Only these counts go into the repository
(`eval/results/chord-priors-billboard.json`); the annotations stay outside it.

    uv run --group eval python eval/chord_priors.py [--out eval/results/chord-priors-billboard.json]

Needs `$MUSIC_ENCODER_EVAL/billboard-dl/McGill-Billboard/<id>/salami_chords.txt` (the
"salami_chords" archive of https://ddmal.ca/research/The_McGill_Billboard_Project_(Chord_Analysis_Dataset)/,
Burgoyne, Wild and Fujinaga, ISMIR 2011). 890 chart slots, 740 different songs, 1958 to 1991;
a song charted twice is counted once.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import eval_chords as ec  # noqa: E402

BEATS = {"4/4": 4, "2/4": 2, "3/4": 3, "6/8": 2, "12/8": 4, "9/8": 3, "5/4": 5, "7/4": 7, "6/4": 6, "2/2": 2,
         "3/8": 1, "5/8": 5, "7/8": 7, "1/4": 1, "1/8": 1, "8/8": 4}


def triad(label: str) -> tuple[int, str] | None:
    """(root, maj or min) of a Harte label; None for no chord, or a chord with no third."""
    import mir_eval

    try:
        root, bitmap, _ = mir_eval.chord.encode(label)
    except Exception:  # noqa: BLE001 - a label mir_eval cannot read
        return None
    if root < 0:
        return None
    if bitmap[4] and not bitmap[3]:
        return int(root), "maj"
    if bitmap[3] and not bitmap[4]:
        return int(root), "min"
    return None


def read_song(path: Path) -> dict:
    """{title, artist, beats}: per beat (place in the bar from 0, beats per bar, tonic, chord
    label or None)."""
    import mir_eval

    title = artist = ""
    metre, tonic = "4/4", None
    beats = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("#"):
            k, _, v = line[1:].partition(":")
            k, v = k.strip(), v.strip()
            if k == "title":
                title = v
            elif k == "artist":
                artist = v
            elif k == "metre":
                metre = v
            elif k == "tonic":
                tonic = mir_eval.chord.pitch_class_to_semitone(v) if v else None
            continue
        if "\t" not in line:
            continue
        content = line.split("\t", 1)[1]
        m = re.search(r"\|.*\|", content)
        if not m:
            continue
        repeat = re.search(r"\|\s*x(\d+)", content)
        bars = [b.strip() for b in m.group(0).strip("|").split("|")]
        phrase = []
        prev = None
        for bar in bars:
            tokens = bar.split()
            bar_metre = metre
            if tokens and re.fullmatch(r"\(\d+/\d+\)", tokens[0]):
                bar_metre = tokens.pop(0).strip("()")
            n = BEATS.get(bar_metre)
            if not tokens or n is None:
                prev = None
                continue
            if len(tokens) == 1:
                per = [tokens[0]] * n
            elif len(tokens) == n:
                per = tokens
            elif len(tokens) == 2 and n % 2 == 0:
                per = [tokens[0]] * (n // 2) + [tokens[1]] * (n // 2)
            else:
                prev = None
                continue
            for i, tok in enumerate(per):
                if tok == ".":
                    tok = prev
                prev = tok
                phrase.append((i, n, tonic, tok if tok and tok[0] in "ABCDEFG" else None))
        beats += phrase * (int(repeat.group(1)) if repeat else 1)
    return {"title": title, "artist": artist, "beats": beats}


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--out", type=Path, default=Path(__file__).parent / "results" / "chord-priors-billboard.json")
    a = p.parse_args()
    root_dir = ec.ROOT / "billboard-dl" / "McGill-Billboard"
    songs, seen = [], set()
    for f in sorted(root_dir.glob("*/salami_chords.txt")):
        song = read_song(f)
        who = (song["title"].lower(), song["artist"].lower())
        if who in seen or not song["beats"]:
            continue
        seen.add(who)
        songs.append(song)
    moves = np.zeros((2, 2, 12))  # [from minor?][to minor?][semitones up]
    change_at = np.zeros((4, 2))  # 4/4 only: [place in the bar][changed?]
    lengths: dict[int, int] = {}
    in_key = {"major": np.zeros((2, 12)), "minor": np.zeros((2, 12))}  # [minor?][semitones above the tonic]
    n_beats = 0
    for song in songs:
        tri = [triad(lab) if lab else None for _, _, _, lab in song["beats"]]
        # The song's mode: is its tonic chord more often minor or major?
        home = [0, 0]
        for (_, _, tonic, _), t in zip(song["beats"], tri):
            if t and tonic is not None and t[0] == tonic:
                home[int(t[1] == "min")] += 1
        mode = "minor" if home[1] > home[0] else "major"
        run = 0
        for i, ((pos, n, tonic, _), t) in enumerate(zip(song["beats"], tri)):
            n_beats += 1
            prev = tri[i - 1] if i else None
            if t and tonic is not None:
                in_key[mode][int(t[1] == "min"), (t[0] - tonic) % 12] += 1
            if t and prev and n == 4:
                change_at[pos, int(t != prev)] += 1
            if t and t == prev:
                run += 1
                continue
            if run:
                lengths[run] = lengths.get(run, 0) + 1
            run = 1 if t else 0
            if t and prev:
                moves[int(prev[1] == "min"), int(t[1] == "min"), (t[0] - prev[0]) % 12] += 1
    total_len = sum(lengths.values())
    out = {
        "source": "McGill Billboard 2.0 salami_chords (CC0), Burgoyne, Wild and Fujinaga 2011",
        "songs": len(songs), "beats": n_beats, "changes": int(moves.sum()),
        "root_moves": {"axes": "[from minor][to minor][semitones up]", "counts": moves.astype(int).tolist()},
        "change_by_place_in_4_4": {"axes": "[beat 1..4] share of beats that start another chord",
                                   "share": [round(float(c[1] / max(c.sum(), 1)), 4) for c in change_at],
                                   "beats": [int(c.sum()) for c in change_at]},
        "length_in_beats": {str(k): round(v / total_len, 4) for k, v in sorted(lengths.items()) if k <= 16},
        "chords_of_the_key": {mode: {"axes": "[minor][semitones above the tonic] share of the time",
                                     "share": np.round(t / max(t.sum(), 1), 4).tolist()} for mode, t in in_key.items()},
    }
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in out.items() if k != "root_moves"}, indent=1))
    m = moves / moves.sum(axis=(1, 2), keepdims=True)
    for a_, name in enumerate(("from major", "from minor")):
        print(name, "to major", np.round(m[a_, 0], 3).tolist(), "to minor", np.round(m[a_, 1], 3).tolist())
    return 0


if __name__ == "__main__":
    sys.exit(main())
