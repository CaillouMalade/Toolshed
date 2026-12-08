"""Chords v3: a bass that moves no longer becomes the chords (engine.md section 25).

Generated songs only (`testsignals.walking_song`, `moving_bass`): never real songs.
"""

from __future__ import annotations

import io
import json

import numpy as np
import pytest

from music_encoder_engine.playalong import checks, common
from music_encoder_engine.playalong import chords as ch
from music_encoder_engine.playalong import testsignals as ts


def reporter():
    return common.make_reporter(io.StringIO(), True)


def accuracy(song: ts.Song, out: dict) -> float:
    """Share of the song (50 ms steps) whose root and major/minor triad are right."""
    grid = np.arange(0.5, song.duration - 0.5, 0.05)
    hits = 0
    for t in grid:
        ref = next((c for c in song.chords if c[0] <= t < c[1]), None)
        est = next((c for c in out["chords"] if c["start"] <= t < c["end"]), None)
        hits += bool(ref and est and est["root"] == ref[2] and ch.TRIAD.get(est["quality"]) == ref[3])
    return hits / len(grid)


def chords_found(out: dict) -> int:
    return sum(1 for c in out["chords"] if c["label"] != "N")


# --- the generated bass lines --------------------------------------------------------------------

@pytest.mark.parametrize("style, most", [("walk", 0.6), ("arp", 0.5), ("fifths", 0.65), ("pedal", 0.8), ("runs", 0.9)])
def test_each_moving_bass_leaves_the_root(style, most):
    song = ts.walking_song(5, duration=32.0, style=style)
    on_root = [m % 12 == next(c[2] for c in song.chords if c[0] - 1e-6 <= s < c[1]) for s, _, m in song.notes["bass"]]
    assert 0.1 < np.mean(on_root) < most
    assert all(ts.BASS_LOW <= m <= ts.BASS_HIGH + 12 for _, _, m in song.notes["bass"])
    assert song.harte and song.beats and song.downbeats


def test_a_walking_line_lands_on_the_root_when_the_chord_changes():
    chords = [(0, (0, 4, 7))] * 4 + [(5, (0, 4, 7))] * 4 + [(7, (0, 4, 7, 10))] * 4
    line = ts.moving_bass(chords, "walk", np.random.default_rng(0))
    assert [m % 12 for _, _, m in line[::4]] == [0, 5, 7]  # each chord starts on its root
    assert len({m % 12 for _, _, m in line}) >= 5  # and the line moves in between


# --- the pieces of v3 --------------------------------------------------------------------------

