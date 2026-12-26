"""Word boundaries through the desktop lyric command, with local, non-musical test signals."""

import numpy as np
import pytest

from music_encoder_engine.playalong import lrc, testsignals as ts, wordtimes as wt


def timed(tmp_path, synced, pulses):
    """One 44.1 kHz stereo part, read back at the run's gain and resampled by run_lyrics."""
    sr = ts.SR
    audio = np.zeros(8 * sr, dtype=np.float32)
    for start, end in pulses:
        t = np.arange(round(end * sr) - round(start * sr)) / sr
        envelope = np.minimum(1, np.minimum(t, end - start - t) / 0.012)
        audio[round(start * sr):round(end * sr)] = envelope * np.sin(2 * np.pi * 211 * t)
    return ts.timed_lyrics(tmp_path, audio, synced)


def test_held_word_and_rest_do_not_swallow_the_repeated_words(tmp_path):
    pulses = [(0.68, 2.4), (3.25, 3.45), (3.65, 3.91), (5, 5.3), (5.45, 5.7), (5.8, 6.1)]
    doc = timed(tmp_path, "[00:00]nu nu nu\n[00:05]ta ta ta\n[00:06.50]", pulses)
    assert doc["word_times"] == "vocals"
    words = [w for line in doc["lines"] for w in line["words"]]
    assert [w["text"] for w in words] == ["nu"] * 3 + ["ta"] * 3
    assert [w["start"] for w in words] == pytest.approx([a for a, _ in pulses], abs=0.08)
    assert words[0]["end"] == pytest.approx(2.4, abs=0.05)


def test_a_blank_lrc_marker_stops_analysis_before_the_instrumental(tmp_path):
    pulses = [(0, 0.15), (0.25, 0.4), (0.5, 0.65), (1.1, 2.3), (4, 4.4), (4.55, 4.9)]
    doc = timed(tmp_path, "[00:00]nu nu nu\n[00:01]\n[00:04]mi mi\n[00:05]", pulses)
    first, second = doc["lines"]
    assert [w["start"] for w in first["words"]] == pytest.approx([0, 0.25, 0.5], abs=0.05)
    assert first["words"][-1]["end"] <= first["end"] == 1
    assert second["words"][0]["start"] == 4


def test_an_isolated_sound_after_a_long_break_is_not_the_second_word(tmp_path):
    doc = timed(tmp_path, "[00:00]nu nu\n[00:06]mi mi\n[00:07]",
                [(0, 0.6), (4, 4.2), (6, 6.25), (6.4, 6.65)])
    assert doc["lines"][0]["words"][-1]["end"] == pytest.approx(0.6, abs=0.05)


def test_a_second_long_gap_can_separate_a_stray_sound_from_the_whole_line(tmp_path):
    # Two joined syllables, a rest, a short word, then a distractor. Counting
    # stretches alone would make the isolated sound at 3.85 s the last word.
    pulses = [(0, 1.2), (2.2, 2.55), (3.85, 4.33), (5.2, 5.62), (5.8, 6.22), (6.4, 6.82)]
    doc = timed(tmp_path, "[00:00]nu nu nu\n[00:05.2]ta ta ta\n[00:07]", pulses)
    assert doc["lines"][0]["words"][-1]["end"] == pytest.approx(2.55, abs=0.05)


def test_a_short_last_word_before_a_break_does_not_justify_extending_a_line(tmp_path):
    pulses = [(0, 1.3), (1.45, 1.66), (2.65, 3.2), (5.2, 5.62), (5.8, 6.22), (6.4, 6.82)]
    doc = timed(tmp_path, "[00:00]nu nu nu\n[00:05.2]ta ta ta\n[00:07]", pulses)
    assert doc["lines"][0]["words"][-1]["end"] == pytest.approx(1.66, abs=0.05)


def test_a_frame_cannot_run_past_a_pickup_or_a_fractional_line_end(tmp_path):
    doc = timed(tmp_path, "[00:00.004]nu nu\n[00:01.250]<00:01.006>mi<00:01.500>\n[00:02]", [(0, 1.5)])
    first, pickup = doc["lines"]
    assert pickup["start"] == 1.25
    assert pickup["words"] == [{"start": 1.006, "end": 1.5, "text": "mi"}]
    assert first["words"][-1]["end"] == 1.006


def test_pickup_window_includes_half_a_second_but_not_one_millisecond_more():
    # 1.114 - 0.5 is slightly greater than 0.614 as a float.
    raw = "[00:00]nu nu nu\n[00:01.114]<00:00.614>mi<00:01.4>"
    first, pickup = wt.time_words(lrc.parse_lrc(raw), None, 16000)
    assert first["words"][-1]["end"] == pickup["words"][0]["start"] == 0.614
    assert lrc.parse_lrc(raw.replace(".614", ".613"))[1]["words"] is None


