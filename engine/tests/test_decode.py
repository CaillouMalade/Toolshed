import subprocess

import numpy as np
import pytest

from music_encoder_engine import synth
from music_encoder_engine.decode import decode_to_wav, load_wav, probe
from music_encoder_engine.errors import EngineError

from .conftest import make_mp4, needs_ffmpeg, write_wav

pytestmark = needs_ffmpeg


def test_mono_48k_wav_becomes_44k_stereo(tmp_path):
    sr_in = 48000
    tone = synth.tone(440.0, 2.0, sr_in) * 0.5
    src = write_wav(tmp_path / "in.wav", tone, sr_in)
    info = probe(src)
    assert (info.sample_rate, info.channels) == (48000, 1)

    out = tmp_path / "out.wav"
    decode_to_wav(src, out)
    audio, sr = load_wav(out)
    assert sr == 44100
    assert audio.shape[0] == 2 and audio.dtype == np.float32
    assert abs(audio.shape[1] / sr - 2.0) < 0.01
    np.testing.assert_allclose(audio[0], audio[1])  # mono duplicated to both channels
    # The tone survives resampling: same level and the spectrum peaks at 440 Hz.
    assert abs(np.sqrt(np.mean(audio[0] ** 2)) - 0.5 / np.sqrt(2)) < 0.01
    spectrum = np.abs(np.fft.rfft(audio[0]))
    assert abs(np.argmax(spectrum) * sr / audio.shape[1] - 440.0) < 1.0


def test_mp4_with_video_track(tmp_path):
    band = synth.band_mix(4.0, 44100)
    wav = write_wav(tmp_path / "band.wav", synth.to_stereo(sum(band.values())))
    mp4 = make_mp4(wav, tmp_path / "band.mp4", 4.0)
    info = probe(mp4)
    assert info.audio_codec == "aac" and info.sample_rate == 48000
    decode_to_wav(mp4, tmp_path / "out.wav")
    audio, sr = load_wav(tmp_path / "out.wav")
    assert sr == 44100 and audio.shape[0] == 2
    assert abs(audio.shape[1] / sr - 4.0) < 0.1  # AAC adds encoder padding of a few ms


def test_video_without_audio_is_a_decode_error(tmp_path):
    mp4 = tmp_path / "silent_video.mp4"
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi",
                    "-i", "color=c=black:s=160x120:r=10:d=1", "-c:v", "libx264", str(mp4)], check=True)
    with pytest.raises(EngineError) as err:
        probe(mp4)
    assert err.value.error_type == "decode"


def test_missing_file_is_an_input_error(tmp_path):
    with pytest.raises(EngineError) as err:
        probe(tmp_path / "nope.mp4")
    assert err.value.error_type == "input"


def test_garbage_file_is_a_decode_error(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a media file" * 100)
    with pytest.raises(EngineError) as err:
        probe(bad)
    assert err.value.error_type == "decode"


def test_local_tags_are_limited_to_artist_and_title(tmp_path):
    path = tmp_path / "tagged.flac"
    src = write_wav(tmp_path / "tone.wav", synth.tone(440., .1, 44100), 44100)
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), "-metadata", "TITLE=Synthetic",
                    "-metadata", "ARTIST=Test", "-metadata", "comment=ignored", str(path)], check=True)
    assert probe(path).tags == {"title": "Synthetic", "artist": "Test"}
