"""Sections (verse, chorus...) from timed lyrics, the vocal part and the chords."""

from __future__ import annotations

import io
import json

import numpy as np

from music_encoder_engine.playalong import common, sections as sc, testsignals as ts, wordtimes
from music_encoder_engine.playalong import chords as ch
from music_encoder_engine.playalong import lyrics as ly

BEAT = 0.5  # 120 BPM: a bar is 2 s
BEATS = [round(i * BEAT, 3) for i in range(120)]  # 60 s


def line(start: float, text: str, beats: int = 6) -> dict:
    """A sung line starting at `start`, one word a beat."""
    words = [{"start": start + i * BEAT, "end": start + (i + 0.8) * BEAT, "text": w} for i, w in enumerate(text.split()[:beats])]
    return {"start": start, "end": words[-1]["end"], "text": text, "words": words}


CHORUS = ["oh the river runs", "into the night", "and we keep running", "home again tonight"]
VERSE_1 = ["walking down the empty street", "nobody knows my name", "the lamps are burning low", "I count the passing cars"]
VERSE_2 = ["summer came and went", "letters on the kitchen table", "your coat still by the door", "rain against the glass"]


def song_lines() -> list[dict]:
    """Intro 0-8 s, verse 8-16, chorus 16-24, verse 24-32, chorus 32-40, outro 40-60."""
    out = []
    for i, t in enumerate((8, 10, 12, 14)):
        out.append(line(t, VERSE_1[i]))
    for i, t in enumerate((16, 18, 20, 22)):
        out.append(line(t, CHORUS[i]))
    for i, t in enumerate((24, 26, 28, 30)):
        out.append(line(t, VERSE_2[i]))
    for i, t in enumerate((32, 34, 36, 38)):
        out.append(line(t, CHORUS[i] + ("," if i == 1 else "")))  # punctuation differs: the same line
    return out


def test_the_lines_that_come_back_are_the_chorus():
    blocks = sc.lyric_blocks(song_lines())
    assert [b["repeated"] for b in blocks] == [False, True, False, True]
    assert sc.chorus_blocks(blocks) == {1, 3}


def test_sections_cover_the_song_on_bar_lines_with_an_intro_and_an_outro():
    sung = np.array([-12.0 if 8 <= b < 40 else -60.0 for b in BEATS])  # the vocal part's level, dB
    found = sc.find_sections(60.0, BEATS, [], song_lines(), sung)
    assert found["confident"] and found["basis"] == "lyrics"
    got = [(s["start"], s["end"], s["label"]) for s in found["sections"]]
    assert got == [(0.0, 8.0, "Intro"), (8.0, 16.0, "Verse"), (16.0, 24.0, "Chorus"), (24.0, 32.0, "Verse"),
                   (32.0, 40.0, "Chorus"), (40.0, 60.0, "Outro")]


def test_lyrics_timed_past_the_end_of_the_track_start_no_section():
    """lrclib.net can time a longer cut of the song: a 'Verse 4 3:11' pill on a 3:00 track."""
    sung = np.array([-12.0 if 8 <= b < 40 else -60.0 for b in BEATS])
    lines = song_lines() + [line(t, VERSE_2[i]) for i, t in enumerate((56, 58, 61, 63))]
    found = sc.find_sections(60.0, BEATS, [], lines, sung)
    assert found["confident"]
    assert all(0.0 <= s["start"] < 60.0 and s["end"] <= 60.0 for s in found["sections"])
    assert found["sections"][-1]["end"] == 60.0
    # Lines entirely after the end: the same sections as without them.
    later = song_lines() + [line(t, VERSE_2[i]) for i, t in enumerate((61, 63, 65, 67))]
    assert sc.find_sections(60.0, BEATS, [], later, sung) == sc.find_sections(60.0, BEATS, [], song_lines(), sung)


