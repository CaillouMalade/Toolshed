"""Play along: fretting, chords, drums, lyrics helpers, and the four commands end to end on generated
songs. No network: LRCLIB is a fake, Whisper is replaced where a test needs words. The tab
tests need the Basic Pitch weights (230 KB) in the model cache and are skipped without them."""

from __future__ import annotations

import io
import json
import subprocess
import sys

import numpy as np
import pytest

from music_encoder_engine.errors import EngineError
from music_encoder_engine.links.errors import LinkError
from music_encoder_engine.playalong import checks, common, testsignals as ts, wordtimes as wt
from music_encoder_engine.playalong import chords as ch
from music_encoder_engine.playalong import fretting as fr
from music_encoder_engine.playalong import lrc
from music_encoder_engine.playalong import lyrics as ly
from music_encoder_engine.separation.weights import is_cached

needs_basic_pitch = pytest.mark.skipif(
    not is_cached(__import__("music_encoder_engine.playalong.transcribe", fromlist=["x"]).BASIC_PITCH_ONNX),
    reason="Basic Pitch weights not downloaded (run `music-encoder-engine tab` once)")


def reporter():
    return common.make_reporter(io.StringIO(), True)


# --- fretting -------------------------------------------------------------------------

def test_every_position_of_a_note_plays_it():
    for midi in range(40, 87):
        for s, f in fr.positions(midi, fr.GUITAR):
            assert fr.GUITAR.tuning[s] + f == midi
    assert fr.positions(64, fr.GUITAR) == [(1, 19), (2, 14), (3, 9), (4, 5), (5, 0)]
    assert fr.positions(39, fr.GUITAR) == []  # below the low E


def test_a_high_melody_stays_in_one_position_where_lowest_fret_jumps():
    # E5 D5 C5 B4 high on the neck, each answered by D4: at its lowest fret D4 is the third
    # fret of the B string, nine frets away; the D string's twelfth fret is under the hand.
    midis = [76, 62, 74, 62, 72, 62, 71, 62]
    notes = [fr.Note(i * 0.25, i * 0.25 + 0.2, m) for i, m in enumerate(midis)]
    placed, dropped = fr.assign(notes, fr.GUITAR)
    assert dropped == 0
    assert [p.midi for p in placed] == midis
    for p in placed:
        assert fr.GUITAR.tuning[p.string] + p.fret == p.midi
    hands = [p.fret for p in placed if p.fret > 0]
    assert max(hands) - min(hands) <= 5  # one hand position
    assert fr.hand_travel(placed) * 4 < fr.hand_travel(fr.lowest_fret_baseline(notes, fr.GUITAR))


def test_an_open_position_scale_stays_open():
    midis = [45, 47, 49, 50, 52, 54, 56, 57]  # A major from the open A string
    placed, _ = fr.assign([fr.Note(i * 0.25, i * 0.25 + 0.2, m) for i, m in enumerate(midis)], fr.GUITAR)
    assert max(p.fret for p in placed) <= 4


def test_a_chord_goes_on_different_strings_within_reach():
    # G major, open position: G2 B2 D3 G3 B3 G4.
    notes = [fr.Note(0.0, 1.0, m) for m in (43, 47, 50, 55, 59, 67)]
    placed, dropped = fr.assign(notes, fr.GUITAR)
    assert dropped == 0
    assert len({p.string for p in placed}) == 6
    assert fr.stretch(tuple(p.fret for p in placed)) <= fr.MAX_STRETCH


def test_unplayable_notes_are_dropped_and_counted():
    notes = [fr.Note(0.0, 1.0, m) for m in (30, 40, 41, 42, 43, 44, 45, 46)]  # one too low, seven in a cluster
    placed, dropped = fr.assign(notes, fr.GUITAR)
    assert dropped >= 2
    assert len({p.string for p in placed}) == len(placed)


def test_bass_uses_four_strings():
    notes = [fr.Note(i * 0.5, i * 0.5 + 0.4, m) for i, m in enumerate((28, 33, 38, 43, 45, 40))]
    placed, _ = fr.assign(notes, fr.BASS)
    assert {p.string for p in placed} <= {0, 1, 2, 3}
    assert all(fr.BASS.tuning[p.string] + p.fret == p.midi for p in placed)


# --- chords ---------------------------------------------------------------------------

def test_templates_and_names():
    t, labels = ch.templates()
    assert t.shape == (24, 12)
    assert np.allclose(np.linalg.norm(t, axis=1), 1)
    assert labels[0] == (0, "maj") and labels[12] == (0, "min")
    assert ch.chord_label(4, "5", flats=False) == "E5"
    assert (7, "5") in ch.diatonic({"tonic": "C", "mode": "major"})  # G5: G and D are in C major
    assert (11, "5") not in ch.diatonic({"tonic": "C", "mode": "major"})  # B5 needs F#
    assert ch.chord_label(10, "maj", flats=True) == "Bb"
    assert ch.chord_label(10, "maj", flats=False) == "A#"
    assert ch.chord_label(9, "min", flats=False) == "Am"
    assert ch.uses_flats({"tonic": "F", "mode": "major"})
    assert not ch.uses_flats({"tonic": "A", "mode": "minor"})
    assert (7, "maj") in ch.diatonic({"tonic": "C", "mode": "major"})
    assert (7, "maj") in ch.diatonic({"tonic": "A", "mode": "minor"})  # E major: the harmonic-minor V


def test_recognise_from_ideal_chroma_with_a_silent_gap():
    # C, C, G, G, (silence), Am, Am, F, F on a one-second grid.
    def chroma_of(root, q):
        v = np.zeros(12)
        for iv in ((0, 4, 7) if q == "maj" else (0, 3, 7)):
            v[(root + iv) % 12] = 1
        return v

    seq = [(0, "maj")] * 2 + [(7, "maj")] * 2 + [None] + [(9, "min")] * 2 + [(5, "maj")] * 2
    chroma = np.stack([chroma_of(*c) if c else np.zeros(12) for c in seq], axis=1)
    level = np.array([0.0 if c is None else 0.1 for c in seq])
    edges = np.arange(len(seq) + 1, dtype=float)
    segs = ch.recognise(chroma, level, edges, None, {"tonic": "C", "mode": "major"})
    assert [s["label"] for s in segs] == ["C", "G", "N", "Am", "F"]
    assert segs[0]["start"] == 0 and segs[-1]["end"] == len(seq)


def test_change_penalty_ignores_a_one_beat_blip():
    chroma = np.zeros((12, 5))
    chroma[[0, 4, 7], :] = 1  # C major on every beat...
    chroma[9, 2] = 1.0  # ...and an added A on the middle one: Am fits it a little better
    chroma[7, 2] = 0.7
    s, labels = ch.scores(chroma, None, None)
    am, c = labels.index((9, "min")), labels.index((0, "maj"))
    assert 0 < s[am, 2] - s[c, 2] < 2 * ch.CHANGE_PENALTY  # better, but not worth two changes
    segs = ch.recognise(chroma, np.full(5, 0.1), np.arange(6.0), None, None)
    assert [s["label"] for s in segs] == ["C"]


