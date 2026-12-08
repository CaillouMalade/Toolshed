"""Notes from audio with Spotify's Basic Pitch (Apache-2.0), run through onnxruntime.

The model is small (230 KB, about 17 000 parameters) and runs on the CPU on every platform the
engine supports; on the development laptop it transcribes a 3-minute stem in a few seconds, so
there is no GPU path. Its weights are fetched once into the model cache, pinned by SHA-256.
"""

from __future__ import annotations

import logging
from typing import Callable

import numpy as np

from ..errors import EngineError
from ..separation.weights import WeightFile, evict_if_corrupt, fetch
from .fretting import Note
from .vendor.basic_pitch import notes as bp

log = logging.getLogger(__name__)

BASIC_PITCH_TAG = "v0.4.0"
BASIC_PITCH_COMMIT = "9991303bba609a3b93089d13ec80d1d495083596"
BASIC_PITCH_ONNX = WeightFile(
    filename="basic-pitch-icassp2022-nmp.onnx",
    url=(f"https://raw.githubusercontent.com/spotify/basic-pitch/{BASIC_PITCH_COMMIT}"
         "/basic_pitch/saved_models/icassp_2022/nmp.onnx"),
    sha256="2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec",
    size=230444,
)
SAMPLE_RATE = bp.AUDIO_SAMPLE_RATE
# Two-second windows run eight at a time: the model's batch axis is dynamic, and a batch keeps
# onnxruntime's threads busy where one window at a time left them waiting (v0.4).
BATCH = 8


def load_session(progress: Callable[[float, str], None] | None = None):
    import onnxruntime as ort

    path = fetch(BASIC_PITCH_ONNX, progress)
    options = ort.SessionOptions()
    options.log_severity_level = 3  # errors only on stderr
    try:
        return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
    except Exception as exc:
        if evict_if_corrupt(BASIC_PITCH_ONNX):
            path = fetch(BASIC_PITCH_ONNX, progress)
            return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
        raise EngineError(f"could not load the note transcription model: {exc}", "model", "load_model") from exc


def transcribe(audio_22k_mono: np.ndarray, session, min_midi: int | None = None, max_midi: int | None = None,
               progress: Callable[[float], None] | None = None) -> list[Note]:
    """Note events of a mono signal at 22 050 Hz, limited to [min_midi, max_midi]."""
    import librosa

    if len(audio_22k_mono) == 0:
        return []
    peak = float(np.max(np.abs(audio_22k_mono)))
    if peak < 1e-5:
        return []
    # The model was trained on normalised audio; a quiet stem would fall under its thresholds.
    audio = (audio_22k_mono / peak * 0.9).astype(np.float32)

    def run(windows: np.ndarray):
        note, onset, contour = session.run(list(bp.ONNX_OUTPUTS), {bp.ONNX_INPUT: windows})
        return note, onset, contour

    output = bp.run_inference(audio, run, progress, batch=BATCH)
    # The decoder rounds these to a pitch index and zeroes from max's index up and below min's:
    # -0.4 keeps min_midi, +0.6 rounds to max_midi + 1 and so keeps max_midi.
    min_freq = float(librosa.midi_to_hz(min_midi - 0.4)) if min_midi is not None else None
    max_freq = float(librosa.midi_to_hz(max_midi + 0.6)) if max_midi is not None else None
    events = bp.model_output_to_note_events(output, min_freq=min_freq, max_freq=max_freq)
    notes = [Note(start=max(0.0, s), end=max(s, e), midi=p, velocity=round(min(1.0, float(a)), 3))
             for s, e, p, a in events]
    notes.sort(key=lambda n: (n.start, n.midi))
    return notes
