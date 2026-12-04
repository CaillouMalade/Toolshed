# Project log

## 2026-10-27

- Arthur named the project Music Encoder and approved a private repository with an initial upload of planning files.
- Repository: [Music-Encoder](https://github.com/CaillouMalade/Music-Encoder), using the `main` branch. The former Arthur-Brht URL resolves to this canonical owner as verified on 2026-10-27.
- The project remains in planning and ideation. No application implementation has started.
- The initial plan included song import, stem separation/playback and a basic score for one melodic part, followed by guitar fingering optimisation. The later interview superseded that first-version scope; see below.
- The README describes the musical goal, graph-search and ML ideas, and AI assistance. The ignore list excludes secrets, audio, model weights, imported tabs and build output.
- The software licence, dependencies, models and training data remain undecided.
- No application, tests or benchmark results exist yet. There are no build, test or run commands at this stage.

Repository verification commands:

```sh
git status --short
git log --oneline -2
git diff --check
```

### Interview decisions and source-separation reading guide

- Current V1 is a temporary mixer: import a song, automatically separate individual musical parts, adjust volume/mute per part and change global playback speed. Separate lead and rhythm guitar parts are a target, not a demonstrated capability.
- No arrangement/editing, audio exports or saved sessions in V1. Scores, tabs and fingering optimisation are later stages; guided retries may be V2. The import method is still open.
- Arthur and collaborators want to develop their own separator. Model design and notebook implementation remain theirs; this change adds documentation only.
- Added `research/README.md` and `research/source-separation.md` with signal concepts, five core papers, introductory tutorials, side readings, data/licence pointers and proposed experiments. Primary sources were checked on 2026-10-27.
- The guide distinguishes instrument-category separation from individual-performance separation. In particular, MuS3D's September 2026 preprint merges equal fine-label tracks and evaluates 10-second segments; it does not establish whole-song, same-instrument part separation.
- Updated the README to match these decisions and link the research. No application code, notebooks, datasets, model weights or paper PDFs were added. No training, application run or benchmark was performed; there are still no build, run or test commands.
- Documentation checks passed for UTF-8 decoding, trailing whitespace, balanced code fences and relative links; `git diff --check` passed for the tracked changes. External references were read through primary paper, author, institutional and dataset-provider pages.

## 2026-10-28

- Expanded `research/source-separation.md` at Arthur's request with Demucs implementation/pretrained-model references and librosa inverse-STFT documentation discussed in the learning session.
- Explained numerical spectrograms versus images, phase and mask-based reconstruction, and training versus inference on new songs. Kept Demucs as a reference/baseline, with category-versus-instance and repository maintenance limits explicit; no architecture was selected.
- Documentation-only change. No application, training or benchmark was run. Validation: `git diff --check`, UTF-8 decoding, balanced code fences, trailing whitespace and local Markdown links.
- Arthur clarified that Demucs references should use `https://github.com/adefossez/demucs`; updated the repository, implementation and pretrained-model documentation links, and verified the three destination pages.

## 2026-12-04: V1 engine (branch `v1-engine`)

- Built `engine/`: a uv-managed Python 3.12 package and CLI, `music-encoder-engine process <input> --out <dir> [--device auto|cuda|cpu] [--model htdemucs_6s|hpss-baseline] [--json]`. Pipeline: ffprobe/ffmpeg decode to 44.1 kHz stereo float WAV in a temp dir, separation, one 32-bit float WAV per source in `stems/`, description, `result.json`, newline-delimited JSON progress on stdout.
- Separator: pretrained `htdemucs_6s` (demucs 4.1.0) behind a model-agnostic `Separator` interface (NumPy in/out) with a reusable overlap-add chunker (7.8 s windows, 25 % overlap, batch 1, no shifts). A weightless `hpss-baseline` separator exists for app development and contract tests only.
- Licences: Demucs code is MIT. The `htdemucs_6s` weights have no clear licence: the author says it "likely means CC-NC-BY license is applicable", and the Hugging Face repo states none. Weights download at runtime to the user's Hugging Face cache (about 55 MB) and are never committed. Treat V1 as non-commercial. Details and quotes in `docs/justification/engine.md`.
- Description: duration, BPM (slope of tracked beat times; mean-over-bands onset envelope), key (HPSS on the CQT, chroma, Krumhansl-Schmuckler, with correlation, confidence margin and runner-up, and no key for flat/noise-like chroma), integrated loudness (BS.1770-4 via pyloudnorm), sample peak, per-stem presence, energy share and active ranges, and a template summary sentence.
- Contract: `engine/CONTRACT.md` (schema version 1) was committed first. Later the same day it gained additive clarifications only: the `hpss-baseline` model, `MUSIC_ENCODER_FFMPEG`/`MUSIC_ENCODER_FFPROBE`/`HF_HOME` environment variables, and model-specific `separator` fields (`batch_size`, `shifts`; settings may be null). No existing field changed meaning; schema stays 1. Any future change must be noted here.
- Fixes found by measurement: Demucs' API adds the mix's DC offset to every stem, which gave silent stems a fake -49.5 dBFS level (now split equally across stems); librosa's `beat_track(y=...)` halved the tempo of the synthetic band (60 vs 120 BPM); white noise was given a key before the chroma-peakiness gate; ffmpeg's default mono upmix lowered mono files by 3 dB per channel (now duplicated at full level).
- Verified: `uv run pytest` passes (41 tests, including the real `htdemucs_6s` smoke test, which skips if weights are not cached). All test audio is synthetic. End-to-end on a generated 3:00 synthetic MP4 (black video + AAC), CUDA: exit 0, 6 stems, `result.json` and the event stream pass `contract.py` checks. Separation 6.4-6.7 s (27-28x real time), total in engine 17.7-19.0 s, torch peak reserved 848 MB, whole-GPU increase 959 MB (nvidia-smi). CPU: separation 52.4 s (3.4x real time), total 63.5 s. Stems are 63.5 MB each for 3 minutes. Detected ranges matched the generator (bass from 46.0 s, chords to 136.05 s, absent stems at -71 dBFS).
- Not verified: anything on real music (separation quality, tempo/key accuracy, presence thresholds under real bleed, especially piano), surround input, macOS/MPS, an actual CUDA out-of-memory event (only simulated), and float-WAV playback in the app's WebView.
- Environment note: in this session pytest could not scan `%TEMP%\pytest-of-Main` (access denied), so tests were run with `--basetemp` pointing to a scratch directory. A normal `uv run pytest` should not need it.

Run and test commands (from `engine/`; ffmpeg and ffprobe on `PATH`):

```sh
uv sync
uv run pytest
uv run music-encoder-engine process <input.mp4> --out <out-dir> --json
uv run python scripts/e2e.py --seconds 180 --device cuda --workdir <dir outside the repo>
```

Repository checks used:

```sh
git status --short
git diff --check
git ls-files | grep -iE '\.(wav|mp3|mp4|mov|mkv|webm|flac|th|pt|pth|safetensors|ckpt|onnx)$'   # expect no output
```
