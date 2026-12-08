# Copied from spotify/basic-pitch v0.4.0 (commit 9991303bba609a3b93089d13ec80d1d495083596),
# files basic_pitch/constants.py, basic_pitch/inference.py and basic_pitch/note_creation.py.
# Apache License 2.0, Copyright 2022 Spotify AB: see LICENSE and NOTICE next to this file.
# Changes: only the parts the engine needs are kept (windowing, unwrapping, note decoding);
# the TensorFlow / CoreML / TFLite / MIDI / sonification code is left out, and the ONNX
# session is passed in by the caller, and run_inference can run several windows per call. The
# decoding logic is unchanged.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

from typing import Callable, Dict, Iterable, List, Optional, Tuple

import librosa
import numpy as np
import scipy.signal

# --- constants.py -------------------------------------------------------------------
FFT_HOP = 256
AUDIO_SAMPLE_RATE = 22050
AUDIO_WINDOW_LENGTH = 2  # seconds
ANNOTATIONS_FPS = AUDIO_SAMPLE_RATE // FFT_HOP
ANNOT_N_FRAMES = ANNOTATIONS_FPS * AUDIO_WINDOW_LENGTH
AUDIO_N_SAMPLES = AUDIO_SAMPLE_RATE * AUDIO_WINDOW_LENGTH - FFT_HOP

# --- note_creation.py ---------------------------------------------------------------
MIDI_OFFSET = 21
MAX_FREQ_IDX = 87

# --- inference.py: predict() defaults -------------------------------------------------
ONSET_THRESHOLD = 0.5
FRAME_THRESHOLD = 0.3
MINIMUM_NOTE_LENGTH_MS = 127.70
N_OVERLAPPING_FRAMES = 30

ONNX_INPUT = "serving_default_input_2:0"
ONNX_OUTPUTS = ("StatefulPartitionedCall:1", "StatefulPartitionedCall:2", "StatefulPartitionedCall:0")  # note, onset, contour


def window_audio(audio_original: np.ndarray, hop_size: int) -> Iterable[np.ndarray]:
    """Windows of AUDIO_N_SAMPLES (zero-padded at the end), shaped (1, AUDIO_N_SAMPLES, 1)."""
    for i in range(0, audio_original.shape[0], hop_size):
        window = audio_original[i : i + AUDIO_N_SAMPLES]
        if len(window) < AUDIO_N_SAMPLES:
            window = np.pad(window, pad_width=[[0, AUDIO_N_SAMPLES - len(window)]])
        yield window[None, :, None].astype(np.float32)


def unwrap_output(output: np.ndarray, audio_original_length: int, n_overlapping_frames: int) -> np.ndarray:
    """Batched model predictions (n_batches, n_times_short, n_freqs) to one (n_times, n_freqs) matrix."""
    n_olap = int(0.5 * n_overlapping_frames)
    if n_olap > 0:
        output = output[:, n_olap:-n_olap, :]
    output_shape = output.shape
    n_output_frames_original = int(np.floor(audio_original_length * (ANNOTATIONS_FPS / AUDIO_SAMPLE_RATE)))
    unwrapped = output.reshape(output_shape[0] * output_shape[1], output_shape[2])
    return unwrapped[:n_output_frames_original, :]