def test_chords_command_on_a_generated_band(tmp_path):
    song = ts.chord_song(7, duration=16.0)
    run = ts.write_run(song, tmp_path / "run")
    path = ch.run_chords(run, reporter())
    assert path == (run / "playalong" / "chords.json").resolve()
    out = json.loads(path.read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert out["stems"] == ["bass", "guitar", "piano"]  # not drums, not vocals
    assert out["key"]["label"] == f"{song.key[0]} {song.key[1]}"
    grid = np.arange(0, song.duration, 0.05)
    hits = 0
    for t in grid:
        ref = next(c for c in song.chords if c[0] <= t < c[1]) if any(c[0] <= t < c[1] for c in song.chords) else None
        est = next((c for c in out["chords"] if c["start"] <= t < c["end"]), None)
        hits += bool(ref and est and est["root"] == ref[2] and est["quality"] == ref[3])
    assert hits / len(grid) > 0.85


def test_a_folder_that_is_not_a_run_is_an_input_error(tmp_path):
    with pytest.raises(EngineError) as e:
        ch.run_chords(tmp_path, reporter())
    assert e.value.error_type == "input"


# --- tab ------------------------------------------------------------------------------

@needs_basic_pitch
def test_tab_command_transcribes_a_generated_riff(tmp_path):
    from music_encoder_engine.playalong.tab import run_tab

    song = ts.riff_song(11, duration=10.0, part="guitar")
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(run_tab(run, "guitar", reporter()).read_text(encoding="utf-8"))
    assert checks.check_tab(out) == []
    assert out["stem"] == "guitar" and out["draft"] is True
    truth = song.notes["guitar"]
    found = {(round(n["start"], 1), n["midi"]) for n in out["notes"]}
    hit = sum(any(abs(n["start"] - s) <= 0.05 and n["midi"] == m for n in out["notes"]) for s, _, m in truth)
    assert hit / len(truth) > 0.9
    assert len(found) <= len(truth) * 1.2


def test_the_beats_are_worked_out_once_per_run_and_again_when_a_stem_changes(tmp_path, monkeypatch):
    import os

    song = ts.chord_song(2, duration=12.0)
    run = common.load_run(ts.write_run(song, tmp_path / "run"))
    first = common.run_beats(run)
    assert first and first == common.beat_times(common.load_mono(run, run.stem_names))
    assert run.out_path(common.BEATS_FILE).is_file()

    def no(*a, **k):
        raise AssertionError("the saved beats should have been used")

    monkeypatch.setattr(common, "beat_times", no)
    assert common.run_beats(run) == first
    monkeypatch.undo()

    # A part made again (Fix) has another size or time: the beats are worked out again.
    stem = run.stem_path(run.stem_names[0])
    st = stem.stat()
    os.utime(stem, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    calls = []
    real = common.beat_times
    monkeypatch.setattr(common, "beat_times", lambda m: calls.append(1) or real(m))
    assert common.run_beats(run) == first and calls == [1]
    # An unreadable file is ignored, never an error.
    run.out_path(common.BEATS_FILE).write_text("{not json", encoding="utf-8")
    assert common.run_beats(run) == first and calls == [1, 1]


def test_basic_pitch_windows_come_out_the_same_whatever_the_batch():
    """run_inference stacks windows on the batch axis; a stand-in model that tags each window
    with its own content must give the same frames batched as one at a time, in order."""
    from music_encoder_engine.playalong.vendor.basic_pitch import notes as bp

    calls = []

    def fake(windows):
        calls.append(len(windows))
        frames = bp.ANNOT_N_FRAMES
        step = windows.shape[1] // frames
        means = windows[:, : frames * step, 0].reshape(len(windows), frames, step).mean(axis=2)  # (B, frames)
        note = np.repeat(means[:, :, None], 88, axis=2)
        return note, note * 2, np.repeat(means[:, :, None], 264, axis=2)

    audio = np.random.default_rng(4).standard_normal(int(bp.AUDIO_SAMPLE_RATE * 19.3)).astype(np.float32)
    one = bp.run_inference(audio, fake, batch=1)
    single_calls = list(calls)
    calls.clear()
    seen = []
    eight = bp.run_inference(audio, fake, progress=seen.append, batch=8)
    assert set(single_calls) == {1} and max(calls) == 8 and sum(calls) == len(single_calls)
    assert seen[-1] == 1.0 and seen == sorted(seen)
    for k in ("note", "onset", "contour"):
        assert one[k].shape == eight[k].shape
        assert np.array_equal(one[k], eight[k])


@needs_basic_pitch
def test_basic_pitch_gives_the_same_notes_batched(monkeypatch):
    from music_encoder_engine.playalong import transcribe as tr

    song = ts.riff_song(5, duration=12.0, part="guitar")
    import librosa
    audio = librosa.resample(song.parts["guitar"].mean(axis=0) if song.parts["guitar"].ndim == 2
                             else song.parts["guitar"], orig_sr=ts.SR, target_sr=tr.SAMPLE_RATE)
    session = tr.load_session()
    monkeypatch.setattr(tr, "BATCH", 1)
    one = tr.transcribe(audio, session, 40, 86)
    monkeypatch.setattr(tr, "BATCH", 8)
    eight = tr.transcribe(audio, session, 40, 86)
    assert one and one == eight


@needs_basic_pitch
def test_a_guitar_tab_on_a_four_stem_run_uses_other(tmp_path):
    from music_encoder_engine.playalong.tab import run_tab

    song = ts.riff_song(12, duration=6.0, part="guitar")
    song.parts = {"other": song.parts["guitar"], "drums": np.zeros_like(song.parts["guitar"])}
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(run_tab(run, "guitar", reporter()).read_text(encoding="utf-8"))
    assert out["stem"] == "other"


def test_overtones_of_a_louder_note_are_dropped():
    from music_encoder_engine.playalong.tab import drop_overtones

    notes = [fr.Note(0.0, 1.0, 40, 0.8), fr.Note(0.01, 1.0, 52, 0.4), fr.Note(0.0, 1.0, 47, 0.7),
             fr.Note(1.0, 2.0, 45, 0.6), fr.Note(1.0, 2.0, 57, 0.6)]  # a played octave stays
    kept = drop_overtones(notes)
    assert sorted(n.midi for n in kept) == [40, 45, 47, 57]


def test_no_bass_part_is_an_input_error(tmp_path):
    from music_encoder_engine.playalong.tab import run_tab

    song = ts.riff_song(13, duration=4.0, part="guitar")
    run = ts.write_run(song, tmp_path / "run")
    with pytest.raises(EngineError) as e:
        run_tab(run, "bass", reporter())
    assert e.value.error_type == "input"


# --- drums ----------------------------------------------------------------------------

def drum_scores(truth, found, tol=0.05):
    """Per drum: (hits found within `tol` of a true one, true hits, hits found)."""
    from music_encoder_engine.playalong.drums import DRUMS

    out = {}
    for d in DRUMS:
        true_t = [t for t, dd, _ in truth if dd == d]
        got = sorted(h["t"] for h in found if h["drum"] == d)
        used, tp = set(), 0
        for t in true_t:
            near = [j for j, f in enumerate(got) if j not in used and abs(f - t) <= tol]
            if near:
                used.add(min(near, key=lambda j: abs(got[j] - t)))
                tp += 1
        out[d] = (tp, len(true_t), len(got))
    return out


@pytest.mark.parametrize("seed", [0, 1, 2, 3, 4, 5, 6])  # one of each DRUM_STYLES
def test_drums_transcribes_generated_grooves(seed):
    from music_encoder_engine.playalong.drums import transcribe

    song = ts.drum_groove(seed, duration=12.0)
    style = ts.DRUM_STYLES[seed]
    for drum, (tp, n_true, n_found) in drum_scores(song.hits, transcribe(song.parts["drums"])).items():
        if n_true == 0:
            continue
        f = 2 * tp / (n_true + n_found)
        # The known weak case: an open hi-hat only on the off-beats over a kick on every beat.
        # The kick's beater click reads as a hi-hat on the beats the snare leaves free
        # (F 0.85 over the held-out seeds, docs/justification/engine.md).
        floor = 0.7 if (style, drum) == ("four", "hihat") else 0.9
        assert f >= floor, (style, drum, tp, n_true, n_found)


def test_a_snare_and_a_hihat_struck_together_are_both_heard():
    from music_encoder_engine.playalong.drums import transcribe

    song = ts.drum_groove(0, duration=10.0, style="rock")  # hi-hat on every snare
    hits = transcribe(song.parts["drums"])
    snares = [t for t, d, _ in song.hits if d == "snare"]
    both = sum(any(h["drum"] == "hihat" and abs(h["t"] - t) <= 0.05 for h in hits) for t in snares)
    assert both >= 0.9 * len(snares)


def test_a_weak_leak_beside_a_strong_hit_is_dropped():
    from music_encoder_engine.playalong.drums import drop_crosstalk

    hits = [{"t": 1.0, "drum": "kick", "velocity": 0.9}, {"t": 1.01, "drum": "snare", "velocity": 0.2},
            {"t": 2.0, "drum": "snare", "velocity": 0.2},  # a ghost note on its own stays
            {"t": 3.0, "drum": "kick", "velocity": 0.9}, {"t": 3.0, "drum": "snare", "velocity": 0.8}]
    assert [(h["t"], h["drum"]) for h in drop_crosstalk(hits)] == [(1.0, "kick"), (2.0, "snare"), (3.0, "kick"), (3.0, "snare")]


def test_silence_has_no_hits():
    from music_encoder_engine.playalong.drums import transcribe

    assert transcribe(np.zeros(44100 * 3, np.float32)) == []
    assert transcribe(np.zeros(10, np.float32)) == []


def test_hits_snap_to_the_nearest_sixteenth_of_the_beat():
    from music_encoder_engine.playalong.drums import beat_grid, quantise

    grid = beat_grid([1.0, 1.5, 2.0, 2.5], duration=3.2)
    assert grid.tolist() == [0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5]  # extended to cover the track
    hits = [{"t": 1.01, "drum": "kick", "velocity": 1.0}, {"t": 1.13, "drum": "hihat", "velocity": 0.5},
            {"t": 1.24, "drum": "snare", "velocity": 0.6}, {"t": 1.26, "drum": "snare", "velocity": 0.9}]
    out = quantise(hits, grid)
    assert [(h["drum"], h["step"]) for h in out] == [("kick", 8), ("hihat", 9), ("snare", 10)]
    assert out[-1]["velocity"] == 0.9  # two snares on one step: the louder stays
    assert beat_grid([1.0], 5.0).size == 0
    assert quantise(hits[:1], beat_grid([], 5.0))[0]["step"] is None


def test_drums_command_on_a_generated_run(tmp_path):
    from music_encoder_engine.playalong.drums import run_drums

    song = ts.drum_groove(0, duration=16.0, style="rock")
    song.parts["bass"] = np.zeros_like(song.parts["drums"])
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(run_drums(run, reporter()).read_text(encoding="utf-8"))
    assert checks.check_drums(out) == []
    assert out["stem"] == "drums" and out["draft"] is True and out["drums"] == ["kick", "snare", "hihat"]
    assert out["subdivision"] == 4 and out["beats_per_bar"] in (3, 4)
    assert out["stats"]["kick"] > 0 and out["stats"]["snare"] > 0 and out["stats"]["hihat"] > 0
    # A rock beat: the snare on beats 2 and 4, so every snare is on a beat (step a multiple of 4)
    # and the hi-hat on eighth notes (even steps), whatever the beat tracker's phase.
    snare_steps = {h["step"] % 4 for h in out["hits"] if h["drum"] == "snare"}
    hat_steps = {h["step"] % 2 for h in out["hits"] if h["drum"] == "hihat"}
    assert len(snare_steps) == 1 and len(hat_steps) == 1


def test_no_drum_part_is_an_input_error(tmp_path):
    from music_encoder_engine.playalong.drums import run_drums

    run = ts.write_run(ts.riff_song(13, duration=4.0, part="guitar"), tmp_path / "run")
    with pytest.raises(EngineError) as e:
        run_drums(run, reporter())
    assert e.value.error_type == "input"


def test_check_drums_finds_broken_files():
    good = {"schema_version": 1, "kind": "drums", "draft": True, "drums": ["kick", "snare", "hihat"],
            "grid": [0.0, 0.5, 1.0], "subdivision": 4, "beats_per_bar": 4, "downbeat": 0, "bars_from": "assumed",
            "hits": [{"t": 0.0, "drum": "kick", "velocity": 1.0, "step": 0},
                     {"t": 0.5, "drum": "snare", "velocity": 0.5, "step": 4}]}
    assert checks.check_drums(good) == []
    assert checks.check_drums(good | {"downbeat": 4})
    assert checks.check_drums(good | {"grid": [0.0, 0.5, 0.5]})
    assert checks.check_drums(good | {"hits": [{"t": 0.0, "drum": "tom", "velocity": 1.0, "step": 0}]})
    assert checks.check_drums(good | {"hits": [{"t": 0.0, "drum": "kick", "velocity": 1.0, "step": 9}]})
    assert checks.check_drums(good | {"hits": list(reversed(good["hits"]))})


# --- lyrics helpers -------------------------------------------------------------------

def test_parse_lrc_with_offset_repeats_and_tags():
    text = "[ar:Someone]\n[offset:+500]\n[00:01.50]First line\n[00:04.00][00:20.25]Chorus\n[00:08.00]\n[00:09.1]Last"
    lines = lrc.parse_lrc(text)
    assert [(l["start"], l["text"]) for l in lines] == [(1.0, "First line"), (3.5, "Chorus"), (8.6, "Last"),
                                                        (19.75, "Chorus")]
    assert lines[1]["end"] == 7.5  # up to the empty-line marker


def test_align_plain_takes_the_times_of_the_heard_words():
    plain = ["Hello there my friend", "See you soon"]
    heard = [{"start": 1.0, "end": 1.3, "text": "Hello"}, {"start": 1.4, "end": 1.6, "text": "their"},
             {"start": 1.7, "end": 1.9, "text": "my"}, {"start": 2.0, "end": 2.5, "text": "friend!"},
             {"start": 5.0, "end": 5.2, "text": "see"}, {"start": 5.3, "end": 5.5, "text": "you"},
             {"start": 5.6, "end": 6.0, "text": "soon"}]
    lines, share = lrc.align_plain(plain, heard, 10.0)
    assert share == pytest.approx(6 / 7, abs=1e-3)
    assert lines[0]["start"] == 1.0 and lines[1]["start"] == 5.0
    assert lines[0]["words"][1]["text"] == "there"
    assert 1.0 < lines[0]["words"][1]["start"] < 1.7  # placed between its neighbours
    assert lines[0]["text"] == "Hello there my friend"


def test_long_segments_become_short_lines():
    words = [{"start": float(i), "end": i + 0.5, "text": f"w{i}"} for i in range(12)]
    lines = lrc.lines_from_segments([{"start": 0.0, "end": 12.0, "text": "", "words": words}])
    assert [len(l["words"]) for l in lines] == [8, 4]
    assert lines[1]["start"] == 8.0


def test_lrclib_pick_prefers_synced_and_close_length():
    entries = [
        {"id": 1, "artistName": "The Band", "trackName": "Song", "duration": 200, "plainLyrics": "a", "syncedLyrics": None},
        {"id": 2, "artistName": "The Band", "trackName": "Song", "duration": 205, "plainLyrics": "a", "syncedLyrics": "[00:01.00]a"},
        {"id": 3, "artistName": "The Band", "trackName": "Song (Live)", "duration": 300, "syncedLyrics": "[00:01.00]a"},
        {"id": 4, "artistName": "Other", "trackName": "Song", "duration": 200, "syncedLyrics": "[00:01.00]a"},
    ]
    assert ly.pick_entry(entries, "The Band", "Song", 201)["id"] == 2
    assert ly.pick_entry(entries, "The Band", "Song", 260) is None


# --- lyrics command (fake LRCLIB, fake Whisper) ----------------------------------------

def vocal_run(tmp_path):
    song = ts.chord_song(21, duration=8.0)
    return ts.write_run(song, tmp_path / "run")


def test_synced_lyrics_from_lrclib_need_no_model(tmp_path, monkeypatch):
    run = vocal_run(tmp_path)
    asked = []

    def get(url):
        asked.append(url)
        return {"id": 9, "artistName": "The Band", "trackName": "Song", "albumName": None, "duration": 8.0,
                "instrumental": False, "plainLyrics": "One\nTwo", "syncedLyrics": "[00:01.00]One\n[00:03.00]Two"}

    monkeypatch.setattr(ly, "load_whisper", lambda *a: pytest.fail("Whisper must not load"))
    out = json.loads(ly.run_lyrics(run, reporter(), "The Band", "Song", get=get).read_text(encoding="utf-8"))
    assert checks.check_lyrics(out) == []
    assert out["source"] == "lrclib" and out["lrclib"]["id"] == 9
    assert [l["text"] for l in out["lines"]] == ["One", "Two"]
    assert "artist_name=The+Band" in asked[0] and "duration=8" in asked[0]
    # LRC times lines only: every word gets a time, here from the run's vocal stem.
    assert out["word_times"] == "vocals"
    assert [[w["text"] for w in l["words"]] for l in out["lines"]] == [["One"], ["Two"]]
    assert 3.0 <= out["lines"][1]["words"][0]["start"] <= 3.0 + wt.VOICE_LATE_S


def test_syllables():
    assert [wt.syllables(w) for w in ("I", "love", "river", "remember", "tonight", "dancing", "rhythm")] == [1, 1, 2, 3, 2, 2, 1]


def test_words_of_synced_lines_are_timed_with_the_voice():
    """Generated singing (vowel tones, breaths, the band's turn between lines), its LRC (line
    starts only): the words' starts from the vocal stem are within 0.15 s of the truth for most
    words; spread evenly up to the next line, as v0.2 did, they were not (a median ~1 s late)."""
    errors, spread_errors = [], []
    for seed in range(3):
        audio, truth = ts.sung_lines(seed)
        lrc = [{"start": l["start"], "end": truth[i + 1]["start"] if i + 1 < len(truth) else l["start"] + 5,
                "text": l["text"], "words": None} for i, l in enumerate(truth)]
        timed = wt.time_words(lrc, audio, ts.SR)
        assert checks.check_lyrics({"schema_version": 1, "kind": "lyrics", "source": "lrclib", "instrumental": False,
                                    "lines": timed}) == []
        for line, got in zip(truth, timed):
            assert [w["text"] for w in got["words"]] == line["text"].split()
            assert got["words"][-1]["end"] <= line["end"] + 0.3  # ends with the voice, not at the next line
            starts = [w["start"] for w in got["words"]]
            assert starts == sorted(starts)
            errors += [abs(g["start"] - w["start"]) for g, w in zip(got["words"], line["words"])]
            span = got["end"] - line["start"]
            spread_errors += [abs(line["start"] + span * k / len(line["words"]) - w["start"])
                              for k, w in enumerate(line["words"])]
    errors = np.array(errors)
    assert np.mean(errors < 0.15) > 0.75 and np.median(errors) < 0.05
    assert np.median(spread_errors) > 0.5


def lrc_of(truth: list[dict]) -> list[dict]:
    """The true lines as an LRC gives them: line starts only."""
    return [{"start": l["start"], "end": truth[i + 1]["start"] if i + 1 < len(truth) else l["start"] + 8,
             "text": l["text"], "words": None} for i, l in enumerate(truth)]


def start_errors(truth: list[dict], timed: list[dict]) -> np.ndarray:
    return np.array([abs(g["start"] - w["start"]) for t, l in zip(truth, timed) for w, g in zip(t["words"], l["words"])])


@pytest.mark.parametrize("style, median, share", [
    # The rule before (one even spread, then the nearest onset) had 0.56 s and 26 % within
    # 0.15 s on held words, 0.29 s and 37 % on melisma, 0.32 s and 36 % on breaths.
    ("held", 0.05, 0.85), ("melisma", 0.12, 0.5), ("legato", 0.05, 0.8), ("breaths", 0.05, 0.9),
])
def test_words_are_found_through_held_notes_breaths_and_legato(style, median, share):
    errors = []
    for seed in (201, 202, 203):
        audio, truth = ts.sung_lines(seed, style=style)
        timed = wt.time_words(lrc_of(truth), audio, ts.SR)
        for line in timed:
            starts = [w["start"] for w in line["words"]]
            assert starts == sorted(starts) and all(w["end"] >= w["start"] for w in line["words"])
            assert starts[0] >= line["start"] - 1e-6 and line["words"][-1]["end"] <= line["end"] + 1e-6
        errors.append(start_errors(truth, timed))
    errors = np.concatenate(errors)
    assert np.median(errors) < median and np.mean(errors < 0.15) > share


def test_the_band_left_in_the_vocal_part_does_not_move_the_words():
    audio, truth = ts.sung_lines(204)
    rng = np.random.default_rng(0)
    t = np.arange(len(audio)) / ts.SR
    band = 0.05 * (np.sin(2 * np.pi * 110 * t) + np.sin(2 * np.pi * 165 * t))  # 12 dB under the voice, all along
    for at in np.arange(0, len(audio) / ts.SR - 0.2, 0.5):  # a hit on every beat, also between the lines
        ts.place(band, 0.15 * ts.noise_burst(ts.SR, 0.1, 40, rng), float(at), ts.SR)
    timed = wt.time_words(lrc_of(truth), (audio + band).astype(np.float32), ts.SR)
    errors = start_errors(truth, timed)
    assert np.median(errors) < 0.05 and np.mean(errors < 0.15) > 0.8
    # A line still ends with its singer, not with the band.
    assert np.median([abs(g["words"][-1]["end"] - l["words"][-1]["end"]) for l, g in zip(truth, timed)]) < 0.15


def test_a_word_before_a_pause_ends_with_the_voice():
    audio, truth = ts.sung_lines(205, style="breaths")
    timed = wt.time_words(lrc_of(truth), audio, ts.SR)
    gaps = [(g["end"], w["end"]) for t, l in zip(truth, timed) for w, g, after in zip(t["words"], l["words"], t["words"][1:])
            if after["start"] - w["end"] > 0.4]
    assert len(gaps) == len(truth)
    assert np.median([abs(got - true) for got, true in gaps]) < 0.1


def test_word_times_that_are_already_there_are_kept():
    audio, truth = ts.sung_lines(206)
    lines = lrc_of(truth)
    given = [{"start": lines[1]["start"] + 0.31 * k, "end": lines[1]["start"] + 0.31 * k + 0.2, "text": w}
             for k, w in enumerate(lines[1]["text"].split())]
    lines[1]["words"] = given
    lines[2]["words"] = [{"start": 5.0, "end": 5.0, "text": w} for w in lines[2]["text"].split()]  # all at once: no times
    timed = wt.time_words(lines, audio, ts.SR)
    assert timed[1] is lines[1] and timed[1]["words"] is given
    assert start_errors(truth[2:3], timed[2:3]).max() < 0.5
    assert not wt.has_times([{"start": 2.0, "end": 2.5}, {"start": 1.0, "end": 1.5}])
    assert not wt.has_times([{"start": float("nan"), "end": 1.0}]) and not wt.has_times([{"text": "x"}])


def test_words_a_transcription_missed_are_found_in_the_voice():
    """Plain lyrics timed with the words heard: the ones between two heard words come from the
    voice there, not from an even spread."""
    linear, placed = [], []
    for seed in (207, 208, 209):
        audio, truth = ts.sung_lines(seed, style="held")
        words = [w for l in truth for w in l["words"]]
        rng = np.random.default_rng(seed)
        kept = np.array([0 < i < len(words) - 1 and rng.random() < 0.5 for i in range(len(words))])
        heard = [w | {"text": f"{w['text']}{i}"} for i, w in enumerate(words) if not kept[i]]
        numbered = iter(f"{w['text']}{i}" for i, w in enumerate(words))
        plain = [" ".join(next(numbered) for _ in l["words"]) for l in truth]
        voice = wt.listen(audio, ts.SR)
        place = lambda texts, a, b: wt.place_between([t.rstrip("0123456789") for t in texts], a, b, voice)  # noqa: E731
        for how, out in ((None, linear), (place, placed)):
            lines, share = lrc.align_plain(plain, heard, len(audio) / ts.SR, how)
            got = np.array([w["start"] for l in lines for w in l["words"]])
            true = np.array([w["start"] for w in words])
            assert np.array_equal(got[~kept], true[~kept])  # what was heard stays where it was heard
            assert np.all(np.diff(got) >= 0) and 0.3 < share < 1
            out.extend(np.abs(got - true)[kept])
    assert np.median(placed) < 0.06 and np.median(placed) < 0.25 * np.median(linear)


def test_a_vocal_part_that_cannot_be_used_costs_only_the_word_times(tmp_path, monkeypatch):
    lines = [{"start": 1.0, "end": 4.0, "text": "remember the night", "words": None}]
    want = wt.time_words(lines, None, 16000)
    audio = np.zeros(5 * 16000, dtype=np.float32)
    assert wt.time_words(lines, audio, 16000) == want
    audio[16000] = np.nan
    assert wt.time_words(lines, audio, 16000) == want
    monkeypatch.setattr(wt, "_listen", lambda *a: 1 / 0)
    assert wt.time_words(lines, audio, 16000) == want

    run = vocal_run(tmp_path)
    entry = {"id": 9, "artistName": "The Band", "trackName": "Song", "duration": 8.0, "syncedLyrics": "[00:01.00]One more\n[00:03.00]Two"}
    monkeypatch.setattr(ly.common, "load_mono", lambda *a, **k: (_ for _ in ()).throw(OSError("unreadable")))
    out = json.loads(ly.run_lyrics(run, reporter(), "The Band", "Song", get=lambda url: entry).read_text(encoding="utf-8"))
    assert out["word_times"] == "syllables" and all(l["words"] for l in out["lines"])


def test_an_lrc_that_times_its_words_keeps_them(tmp_path):
    synced = ("[offset:+500]\n[00:01.50]<00:01.50>Hel<00:01.80>lo <00:02.10>big <00:02.60>world<00:03.00>\n"
              "[00:04.50]<00:04.50>two words <00:05.00>here\n[00:06.50]plain")
    lines = lrc.parse_lrc(synced)
    assert [l["text"] for l in lines] == ["Hello big world", "two words here", "plain"]
    assert lines[0]["words"] == [{"start": 1.0, "end": 1.6, "text": "Hello"}, {"start": 1.6, "end": 2.1, "text": "big"},
                                 {"start": 2.1, "end": 2.5, "text": "world"}]
    assert [w["start"] for w in lines[1]["words"]] == [4.0, None, 4.5]
    assert not wt.has_times(lines[1]["words"]) and lines[2]["words"] is None
    assert lrc.parse_lrc("[00:09.00]<00:01.00>wrong <00:02.00>place")[0]["words"] is None

    run = vocal_run(tmp_path)
    entry = {"id": 9, "artistName": "The Band", "trackName": "Song", "duration": 8.0, "syncedLyrics": synced.splitlines()[1]}
    out = json.loads(ly.run_lyrics(run, reporter(), "The Band", "Song", get=lambda url: entry).read_text(encoding="utf-8"))
    assert checks.check_lyrics(out) == []
    assert out["word_times"] is None and out["lines"][0]["words"][0] == {"start": 1.5, "end": 2.1, "text": "Hello"}


def test_a_line_with_no_voice_is_timed_by_syllables():
    lines = [{"start": 2.0, "end": 9.0, "text": "remember the night", "words": None}]
    words = wt.time_words(lines, np.zeros(10 * 16000, dtype=np.float32), 16000)[0]["words"]
    assert [w["text"] for w in words] == ["remember", "the", "night"]
    assert words[0]["start"] == 2.0 and words[-1]["end"] <= 2.0 + 5 * wt.SYLLABLE_S + 1e-6
    assert words[1]["start"] - words[0]["start"] > words[2]["start"] - words[1]["start"]


def test_plain_lyrics_are_timed_with_the_words_heard(tmp_path, monkeypatch):
    run = vocal_run(tmp_path)

    def get(url):
        if "/api/get" in url:
            raise LinkError("not found", "not_found")
        return [{"id": 5, "artistName": "The Band", "trackName": "Song", "duration": 8.0,
                 "plainLyrics": "Hello world\nGood night", "syncedLyrics": None}]

    heard = [{"start": 1.0, "end": 1.4, "text": "Hello", "words": None}]
    segments = [{"start": 1.0, "end": 6.0, "text": "hello world good night",
                 "words": [{"start": 1.0, "end": 1.4, "text": "hello"}, {"start": 1.5, "end": 2.0, "text": "world"},
                           {"start": 4.0, "end": 4.4, "text": "good"}, {"start": 4.5, "end": 5.0, "text": "night"}]}]
    del heard
    monkeypatch.setattr(ly, "whisper_device", lambda d: "cpu")
    monkeypatch.setattr(ly, "load_whisper", lambda dev, progress: object())
    monkeypatch.setattr(ly, "transcribe_vocals", lambda model, audio, duration, progress: (segments, {"language": "en", "language_probability": 1.0}))
    out = json.loads(ly.run_lyrics(run, reporter(), "The Band", "Song", get=get).read_text(encoding="utf-8"))
    assert checks.check_lyrics(out) == []
    assert out["source"] == "lrclib_timed"
    assert [(l["start"], l["text"]) for l in out["lines"]] == [(1.0, "Hello world"), (4.0, "Good night")]
    assert out["transcriber"]["model"] == "small"


def test_without_artist_the_vocals_are_transcribed(tmp_path, monkeypatch):
    run = vocal_run(tmp_path)
    segments = [{"start": 1.0, "end": 2.0, "text": "la la", "words": [{"start": 1.0, "end": 1.4, "text": "la"},
                                                                       {"start": 1.5, "end": 2.0, "text": "la"}]}]
    monkeypatch.setattr(ly, "whisper_device", lambda d: "cpu")
    monkeypatch.setattr(ly, "load_whisper", lambda dev, progress: object())
    monkeypatch.setattr(ly, "transcribe_vocals", lambda *a: (segments, {"language": "en", "language_probability": 0.9}))
    out = json.loads(ly.run_lyrics(run, reporter(), get=lambda u: pytest.fail("no lookup")).read_text(encoding="utf-8"))
    assert out["source"] == "transcribed" and out["lrclib"] is None
    assert out["lines"][0]["text"] == "la la"


def test_lrclib_unreachable_falls_back_to_transcription_with_a_note(tmp_path, monkeypatch):
    run = vocal_run(tmp_path)

    def get(url):
        raise LinkError("No connection to lrclib.net", "network")

    monkeypatch.setattr(ly, "whisper_device", lambda d: "cpu")
    monkeypatch.setattr(ly, "load_whisper", lambda dev, progress: object())
    monkeypatch.setattr(ly, "transcribe_vocals", lambda *a: ([], {"language": "en", "language_probability": 0.5}))
    out = json.loads(ly.run_lyrics(run, reporter(), "A", "B", get=get).read_text(encoding="utf-8"))
    assert out["source"] == "transcribed"
    assert "could not be reached" in out["note"]


def test_no_vocal_part_is_an_input_error(tmp_path):
    song = ts.riff_song(30, duration=4.0, part="guitar")
    run = ts.write_run(song, tmp_path / "run")
    with pytest.raises(EngineError) as e:
        ly.run_lyrics(run, reporter(), get=lambda u: pytest.fail("no lookup"))
    assert e.value.error_type == "input"


def test_known_song_prefers_the_deezer_names(tmp_path):
    run = common.Run(tmp_path, {"input": {"link": {"title": "Song (Official Video)", "artist": "Band VEVO",
                                                   "matched_from": {"deezer": {"artist": "Band", "title_short": "Song"}}}}})
    assert ly.known_song(run, None, None) == ("Band", "Song")
    assert ly.known_song(run, "X", "Y") == ("X", "Y")


# --- the command line -----------------------------------------------------------------

def test_chords_cli_json_stream(tmp_path):
    run = ts.write_run(ts.chord_song(3, duration=8.0), tmp_path / "run dir")
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "chords", str(run), "--json"],
                          capture_output=True, text=True, encoding="utf-8", timeout=300)
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert checks.check_events(lines) == []
    done = json.loads(lines[-1])
    assert done["event"] == "done" and done["result_path"].endswith("chords.json")


