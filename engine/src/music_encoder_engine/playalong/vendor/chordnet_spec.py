"""What ChordNet (2E1D, ChordMini) reads and writes, without PyTorch: the phone runs the network
with ONNX Runtime (app/src-tauri/sep/src/chordnet.rs) and imports only this.

From ChordMini (https://github.com/ptnghia-j/ChordMini, commit aa6e3a8d), MIT License,
Copyright (c) 2026 ChordMini contributors (full text in THIRD_PARTY_NOTICES.md); see chordnet.py.

Input: log-magnitude CQT, 144 bins from C1 at 24 bins per octave, hop 2048 at 22,050 Hz
(0.0929 s frames), normalised with the checkpoint's mean and std, in windows of 108 frames.
Output: per frame, logits over 170 classes: 12 roots x 14 qualities, then X (168) and N (169).
"""

SAMPLE_RATE = 22050
HOP = 2048
N_BINS = 144
BINS_PER_OCTAVE = 24
SEQ_LEN = 108
QUALITIES = ("min", "maj", "dim", "aug", "min6", "maj6", "min7", "minmaj7", "maj7", "7", "dim7", "hdim7",
             "sus2", "sus4")
X_INDEX, N_INDEX = 168, 169
SMOOTH_KERNEL = 9  # frames: ChordMini's test-time smoothing of the logits (chordnet.smooth)