def run_inference(audio_22k_mono: np.ndarray, run: Callable[[np.ndarray], Tuple[np.ndarray, np.ndarray, np.ndarray]],
                  progress: Optional[Callable[[float], None]] = None, batch: int = 1) -> Dict[str, np.ndarray]:
    """The model over the whole signal (mono, AUDIO_SAMPLE_RATE). `run(windows)` returns
    (note, onset, contour) for up to `batch` windows stacked on the first axis (the model's
    batch axis is dynamic; each window is computed on its own, so the result does not depend
    on `batch`)."""
    overlap_len = N_OVERLAPPING_FRAMES * FFT_HOP
    hop_size = AUDIO_N_SAMPLES - overlap_len
    original_length = audio_22k_mono.shape[0]
    padded = np.concatenate([np.zeros((overlap_len // 2,), dtype=np.float32), audio_22k_mono.astype(np.float32)])
    outputs: Dict[str, List[np.ndarray]] = {"note": [], "onset": [], "contour": []}
    total = max(1, int(np.ceil(padded.shape[0] / hop_size)))
    pending: List[np.ndarray] = []
    done = 0

    def flush() -> None:
        nonlocal done
        note, onset, contour = run(np.concatenate(pending))
        outputs["note"].append(note)
        outputs["onset"].append(onset)
        outputs["contour"].append(contour)
        done += len(pending)
        pending.clear()
        if progress:
            progress(done / total)

    for window in window_audio(padded, hop_size):
        pending.append(window)
        if len(pending) >= max(1, batch):
            flush()
    if pending:
        flush()
    return {k: unwrap_output(np.concatenate(v), original_length, N_OVERLAPPING_FRAMES) for k, v in outputs.items()}


def model_frames_to_time(n_frames: int) -> np.ndarray:
    original_times = librosa.core.frames_to_time(np.arange(n_frames), sr=AUDIO_SAMPLE_RATE, hop_length=FFT_HOP)
    window_numbers = np.floor(np.arange(n_frames) / ANNOT_N_FRAMES)
    window_offset = (FFT_HOP / AUDIO_SAMPLE_RATE) * (
        ANNOT_N_FRAMES - (AUDIO_N_SAMPLES / FFT_HOP)
    ) + 0.0018  # upstream's magic number, needed for this to align properly
    return original_times - (window_offset * window_numbers)


def get_infered_onsets(onsets: np.ndarray, frames: np.ndarray, n_diff: int = 2) -> np.ndarray:
    """Infer onsets from large changes in frame amplitudes."""
    diffs = []
    for n in range(1, n_diff + 1):
        frames_appended = np.concatenate([np.zeros((n, frames.shape[1])), frames])
        diffs.append(frames_appended[n:, :] - frames_appended[:-n, :])
    frame_diff = np.min(diffs, axis=0)
    frame_diff[frame_diff < 0] = 0
    frame_diff[:n_diff, :] = 0
    peak = np.max(frame_diff)
    if peak > 0:  # guard added: an all-silent input would divide by zero upstream
        frame_diff = np.max(onsets) * frame_diff / peak
    return np.max([onsets, frame_diff], axis=0)


def constrain_frequency(onsets: np.ndarray, frames: np.ndarray, max_freq: Optional[float],
                        min_freq: Optional[float]) -> Tuple[np.ndarray, np.ndarray]:
    """Zero out activations above max_freq and below min_freq."""
    if max_freq is not None:
        max_freq_idx = int(np.round(librosa.hz_to_midi(max_freq) - MIDI_OFFSET))
        onsets[:, max_freq_idx:] = 0
        frames[:, max_freq_idx:] = 0
    if min_freq is not None:
        min_freq_idx = int(np.round(librosa.hz_to_midi(min_freq) - MIDI_OFFSET))
        onsets[:, :min_freq_idx] = 0
        frames[:, :min_freq_idx] = 0
    return onsets, frames


def output_to_notes_polyphonic(frames: np.ndarray, onsets: np.ndarray, onset_thresh: float, frame_thresh: float,
                               min_note_len: int, infer_onsets: bool, max_freq: Optional[float],
                               min_freq: Optional[float], melodia_trick: bool = True,
                               energy_tol: int = 11) -> List[Tuple[int, int, int, float]]:
    """Decode raw model output to polyphonic note events
    [(start_frame, end_frame, pitch_midi, amplitude)]."""
    n_frames = frames.shape[0]
    onsets, frames = constrain_frequency(onsets, frames, max_freq, min_freq)
    if infer_onsets:
        onsets = get_infered_onsets(onsets, frames)

    peak_thresh_mat = np.zeros(onsets.shape)
    peaks = scipy.signal.argrelmax(onsets, axis=0)
    peak_thresh_mat[peaks] = onsets[peaks]

    onset_idx = np.where(peak_thresh_mat >= onset_thresh)
    onset_time_idx = onset_idx[0][::-1]  # backwards in time
    onset_freq_idx = onset_idx[1][::-1]

    remaining_energy = np.zeros(frames.shape)
    remaining_energy[:, :] = frames[:, :]

    note_events = []
    for note_start_idx, freq_idx in zip(onset_time_idx, onset_freq_idx):
        if note_start_idx >= n_frames - 1:
            continue
        i = note_start_idx + 1
        k = 0
        while i < n_frames - 1 and k < energy_tol:
            if remaining_energy[i, freq_idx] < frame_thresh:
                k += 1
            else:
                k = 0
            i += 1
        i -= k
        if i - note_start_idx <= min_note_len:
            continue
        remaining_energy[note_start_idx:i, freq_idx] = 0
        if freq_idx < MAX_FREQ_IDX:
            remaining_energy[note_start_idx:i, freq_idx + 1] = 0
        if freq_idx > 0:
            remaining_energy[note_start_idx:i, freq_idx - 1] = 0
        amplitude = np.mean(frames[note_start_idx:i, freq_idx])
        note_events.append((note_start_idx, i, freq_idx + MIDI_OFFSET, amplitude))

    if melodia_trick:
        energy_shape = remaining_energy.shape
        while np.max(remaining_energy) > frame_thresh:
            i_mid, freq_idx = np.unravel_index(np.argmax(remaining_energy), energy_shape)
            remaining_energy[i_mid, freq_idx] = 0
            i = i_mid + 1
            k = 0
            while i < n_frames - 1 and k < energy_tol:
                if remaining_energy[i, freq_idx] < frame_thresh:
                    k += 1
                else:
                    k = 0
                remaining_energy[i, freq_idx] = 0
                if freq_idx < MAX_FREQ_IDX:
                    remaining_energy[i, freq_idx + 1] = 0
                if freq_idx > 0:
                    remaining_energy[i, freq_idx - 1] = 0
                i += 1
            i_end = i - 1 - k
            i = i_mid - 1
            k = 0
            while i > 0 and k < energy_tol:
                if remaining_energy[i, freq_idx] < frame_thresh:
                    k += 1
                else:
                    k = 0
                remaining_energy[i, freq_idx] = 0
                if freq_idx < MAX_FREQ_IDX:
                    remaining_energy[i, freq_idx + 1] = 0
                if freq_idx > 0:
                    remaining_energy[i, freq_idx - 1] = 0
                i -= 1
            i_start = i + 1 + k
            if i_end - i_start <= min_note_len:
                continue
            amplitude = np.mean(frames[i_start:i_end, freq_idx])
            note_events.append((i_start, i_end, freq_idx + MIDI_OFFSET, amplitude))

    return note_events


def model_output_to_note_events(output: Dict[str, np.ndarray], onset_thresh: float = ONSET_THRESHOLD,
                                frame_thresh: float = FRAME_THRESHOLD,
                                min_note_len_ms: float = MINIMUM_NOTE_LENGTH_MS,
                                min_freq: Optional[float] = None, max_freq: Optional[float] = None,
                                ) -> List[Tuple[float, float, int, float]]:
    """Note events in seconds: [(start_s, end_s, pitch_midi, amplitude)] (no pitch bends)."""
    min_note_len = int(np.round(min_note_len_ms / 1000 * (AUDIO_SAMPLE_RATE / FFT_HOP)))
    notes = output_to_notes_polyphonic(output["note"].copy(), output["onset"].copy(), onset_thresh=onset_thresh,
                                       frame_thresh=frame_thresh, infer_onsets=True, min_note_len=min_note_len,
                                       min_freq=min_freq, max_freq=max_freq, melodia_trick=True)
    times_s = model_frames_to_time(output["contour"].shape[0])
    return [(float(times_s[s]), float(times_s[e]), int(p), float(a)) for s, e, p, a in notes]
