"""The phone's stand-ins (engine/android/phone_compat) against the libraries they replace.

The phone runs the engine's own analysis over phone_compat, so its answers are the desktop's
only if each stand-in gives what librosa, SciPy, pyloudnorm and soundfile give. All audio is
generated here.
"""

from __future__ import annotations

import sys
from pathlib import Path

import librosa
import numpy as np
import pyloudnorm
import pytest
import scipy.ndimage
import scipy.signal
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "android"))

from phone_compat import librosa as plib  # noqa: E402
from phone_compat import pyloudnorm as ploud  # noqa: E402
from phone_compat import scipy_ndimage as pnd  # noqa: E402
from phone_compat import scipy_signal as psig  # noqa: E402
from phone_compat import soundfile as psf  # noqa: E402

SR = 22050


def band(seconds: float = 20.0, bpm: float = 112.0, sr: int = SR, seed: int = 0) -> np.ndarray:
    """A generated band: kick on every beat, a hat on the off-beats, an A minor / F / C / G
    progression of decaying chords, and some noise. float32 mono."""
    rng = np.random.default_rng(seed)
    n = int(seconds * sr)
    t = np.arange(n) / sr
    y = 0.01 * rng.standard_normal(n)
    beat = 60.0 / bpm
    for k, start in enumerate(np.arange(0.31, seconds - 0.2, beat)):
        i = int(start * sr)
        m = min(n - i, int(0.15 * sr))
        tt = np.arange(m) / sr
        y[i:i + m] += (0.8 if k % 4 == 0 else 0.5) * np.sin(2 * np.pi * (55 + 60 * np.exp(-tt * 30)) * tt) * np.exp(-tt * 20)
        j = int((start + beat / 2) * sr)
        if j < n:
            mm = min(n - j, int(0.04 * sr))
            y[j:j + mm] += 0.15 * rng.standard_normal(mm) * np.exp(-np.arange(mm) / sr * 80)
    chords = [(57, 60, 64), (53, 57, 60), (48, 52, 55), (55, 59, 62)]
    bar = 4 * beat
    for b, start in enumerate(np.arange(0.31, seconds, bar)):
        i, m = int(start * sr), min(n - int(start * sr), int(bar * sr))
        tt = np.arange(m) / sr
        for note in chords[b % 4]:
            f = 440.0 * 2 ** ((note - 69) / 12)
            y[i:i + m] += 0.12 * np.sin(2 * np.pi * f * tt) * np.exp(-tt * 0.8)
    return (y / np.max(np.abs(y)) * 0.9).astype(np.float32) * (t >= 0)


@pytest.fixture(scope="module")
def y() -> np.ndarray:
    return band()


def close(a, b, rel=1e-4):
    a, b = np.asarray(a), np.asarray(b)
    assert a.shape == b.shape, (a.shape, b.shape)
    scale = max(float(np.max(np.abs(b))), 1e-12)
    err = float(np.max(np.abs(a - b))) / scale
    assert err <= rel, f"largest difference {err:.3g} of the largest value"


def test_windows_and_conversions():
    for n in (5, 1024, 689, 2048):
        np.testing.assert_allclose(plib.get_window("hann", n), scipy.signal.get_window("hann", n, fftbins=True), atol=1e-15)
    assert plib.note_to_hz("C1") == librosa.note_to_hz("C1")
    assert plib.note_to_midi("A#4") == librosa.note_to_midi("A#4")
    np.testing.assert_array_equal(plib.mel_frequencies(n_mels=64, fmax=8000.0), librosa.mel_frequencies(n_mels=64, fmax=8000.0))
    np.testing.assert_array_equal(plib.time_to_frames(np.array([0.5, 3.21]), sr=SR, hop_length=256),
                                  librosa.time_to_frames(np.array([0.5, 3.21]), sr=SR, hop_length=256))
    np.testing.assert_allclose(plib.mel_filters(sr=SR, n_fft=2048, n_mels=64, fmax=8000.0),
                               librosa.filters.mel(sr=SR, n_fft=2048, n_mels=64, fmax=8000.0), rtol=1e-6, atol=1e-9)
    np.testing.assert_allclose(plib.chroma_filters(sr=SR, n_fft=2048, tuning=0.13), librosa.filters.chroma(sr=SR, n_fft=2048, tuning=0.13), rtol=1e-5, atol=1e-8)
    np.testing.assert_array_equal(plib.cq_to_chroma(252, bins_per_octave=36), librosa.filters.cq_to_chroma(252, bins_per_octave=36))


