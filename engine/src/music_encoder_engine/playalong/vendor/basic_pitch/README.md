# Vendored Basic Pitch note decoding

Copied from [spotify/basic-pitch](https://github.com/spotify/basic-pitch) v0.4.0 (tag commit
`9991303bba609a3b93089d13ec80d1d495083596`), Apache License 2.0, Copyright 2022 Spotify AB.
`LICENSE` and `NOTICE` are the upstream files, unchanged.

Why vendored and not a dependency: `basic-pitch` 0.4.0 supports Python 3.8 to 3.11, and on
Python 3.11 and later it requires TensorFlow below 2.15.1, which has no Python 3.12 build. The
engine runs on Python 3.12. The model itself ships as ONNX, which `onnxruntime` runs on
Windows, Linux and macOS, so only the pre- and post-processing around it is needed.

| here | upstream | change |
|---|---|---|
| `notes.py` | `basic_pitch/constants.py` (the constants used) | none |
| `notes.py` | `basic_pitch/inference.py`: `window_audio_file`, `unwrap_output`, `run_inference`, the `predict` defaults and the ONNX tensor names | takes audio already loaded at 22 050 Hz and a function that runs a batch of windows (eight at a time since v0.4), instead of a path and a `Model` |
| `notes.py` | `basic_pitch/note_creation.py`: `model_frames_to_time`, `get_infered_onsets`, `constrain_frequency`, `output_to_notes_polyphonic` | a guard against dividing by zero on silent input; pitch bends and MIDI output left out |

Only code is vendored. The weights (`nmp.onnx`, 230 444 bytes) are downloaded at first use from
the same tag, pinned by SHA-256 (`../../transcribe.py`). The upstream repository states one
licence, Apache-2.0, for the whole project, model files included.