def test_the_bass_is_trusted_less_the_more_it_moves():
    beats = 32
    level = np.ones(beats)
    holding = np.zeros((12, beats))
    for b in range(beats):
        holding[[0, 5, 7, 0][b // 4 % 4], b] = 1  # the root, four beats per chord
    walking = np.zeros((12, beats))
    for b in range(beats):
        walking[(b * 5) % 12, b] = 1  # a new note on every beat
    m_hold, m_walk = ch.bass_mobility(holding, level), ch.bass_mobility(walking, level)
    assert m_hold < 0.3 and m_walk > 0.95
    assert ch.bass_trust(m_hold) == 1.0 and ch.bass_trust(m_walk) == ch.MIN_TRUST
    assert ch.MIN_TRUST < ch.bass_trust(0.5) < 1.0
    assert ch.bass_mobility(walking, np.zeros(beats)) == 0.0  # no bass: nothing to distrust


def test_c_over_an_a_in_the_bass_is_a_minor_seventh():
    # C major (C E G) above a bass on A for two beats: Am7 voiced without its root.
    chroma = np.zeros((12, 2))
    chroma[[0, 4, 7], :] = 1
    notes = np.zeros((12, 2))
    notes[9, :] = 1
    segs = ch.recognise(chroma, np.full(2, 0.1), np.arange(3.0), None, None, bass_notes=(notes, notes))
    assert [s["label"] for s in segs] == ["Am7"]
    # The same C above a bass on C stays C; without the bass pictures nothing is renamed.
    on_c = np.zeros((12, 2))
    on_c[0, :] = 1
    assert ch.recognise(chroma, np.full(2, 0.1), np.arange(3.0), None, None, bass_notes=(on_c, on_c))[0]["label"] == "C"
    assert ch.recognise(chroma, np.full(2, 0.1), np.arange(3.0), None, None)[0]["label"] == "C"


def test_the_beats_are_carried_on_over_a_quiet_intro_and_ending():
    beats = [round(7.0 + 0.5 * i, 3) for i in range(40)]  # 7.0 to 26.5 s, the track is 30 s
    out = ch.extended_beats(beats, 30.0)
    assert out[0] <= 0.5 and out[-1] > 29.0
    assert np.allclose(np.diff(out), 0.5, atol=1e-6)
    assert ch.extended_beats([1.0, 2.0], 30.0) == [1.0, 2.0]  # too few to know a tempo


def test_the_bass_bonus_reads_root_third_and_fifth():
    chroma = np.zeros((12, 1))
    chroma[[0, 4, 7, 9], 0] = 1  # C E G A: C major and A minor fit about as well
    bass = np.zeros((12, 1))
    bass[9, 0] = 1  # the bass on A
    s, labels = ch.scores(chroma, bass, None, bass_weight=0.4, bass_tones=ch.BASS_TONES)
    am, c = labels.index((9, "min")), labels.index((0, "maj"))
    f = labels.index((5, "maj"))  # A is F's third
    assert s[am, 0] > s[c, 0]
    plain, _ = ch.scores(chroma, None, None)
    assert np.isclose(s[f, 0] - plain[f, 0], 0.4 * ch.BASS_TONES[1])


# --- the command ---------------------------------------------------------------------------------

@pytest.mark.parametrize("style, seed", [("arp", 1), ("fifths", 2)])
def test_a_bass_that_moves_no_longer_becomes_the_chords(tmp_path, monkeypatch, style, seed):
    song = ts.walking_song(seed, duration=24.0, style=style)
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert out["method"] == "chroma-templates-hmm/3" and out["harmony_without_bass"] is True
    assert out["bass_trust"] == ch.MIN_TRUST  # it moves on nearly every beat
    v3 = accuracy(song, out)
    assert v3 > 0.9
    assert chords_found(out) <= 1.2 * len(song.chords)

    monkeypatch.setattr(ch, "HEAR_WITHOUT_BASS", False)  # v2: the bass in the chord picture
    old = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert old["harmony_without_bass"] is False and old["bass_trust"] is None
    assert v3 > accuracy(song, old) + 0.15
    assert chords_found(old) > chords_found(out)


def test_a_walking_jazz_line_under_seventh_chords(tmp_path, monkeypatch):
    song = ts.walking_song(3, duration=24.0, style="walk")
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    monkeypatch.setattr(ch, "HEAR_WITHOUT_BASS", False)
    old = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert accuracy(song, out) > accuracy(song, old) + 0.15
    assert chords_found(out) < 0.6 * chords_found(old)  # v2 changed chord with the bass


def test_a_bass_on_the_roots_still_gives_the_root(tmp_path):
    # chord_song: the bass plays each chord's root on every beat, the guitar random inversions.
    song = ts.chord_song(7, duration=16.0)
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert out["harmony_without_bass"] is True and out["bass_trust"] > 0.6  # far above a walking line
    assert accuracy(song, out) > 0.85


def test_without_another_harmonic_part_the_bass_stays_in_the_picture(tmp_path):
    song = ts.walking_song(2, duration=12.0, style="arp", voice=False)
    song.parts = {"bass": song.parts["bass"], "drums": song.parts["drums"]}
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert out["stems"] == ["bass"] and out["harmony_without_bass"] is False and out["bass_trust"] is None