def test_resample_is_librosas(y):
    out = plib.resample(y, orig_sr=SR, target_sr=16000)
    np.testing.assert_array_equal(out, librosa.resample(y, orig_sr=SR, target_sr=16000))
    assert out.dtype == np.float32


def test_spectra(y):
    close(plib.stft(y, n_fft=2048, hop_length=512), librosa.stft(y, n_fft=2048, hop_length=512), 1e-5)
    close(plib.stft(y[:3000], n_fft=4096, hop_length=8, window="ones"), librosa.stft(y[:3000], n_fft=4096, hop_length=8, window="ones"), 1e-5)
    mel = plib.melspectrogram(y=y, sr=SR, hop_length=256, n_mels=64, fmax=8000.0)
    close(mel, librosa.feature.melspectrogram(y=y, sr=SR, hop_length=256, n_mels=64, fmax=8000.0), 1e-5)
    close(plib.power_to_db(mel, ref=np.max), librosa.power_to_db(mel, ref=np.max), 1e-5)
    D = librosa.stft(y)
    close(plib.istft(D, length=len(y)), librosa.istft(D, length=len(y)), 1e-5)
    close(plib.rms(y=y, frame_length=2048, hop_length=512), librosa.feature.rms(y=y, frame_length=2048, hop_length=512), 1e-5)


def test_onsets(y):
    env = plib.onset_strength(y=y, sr=SR, hop_length=256)
    ref = librosa.onset.onset_strength(y=y, sr=SR, hop_length=256)
    close(env, ref, 1e-4)
    log_mel = librosa.power_to_db(librosa.feature.melspectrogram(y=y, sr=SR, hop_length=256, n_mels=64, fmax=8000.0), ref=np.max)
    close(plib.onset_strength(S=log_mel[:8], sr=SR, hop_length=256), librosa.onset.onset_strength(S=log_mel[:8], sr=SR, hop_length=256), 1e-5)
    # The peak picker and the backtrack on the same envelope give the same onsets.
    np.testing.assert_array_equal(plib.onset_detect(onset_envelope=ref.copy(), sr=SR, hop_length=256, units="time", backtrack=True),
                                  librosa.onset.onset_detect(onset_envelope=ref.copy(), sr=SR, hop_length=256, units="time", backtrack=True))
    np.testing.assert_array_equal(plib.onset_detect(onset_envelope=ref.copy(), sr=SR, hop_length=256),
                                  librosa.onset.onset_detect(onset_envelope=ref.copy(), sr=SR, hop_length=256))


def test_tempo_and_beats_are_librosas(y):
    env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=256)
    t_ref = librosa.feature.tempo(onset_envelope=env, sr=SR, hop_length=256)
    t_phone = plib.tempo(onset_envelope=env, sr=SR, hop_length=256)
    np.testing.assert_array_equal(t_phone, t_ref)
    _, b_ref = librosa.beat.beat_track(onset_envelope=env, sr=SR, hop_length=256, units="time")
    _, b_phone = plib.beat_track(onset_envelope=env, sr=SR, hop_length=256, units="time")
    np.testing.assert_array_equal(b_phone, b_ref)
    for seed, bpm in ((1, 91.0), (2, 137.0)):
        yy = band(seconds=15.0, bpm=bpm, seed=seed)
        e = librosa.onset.onset_strength(y=yy, sr=SR, hop_length=256)
        np.testing.assert_array_equal(plib.beat_track(onset_envelope=e, sr=SR, hop_length=256)[1],
                                      librosa.beat.beat_track(onset_envelope=e, sr=SR, hop_length=256)[1])