def test_drums_cli_json_stream(tmp_path):
    song = ts.drum_groove(2, duration=6.0)
    run = ts.write_run(song, tmp_path / "run dir")
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "drums", str(run), "--json"],
                          capture_output=True, text=True, encoding="utf-8", timeout=300)
    assert proc.returncode == 0, proc.stderr
    lines = proc.stdout.splitlines()
    assert checks.check_events(lines) == []
    done = json.loads(lines[-1])
    assert done["event"] == "done" and done["result_path"].endswith("drums.json")


def test_cli_error_event_for_a_missing_run(tmp_path):
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "tab", str(tmp_path), "--part", "bass", "--json"],
                          capture_output=True, text=True, encoding="utf-8", timeout=300)
    assert proc.returncode == 1
    lines = proc.stdout.splitlines()
    assert checks.check_events(lines) == []
    last = json.loads(lines[-1])
    assert last["event"] == "error" and last["error_type"] == "input"


def test_tab_cli_rejects_an_unknown_part(tmp_path):
    proc = subprocess.run([sys.executable, "-m", "music_encoder_engine", "tab", str(tmp_path), "--part", "drums"],
                          capture_output=True, text=True, encoding="utf-8", timeout=300)
    assert proc.returncode == 2


# --- licences: PyAV is not installed -------------------------------------------------------

