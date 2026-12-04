# Music Encoder engine

Python package and CLI that turns an audio or video file into one WAV per separated part plus
a description of the track (duration, tempo, key, loudness, which parts play where).

```
uv sync
uv run music-encoder-engine process song.mp4 --out out/ --json
uv run music-encoder-engine models          # which separators --model accepts
```

- Contract with the desktop app (CLI flags, progress events, `result.json`): [CONTRACT.md](CONTRACT.md).
- Why each choice was made, with measurements: [docs/justification/engine.md](../docs/justification/engine.md).

## Requirements

- [uv](https://docs.astral.sh/uv/) (installs Python 3.12 and the dependencies, including a CUDA
  12.6 build of PyTorch on Windows and Linux).
- `ffmpeg` and `ffprobe` on `PATH`, or set `MUSIC_ENCODER_FFMPEG` / `MUSIC_ENCODER_FFPROBE`.
- Optional NVIDIA GPU. Without one, separation runs on the CPU (about 3x faster than real time
  measured on this laptop's CPU, see the justification doc).

The first run downloads the `htdemucs_6s` weights (about 53 MB) into the Hugging Face cache
(`~/.cache/huggingface/hub`, or `$HF_HOME/hub`). They are never stored in this repository.

## Layout

```
src/music_encoder_engine/
  cli.py            argument parsing, JSON event stream on stdout, exit codes
  pipeline.py       decode -> separate -> write stems -> describe -> result.json
  decode.py         ffprobe/ffmpeg to 44.1 kHz stereo float WAV
  separation/
    base.py         Separator interface (NumPy in, NumPy out, model-agnostic)
    chunking.py     overlap-add segmented inference, any model
    demucs_separator.py   pretrained htdemucs_6s
    hpss_baseline.py      weightless DSP separator for development and tests
  describe.py       tempo, key, loudness, per-stem activity, summary sentence
  contract.py       checks events and result.json against CONTRACT.md
  synth.py          synthetic test signals (no real recordings anywhere)
tests/              pytest, synthetic audio only
scripts/e2e.py      generate a synthetic MP4 and run the full CLI on it
scripts/bench_describe.py   time the describe stage part by part on a generated track
```

## Adding a separator

Subclass `separation.base.Separator` (`sources`, `sample_rate`, `load(device)`,
`separate(mix, progress)`), optionally reuse `separation.chunking.overlap_add`, and register a
factory in `separation/__init__.py`. Nothing else changes: the app reads stem names from
`result.json`, and its model list from `music-encoder-engine models --json`, which is built
from that registry. Optional class attributes `description` (one sentence shown in the list)
and `development_only = True` (hides a test helper from users) are read if present.

## Tests

```
uv run pytest
```

`tests/test_separation_smoke.py` runs real `htdemucs_6s` inference and is skipped until the
weights are in the cache. `--model hpss-baseline` runs the whole pipeline in seconds with no
download, useful when working on the app.
