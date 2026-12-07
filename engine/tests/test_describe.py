import numpy as np
import pytest

from music_encoder_engine import describe as d
from music_encoder_engine import synth

SR = 44100


@pytest.mark.parametrize("bpm", [90, 120, 140])
def test_tempo_of_click_track(bpm):
    bpm_est, beats = d.tempo(synth.click_track(bpm, 30.0, SR), SR)
    assert bpm_est == pytest.approx(bpm, abs=1.0)
    assert beats >= 0.9 * 30 * bpm / 60


def test_tempo_of_synthetic_band_is_not_halved():
    # Kick on beats 1/3, snare on 2/4, hats between: the median-over-bands onset
    # envelope used by librosa.beat.beat_track(y=...) reads this as 60 BPM.
    band = synth.band_mix(30.0, SR, bpm=120)
    bpm_est, _ = d.tempo(sum(band.values()), SR)
    assert bpm_est == pytest.approx(120, abs=1.0)


def test_no_tempo_for_silence():
    assert d.tempo(np.zeros(SR * 5, np.float32), SR) == (None, 0)


@pytest.mark.parametrize("midis,label", [
    ([60, 64, 67], "C major"),
    ([57, 60, 64], "A minor"),
    ([55, 59, 62], "G major"),
    ([54, 57, 61], "F# minor"),
])
def test_key_of_pure_chord(midis, label):
    k = d.key(synth.chord(midis, 6.0, SR), SR)
    assert k is not None and k["label"] == label
    assert 0 < k["confidence"] <= 1 and k["correlation"] > 0.8


def test_no_key_for_noise_or_silence():
    rng = np.random.default_rng(0)
    assert d.key((0.1 * rng.standard_normal(SR * 6)).astype(np.float32), SR) is None
    assert d.key(np.zeros(SR * 6, np.float32), SR) is None


def test_key_profiles_are_rotations():
    profiles = d.key_profiles()
    assert len(profiles) == 24
    c_major = dict(((t, m), p) for t, m, p in profiles)[("C", "major")]
    a_major = dict(((t, m), p) for t, m, p in profiles)[("A", "major")]
    assert a_major[9] == c_major[0]  # tonic weight sits on A