def test_the_lock_installs_no_pyav():
    """PyAV's wheel carries an FFmpeg with the GPL x264 and x265: never in the engine's install."""
    import tomllib
    from pathlib import Path

    lock = tomllib.loads((Path(__file__).resolve().parents[1] / "uv.lock").read_text(encoding="utf-8"))
    names = {p["name"] for p in lock["package"]}
    assert "faster-whisper" in names
    assert "av" not in names


def test_faster_whisper_imports_without_pyav(monkeypatch):
    for name in [m for m in sys.modules if m == "av" or m.startswith(("av.", "faster_whisper"))]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.setitem(sys.modules, "av", None)  # as if it were not installed: `import av` fails
    ly.without_pyav()
    import faster_whisper  # noqa: F401  (the import that needs `av` at its top)

    import av
    with pytest.raises(AttributeError, match="PyAV is not installed"):
        av.open("song.mp3")
    assert not hasattr(av, "__file__")  # inspect.getmodule looks for it in every module
    import inspect
    assert inspect.getmodule(test_faster_whisper_imports_without_pyav) is not None


@pytest.mark.skipif(sys.platform != "win32", reason="the DLL search path is Windows only")
def _torch_ships_cublas() -> bool:
    """The NVIDIA build of PyTorch on Windows carries cuBLAS in torch/lib; the processor build does not."""
    import importlib.util
    from pathlib import Path

    spec = importlib.util.find_spec("torch")
    return bool(sys.platform == "win32" and spec and spec.origin
                and any((Path(spec.origin).parent / "lib").glob("cublas64_*.dll")))