def test_a_long_unsung_stretch_between_two_parts_is_an_instrumental():
    lines = [ln for ln in song_lines() if ln["start"] < 32] + [line(t + 12, CHORUS[i]) for i, t in enumerate((32, 34, 36, 38))]
    # The band bleeds into the vocal part at -30 dB: still well below the singing.
    sung = np.array([-12.0 if (8 <= b < 32 or 44 <= b < 52) else -30.0 for b in BEATS])
    labels = [s["label"] for s in sc.find_sections(60.0, BEATS, [], lines, sung)["sections"]]
    assert labels == ["Intro", "Verse", "Chorus", "Verse", "Instrumental", "Chorus", "Outro"]
    # Singing there the lyrics do not have (ad-libs at the lines' level): not an instrumental.
    adlib = np.array([-12.0 if 8 <= b < 52 else -60.0 for b in BEATS])
    labels = [s["label"] for s in sc.find_sections(60.0, BEATS, [], lines, adlib)["sections"]]
    assert "Instrumental" not in labels


def test_a_last_word_held_over_the_instrumental_does_not_hide_it():
    """With the band bleeding into the vocal part, word timing can hold the last word of a line
    until the next line: the vocal level says the singing stopped, so the gap is still seen."""
    lines = [ln for ln in song_lines() if ln["start"] < 32] + [line(t + 12, CHORUS[i]) for i, t in enumerate((32, 34, 36, 38))]
    held = dict(lines[11], words=[*lines[11]["words"][:-1], dict(lines[11]["words"][-1], end=44.0)], end=44.0)
    lines[11] = held
    sung = np.array([-12.0 if (8 <= b < 32 or 44 <= b < 52) else -30.0 for b in BEATS])
    got = [(s["start"], s["label"]) for s in sc.find_sections(60.0, BEATS, [], lines, sung)["sections"]]
    assert (32.0, "Instrumental") in got and (44.0, "Chorus") in got


def test_no_chorus_no_sections():
    lines = [line(8 + 2 * i, text) for i, text in enumerate(VERSE_1 + VERSE_2 + CHORUS)]
    found = sc.find_sections(60.0, BEATS, [], lines, None)
    assert found == {"basis": None, "confident": False, "sections": []}
    assert sc.find_sections(60.0, BEATS, [], None, None)["confident"] is False


def test_bars_start_where_the_chords_change_and_go_back_to_the_start():
    beats = [0.7 + i * BEAT for i in range(40)]  # the tracker missed the first beat
    chords = [{"start": 1.2 + 2 * k, "end": 3.2 + 2 * k, "label": "C"} for k in range(9)]
    bars = sc.bar_starts(beats, chords)
    assert abs(bars[1] - 1.2) < 1e-6
    assert bars[0] == 0.0 or abs(bars[0] - (1.2 - 2.0)) < 1e-6


def test_a_generated_song_with_synced_lyrics_end_to_end(tmp_path):
    """The chords, then the lyrics command with LRCLIB's synced lyrics (faked): the lyrics
    command writes the sections itself."""
    song, truth, lines = ts.structured_song(0)
    run = ts.write_run(song, tmp_path / "run")
    quiet = common.make_reporter(io.StringIO(), True)
    ch.run_chords(run, quiet)
    synced = "\n".join(f"[{int(ln['start'] // 60):02d}:{ln['start'] % 60:05.2f}]{ln['text']}" for ln in lines)
    found = {"id": 1, "artistName": "A", "trackName": "B", "albumName": None, "duration": song.duration,
             "instrumental": False, "plainLyrics": "", "syncedLyrics": synced}
    ly.run_lyrics(run, quiet, "A", "B", get=lambda url: found)
    out = json.loads((run / "playalong" / "sections.json").read_text(encoding="utf-8"))
    assert out["kind"] == "sections" and out["confident"] and out["inputs"] == {"chords": True, "lyrics": "lrclib"}
    assert [s["label"] for s in out["sections"]] == [lab for _, _, lab in truth]
    # Each start within a beat of the true one.
    beat = 60 / song.bpm
    for s, (a, _, _) in zip(out["sections"], truth):
        assert abs(s["start"] - a) <= beat


def test_the_chords_command_writes_no_sections_without_lyrics(tmp_path):
    song, _, _ = ts.structured_song(1)
    run = ts.write_run(song, tmp_path / "run")
    ch.run_chords(run, common.make_reporter(io.StringIO(), True))
    out = json.loads((run / "playalong" / "sections.json").read_text(encoding="utf-8"))
    assert out["confident"] is False and out["sections"] == [] and out["inputs"]["lyrics"] is None