def test_loudness_of_known_sine():
    # BS.1770: a stereo 997 Hz sine at amplitude A reads about 20*log10(A) LUFS.
    sine = synth.to_stereo(0.5 * np.sin(2 * np.pi * 997 * np.arange(SR * 5) / SR).astype(np.float32))
    assert d.loudness_lufs(sine, SR) == pytest.approx(20 * np.log10(0.5), abs=0.3)
    assert d.loudness_lufs(np.zeros((2, SR * 5), np.float32), SR) is None
    assert d.loudness_lufs(sine[:, : SR // 10], SR) is None  # shorter than one 400 ms block


def test_stem_activity_ranges_and_presence():
    dur = 12.0
    n = int(SR * dur)
    t = np.arange(n) / SR
    bass = np.where((t >= 3) & (t < 9), 0.3 * np.sin(2 * np.pi * 55 * t), 0).astype(np.float32)
    drums = np.zeros(n, np.float32)
    for beat in np.arange(0, dur, 0.5):
        synth.place(drums, synth.kick(SR), beat, SR, 0.8)
    bleed = (1e-4 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)  # -83 dBFS: absent part
    stems = {"drums": synth.to_stereo(drums), "bass": synth.to_stereo(bass), "piano": synth.to_stereo(bleed)}
    mix = sum(stems.values())
    out = {s["name"]: s for s in d.stem_activity(mix, stems, SR)}

    assert out["drums"]["present"]
    (start, end), = out["drums"]["active_ranges"]  # kicks every 0.5 s, gaps merged into one range
    assert start == 0.0 and end == pytest.approx(11.8, abs=0.15)  # last kick at 11.5 s decays
    assert out["bass"]["present"]
    (start, end), = out["bass"]["active_ranges"]
    assert start == pytest.approx(3.0, abs=0.1) and end == pytest.approx(9.0, abs=0.1)
    assert not out["piano"]["present"] and out["piano"]["active_ranges"] == []
    assert sum(s["energy_share"] for s in out.values()) == pytest.approx(1.0, abs=1e-3)
    assert out["piano"]["energy_share"] < 1e-4


def test_active_ranges_merge_gaps_and_drop_blips():
    hop = d.HOP_S
    frames = np.zeros(int(20 / hop), bool)
    frames[int(1 / hop): int(3 / hop)] = True   # 1-3 s
    frames[int(3.5 / hop): int(5 / hop)] = True  # gap 0.5 s < MERGE_GAP_S -> merged
    frames[int(8 / hop): int(8.2 / hop)] = True  # 0.2 s blip -> dropped
    assert d.active_ranges(frames, 20.0) == [[1.0, 5.0]]


def test_summary_mentions_numbers():
    band = synth.band_mix(20.0, SR)
    mix = synth.to_stereo(sum(band.values()))
    stems = {name: synth.to_stereo(part) for name, part in band.items()}
    desc, activity = d.describe(mix, SR, stems)
    assert desc["tempo_bpm"] == pytest.approx(120, abs=1)
    text = desc["summary"]
    assert text.startswith("0:20 long, about 120")
    assert "LUFS" in text and "drums" in text and "Parts detected" in text


# --- speed work: the fast paths must give the same numbers as the plain ones -----------

def reference_frame_power(audio, sr):
    """The V1 implementation, kept here as the reference: whole-array float64, one pass per call."""
    import math

    mono_power = (audio.astype(np.float64) ** 2).mean(axis=0) if audio.ndim == 2 else audio.astype(np.float64) ** 2
    hop = int(round(d.HOP_S * sr))
    n_hops = max(1, math.ceil(len(mono_power) / hop))
    padded = np.zeros(n_hops * hop)
    padded[: len(mono_power)] = mono_power
    per_hop = padded.reshape(n_hops, hop).mean(axis=1)
    per_win = int(round(d.FRAME_S / d.HOP_S))
    return np.convolve(per_hop, np.ones(per_win) / per_win, mode="full")[: len(per_hop)]


@pytest.mark.parametrize("shape", [
    (2, SR * 7 + 1234),  # stereo, length not a multiple of the hop, several blocks
    (SR * 3 + 1,),       # mono 1-D
    (2, 100),            # shorter than one hop
    (2, 2205 * 64),      # exactly one block, no tail
])
def test_frame_power_matches_reference(shape):
    rng = np.random.default_rng(3)
    audio = (0.3 * rng.standard_normal(shape)).astype(np.float32)
    np.testing.assert_allclose(d.frame_power(audio, SR), reference_frame_power(audio, SR), rtol=1e-12, atol=0)


def test_hop_energy_sums_to_the_signal_energy():
    rng = np.random.default_rng(4)
    audio = (0.3 * rng.standard_normal((2, SR * 5 + 77))).astype(np.float32)
    sums = d.hop_energy(audio, SR)
    assert len(sums) == 101  # 5 s / 50 ms, plus the short last slice
    assert sums.sum() == pytest.approx(float((audio.astype(np.float64) ** 2).sum()), rel=1e-12)


def test_harmonic_part_matches_librosa_hpss():
    import librosa

    rng = np.random.default_rng(5)
    # Rows and columns chosen so both block sizes leave a remainder.
    spec = (rng.standard_normal((d.HPSS_ROW_BLOCK * 2 + 7, d.HPSS_COL_BLOCK * 2 + 301)) ** 2).astype(np.float32)
    expected, _ = librosa.decompose.hpss(spec)
    np.testing.assert_allclose(d.harmonic_part(spec), expected, rtol=1e-6, atol=0)


def test_parallel_describe_equals_serial_and_the_separate_functions():
    band = synth.band_mix(20.0, SR)
    mix = synth.to_stereo(sum(band.values()))
    stems = {name: synth.to_stereo(part) for name, part in band.items()}
    parallel = d.describe(mix, SR, stems)
    assert parallel == d.describe(mix, SR, stems, parallel=False)
    desc, activity = parallel
    # Sharing one resampled signal between tempo and key changes neither.
    mono = d.to_mono(mix)
    assert (desc["tempo_bpm"], desc["beat_count"]) == d.tempo(mono, SR)
    # The key is read from the pitched parts (here the bass and the chords, not the drums).
    pitched = d.to_mono(stems["bass"] + stems["chords"])
    assert desc["key"] == d.key(pitched, SR)
    assert desc["key_source"] == "pitched_parts"
    assert desc["beats"] and desc["beat_count"] == len(desc["beats"])
    assert desc["beats"] == sorted(desc["beats"])
    assert desc["loudness_lufs"] == d.loudness_lufs(mix, SR)
    assert activity == d.stem_activity(mix, stems, SR)


def test_warm_up_is_best_effort(monkeypatch):
    assert d.warm_up() is None

    def boom(*args, **kwargs):
        raise RuntimeError("no analysis libraries")

    monkeypatch.setattr(d, "describe", boom)
    assert d.warm_up() is None  # a failed warm-up must never fail a run


def test_dense_distorted_song_key_comes_from_the_pitched_parts():
    """Distorted power chords under a cymbal wash and a shouted, noisy voice: the whole mix is
    too flat for any key (v0.2 said "Key not found"); without the drums and the voice the key
    is found, and it is the song's (E minor)."""
    parts = synth.dense_distorted_band(30.0, SR)
    mix = sum(parts.values())
    gain = 0.95 / float(np.max(np.abs(mix)))
    stems = {name: synth.to_stereo(p * gain) for name, p in parts.items()}
    stereo = synth.to_stereo(mix * gain)
    assert d.key(d.to_mono(stereo), SR) is None  # what v0.2 did: the mix alone
    desc, _ = d.describe(stereo, SR, stems)
    assert desc["key"] is not None
    assert desc["key"]["label"] == "E minor"
    assert desc["key_source"] == "pitched_parts"
    assert d.pitched_parts(stems) == ["bass", "guitar"]


def test_key_falls_back_to_the_mix_and_says_when_there_is_none():
    tone = synth.to_stereo(synth.chord([60, 64, 67], 6.0, SR, harmonics=4))
    # Only drums and vocals: nothing pitched to read but the mix.
    found, source = d.key_of_track(tone, SR, {"drums": tone * 0, "vocals": tone})
    assert source == "mix" and found["label"] == "C major"
    rng = np.random.default_rng(1)
    noise = synth.to_stereo((0.1 * rng.standard_normal(SR * 6)).astype(np.float32))
    assert d.key_of_track(noise, SR, {"other": noise}) == (None, None)


# --- time signature (engine 0.3.2) -------------------------------------------------------

@pytest.mark.parametrize("per_bar", [4, 3])
@pytest.mark.parametrize("bpm", [90, 120, 150])
@pytest.mark.parametrize("lead_in", [0, 1, 2])
def test_meter_of_generated_bands(per_bar, bpm, lead_in):
    """4/4 (kick 1 and 3, snare 2 and 4) and 3/4 (oom-pah-pah), a chord per bar, starting
    0 to 2 beats before the first bar: the meter and where its bars start."""
    sr = 44100
    parts = synth.meter_band(40, per_bar, sr, bpm, seed=bpm + lead_in, lead_in_beats=lead_in)
    y = d.analysis_signal(sum(parts.values()), sr)
    bpm_found, _, beats, found = d.tempo_meter_and_beats(y)
    assert bpm_found == pytest.approx(bpm, abs=1)
    assert found is not None and found["beats_per_bar"] == per_bar and found["label"] == f"{per_bar}/4"
    # The first downbeat is the first beat of the first bar: 0.1 s plus the lead-in beats.
    first_bar = 0.1 + lead_in * 60.0 / bpm
    bar = per_bar * 60.0 / bpm
    offset = (found["first_downbeat_s"] - first_bar) % bar
    assert min(offset, bar - offset) < 0.06
    assert 0.5 <= found["confidence"] <= 1.0


def test_no_meter_for_even_clicks_noise_or_too_few_bars():
    sr = 44100
    # Every beat alike: nothing marks a bar.
    assert d.tempo_meter_and_beats(d.analysis_signal(synth.click_track(120, 40, sr), sr))[3] is None
    rng = np.random.default_rng(0)
    assert d.tempo_meter_and_beats(d.analysis_signal((0.1 * rng.standard_normal(sr * 40)).astype(np.float32), sr))[3] is None
    # Six seconds of 4/4: under METER_MIN_BARS bars, not judged.
    short = synth.meter_band(6, 4, sr, 120)
    assert d.tempo_meter_and_beats(d.analysis_signal(sum(short.values()), sr))[3] is None
    assert d.meter(np.zeros(1000), []) is None


def test_describe_reports_the_meter():
    sr = 44100
    parts = synth.meter_band(30, 3, sr, 120)
    mix = synth.to_stereo(sum(parts.values()))
    desc, _ = d.describe(mix, sr, {k: synth.to_stereo(v) for k, v in parts.items()})
    assert desc["meter"]["label"] == "3/4"
    assert isinstance(desc["meter"]["confidence"], float)