@pytest.mark.skipif(not _torch_ships_cublas(),
                    reason="only the Windows NVIDIA build has PyTorch's CUDA libraries to expose")
def test_whisper_finds_the_cuda_libraries_without_importing_pytorch():
    code = ("import sys; from music_encoder_engine.playalong import lyrics; lyrics.expose_cuda_libraries(); "
            "print('torch' in sys.modules)")
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.strip() == "False"


def _ideal(root, intervals):
    v = np.zeros(12)
    for iv in intervals:
        v[(root + iv) % 12] = 1
    return v


def test_a_chord_with_no_third_is_the_triad_on_its_root():
    # E5 (E, B) for two beats, then E major (E, G#, B), then E minor with a quiet third. Since
    # chords v2 no power chord is named (it took played triads for power chords on real
    # recordings, engine.md section 24): the bare fifth joins a triad on the same root.
    cols = [_ideal(4, (0, 7))] * 2 + [_ideal(4, (0, 4, 7))] * 2 + [_ideal(4, (0, 7)) + 0.6 * _ideal(7, (0,))] * 2
    chroma = np.stack(cols, axis=1)
    segs = ch.recognise(chroma, np.full(6, 0.1), np.arange(7.0), None, None)
    assert all(s["root"] == 4 and s["quality"] in ("maj", "min") for s in segs)
    assert segs[-1]["label"] == "Em" and any(s["label"] == "E" for s in segs)


