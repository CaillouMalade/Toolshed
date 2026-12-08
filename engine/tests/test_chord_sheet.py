"""Paste chords: reading a chord sheet and lining it up with the song (playalong/sheet.py)."""

from __future__ import annotations

import io
import json

import numpy as np
import pytest

from music_encoder_engine.errors import EngineError
from music_encoder_engine.playalong import chords as ch
from music_encoder_engine.playalong import checks, common, sheet
from music_encoder_engine.playalong import testsignals as ts


def reporter():
    return common.make_reporter(io.StringIO(), True)


@pytest.mark.parametrize("token, expected", [
    ("C", (0, "maj", None)), ("Am", (9, "min", None)), ("Bb", (10, "maj", None)), ("F#m7", (6, "min7", None)),
    ("Ebmaj7", (3, "maj7", None)), ("CM7", (0, "maj7", None)), ("G7", (7, "7", None)), ("Dsus4", (2, "sus4", None)),
    ("Dsus", (2, "sus4", None)), ("Asus2", (9, "sus2", None)), ("Bm7b5", (11, "hdim7", None)),
    ("D/F#", (2, "maj", 6)), ("C/C", (0, "maj", None)), ("E5", (4, "5", None)), ("Cadd9", (0, "maj", None)),
    ("A9", (9, "7", None)), ("Am(maj7)", (9, "minmaj7", None)), ("B°7", (11, "dim7", None)), ("C+", (0, "aug", None)),
    ("Db6/9", (1, "maj6", None)), ("Gm6", (7, "min6", None)),
])
def test_chord_names(token, expected):
    assert sheet.parse_chord(token) == expected


@pytest.mark.parametrize("token", ["Hm", "man", "the", "Chorus", "x2", "H7", "Cxyz", ""])
def test_words_that_are_not_chords(token):
    assert sheet.parse_chord(token) is None


def test_a_sheet_with_lyrics_sections_repeats_and_a_capo():
    text = """Capo 2
[Intro]
Am  F  C  G   x2
[Verse 1]
Am           F
A man walks down the street
C                G
He says why am I soft in the middle
| Dm7 | % | G7sus4 G | Cmaj7/E |
[C]Hello [G/B]world [Am]again
Chorus: F  G  C  N.C.
e|---3---0---|
"""
    seq, capo = sheet.parse(text)
    assert capo == 2
    assert [c.text for c in seq] == ["Am", "F", "C", "G", "Am", "F", "C", "G", "Am", "F", "C", "G", "Dm7", "G7sus4",
                                     "G", "Cmaj7/E", "C", "G/B", "Am", "F", "G", "C", "N.C."]
    # "x2" repeats the line as a line of its own; "%" repeats the bar and merges with it.
    assert seq[0].line == 0 and seq[4].line == 1 and seq[8].line == 2
    assert seq[-1].root is None and seq[15].bass == 4


def test_a_sheet_with_no_chords_is_an_input_error(tmp_path):
    run = ts.write_run(ts.chord_song(3, duration=8.0), tmp_path / "run")
    path = tmp_path / "sheet.txt"
    path.write_text("Just some words\nand more words\n", encoding="utf-8")
    with pytest.raises(EngineError) as e:
        sheet.run_sheet(run, path, reporter())
    assert e.value.error_type == "input"


def _chroma(seq: list[tuple[int, str]]) -> np.ndarray:
    cols = []
    for root, q in seq:
        v = np.full(12, 0.05)
        for iv in ch.INTERVALS[q]:
            v[(root + iv) % 12] = 1
        cols.append(v)
    return np.stack(cols, axis=1)


def test_alignment_follows_the_sheet_and_comes_back_to_a_verse_written_once():
    # The song plays the verse (Am F C G, 2 beats each) three times; the sheet writes it once.
    verse = [(9, "min")] * 2 + [(5, "maj")] * 2 + [(0, "maj")] * 2 + [(7, "maj")] * 2
    chroma = _chroma(verse * 3)
    edges = np.arange(chroma.shape[1] + 1, dtype=float)
    seq, _ = sheet.parse("Am F C G")
    out = sheet.align(seq, chroma, np.full(chroma.shape[1], 0.1), edges, None)
    assert out.shift == 0
    labels = [s["label"] for s in out.segments]
    assert labels == ["Am", "F", "C", "G"] * 3
    assert [s["start"] for s in out.segments[:4]] == [0, 2, 4, 6]


def test_alignment_keeps_the_sheets_names_even_when_the_audio_is_unclear():
    # The audio's chords are triads; the sheet says sevenths and a slash chord: the names shown
    # are the sheet's, spelled as written.
    chroma = _chroma([(10, "maj")] * 4 + [(3, "maj")] * 4)
    seq, _ = sheet.parse("Bbmaj7  Eb7/G")
    out = sheet.align(seq, chroma, np.full(8, 0.1), np.arange(9.0), None)
    assert [s["label"] for s in out.segments] == ["Bbmaj7", "Eb7/G"]
    assert out.segments[1]["bass"] == 7 and out.segments[1]["quality"] == "7"


def test_a_sheet_in_another_key_is_found_and_moved():
    # The song is in D (D G A D); the sheet is written in C, as for a capo on the 2nd fret.
    chroma = _chroma([(2, "maj")] * 3 + [(7, "maj")] * 3 + [(9, "maj")] * 3 + [(2, "maj")] * 3)
    seq, _ = sheet.parse("C F G C")
    out = sheet.align(seq, chroma, np.full(12, 0.1), np.arange(13.0), None)
    assert out.shift == 2
    assert [s["label"] for s in out.segments] == ["D", "G", "A", "D"]
    # With the capo written on the sheet, the same holds without searching.
    seq, capo = sheet.parse("capo 2\nC F G C")
    out = sheet.align(seq, chroma, np.full(12, 0.1), np.arange(13.0), None, capo=capo, find_key=False)
    assert out.shift == 2


def test_chords_sheet_command_on_a_generated_band(tmp_path):
    song = ts.chord_song(7, duration=16.0)
    run = ts.write_run(song, tmp_path / "run")
    names = []
    for _, _, root, q in song.chords:
        name = ts.PITCH_CLASSES[root] + ("m" if q == "min" else "")
        if not names or names[-1] != name:
            names.append(name)
    path = tmp_path / "sheet.txt"
    path.write_text("[Verse]\n" + "  ".join(names) + "\n", encoding="utf-8")
    out_path = sheet.run_sheet(run, path, reporter())
    assert out_path == (run / "playalong" / "chord-sheet.json").resolve()
    out = json.loads(out_path.read_text(encoding="utf-8"))
    assert out["kind"] == "chord_sheet" and out["shift"] == 0 and out["placed"] == len(names)
    assert checks.check_chords(out | {"kind": "chords"}) == []
    assert out["spelling"] in ("sharps", "flats")
    tonic, mode = song.key
    relative = {"major": 9, "minor": 3}[mode]
    other = f"{ts.PITCH_CLASSES[(ts.PITCH_CLASSES.index(tonic) + relative) % 12]} {'minor' if mode == 'major' else 'major'}"
    assert out["key"]["label"] in (f"{tonic} {mode}", other)
    hits = total = 0
    for t in np.arange(0, song.duration, 0.05):
        ref = next((c for c in song.chords if c[0] <= t < c[1]), None)
        est = next((c for c in out["chords"] if c["start"] <= t < c["end"]), None)
        if ref:
            total += 1
            hits += bool(est and est["root"] == ref[2] and est["quality"] == ref[3])
    assert hits / total > 0.9
    # The recognised chords are not touched.
    assert not (run / "playalong" / "chords.json").exists()
