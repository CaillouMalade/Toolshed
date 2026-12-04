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

## 2026-12-04: V1 integration and V2 app (branch `v2`)

Branch `v2` starts from `v1-app` and merges `v1-engine` (no conflicts). Local only: nothing pushed.

**What changed**

- V1 integration: the app's Rust core (`app/src-tauri/`) was never committed on `v1-app`; it is now. In debug builds the app uses the engine in this checkout's `engine/.venv` when neither `MUSIC_ENCODER_ENGINE` nor the Settings field names one (order: env, settings, checkout venv in debug builds, `PATH`).
- Engine, describe speed: 6.95 / 7.02 s before, 1.48 / 1.56 / 1.98 / 1.42 s after, on the same 3:00 generated MP4 on CUDA (`timings.describe_s`). Engine total 17.77 s before, 12.49 to 13.66 s after (17.45 s once on a busy machine). Same `result.json` description and stems. How: the harmonic filter of the key detector on 8 threads, one cache-sized pass for stem levels, tempo/key/loudness/activity at the same time, and a warm-up on a spare thread while the separator runs. Details and alternatives: `docs/justification/engine.md` section 11.
- **Contract change (additive, schema stays 1):** new command `music-encoder-engine models [--json]`, documented in `engine/CONTRACT.md` ("Listing the separators"). One JSON line listing every `--model` value with `name`, `default`, `sources`, `uses_accelerator`, `development_only`, `description`, and optional `label`, `download_mb`, `licence`. `process` and `result.json` are unchanged. An engine without the command exits with code 2 and the app carries on with the default model.
- App, export: the mix you hear (chosen parts, volumes, mute/solo, speed, optional pitch correction) as one WAV, 16-bit (default, turned down only if it would clip) or 32-bit float; chosen parts copied to a folder as separate files. Rendered in TypeScript as plain arithmetic; the Rust side shows the dialogs and writes the file in 8 MB pieces to `<name>.part`, renamed when complete.
- App, model choice: Settings lists what `models --json` reports and stores the choice (`engine_model` in `settings.json`, passed as `--model`).
- App, keyboard: Space play/pause, Up/Down choose a row, M mute and S solo on the highlighted row. Per-stem waveforms already existed in V1.
- App, errors: every failure gets a plain title, a hint and only the buttons that can help.
- Docs: `docs/justification/README.md` (new, ties the two documents together), `app.md` sections 9 to 16, `engine.md` sections 11 and 12.

**Verified (all on generated audio; no real music)**

- Engine: `uv run pytest` 53 passed (41 in V1).
- App: `npm test` 84 passed in 12 files; `npx tsc --noEmit` clean; `npm run build` clean.
- Rust: `cargo check` clean and `cargo test --lib` 40 passed, **with the GNU toolchain** (see Build Tools below). This is the first time the Rust core was compiled.
- Export test (the brief's requirement): `src/mixer/exportMix.test.ts`, "equals the sum of the stems when every stem is at 0 dB", difference below 1e-6. Also checked on files: in the desktop app with real engine output (3:00, six stems), the exported float WAV read back from disk differs from the sum of the six stem files by at most 1.43e-7.
- End to end, `app/scripts/e2e-cdp.mjs`: browser preview with mock-engine output, 63 checks passed; browser preview with real-engine output of the 3:00 generated MP4, 63 passed; **desktop app (debug build) with the real engine on the 3:00 generated MP4, 62 passed** (run twice; the second time after the last code change). The desktop run found the engine through the checkout default, listed the real models (`htdemucs_6s`, `hpss-baseline`), ran `hpss-baseline` when chosen in Settings, exported four mixes and two stem copies to disk (stem copies byte-identical), cancelled a run and showed the error panel for a missing file.
- Export speed change against Chromium's `playbackRate` (OfflineAudioContext, four speeds): difference 0.
- Model list against the separation branch: on a trial merge of `v2-separation` (4bcb531) into `v2` (clean, not committed), `models --json` listed its eight models with labels, stems and download sizes and passed `contract.check_models`. That branch has not changed `engine/CONTRACT.md`.

**Build Tools status**

- The Visual Studio 2022 Build Tools (VCTools workload) install was started with winget and then with the same Microsoft-signed bootstrapper (`--passive`). It was still waiting for the Windows administrator prompt when this entry was written: `C:\Program Files (x86)\Microsoft Visual Studio` does not exist. So the MSVC toolchain cannot link, and `npm run tauri build` was **not** run.
- To compile and test the Rust code anyway, a GNU Rust toolchain (`stable-x86_64-pc-windows-gnu` 1.100.1) and MinGW gcc/binutils (conda-forge) were put in a temporary folder outside the repository; the user's rustup setup was not changed. The debug desktop binary was built with them. One temporary, uncommitted edit was needed: `crate-type = ["rlib"]` in `app/src-tauri/Cargo.toml`, because the GNU linker cannot build the debug DLL ("export ordinal too large").

**Not verified**

- The MSVC build, the release build and the NSIS installer (so no installer size, and none of the release-only behaviour: no checkout engine path, development models hidden, production CSP).
- Native open/save/folder dialogs and OS drag-and-drop (exports in the automated run used `MUSIC_ENCODER_EXPORT_DIR`).
- Anything on real music; macOS; the app running the separation branch's new models.
- Whether the pitch-kept export is sample for sample what the playback worklet produces (same class and grain; only pitch and length were tested).
- Desktop time from choosing the 3:00 file to a ready mixer was 28.9 s and 29.7 s (engine about 14 s of it); the rest, loading six 63.5 MB stems into the webview, was not broken down.

**Commands** (PowerShell unless noted; ffmpeg on `PATH`)

```sh
# engine (from engine/)
uv sync
uv run pytest
uv run music-encoder-engine models --json
uv run python scripts/bench_describe.py --seconds 180
uv run python scripts/e2e.py --seconds 180 --device cuda --workdir <dir outside the repo>

# app (from app/)
npm install
npm test
npx tsc --noEmit
npm run build
cd src-tauri && cargo check && cargo test --lib

# browser preview end to end (no Rust needed)
node mock-engine/mock-engine.mjs process package.json --out mock-output/preview --json
npx vite --port 1431 --strictPort
msedge --headless=new --remote-debugging-port=9333 --user-data-dir=<temp dir> "http://localhost:1431/?preview=mock-output/preview"
node scripts/e2e-cdp.mjs package.json --port 9333 --out <dir>
# real engine output in the preview: write it into the git-ignored mock-output/ first
..\engine\.venv\Scripts\music-encoder-engine.exe process <generated.mp4> --out mock-output\real --json

# desktop end to end with the real engine (once the Build Tools are installed)
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
$env:MUSIC_ENCODER_EXPORT_DIR = "<temp dir>"
npm run tauri dev
node scripts/e2e-cdp.mjs <generated.mp4> --port 9222 --out <dir> --export-dir <temp dir> --pick-model hpss-baseline
npm run tauri build
```

The desktop run recorded above used the GNU-built binary directly instead of `npm run tauri dev` (`cargo build` with `TAURI_CONFIG={"build":{"devUrl":"http://localhost:1431"}}`, then `music-encoder.exe` with the two variables above), because port 1420 was in use by another checkout's dev server.

Repository checks: `git status --short`, `git diff --check`, and `git ls-files | grep -iE '\.(wav|mp3|mp4|mov|mkv|webm|flac|th|pt|pth|safetensors|ckpt|onnx)$'` (no output).