def test_cqt_chroma_and_tuning(y):
    kw = dict(sr=SR, hop_length=512, fmin=librosa.note_to_hz("C1"), n_bins=7 * 36, bins_per_octave=36)
    C_ref = np.abs(librosa.cqt(y, **kw))
    C = np.abs(plib.cqt(y, **kw))
    close(C, C_ref, 2e-4)
    close(plib.chroma_cqt(C=C_ref, sr=SR, hop_length=512, bins_per_octave=36), librosa.feature.chroma_cqt(C=C_ref, sr=SR, hop_length=512, bins_per_octave=36), 1e-5)
    close(plib.chroma_stft(y=y, sr=SR, hop_length=512), librosa.feature.chroma_stft(y=y, sr=SR, hop_length=512), 1e-4)
    S = np.abs(librosa.stft(y)) ** 2
    assert plib.estimate_tuning(S=S, sr=SR, bins_per_octave=12) == librosa.estimate_tuning(S=S, sr=SR, bins_per_octave=12)


def test_filters_are_scipys():
    rng = np.random.default_rng(3)
    M = rng.random((70, 300)).astype(np.float32)
    for size in ((1, 31), (31, 1), (1, 4)):
        np.testing.assert_array_equal(pnd.median_filter(M, size=size, mode="reflect"), scipy.ndimage.median_filter(M, size=size, mode="reflect"))
    out = np.empty_like(M)
    pnd.median_filter(M, size=(1, 31), mode="reflect", output=out)
    np.testing.assert_array_equal(out, scipy.ndimage.median_filter(M, size=(1, 31), mode="reflect"))
    v = rng.random(500)
    for size in (5, 9, 4):
        np.testing.assert_array_equal(pnd.maximum_filter1d(v, size=size, mode="constant"), scipy.ndimage.maximum_filter1d(v, size=size, mode="constant"))
        np.testing.assert_allclose(pnd.uniform_filter1d(v, size=size, mode="nearest"), scipy.ndimage.uniform_filter1d(v, size=size, mode="nearest"), rtol=1e-12)
    np.testing.assert_array_equal(psig.argrelmax(M, axis=0)[0], scipy.signal.argrelmax(M, axis=0)[0])
    np.testing.assert_array_equal(psig.argrelmax(M, axis=0)[1], scipy.signal.argrelmax(M, axis=0)[1])
    b, a = scipy.signal.butter(2, 0.01, "high")
    x = rng.standard_normal(20000)
    np.testing.assert_allclose(psig.lfilter(b, a, x), scipy.signal.lfilter(b, a, x), atol=1e-12)


def test_hpss(y):
    C = np.abs(librosa.cqt(y, sr=SR, n_bins=84))
    h, p = plib.hpss(C)
    h_ref, p_ref = librosa.decompose.hpss(C)
    close(h, h_ref, 1e-6)
    close(p, p_ref, 1e-6)
    close(plib.softmask(h_ref, p_ref, power=2.0, split_zeros=True), librosa.util.softmask(h_ref, p_ref, power=2.0, split_zeros=True), 1e-6)


def test_loudness_is_pyloudnorms():
    rng = np.random.default_rng(4)
    t = np.arange(44100 * 6) / 44100
    x = np.stack([0.2 * np.sin(2 * np.pi * 100 * t) + 0.05 * rng.standard_normal(len(t)), 0.1 * rng.standard_normal(len(t))]).T
    x[: 44100] *= 0.001  # a quiet start for the gates
    assert abs(ploud.Meter(44100).integrated_loudness(x) - pyloudnorm.Meter(44100).integrated_loudness(x)) < 1e-6


def test_soundfile_reads_and_writes_wav(tmp_path):
    rng = np.random.default_rng(5)
    x = (0.3 * rng.standard_normal((1000, 2))).astype(np.float32)
    path = tmp_path / "x.wav"
    psf.write(str(path), x, 44100, subtype="FLOAT", format="WAV")
    back, sr = sf.read(str(path), dtype="float32", always_2d=True)
    np.testing.assert_array_equal(back, x)
    assert sr == 44100
    sf.write(str(tmp_path / "p.wav"), x, 22050, subtype="PCM_16")
    mine, sr2 = psf.read(str(tmp_path / "p.wav"), dtype="float32", always_2d=True)
    theirs, _ = sf.read(str(tmp_path / "p.wav"), dtype="float32", always_2d=True)
    np.testing.assert_array_equal(mine, theirs)
    assert sr2 == 22050
    sf.write(str(tmp_path / "f.flac"), x, 44100, subtype="PCM_16")
    info = psf.info(str(tmp_path / "f.flac"))
    assert (info.samplerate, info.channels, info.frames) == (44100, 2, 1000)
    assert psf.info(str(path)).frames == 1000