def test_a_seventh_is_named_only_when_it_is_clearly_there():
    c7 = _ideal(0, (0, 4, 7, 10))
    cmaj7 = _ideal(0, (0, 4, 7, 11))
    am7 = _ideal(9, (0, 3, 7, 10))
    c_faint_b = _ideal(0, (0, 4, 7)) + 0.15 * _ideal(11, (0,))  # a passing melody note, not a maj7
    labels = []
    for col in (c7, cmaj7, am7, c_faint_b):
        segs = ch.recognise(np.stack([col] * 2, axis=1), np.full(2, 0.1), np.arange(3.0), None, None)
        labels.append(segs[0]["label"])
    assert labels == ["C7", "Cmaj7", "Am7", "C"]
    assert ch.recognise(np.stack([c7] * 2, axis=1), np.full(2, 0.1), np.arange(3.0), None, None,
                        sevenths=False)[0]["label"] == "C"


def test_slash_bass_and_names_of_every_quality():
    assert ch.chord_label(0, "maj", flats=False, bass=4) == "C/E"
    assert ch.chord_label(9, "min7", flats=False) == "Am7"
    assert ch.chord_label(10, "7", flats=True) == "Bb7"
    assert ch.finish([{"start": 0, "end": 1, "root": 0, "quality": "maj", "bass": 4}], False)[0]["bass"] == 4
    assert "bass" not in ch.finish([{"start": 0, "end": 1, "root": 0, "quality": "maj", "bass": 0}], False)[0]
    for q in ch.INTERVALS:
        assert q in checks.CHORD_QUALITIES and q in ch.SUFFIX and q in ch.TRIAD