@pytest.mark.parametrize("duration", [0.0, 0.037, 0.137])
def test_fallback_fits_even_a_short_or_simultaneous_line(duration):
    lines = [{"start": 1.0, "end": 1.0 + duration, "text": "nu nu nu nu", "words": None},
             {"start": 1.0 + duration, "end": 4.0, "text": "ta", "words": None}]
    first, second = wt.time_words(lines, None, 16000)
    assert len(first["words"]) == 4
    assert [w["start"] for w in first["words"]] == pytest.approx([1 + i * duration / 4 for i in range(4)], abs=0.001)
    assert first["words"][-1]["end"] == second["start"]


def test_partial_lrc_tags_keep_their_times_even_if_the_voice_disagrees(tmp_path):
    raw = ("[offset:+100]\n[00:00.100]<00:00.350>nu nu <00:01.750>nu<00:02.350>\n"
           "[00:03.100]ta <00:04.350>ta <00:05.100>ta<00:05.400>")
    doc = timed(tmp_path, raw, [(0, 0.1), (0.25, 0.8), (1.1, 1.4), (3, 3.2), (3.3, 3.7)])
    a, b = [line["words"] for line in doc["lines"]]
    assert doc["word_times"] == "vocals"
    assert a[0]["start"] == 0.25
    assert a[1]["start"] == pytest.approx(1.1, abs=0.08)
    assert a[2] == {"text": "nu", "start": 1.65, "end": 2.25}
    assert [w["start"] for w in b] == [3, 4.25, 5]
    assert b[-1]["end"] == 5.3


def test_supplied_times_can_overlap_the_next_line_and_outlast_the_five_second_guess(tmp_path):
    raw = ("[00:00]<00:00.1>na <00:01.8>na<00:02.3>\n"
           "[00:02]<00:02.0>mi <00:07.4>mi<00:07.9>")
    doc = timed(tmp_path, raw, [])
    assert doc["word_times"] is None
    assert [(w["start"], w["end"]) for line in doc["lines"] for w in line["words"]] == [
        (0.1, 1.8), (1.8, 2.3), (2, 7.4), (7.4, 7.9)]


def test_repeated_lrc_line_only_uses_absolute_word_tags_where_they_belong(tmp_path):
    doc = timed(tmp_path, "[00:01][00:04]<00:01.1>nu <00:02.8>nu<00:03.5>\n[00:07.85]nu nu nu", [])
    first, repeat, last = doc["lines"]
    assert doc["word_times"] == "syllables"
    assert [w["start"] for w in first["words"]] == [1.1, 2.8]
    assert [w["start"] for w in repeat["words"]] == [4.0, 4.3]
    assert last["words"][-1]["end"] == 8


@pytest.mark.parametrize("when", ["03.750", "04.000"])
def test_a_repeat_at_the_boundary_cannot_take_the_next_repeats_word(when):
    lines = lrc.parse_lrc(f"[00:01][00:04]<00:{when}>nu<00:04.5>")
    first, repeat = wt.time_words(lines, None, 16000)
    assert first["words"] == [{"text": "nu", "start": 1.0, "end": 1.3}]
    assert repeat["words"] == [{"text": "nu", "start": float(when), "end": 4.5}]


def test_bad_tags_and_incomplete_word_records_do_not_lose_text_or_reverse_time():
    lines = lrc.parse_lrc("[00:01.250]nu <00:01.100>ta<00:01.4>\n[00:02]<00:02.9>ba <00:02.1>mi")
    lines.append({"start": 7, "end": 9, "text": "na ni", "words": [{"text": "na"}]})
    lines.append({"start": 9, "end": 10, "text": "da da", "words": [None, None]})
    for line in wt.time_words(lines, None, 16000):
        words = line["words"]
        assert [w["text"] for w in words] == line["text"].split()
        assert all(w["start"] <= w["end"] for w in words)
        assert words[0]["end"] <= words[1]["start"]


@pytest.mark.parametrize("bad", [float("nan"), "wrong", 1.2])
def test_unusable_partial_anchors_fall_back_as_a_whole(bad):
    words = [{"text": "ba", "start": bad, "end": None}, {"text": "na", "start": 0.8, "end": 1.1}]
    line = {"start": 0, "end": 2, "text": "ba na", "words": words}
    assert wt.time_words([line], None, 16000) == wt.time_words([line | {"words": None}], None, 16000)


def test_plain_fallback_cannot_put_missed_words_inside_a_known_hold():
    heard = [{"start": 0, "end": 2.2, "text": "ba"}, {"start": 2.8, "end": 3.2, "text": "zi"}]
    lines, _ = lrc.align_plain(["ba na na zi"], heard, 4, lambda *args: None)
    a, b, c, d = lines[0]["words"]
    assert [a, d] == heard
    assert a["end"] <= b["start"] < c["start"] < d["start"]


def test_plain_fallback_does_not_overlap_an_anchor_on_the_next_line():
    heard = [{"start": 0, "end": 2.2, "text": "ba"}, {"start": 2.4, "end": 3.2, "text": "zi"}]
    lines, _ = lrc.align_plain(["ba na", "zi na"], heard, 3.4)
    assert lines[0]["words"][-1]["end"] <= 2.4
    assert lines[1]["words"][-1]["end"] <= 3.4