def test_describe_gives_the_desktops_answer(monkeypatch):
    """The engine's describe() over phone_compat against describe() over the real libraries."""
    from music_encoder_engine import describe as d

    rng = np.random.default_rng(6)
    mono = librosa.resample(band(seconds=30.0, bpm=118.0, seed=7), orig_sr=SR, target_sr=44100)
    mix = np.stack([mono, 0.9 * mono]).astype(np.float32)
    stems = {"drums": 0.5 * mix, "bass": 0.3 * mix + 0.001 * rng.standard_normal(mix.shape).astype(np.float32), "vocals": 0.0 * mix}
    want, want_act = d.describe(mix, 44100, stems, parallel=False)
    monkeypatch.setattr(d, "librosa", plib)
    monkeypatch.setattr(d, "pyloudnorm", ploud)
    monkeypatch.setitem(sys.modules, "scipy.ndimage", pnd)
    got, got_act = d.describe(mix, 44100, stems, parallel=False)
    assert got == want
    assert got_act == want_act


# ---------- torch (rework.py's bleed setting) ----------

def stems_for_bleed(seconds: float = 6.0, sr: int = 44100) -> dict[str, np.ndarray]:
    """Three stereo parts sharing some sound, as a separation leaves them."""
    rng = np.random.default_rng(3)
    n = int(seconds * sr)
    t = np.arange(n) / sr
    tone = np.sin(2 * np.pi * 220 * t) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.5 * t))
    hits = np.zeros(n)
    hits[:: sr // 2] = 1.0
    hits = np.convolve(hits, np.exp(-np.arange(2000) / 200), mode="same")
    noise = 0.05 * rng.standard_normal(n)
    parts = {"vocals": tone + 0.2 * hits + noise, "drums": hits + 0.1 * tone + noise, "other": 0.3 * tone + noise}
    return {k: np.stack([v, 0.8 * v]).astype(np.float32) for k, v in parts.items()}


def test_torch_stft_and_istft_match_pytorch():
    import torch

    from phone_compat import torch as ptorch

    rng = np.random.default_rng(1)
    x = rng.standard_normal((3, 20000)).astype(np.float32)
    w, pw = torch.hann_window(4096), ptorch.hann_window(4096)
    assert np.allclose(pw, w.numpy(), atol=1e-7)
    spec = torch.stft(torch.from_numpy(x), 4096, 1024, window=w, return_complex=True)
    pspec = ptorch.stft(ptorch.from_numpy(x), 4096, 1024, window=pw, return_complex=True)
    assert pspec.shape == tuple(spec.shape) and pspec.dtype == np.complex64
    assert np.allclose(pspec, spec.numpy(), atol=2e-3)
    back = torch.istft(spec, 4096, 1024, window=w, length=20000).numpy()
    pback = ptorch.istft(pspec, 4096, 1024, window=pw, length=20000).numpy()
    assert np.allclose(pback, back, atol=1e-5)
    assert np.allclose(pback, x, atol=1e-5)


def test_the_bleed_setting_over_the_stand_in_matches_pytorch(monkeypatch):
    from music_encoder_engine import rework

    from phone_compat import torch as ptorch

    stems = stems_for_bleed()
    monkeypatch.setattr(rework, "BLOCK", 1 << 17)  # several blocks, as on a whole track
    for amount in (-0.5, 0.7):
        desk = rework.compute_bleed(stems, "vocals", amount)
        with monkeypatch.context() as m:
            m.setitem(sys.modules, "torch", ptorch)
            phone = rework.compute_bleed(stems, "vocals", amount)
        for name in stems:
            assert phone[name].dtype == np.float32
            assert np.max(np.abs(phone[name] - desk[name])) < 1e-5, name
        moved = np.max(np.abs(desk["vocals"] - stems["vocals"]))
        assert moved > 0.01