def test_a_band_tuned_sharp_is_measured_and_its_chords_still_found(tmp_path):
    song = ts.rich_song(3, duration=24.0, detune_cents=40.0, voice=False)
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert 25 <= out["tuning_cents"] <= 55
    roots = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7,
             "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}
    grid = np.arange(0.5, song.duration - 0.5, 0.05)
    hits = 0
    for t in grid:
        ref = next((c for c in song.harte if c[0] <= t < c[1]), None)
        est = next((c for c in out["chords"] if c["start"] <= t < c["end"]), None)
        hits += bool(ref and est and est["root"] == roots[ref[2].split(":")[0]])
    assert hits / len(grid) > 0.7  # roots, 40 cents sharp (v0.4 put many between two pitch classes)


def test_the_chord_model_is_added_to_the_template_scores(tmp_path, monkeypatch):
    from music_encoder_engine.playalong import chordmodel as cm
    from music_encoder_engine.playalong.vendor import chordnet as cn

    # Folding: all of the model's belief on C7 and Am7 goes to C major and A minor.
    p = np.zeros((4, cn.N_INDEX + 1))
    p[:2, 0 * len(cn.QUALITIES) + cn.QUALITIES.index("7")] = 1
    p[2:, 9 * len(cn.QUALITIES) + cn.QUALITIES.index("min7")] = 1
    labels = ch.templates()[1]
    folded = cm.triad_probabilities(p, 0.5, np.array([0.0, 1.0, 2.0]), labels)
    assert folded.shape == (24, 2)
    assert folded[labels.index((0, "maj")), 0] == 1 and folded[labels.index((9, "min")), 1] == 1
    assert np.isclose(folded.sum(axis=0), 1).all()

    # The command, with the model stubbed (no download): the payload says it was used.
    song = ts.chord_song(7, duration=16.0)
    run = ts.write_run(song, tmp_path / "run")
    monkeypatch.setattr(cm, "load", lambda progress=None: (None, 0.0, 1.0))
    monkeypatch.setattr(cm, "frame_probabilities",
                        lambda y, model, mean, std: (np.full((int(len(y) / 2048) + 1, cn.N_INDEX + 1), 1 / 170), 2048 / 22050))
    out = json.loads(ch.run_chords(run, reporter(), model="chordnet").read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert out["method"].endswith("+chordnet") and out["model"]["name"] == cm.NAME
    assert out["key"]["label"] == f"{song.key[0]} {song.key[1]}"  # a flat model changes nothing
    plain = json.loads(ch.run_chords(run, reporter()).read_text(encoding="utf-8"))
    assert plain["model"] is None and [c["label"] for c in plain["chords"]] == [c["label"] for c in out["chords"]]
    with pytest.raises(EngineError) as e:
        ch.run_chords(run, reporter(), model="btc")
    assert e.value.error_type == "input"


def test_the_chords_find_a_key_when_the_run_has_none(tmp_path):
    song = ts.chord_song(4, duration=24.0)
    run = ts.write_run(song, tmp_path / "run", known_key=False)
    out = json.loads(ch.run_chords(run, common.make_reporter(io.StringIO(), True)).read_text(encoding="utf-8"))
    assert out["key"] is not None and out["key_source"] == "chords"
    tonic, mode = song.key
    relative = {"major": 9, "minor": 3}[mode]  # the relative minor / major shares every chord
    ok = {f"{tonic} {mode}", f"{ts.PITCH_CLASSES[(ts.PITCH_CLASSES.index(tonic) + relative) % 12]} {'minor' if mode == 'major' else 'major'}"}
    assert out["key"]["label"] in ok


def test_chord_line_key_of_power_chords():
    segs = [{"start": i, "end": i + 1, "root": r, "quality": "5"} for i, r in enumerate([4, 7, 2, 9, 4, 0, 2, 11, 4])]
    assert ch.chord_line_key(segs)["label"] == "E minor"
    assert ch.chord_line_key([{"start": 0, "end": 1, "root": None, "quality": None}]) is None


def test_played_triads_are_not_named_power_chords(tmp_path):
    rep = common.make_reporter(io.StringIO(), True)
    total = power = 0.0
    for seed in range(3):
        run = ts.write_run(ts.chord_song(1000 + seed, sevenths=seed == 2), tmp_path / f"run{seed}")
        out = json.loads(ch.run_chords(run, rep).read_text(encoding="utf-8"))
        for s in out["chords"]:
            total += s["end"] - s["start"]
            power += (s["end"] - s["start"]) if s["quality"] == "5" else 0
    assert power / total < 0.05


def test_the_roots_of_a_distorted_band_playing_power_chords(tmp_path):
    song = ts.power_song(2, duration=24.0)
    run = ts.write_run(song, tmp_path / "run")
    out = json.loads(ch.run_chords(run, common.make_reporter(io.StringIO(), True)).read_text(encoding="utf-8"))
    assert checks.check_chords(out) == []
    assert all(s["quality"] != "5" for s in out["chords"])  # named as the triad on the root
    grid = np.arange(0, song.duration, 0.05)
    hits = 0
    for t in grid:
        ref = next((c for c in song.chords if c[0] <= t < c[1]), None)
        est = next((c for c in out["chords"] if c["start"] <= t < c["end"]), None)
        hits += bool(ref and est and est["root"] == ref[2])
    assert hits / len(grid) > 0.85


def test_sustained_strings_and_unavoidable_releases():
    guitar = fr.INSTRUMENTS["guitar"]
    notes = [fr.Note(0, 1, 64), fr.Note(.1, .15, 45), fr.Note(.2, .9, 65)]
    placed, dropped = fr.assign(notes, guitar)
    assert not dropped and placed[0].end == 1 and placed[0].string != placed[2].string
    low, dropped = fr.assign([fr.Note(0, 1, 40), fr.Note(.2, .9, 41)], guitar)
    assert not dropped and low[0].end == low[1].start == .2
    for n in placed + low:
        assert guitar.tuning[n.string] + n.fret == n.midi


def test_guitar_source_selection_and_pad_guard(tmp_path):
    from music_encoder_engine.playalong.tab import stem_for, has_attacks, SAMPLE_RATE

    own = dict(name="guitar", energy_share=.3, present=True)
    other = dict(name="other", energy_share=.4, present=True)
    run = common.Run(tmp_path, {"stems": [own, other]})
    assert stem_for(run, "guitar") == "guitar"
    own["energy_share"] = .0006
    assert stem_for(run, "guitar") == "other"
    own.update(present=False, energy_share=.04)
    assert stem_for(run, "guitar") == "other"
    for forced in ("guitar", "other", "mix"):
        assert stem_for(run, "guitar", forced) == forced
    other["present"] = False
    assert stem_for(run, "guitar") == "guitar"
    run.result["stems"].append(dict(name="piano", energy_share=.8, present=True))
    assert stem_for(run, "guitar") == "mix"
    with pytest.raises(EngineError):
        stem_for(run, "bass", "mix")
    assert not has_attacks(np.ones(SAMPLE_RATE * 5))
    assert has_attacks(np.tile(np.repeat([0., 1.], SAMPLE_RATE // 2), 5))


@needs_basic_pitch
def test_rebuild_from_selected_source_keeps_previous_tab_on_error(tmp_path):
    from music_encoder_engine.playalong.tab import run_tab

    song = ts.riff_song(17, duration=6)
    song.parts["other"] = song.parts.pop("guitar")
    song.parts["guitar"] = np.zeros_like(song.parts["other"])
    folder = ts.write_run(song, tmp_path / "track")
    path = folder / "result.json"
    result = json.loads(path.read_text())
    result["stem_revision"] = "changed"
    next(s for s in result["stems"] if s["name"] == "other")["energy_share"] = 1
    common.write_json(path, result)
    prior = folder / "playalong" / "tab-guitar.json"
    prior.parent.mkdir(exist_ok=True)
    prior.write_bytes(b"{")
    out = run_tab(folder, "guitar", reporter(), "guitar")
    assert [p.read_bytes() for p in prior.parent.glob("*.bak")] == [b"{"]
    assert json.loads(out.read_text())["stem"] == "guitar"
    missing_stats = json.loads(out.read_text())
    del missing_stats["stats"]
    original_bytes = json.dumps(missing_stats).encode()
    prior.write_bytes(original_bytes)
    run_tab(folder, "guitar", reporter())
    assert original_bytes in [p.read_bytes() for p in prior.parent.glob("*.bak")]
    rebuilt = json.loads(out.read_text())
    assert rebuilt["stem"] == "other" and rebuilt["notes"] and rebuilt["stem_revision"] == "changed"
    with pytest.raises(EngineError):
        run_tab(folder, "guitar", reporter(), "missing")
    assert json.loads(out.read_text()) == rebuilt
