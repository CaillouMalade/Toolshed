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
- Engine, describe speed: 6.95 / 7.02 s before, 1.48 / 1.56 / 1.98 / 1.42 s after, on the same 3:00 generated MP4 on CUDA (`timings.describe_s`). Engine total 17.77 s before, 12.49 to 13.66 s after (17.45 s once on a busy machine). Same `result.json` description and stems. How: the harmonic filter of the key detector on 8 threads, one cache-sized pass for stem levels, tempo/key/loudness/activity at the same time, and a warm-up on a spare thread while the separator runs. Details and alternatives: `docs/justification/engine.md` section 12 (numbered 11 on this branch before the merge with `v2-separation`).
- **Contract change (additive, schema stays 1):** new command `music-encoder-engine models [--json]`, documented in `engine/CONTRACT.md` ("Listing the separators"). One JSON line listing every `--model` value with `name`, `default`, `sources`, `uses_accelerator`, `development_only`, `description`, and optional `label`, `download_mb`, `licence`. `process` and `result.json` are unchanged. An engine without the command exits with code 2 and the app carries on with the default model.
- App, export: the mix you hear (chosen parts, volumes, mute/solo, speed, optional pitch correction) as one WAV, 16-bit (default, turned down only if it would clip) or 32-bit float; chosen parts copied to a folder as separate files. Rendered in TypeScript as plain arithmetic; the Rust side shows the dialogs and writes the file in 8 MB pieces to `<name>.part`, renamed when complete.
- App, model choice: Settings lists what `models --json` reports and stores the choice (`engine_model` in `settings.json`, passed as `--model`).
- App, keyboard: Space play/pause, Up/Down choose a row, M mute and S solo on the highlighted row. Per-stem waveforms already existed in V1.
- App, errors: every failure gets a plain title, a hint and only the buttons that can help.
- Docs: `docs/justification/README.md` (new, ties the two documents together), `app.md` sections 9 to 16, `engine.md` sections 11 and 12 (12 and 13 since the merge with `v2-separation`).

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

## 2026-12-04: V2 separation (branch `v2-separation`, from `v1-engine`)

Goal: a measurably better separator, especially for guitar, on the 6 GB laptop GPU. Full reasoning, survey table with sources and licence reading: `docs/justification/engine.md`, section 11.

- **Default separator changed: `htdemucs_6s` -> `bs_roformer_sw`** (BS-RoFormer "SW", 6 stems). `htdemucs_6s` stays available, unchanged.
- New `--model` names: `bs_roformer_sw`, `htdemucs_ft`, `scnet_xl_ihf`, `bs_roformer_4stems_ft`, `melband_guitar` (guitar + rest), `melband_vocals_kj` (vocals + rest). Band-split models run from network definitions vendored from ZFTurbo's MSST (MIT) in `separation/vendor/msst/`; weights download at first use to `~/.cache/music-encoder/models`, each pinned to an immutable URL and a SHA-256, loaded with `weights_only=True`. Nothing but code is committed.
- Measured on the 50 MUSDB18 test clips (6.8 s each) via AAC MP4 -> engine CLI -> museval, median SDR in dB; time and peak GPU memory on a 2:57 file (26 clips joined), RTX 4050 Laptop, runs started with the GPU at 55 C or cooler:

| model | vocals | drums | bass | other | separation 2:57 | peak GPU memory |
|---|---|---|---|---|---|---|
| htdemucs_6s (V1) | 8.78 | 9.07 | 8.37 | 5.01 | 6.5 s (27x) | 848 MB |
| htdemucs_ft | 8.73 | 9.42 | 9.67 | 5.52 | 25.7 s (6.9x) | 1328 MB |
| bs_roformer_4stems_ft | 10.44 | 9.81 | 5.84 | 6.05 | 40.6 s (4.4x) | 1756 MB |
| scnet_xl_ihf | 11.35 | 10.64 | 8.21 | 6.98 | 32.4 s (5.5x) | 2518 MB |
| **bs_roformer_sw** (default) | 12.13 | 11.28 | 10.17 | 8.00 | 42.4 s (4.2x) | 1656 MB |
| melband_vocals_kj | 12.01 | | | | 32.9 s (5.4x) | 1878 MB |
| melband_guitar | | | | | 17.5 s (10x) | 1126 MB |
| cascade: melband_vocals_kj then bs_roformer_sw | 12.01 | 11.54 | 10.07 | 8.04 | 89.9 s (2.0x) | 1878 MB |

- Guitar: MUSDB has no guitar stem and MoisesDB needs an account (not downloaded). Built a remix test instead: GuitarSet microphone recordings (CC BY 4.0) mixed over MUSDB vocals + drums + bass, 50 clips, same path. Median guitar SDR: `htdemucs_6s` 9.90, `melband_guitar` 10.52, `bs_roformer_sw` 14.83. Harder version with the song's own `other` stem left in, on the 11 clips whose song has no guitar: 5.14, 4.94 and 11.15. Guitar on real multitrack songs is still unmeasured.
- Combinations tried, none better than `bs_roformer_sw` alone: equal-weight ensembles with `scnet_xl_ihf`, `htdemucs_ft` and `bs_roformer_4stems_ft` (best case +0.07 dB on drums for -0.8 dB on bass); guitar averaged with `melband_guitar` (13.12 against 14.83); the cascade in the table (no gain, twice the time). `EnsembleSeparator` and `CascadeSeparator` stay in `separation/combo.py` with tests but are not registered as models.
- Settings measured on the 2:57 file: fp16 on CUDA gives the same SDR to two decimals as fp32 in half the time; overlap 0.25 instead of 0.5 would save a third of the time for 0.02 to 0.15 dB (kept 0.5, quality first).
- **CPU warning**: `bs_roformer_sw` took 777 s for the 2:57 file on the CPU (4.4x slower than real time); `htdemucs_6s` took 50 s. On a machine without CUDA the app should pass `--model htdemucs_6s`.
- **Licences**: no model is cleared for commercial use. `bs_roformer_sw` has no licence at all, undisclosed training data, and is downloaded from a re-upload (the first uploader's account is gone). Weights are never committed or bundled; the project stays non-commercial. If documented origins matter more than the measured quality, the default is one constant (`DEFAULT_MODEL`).
- **Contract (additive only, schema stays 1)**: `--model` accepts the new names and its default is now `bs_roformer_sw`; new `Models` section in `engine/CONTRACT.md`; new optional environment variable `MUSIC_ENCODER_CACHE`; `separator` in `result.json` may carry `precision` (`fp16`/`fp32`) and `members`, and `shifts` is `null` for the new models; the `load_model` stage now sends progress events during a weight download. The `Separator` interface gained only optional members with defaults (`on_download`, plus the existing `info()` and `peak_memory_mb()`). For the app's model picker (`models --json` on branch `v2`): `music_encoder_engine.separation.MODEL_INFO` is a JSON-serialisable dict `name -> {label, stems, download_mb, for_users, commercial_use, licence, default}`, next to `DEFAULT_MODEL` and `REGISTRY`.
- New dependencies: `einops`, `rotary-embedding-torch`, `beartype`; dependency group `eval` (`musdb`, `museval`) for the scripts in `engine/eval/`.
- Not verified: no listening test; no full song scored; piano untested; whether `bs_roformer_sw` was trained on MUSDB test songs (its data is undisclosed, so its MUSDB scores may be inflated; the guitar test and the MUSDB-only `scnet_xl_ihf` reference argue the lead is real but do not prove it); one clip of `bs_roformer_4stems_ft` failed once with a CUDA launch failure while four evaluations shared the GPU and passed when repeated; under sustained load the laptop GPU slows down (`bs_roformer_sw` 65 s instead of 42 s, seen once); other hardware.

Commands (from `engine/`; `<musdb>` = MUSDB18 7-second sample, `<guitarset>` = GuitarSet `audio_mono-mic`, both outside the repository; `<exe>` = `.venv/Scripts/music-encoder-engine.exe`):

```sh
uv sync --group eval
uv run pytest
uv run python eval/eval_musdb.py <musdb> <work>/musdb-<model> <exe> --model <model> --keep-stems --resume --score-workers 3
uv run python eval/eval_guitar_remix.py <musdb> <guitarset> <work>/guitar-<model> <exe> --model <model> --keep-stems --resume --score-workers 2
uv run python eval/eval_guitar_remix.py <musdb> <guitarset> <work>/guitarhard-<model> <exe> --model <model> --keep-stems --resume --with-other --score-workers 2
uv run python eval/guitar_hard_split.py <work>
uv run python eval/combine_cached.py musdb <musdb> <work> --quick
uv run python eval/combine_cached.py guitar <musdb> <work> <guitarset> --quick
uv run python eval/long_timing.py <musdb> <work>/long-<model> <exe> cuda --model <model> --repeat 3 --cool-to 55
uv run python eval/long_timing.py <musdb> <work>/longcpu-<model> <exe> cpu --model <model>
uv run python eval/settings_check.py <musdb> bs_roformer_sw scnet_xl_ihf --pause 75
```

## 2026-12-04: `v2-separation` merged into `v2`, then a review of the whole branch

Local only, on `v2`: nothing pushed, tagged or published. This entry replaces two statements above: "on a machine without CUDA the app should pass `--model htdemucs_6s`" (the engine now does it itself) and "that branch has not changed `engine/CONTRACT.md`" (it had, and the merge reconciled both sides).

**What was merged**

- `v2-separation` (b812038) into `v2` (78441be): merge commit 9f0d373. Conflicts in `engine/CONTRACT.md`, `PROJECT_LOG.md`, `docs/justification/engine.md`, `separation/base.py` and `engine/README.md`, resolved by keeping both sides. In `engine.md` the separation work is section 11, "Making describe fast" is now 12 and "Listing the separators" 13. `models --json` reads its labels, download sizes and licence notes from `MODEL_INFO`.
- `bs_roformer_sw` is the default in the engine, the app's model list, the mock engine, the browser preview and the docs.

**Contract changes (all additive, schema stays 1; details in `engine/CONTRACT.md`)**

- `process` without `--model`: `bs_roformer_sw` when the run is on CUDA, `htdemucs_6s` with `--device cpu` or when `auto` finds no CUDA. A model named with `--model` is never replaced. The `start` stage says so in a progress message.
- `--device auto` and the GPU runs out of memory, while loading or while separating: the run is retried on the processor, and with the faster model if the model was the default one. With `--device cuda` there is no retry: it is a `device` error while loading and a `separation` error while separating.
- `--device cpu` hides the GPU from PyTorch for that run.
- `models --json`: `default` now depends on the machine; new optional top-level fields `accelerator` (`"cuda"` or `null`), `default_cpu` (the default when the run is forced onto the processor) and `note` (present only when the default is not `bs_roformer_sw`; the app shows it).
- A separator that returns non-finite samples is a `separation` error (before: an invalid `result.json`). A silent track gives an energy share of 0 for every stem.
- Corrected: `hpss-baseline` is not "a few seconds" on long files (measured 31 to 33 s for 3:00).

**Review findings that were fixed** (commits 9524724, dc2f490, 2afe0f4, 79c55b6, 024c533 and the docs commit after them)

- Engine: out-of-memory while loading was not handled, and the CPU retry ran inside the `except` block so the GPU memory was not freed first; a result with NaN wrote an invalid `result.json`; two engines downloading the same weights shared one `.part` file; a damaged cached checkpoint was trusted for ever (now deleted and downloaded once more when it fails to load); Demucs could silently fall back to an unpinned download (removed: pinned Hugging Face commit only); progress messages named the wrong device after a fallback; a non-ASCII file name could crash the human-readable output on a cp1252 console; `--device cpu` still initialised CUDA; two full-size copies of the stems were made for nothing; four libraries the engine imports were not declared (`huggingface-hub`, `pyyaml`, `scipy`, `packaging`).
- App, Rust: the line reader threw away the start of a line when the other stream was read first, so an event (at worst `done`) could be lost; closing the window during a run left the engine running; model-specific separator settings are now passed to the UI untyped.
- App, UI: saving Settings again stripped the quotes from a command with spaces and copied options from the environment into the settings file; the model list named the wrong default with `--device cpu` in the extra options and missed `--model=x`; "Open another file" discarded the current track before a file was picked; pressing play twice, or pause, while the audio context woke up could play every part twice or play after a pause; the list of models could not be reloaded once shown.
- Licences: `vendor/msst/LICENSE` only named the repository the files were copied from; it now also carries the notices of the two projects that code derives from (lucidrains/BS-RoFormer, starrytong/SCNet), read from their repositories. Each vendored file says where it comes from. New `THIRD_PARTY_NOTICES.md` (vendored code, where every model's weights come from and what their pages say, libraries, datasets). The README no longer says "planning" and states the weights situation.
- Docs: numbers and claims in `docs/justification/` that the measurements did not support were corrected or labelled unmeasured (list in the docs commit message).

**Review findings left as they are**

- Old run folders are pruned without knowing about a second running copy of the app (it could delete a folder the other copy is playing). Needs a lock or a per-instance folder; rare, so left.
- An engine newer than the app that sends an unknown stage or event name is not handled specially (the line is shown as text). The contract forbids such changes without a schema bump.
- No limit on track length: a very long file is decoded whole into memory by the engine and again by the webview. Not measured where it breaks.
- The contract's `result.json` example still shows an `htdemucs_6s` run with old timings. It is an example and is also the fixture of a Rust test.
- No licence chosen for the project's own code: Arthur's decision (MIT would be compatible with everything used).
- The default model has no licence at all. Whether to keep it as default is Arthur's decision; `scnet_xl_ihf` and `htdemucs_6s` have documented origins and the table in `engine.md` 11.4 shows what they cost in quality.

**Verified on the final code** (generated audio only; RTX 4050 Laptop 6 GB, Ryzen 9 8945HS)

- Engine: `uv run pytest` 103 passed (113.7 s).
- App: `npm test` 100 passed in 15 files; `npx tsc --noEmit` clean; `npm run build` clean.
- Rust, GNU toolchain (see below): `cargo check` clean, `cargo test --lib` 47 passed.
- Engine end to end, `scripts/e2e.py`, fresh generated 3:00 MP4 each time, no contract problems:

| run | model picked by the engine | total | separation | CLI wall time | peak GPU memory (torch) |
|---|---|---|---|---|---|
| default device, before the review fixes | `bs_roformer_sw` on cuda | 48.64 s, 48.37 s | 40.32 s, 40.02 s | 51.26 s, 50.87 s | 1656 MB |
| default device, final code | `bs_roformer_sw` on cuda | 47.92 s | 39.83 s (4.5x real time) | 50.46 s | 1656 MB |
| `--device cpu`, before the review fixes | `htdemucs_6s` on cpu | 58.16 s | 51.91 s | 60.64 s | none |
| `--device cpu`, final code | `htdemucs_6s` on cpu | 58.44 s | 52.51 s (3.4x) | 60.78 s | none (GPU hidden) |

  Same description every time: "3:00 long, about 120 BPM, likely C major. Loudness -15.3 LUFS. Parts detected: bass (56% of the energy, 0:46 to 3:00); other (25%, 0:00 to 2:16); drums (19%, throughout). Not detected: vocals, guitar, piano."
- App end to end, `app/scripts/e2e-cdp.mjs`: browser preview with mock-engine output, 64 checks passed; **desktop app (debug build) with the real engine and no model chosen, on a fresh generated 3:00 MP4: 62 passed.** The engine ran `bs_roformer_sw` on cuda (its `result.json`: total 47.75 s, separation 39.5 s); from choosing the file to a ready mixer took 55.0 s. The script then chose `hpss-baseline` in Settings and the engine ran it (separation 33.4 s), exported four mixes and two parts to disk (the unity mix differs from the sum of the stems by at most 1.40e-7, the copied parts are byte-identical), cancelled a run and showed the error for a missing file.
- Closing the window during a run: with the engine at the `separate` stage (launcher plus two `python.exe`), closing the app window left none of them running 4 s later and the GPU memory back at its idle level.

**Not verified**

- The MSVC build, the release build and the installer. The Visual Studio Build Tools are still not installed (`C:\Program Files (x86)\Microsoft Visual Studio` does not exist; the installer waits for Arthur's Windows administrator prompt). No other installer was started. Rust was compiled with the GNU toolchain kept in a temporary folder by an earlier session, and the desktop binary needed the same temporary, uncommitted edit as before (`crate-type = ["rlib"]` in `app/src-tauri/Cargo.toml`, restored afterwards).
- A machine that really has no CUDA device: the no-CUDA default was tested with `--device cpu` (which hides the GPU), with unit tests that replace the CUDA check, and through the mock engine. Never on other hardware.
- A real GPU out-of-memory: the fallback is tested with a fake separator that raises the error.
- A first-run download of `bs_roformer_sw` from the app: the weights were already cached. The download progress messages were only seen through the mock engine.
- The native open, save and folder dialogs and OS drag-and-drop; macOS; anything on real music (no listening test, tempo, key and "part present" never checked against real songs).
- Whether the engine survived a closed window before the fix: the fix was checked, the earlier behaviour was not reproduced.
- The dependency licence list covers direct dependencies and the non-permissive ones found in the installed set; a full transitive list (`cargo about`, `pip-licenses`) belongs with the first release build.

**Commands** (bash unless noted; `ffmpeg` on `PATH`)

```sh
# engine (from engine/); --basetemp avoids a PermissionError on this machine's shared temp folder
uv sync
uv run pytest --basetemp <private temp dir>
uv run music-encoder-engine models --json
uv run python scripts/e2e.py --seconds 180 --workdir <dir outside the repo>                # engine default: bs_roformer_sw on cuda
uv run python scripts/e2e.py --seconds 180 --device cpu --workdir <dir outside the repo>   # engine default on cpu: htdemucs_6s
uv run python scripts/e2e.py --seconds 180 --model htdemucs_6s --workdir <dir>             # the V1 numbers of engine.md sections 5 and 12

# app (from app/)
npm install
npm test
npx tsc --noEmit
npm run build
cd src-tauri && cargo check && cargo test --lib      # with the GNU toolchain on PATH until the Build Tools are installed

# browser preview end to end (no Rust needed; port 1420 was taken by another checkout)
node mock-engine/mock-engine.mjs process package.json --out mock-output/preview --json
npx vite --port 1431 --strictPort
msedge --headless=new --remote-debugging-port=9333 --user-data-dir=<temp dir> "http://localhost:1431/?preview=mock-output/preview"
node scripts/e2e-cdp.mjs package.json --port 9333 --out <dir>

# desktop end to end with the real engine (GNU-built debug binary; with the Build Tools: npm run tauri dev)
#   temporary edit, not committed: crate-type = ["rlib"] in src-tauri/Cargo.toml
TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1431"}}' cargo build
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222" MUSIC_ENCODER_EXPORT_DIR=<temp dir> <target>/debug/music-encoder.exe
node scripts/e2e-cdp.mjs <generated.mp4> --port 9222 --out <dir> --export-dir <temp dir> --pick-model hpss-baseline
```

Repository checks: `git status --short`, `git diff --check`, and `git ls-files | grep -iE '\.(wav|mp3|mp4|mov|mkv|webm|flac|th|pt|pth|safetensors|ckpt|onnx)$'` (no output).

## 2026-12-05: licence and default model decided

- Arthur chose the **MIT licence** for the project's own code: `LICENSE` added, README, THIRD_PARTY_NOTICES.md and docs/justification/engine.md updated.
- Arthur confirmed **`bs_roformer_sw` stays the default separator** on CUDA, knowing its weights have no licence (personal, non-commercial use only, as documented). `htdemucs_6s` stays the CPU default.
- The VS Build Tools install was declined or cancelled at the Windows admin prompt on 2026-12-05 11:24 (installer log, error 0x80070642); relaunched the same day. The release installer build waits on it.

## 2026-12-05: the interface redesigned in "Pastel Hand-Drawn" (branch `v2-design`, from `v2`)

**Plan and change of plan.** The task started as three design directions behind a switch, one to
be chosen. Before any was built, Arthur asked for his own design language instead: the pack
"Pastel Hand-Drawn" (draft 2), kept outside the repository. No switch and no second theme were
ever added.

**What changed.**
- `app/src/design/tokens.css`: the pack's tokens and textures mirrored value for value, plus the
  app's additions (a wash and a hatching colour per part, three derived hatching colours, sizes
  for dense rows). It is the app's only design system.
- Shantell Sans bundled (`app/src/design/fonts/`, SIL OFL 1.1, from arrowtype/shantell-sans at
  `e06acf5`, 727 kB), recorded in `THIRD_PARTY_NOTICES.md`; the installer ships the licence text.
  Nothing is loaded from the network, and a test checks it.
- `app/src/styles.css` rewritten: the pack's components, then every screen (drop zone, progress,
  description, mixer, transport, export, settings and model picker, errors, drag states).
- Each part keeps one pastel everywhere; waveforms are a pencil outline with an offset wash and
  hatching over what has played, moved by transforms only during playback.
- Settings and Export are native `<dialog>` elements (focus kept inside, Escape, focus returned).
- `docs/justification/app.md` section 17 explains each choice with the measurements.

**Found by the checks and fixed.** Placeholder text at 4.32:1 on a hovered input (now 5.78). The
seek slider 35 px wide and the waveforms 130 px wide at the default window size (now 484 and
about 235). Slider thumbs invisible, and textures turning to noise, in Windows high-contrast
mode. The outline of a muted part at 2.17:1 (now 5.31). A screenshot script that left the speed
at 0.80x and so made the end-to-end script report a slow playhead.

**Verified state** (this PC, mock engine, details in app.md section 17.9).
- `npm test`: 129 tests in 18 files pass. `npx tsc --noEmit` and `npm run build`: clean.
- `cargo test --lib`: 47 pass, with the Microsoft toolchain (the Build Tools are installed now).
- `scripts/e2e-cdp.mjs`: 64 checks pass in the browser preview, 61 in the desktop debug build.
- `npm run tauri build`: the release program (4.4 MB) and the NSIS installer (2.0 MB) build. The
  release program was started by hand: production content security policy in force, no
  violation, font and textures loaded.
- Screenshots at 1440 by 900 in the git-ignored `app/screenshots/` (`design-preview`,
  `design-desktop`, `design-release`).

**Not verified.** The redesign with the real engine and real music (no engine environment in
this checkout). The installer itself was not run. Native dialogs and a real drag from Explorer.
A screen reader, a real Windows contrast theme, a 60 Hz local display (the session was a remote
desktop, capped near 32 frames per second), macOS.

**Commands.**
```sh
cd app
npm test && npx tsc --noEmit && npm run build
cd src-tauri && cargo test --lib && cd ..
node mock-engine/mock-engine.mjs process package.json --out mock-output/preview --json
npx vite --port 1431 --strictPort        # 1420 was taken by another checkout
node scripts/e2e-cdp.mjs package.json --port 9333 --out screenshots/e2e-preview      # Edge headless, preview
npx tauri dev --config port.json         # WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222, mock engine
node scripts/e2e-cdp.mjs package.json --port 9222 --out screenshots/e2e-desktop --export-dir <temp folder>
node scripts/design-shots.mjs package.json --port 9222 --out screenshots/design-desktop
node scripts/playback-perf.mjs package.json --port 9222 --seconds 5 --rounds 8
npm run tauri build
```

## 2026-12-05: links instead of files (branch `v2-links`, from `v2-design`)

Local only: nothing pushed, tagged or published.

**Contract change (additive).** `engine/CONTRACT.md` now allows a link wherever `process` took a
file, adds the `fetch` stage before `decode` (0 to 4 %), the error types `network` and `source`
with an optional `reason`, `input.link` and `timings.fetch_s` in `result.json`, and two commands:
`resolve <url> --json` (what a link would fetch, nothing downloaded) and `version --json`
(engine, yt-dlp and JavaScript runtimes). Older apps ignore the new fields; the app shows the
fetch step only for link runs.

**What was built.**
- Engine: `links/` (Deezer API client, YouTube search ranking, yt-dlp wrapper, error mapping,
  `resolve`, `fetch`). Downloads the best audio-only stream into a temporary folder that is
  deleted once decoding ends. yt-dlp 2026.11.23 and yt-dlp-ejs 0.8.0 added with uv; how to update
  them is in `engine/README.md`. Deezer audio is never downloaded: its details come from the
  public API and the recording is found on YouTube (best match plus up to four alternatives).
- App: a link field next to "Choose a file…", Ctrl+V anywhere, dropped `.url`/`.webloc`
  shortcuts, a card (picture, title, artist, length, source; Deezer's YouTube match with reasons
  and alternatives; album and playlist track lists), the fetch step in progress, link errors by
  reason, a link dialog over the mixer, the terms note under the field. Rust commands
  `resolve_link`, `link_from_shortcut`, `start_run` with a link. Mock engine answers links.
- Docs: engine.md section 14, app.md section 18, READMEs, THIRD_PARTY_NOTICES (yt-dlp, the sites).

**Live check** (this PC; details in engine.md 14.5).
- `resolve https://www.deezer.com/track/3135556` (Daft Punk, "Harder, Better, Faster, Stronger",
  3:46): 2.2 s. Best match the band's own "(Official Audio)", 1 s shorter, score 99.6, high; then
  the official video (87.7), a lyrics upload (78.2), "Daft Hands" (72.6, medium) and a medley
  marked live (31.5, low).
- `resolve` of that YouTube video: 3.8 s. A Deezer album in the app: 0.8 to 0.9 s.
- Full pipeline on a CC BY SoundCloud track (Naan Moons, "Rainy Day", 2:21) with
  `bs_roformer_sw` on CUDA: 45.8 s from the command line (fetch 3.9 s, separation 32.2 s), 48.3
  and 48.6 s in the desktop app from "Separate this track" to the mixer.
- The fetched files were gone after each run; the run folders with stems were deleted by hand.
  Nothing downloaded is in the repository.
- The desktop check found a real bug that the command line missed (the analysis libraries'
  background import swapped `sys.stdout` while yt-dlp started up). Fixed, with a test.

**Verified state.**
- Engine `uv run pytest`: 169 pass (66 of them for links, yt-dlp and HTTP faked, network blocked).
- App `npm test`: 160 tests in 21 files pass. `npx tsc --noEmit` clean. `cargo test`: 53 pass.
- `scripts/e2e-cdp.mjs` (file flow, desktop debug build, mock engine): 61 checks pass, as before.
- `scripts/link-shots.mjs` against the desktop debug build, mock engine and real engine.
- `npm run tauri build`: release program (4.4 MB) and NSIS installer (2.0 MiB) build. The release
  program, started with `MUSIC_ENCODER_ENGINE` pointing at this checkout's engine, looked up the
  Deezer link in 2.1 s; its 7 thumbnails showed as `data:` images and the console had no errors
  (production content security policy).
- Screenshots at 1440 by 900 in the git-ignored `app/screenshots/links-mock`, `links-real` and
  `links-release`.

**Not verified.** Age-restricted, private, geo-blocked and members-only videos live (mapping
tested on known messages only); Bandcamp, YouTube Music, a Deezer short link and a Deezer
playlist live; match quality beyond one real track (no labelled set); a real Ctrl+V from the
system clipboard and a real drag from a browser or Explorer (the checks send the page's own paste
event); a screen reader on the card; the installer itself.

**Note.** The app keeps its 5 newest run folders. The test runs of this session pushed out an
older one, `20261204-213328-band`, from the day before.

**Commands.**
```sh
cd engine
uv sync --group dev
uv run pytest --basetemp <temp folder>      # the default temp folder was not writable in this session
uv run music-encoder-engine version --json
uv run music-encoder-engine resolve https://www.deezer.com/track/3135556 --json
uv run music-encoder-engine process <CC-licensed link> --out <temp folder> --json
cd ../app
npm test && npx tsc --noEmit
cd src-tauri && cargo test && cd ..
npx vite --port 1437 --strictPort           # 1420 was taken by another checkout
npx tauri dev --config port.json            # with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222
node scripts/link-shots.mjs --port 9222 --out screenshots/links-mock          # MUSIC_ENCODER_ENGINE = mock engine
node scripts/link-shots.mjs --port 9222 --out screenshots/links-real --real   # real engine
node scripts/e2e-cdp.mjs package.json --port 9222 --out screenshots/e2e-desktop-links --export-dir <empty temp folder>
npm run tauri build
```

## 2026-12-05: improvement loop cycle 1 (branch `loop-1`, from `v2-links`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md` (set by Arthur on
2026-12-05). This cycle took the backing-track workflow (item 3), the practice tools (item 4) and
the release build finding its engine.

**Baseline before any change.** Engine `uv run pytest`: 169 pass. App `npm test`: 160 tests;
`tsc` clean. `cargo test`: 53 pass.

**What was built.**
- Backing track: select parts with click, Ctrl-click (Cmd on macOS), Shift-click, a checkbox per
  row, or the keyboard (Enter, Shift+Up/Down, Ctrl+A, Escape); "Only these" and "All except these";
  presets Everything, No vocals, No guitar, No drums, No bass, Drums and bass (shown only when
  those parts exist; pressing the one in force goes back to Everything). Volumes are kept; all of
  it is expressed as mutes, solo cleared.
- Practice: transpose from -12 to +12 semitones on the same master-bus shifter as speed, included
  in exports (file name `-+2st`); an A-B loop (`[`, `]`, L, Set A / Set B / Loop / Clear, a band on
  the waveform and the seek line) where every stem plays a looping copy of the same length with a
  20 ms equal-power crossfade at the seam; a count-in of four clicks at the track's tempo (scaled
  by the speed), only on the user's own play.
- The release build finds the engine with nothing set: `engine/scripts/install-for-app.ps1` (and
  `.sh` for macOS and Linux) installs the locked engine into `<app local data>/engine`; the app
  looks there after the debug-only checkout engine and before `PATH`. Settings says where the
  engine came from and, when there is none, how to install it.
- An interface review of the change (separate reviewer, `interface-review` skill): approve, one
  medium and five low findings, all fixed (app.md 21.4).
- Docs: app.md sections 19 to 22 and 21.4, section 13 updated; README, app/README, engine/README.

**Verified state (final code).**
- Engine `uv run pytest`: 169 pass (113 s). The engine's separation code is unchanged this cycle
  (only the install scripts and README were added), so SDR was not re-measured.
- App `npm test`: 218 tests in 24 files pass. `npx tsc --noEmit` clean. `cargo test`: 55 pass.
- `npm run tauri build`: passes; release program 4.3 MB, NSIS installer 2.03 MiB.
- `scripts/e2e-cdp.mjs`, desktop debug build, real engine, a generated 40 s WAV: 61 checks pass;
  19.2 s to the mixer; the export at unity is within 9.12e-9 of the stems' sum; the speed
  resampling matches Chromium's playback exactly (difference 0 at 0.5, 0.75, 1.25, 1.5x).
- `scripts/practice-check.mjs` (real mouse clicks with modifiers and real keys through CDP), 32 of
  32 checks each time: on the mock engine; and on a CC BY SoundCloud track (Naan Moons, "Rainy
  Day") with the real engine, 50.6 s from the link to the mixer. Measured there: the shifter at
  1.12246 for +2 at 1.00x and 2.24492 at 0.50x with pitch kept; every stem looping a copy of 72320
  frames; the playhead wrapped twice in 3.5 s; the count-in held the playhead at 4.000 s; a part
  exported at +12 kept its length to the frame and its spectrum moved 12.00 semitones.
- Loop seam on the real stems (91 seams, 40 random loops): the jump at the wrap, relative to the
  music's own 99th-percentile sample step, median 1.11 plain against 0.09 crossfaded; above the
  music's p99 on 46 of 91 plain seams and 1 of 91 crossfaded.
- Release build alone: `install-for-app.ps1` installed the engine (4.4 GB, a copy, not linked to
  the checkout) and it answered `version --json`. The release program, started with no
  `MUSIC_ENCODER_ENGINE`, an empty settings file and no engine on `PATH`, showed "from the engine
  installed for this app" in Settings and took the same CC BY link to the mixer in 56.8 s with
  `bs_roformer_sw` on CUDA.
- Screenshots at 1440 by 900 in the git-ignored `app/screenshots/`: `practice-mock`,
  `practice-real`, `practice-link`, `practice-mock-final`, `practice-link-final`, `e2e-real`,
  `e2e-real-final`, `release`.

**Not verified.** Listening (the seam, the clicks, transposed audio: the numbers above are
proxies); a screen reader on the new controls; 320 px width and 200 % zoom; forced colours rendered;
loops of several minutes (memory: about 127 MB per minute of loop for six stereo stems); a count-in
at 0.5x on a slow song; `install-for-app.sh` on macOS or Linux (shell syntax only); the "engine not
found" notice in the running release build (markup tests only); the NSIS installer installed; touch
input; macOS.

**Clean-up.** The run folders of this cycle's checks (the runs folder was empty before), the
exports, the downloaded track's stems, the generated WAV and the installed engine (4.4 GB, under
`%LOCALAPPDATA%\dev.musicencoder.app\engine`) were deleted afterwards. To try the release build
again, run `engine/scripts/install-for-app.ps1` first.

**Commands.**
```sh
cd engine
uv run pytest -q --basetemp <temp folder>
powershell -ExecutionPolicy Bypass -File scripts\install-for-app.ps1
cd ../app
npm test && npx tsc --noEmit
cd src-tauri && cargo test && cd ..
npx vite --port 1441 --strictPort           # 1420 was taken by another checkout
npx tauri dev --config port.json            # devUrl 1441; WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222
node scripts/e2e-cdp.mjs <generated.wav> --port 9222 --out screenshots/e2e-real-final --export-dir <empty folder>
node scripts/practice-check.mjs <file or link> --port 9222 --out screenshots/practice-link-final --export-dir <folder>
npm run tauri build
```

**Against `IMPROVEMENT_LOOP.md`: not everything is met.**

| item | state after cycle 1 |
|---|---|
| 1. One field: search, link or file | links and files work; no search by artist or title |
| 2. Progress, time up front, local library | progress yes; time up front and a library not built; the app still keeps only the 5 newest runs and deletes older ones without asking |
| 3. Backing track | met, tested in the app |
| 4. Practise | transpose, click-free A-B loop and count-in met (not listening-tested); speed 0.5x to 1.5x yes, but "good quality at 0.5x" not met (granular shifter) |
| 5. When it didn't work properly | not built, apart from the existing actionable errors |
| 6. Export | met (mix and parts; transpose now included) |
| 7. macOS | not started; needs Arthur before code goes to the Mac |
| Quality bars | tests, release build, justification: met. SDR not re-measured (separation unchanged). Interface review: approve, findings fixed, no fresh re-review after the fixes |

**Open items for the next cycle, ranked by impact.**
1. Local library: open a processed track instantly, and let the user delete runs instead of the
   silent "5 newest" pruning (it can delete a user's earlier work).
2. Search by artist or title in the one field (Deezer search, then the YouTube match).
3. "Didn't work properly": A/B a part against the mix, redo one part or the track with another
   model, a guitar or piano model on "other", a bleed setting.
4. Quality at 0.5x: a better time-stretch (phase vocoder or WSOLA) than the granular shifter.
5. The time a run will take, shown before it starts.
6. Release packaging: the engine in the installer or downloaded on first launch (today a script
   installs it; 4.4 GB with CUDA PyTorch).
7. Export the A-B section and save named mixes; a metre from the engine for the count-in;
   long-loop memory.
8. A listening pass and a screen-reader pass on the new controls; narrow widths.
9. macOS (ask Arthur first).

## 2026-12-05: improvement loop cycle 2 (branch `loop-2`, from `loop-1`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md`. This cycle took
cycle 1's first two open items: a local library of separated tracks (and the end of the silent
"5 newest" pruning), and search by artist or title in the one field.

**Baseline before any change.** Engine `uv run pytest`: 169 pass. App `npm test`: 218 pass;
`tsc` clean. `cargo test`: passes.

**What was built.**
- Library: every finished run folder is a track (a new `track.json` says what it was; older runs
  are read from `result.json`). "Your library" on the start screen and in a new "Open a track"
  dialog over the mixer (which replaces "Open another file" and "Open a link"): picture, title,
  artist, length, tempo, key, date, size, the total on disk; the words in the field narrow it.
  A file separated before (same name, size and date, wherever it now is) opens at once, unless
  Settings names another model; a link separated before (any spelling of the same page, or the
  Deezer link it was matched from) shows "Already in your library" with "Open from your
  library" and "Separate again". Deleting is one track at a time, confirmed, never the run in
  progress or the track in the mixer; runs that did not finish are listed apart, with a remove
  button. The automatic deletion of all but the 5 newest runs is removed.
- Search: words in the field ("Search" instead of "Look up") list up to 10 songs from Deezer's
  public search, with covers (`music-encoder-engine search`, new in the contract); picking one
  resolves its Deezer link, so the YouTube match, its confidence and alternatives are the ones
  a pasted Deezer link gets; "Back to the results".
- An interface review of the change (separate reviewer, `interface-review` and
  `better-accessibility` skills): approve with changes, 2 high, 4 medium, 6 low; all fixed but
  one low (the danger button's red on the rose wash, 5.6:1, kept and flagged; app.md 25.1).
- Docs: app.md sections 23 to 25 and section 3 corrected; engine.md 14.9; CONTRACT.md `search`;
  README, app/README, engine/README, docs/justification/README.

**Verified state (final code).**
- Engine `uv run pytest -q`: 172 pass (149 s). Separation code unchanged, so SDR was not
  re-measured.
- App `npm test`: 247 tests in 26 files pass; `npx tsc --noEmit` clean. `cargo test`: 64 pass.
- `npm run tauri build`: passes; release program 4.5 MB, NSIS installer 2.06 MiB.
- `scripts/library-check.mjs` (debug desktop build, real clicks, typing and keys through CDP):
  mock engine 37 of 37; real engine 37 of 37 with a generated 30 s WAV, the live Deezer search
  and a CC BY SoundCloud track (Naan Moons, "Rainy Day"). Measured: the file separated in 18.4 s
  and opened again from the library in 0.85 s, with no new run; a copy in another folder also
  opened from the library; 10 songs for "daft punk harder better faster" in 0.77 s, the picked
  one matched on YouTube 1.98 s later; the CC link separated in 49.1 s, offered from the library
  0.17 s after it was pasted again, opened from there in 3.58 s; the focus after opening, after
  a delete and from Tab; a track whose folder was deleted behind the app's back says why; 400 px
  wide without sideways scrolling; deleting through the interface removes only the folders the
  script made.
- `scripts/e2e-cdp.mjs`, real engine, a generated 40 s WAV: all checks pass; 19.5 s to the
  mixer, the export at unity within 6.96e-8 of the stems' sum, cancel in 432 ms.
- Release build alone: `install-for-app.ps1` reinstalled the engine (4.4 GB). The release
  program, with no `MUSIC_ENCODER_ENGINE`, an empty settings file and no engine on `PATH`, used
  the installed engine and had no test hook; searched (10 songs in 0.85 s), separated the same
  CC link in 61.5 s (`bs_roformer_sw` on CUDA, first run of the fresh install), offered it from
  the library 0.17 s after it was pasted again and opened it in 3.51 s (8 of 8 checks, a scratch
  script that only types and clicks).
- Live engine `search --limit 5 -- daft punk harder better`: 5 of 39 songs, the first the same
  Deezer track as cycle 1's link check, 1.96 s from the command line.
- Screenshots at 1440 by 900 in the git-ignored `app/screenshots/`: `library-mock`,
  `library-real`, `e2e-real`, `release-library`.

**Not verified.** A screen reader on the new controls (names, alerts, status regions and focus
are checked in the markup and through CDP only); no fresh interface review after the fixes; a
library of hundreds of tracks (every folder is read and sized each time the list is shown); two
copies of the app at once; a file whose date changes without its content; Deezer search from
another country; forced colours, 200 % zoom and 320 px rendered; the NSIS installer installed;
touch input; macOS.

**Clean-up.** Every run folder these checks made (the runs folder was empty before and is empty
after), the exports, the generated WAVs and the installed engine (4.4 GB, under
`%LOCALAPPDATA%\dev.musicencoder.app\engine`) were deleted. To try the release build again, run
`engine/scripts/install-for-app.ps1` first.

**Commands.**
```sh
cd engine
uv run pytest -q --basetemp <temp folder>
uv run music-encoder-engine search --json --limit 5 -- daft punk harder better
powershell -ExecutionPolicy Bypass -File scripts\install-for-app.ps1
cd ../app
npm test && npx tsc --noEmit
cd src-tauri && cargo test && cd ..
npx vite --port 1441 --strictPort           # 1420 was taken by another checkout
npx tauri dev --config port.json            # devUrl 1441; WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222
node scripts/library-check.mjs <generated.wav> --search "sea glass" --link https://soundcloud.com/mock/night-drive --out screenshots/library-mock   # MUSIC_ENCODER_ENGINE = mock engine
node scripts/library-check.mjs <generated.wav> --search "daft punk harder better faster" --link <CC-licensed link> --out screenshots/library-real
node scripts/e2e-cdp.mjs <generated.wav> --port 9222 --out screenshots/e2e-real --export-dir <empty folder>
npm run tauri build
```

**Against `IMPROVEMENT_LOOP.md` (which gained item 7, "Play along", on 2026-12-05): not
everything is met.**

| item | state after cycle 2 |
|---|---|
| 1. One field: search, link or file | met: search by artist or title, links and files, tested in the app |
| 2. Progress, time up front, local library | progress and library met; the time a run will take is not shown up front |
| 3. Backing track | met (cycle 1) |
| 4. Practise | as after cycle 1: "good quality at 0.5x" not met (granular shifter) |
| 5. When it didn't work properly | not built, apart from the actionable errors |
| 6. Export | met |
| 7. Play along: tab, chords, lyrics | not started |
| 8. macOS | not started; needs Arthur before code goes to the Mac |
| Quality bars | tests, release build, justification: met. SDR not re-measured (separation unchanged). Interface review: approve with changes, fixed, no fresh re-review |

**Open items for the next cycle, ranked by impact.**
1. "Didn't work properly": A/B a part against the mix, redo one part or the whole track with
   another model (the library now keeps the first result, so both can be compared), a guitar or
   piano model on "other", a less-bleed / more-complete setting.
2. Play along (item 7, new): chords synced to playback, then synced lyrics (LRCLIB, else
   Whisper on the vocal stem), then a draft tab for guitar or bass (Basic Pitch plus a
   playability rule). Licences checked first; nothing of real songs committed.
3. Quality at 0.5x: a better time-stretch (phase vocoder or WSOLA) than the granular shifter.
4. The time a run will take, shown before it starts (the library now holds past runs' timings
   to estimate from).
5. Release packaging: the engine in the installer or downloaded on first launch.
6. Library follow-ups: the model in each row; show the mixer while a long track's parts decode
   (3.6 s for a 2:21 song); an index if hundreds of tracks make the list slow; two copies of the
   app at once.
7. Export the A-B section and save named mixes; a metre for the count-in; long-loop memory.
8. A listening pass, a screen-reader pass, 320 px and 200 % zoom, and a fresh interface review.
9. macOS (ask Arthur first).

## 2026-12-05: improvement loop cycle 3 (branch `loop-3`, from `loop-2`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md`. This cycle took
cycle 2's first open item, item 5 ("when it didn't work properly"), and the time a run will
take shown before it starts (item 2's open half). Item 7 (play along) was not started.

**Baseline before any change.** Engine `uv run pytest`: 172 pass (157 s). App `npm test`: 247
tests in 26 files pass; `tsc` clean. `cargo test`: 64 pass.

**What was built.**
- Engine: `process` keeps the decoded original as `mix.wav` (`result.json` `mix`), and the
  decode stage reports the track's length. New `rework` command: less bleed / more complete on
  one part, redo one part with another model (from the original), let a specialist take its
  instrument out of a part, undo, back to the first separation. Every change keeps the parts'
  sum, cell by cell of a spectrogram; changed parts get new files, the first separation is
  never overwritten, `result.json` is replaced atomically (engine.md 15, CONTRACT.md `rework`).
- App: "Original" in the transport (and the key O) plays the kept original instead of the
  parts, at the same point, while playing. A **Fix** button on each mixer row opens a panel:
  hear the part alone, the bleed setting, redo with another model, the guitar specialist
  ("Find the guitar in Other"), and the list of changes with undo and a confirmed "back to the
  first separation". Changes run while the mixer plays; only changed parts are read again and
  swapped in at the playhead, volumes kept. "Try another model…" separates the whole track
  again from its kept original into a new library track (the first stays). A failed change
  says what to do next and that the parts are unchanged; a failed run in the model or the
  graphics card offers "Try the lighter model". Time estimates (this machine's past runs, else
  the laptop's measured speeds): on a link's card before it starts, as time left during a run,
  next to each fix and each model. Settings can turn the letter-key shortcuts off (WCAG 2.1.4).
- Rust: `rework_track` and `separate_again` commands, `start_run` takes a model, the library
  lists each run's device, timings and number of changes. The mock engine does `rework` too.
- `app/scripts/fix-check.mjs` drives all of it in the running app, for a file or a link.
- An interface review of the change (separate reviewer; interface-review, better-accessibility,
  better-writing, better-layout, better-motion): 1 high, 3 medium, 4 low; all fixed (app.md
  28.1). No fresh review after the fixes.
- Docs: engine.md section 15; app.md sections 26 to 28; CONTRACT.md (`mix`, `rework`, `edits`,
  `duration_s`); the READMEs and the justification index.

**Verified state (final code unless said).**
- Engine `uv run pytest -q`: 189 pass (169 s). The default output (the parts `process` writes)
  is unchanged, so SDR was not measured again; the bleed setting changes no default output and
  was not scored.
- App `npm test`: 282 tests in 29 files pass; `npx tsc --noEmit` clean. `cargo test`: 66 pass.
- `npm run tauri build`: passes on the final code (copy fix included); NSIS installer 2.08 MiB.
- `scripts/fix-check.mjs`, debug desktop build, real engine on CUDA, real clicks and keys:
  39 of 39 on a generated 40 s WAV (final code) and 39 of 39 on the CC BY track "Rainy Day" by
  Naan Moons (SoundCloud, 2:21; run before the review fixes, without their three focus checks).
  On the CC track: less bleed on the bass 11.0 s (shown "about 10 s"), redo of the bass with
  `bs_roformer_4stems_ft` 48.2 s ("about 45 s"), the guitar specialist on Other 26.6 s ("about
  25 s"), playback going on through each change, only the changed parts rewritten, Stop in
  0.50 s with `result.json` unchanged, undo and reset back to exactly the first files, no
  sideways scrolling at 400 px. Separating the whole track again took 98.5 s against "about
  40 s" shown (39.2 s against "about 20 s" for the 40 s file); not explained (app.md 28).
- `scripts/e2e-cdp.mjs`, real engine, the generated 40 s WAV: all checks pass; export at unity
  within 1.39e-7 of the stems' sum; cancel in 540 ms.
- Release program (built before the last one-character copy fix, a full stop after the link on
  the card): with `MUSIC_ENCODER_ENGINE` set to this branch's engine, clicks and keys only:
  no test hook, the card said "Separating it takes about 60 s after the download", the time
  left showed, the CC link separated in 53.3 s, O switched to the original, a bleed change took
  9.1 s. 6 of 6. `install-for-app.ps1` was not run: an engine installed by another session's
  work was already in `%LOCALAPPDATA%\dev.musicencoder.app`, and was neither replaced nor
  removed.
- Screenshots at 1440 by 900 in the git-ignored `app/screenshots/`: `fix-real`, `fix-link`,
  `e2e-real`, `release-fix`.

**Not verified.** A screen reader; whether less bleed raises SDR on MUSDB, and listening on real
music; the estimates on an idle machine for whole runs, on CPU, on another machine, and with a
model's first download; forced colours, 200 % zoom and 320 px rendered; the NSIS installer
installed; touch input; macOS.

**Clean-up, and one mistake.** The generated WAV, the exports and every run folder the checks
started were deleted. But the first version of `fix-check.mjs` deleted every run folder that
appeared while it ran, and another session using the same app on this machine had made one
during that run (`20261205-153937-package`): it was deleted. The script now deletes only the
folders of runs it started, and says which others it left. The dev app's runs folder is
shared by every checkout and build on the machine (open item 6).

**Commands.**
```sh
cd engine
uv run pytest -q --basetemp <temp folder>
uv run music-encoder-engine rework <run folder> --bleed bass --amount -0.5 --json
cd ../app
npm test && npx tsc --noEmit
cd src-tauri && cargo test && cd ..
npx vite --port 1441 --strictPort           # 1420 was taken by another checkout
npx tauri dev --config port.json            # devUrl 1441, beforeDevCommand ""; WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222
node scripts/fix-check.mjs <generated.wav> --out screenshots/fix-real
node scripts/fix-check.mjs --link <CC-licensed link> --out screenshots/fix-link
node scripts/e2e-cdp.mjs <generated.wav> --port 9222 --out screenshots/e2e-real --export-dir <empty folder>   # app started with MUSIC_ENCODER_EXPORT_DIR=<that folder>
npm run tauri build
```

**Against `IMPROVEMENT_LOOP.md`: not everything is met.**

| item | state after cycle 3 |
|---|---|
| 1. One field: search, link or file | met (cycle 2) |
| 2. Progress, time up front, local library | met: the time is shown before a link's run, during every run, and before each fix; for a file it appears once the engine has read its length (a second or two in). Whole-run estimates missed by 2x under load (not explained) |
| 3. Backing track | met (cycle 1) |
| 4. Practise | as before: "good quality at 0.5x" not met (granular shifter) |
| 5. When it didn't work properly | met except a piano specialist, which does not exist to download (engine.md 15.3): A/B with the original, redo a part or the whole track with another model, the guitar specialist on Other, less bleed / more complete, changes without reprocessing, failures that say what to do next |
| 6. Export | met |
| 7. Play along: tab, chords, lyrics | not started |
| 8. macOS | not started; needs Arthur before code goes to the Mac |
| Quality bars | tests, release build, justification: met. SDR unchanged (default output unchanged, not re-measured). Interface review: 1 high, 3 medium, 4 low, all fixed, no fresh re-review |

**Open items for the next cycle, ranked by impact.**
1. Play along (item 7): chords synced to playback with the key, then synced lyrics (LRCLIB,
   else Whisper on the vocal stem), then a draft tab for guitar or bass (Basic Pitch plus a
   playability rule). Licences checked first; nothing of real songs committed.
2. Practise at 0.5x (item 4): a better time-stretch than the granular shifter (e.g. a phase
   vocoder or a WSOLA worklet), measured against the current one.
3. Estimates: learn a change's fixed cost from past changes (`edits[].seconds`), find out why
   whole-track runs took 2x the estimate (measure on an idle machine), and add a model's first
   download; the engine should say which weights are already downloaded, so the model dialog
   stops saying "Downloads about … the first time" for weights that are there.
4. Score the bleed setting on the MUSDB clips (which amounts raise which part's SDR), and listen
   on real music; if a setting helps on average, consider it as a default and score it.
5. A piano for 4-part runs: let a 6-part model look inside Other (its piano and guitar moved
   out), since no piano-only model exists.
6. The runs folder is shared by every dev checkout and build on the machine: give development
   builds their own data folder (or a lock and an owner per run), so one copy never deletes or
   opens another's runs.
7. A screen-reader pass (NVDA) over the mixer, the Fix panel and the dialogs, and a fresh
   interface review of cycles 2 and 3 together.
8. macOS (item 8): needs Arthur before the code goes to the Mac.

## 2026-12-05: play along (branch `play-along`, from `loop-2`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md` item 7 only. Other
threads work in parallel on item 5 and on packaging, so the change lives in new modules
(`engine/src/music_encoder_engine/playalong/`, `app/src-tauri/src/playalong.rs`,
`app/src/playalong/`, `app/src/components/PlayAlong.tsx`) with narrow hooks (`cli.py`,
`lib.rs`, `runner.rs`, one line in `App.tsx`).

**Baseline before any change.** Engine `uv run pytest`: 172 pass. App `npm test`: 247 pass;
`tsc` clean. `cargo test`: 64 pass.

**What was built.**
- Engine, three new commands in the contract (additive): `chords <run>` (CQT chroma, 24 major
  and minor templates, a bass and a key bonus from the key the engine already detects, Viterbi
  smoothing), `tab <run> --part guitar|bass` (Basic Pitch's ONNX model on the stem through
  onnxruntime, its post-processing vendored, an overtone filter, then frets in standard tuning
  chosen by a Viterbi pass that keeps the hand in a 4-fret window and minimises its movement),
  `lyrics <run> [--artist A --title T]` (lrclib.net synced lyrics, else faster-whisper `small`
  on the vocal stem: float16 on CUDA, int8 on the CPU). Results are saved in the run folder and
  read back by the app, so a track reopens with them at once. engine.md 16 to 18.
- App: a "Play along" card under the mixer. Chords: a strip that scrolls with the player, "now /
  next", the list of every chord. Tab: Guitar or Bass, a strip with string names, beats and
  ringing bands, a notice that it is a draft to correct, a transpose notice (capo, higher, tune
  down), copy and show as text. Lyrics: each line with its chords above it, the current line
  marked and followed, artist and title fields for lrclib.net (with what is sent), "Transcribe
  the singing". Everything is drawn from the player's time, so speed, the A-B loop and seeking
  follow; reduced motion pages instead of scrolling. One job at a time, Stop, actionable errors.
  app.md 29.
- An interface review (separate reviewer, the five UI skills): request changes, 1 high, 2
  medium, 5 low; all fixed (app.md 29.2).
- THIRD_PARTY_NOTICES.md: the vendored Basic Pitch code and weights (Apache-2.0), Whisper small
  (MIT), onnxruntime, faster-whisper, CTranslate2, tokenizers, PyAV and its FFmpeg, lrclib.net.

**Verified state (final code).**
- Engine `uv run pytest -q`: 200 pass (28 new). Separation code and default unchanged, so SDR
  was not re-measured.
- App `npm test`: 279 pass (32 new); `npx tsc --noEmit` clean. `cargo test`: 71 pass (7 new).
- `eval/eval_playalong.py`, generated songs with known chords and notes, 20 per set
  (`engine/eval/results/playalong-2026-12-05.json`): chords, major/minor median 0.975 on
  triads, 0.969 on sevenths, 0.982 with 15 % bleed from other parts. Note F1: 1.0 single
  guitar line, 0.994 guitar chords, 0.966 bass riff, 0.977 and 0.944 for guitar and bass in a
  band mix; 0.582 and 0.843 with heavy bleed. Hand movement, median frets moved per note:
  guitar 0.144 against 0.384 for the lowest-fret choice; bass 0.043 against 0.044 (means 0.068
  against 0.156).
- A real CC track, Josh Woodward, "Too Many Valleys" (CC BY 4.0), separated with
  `bs_roformer_sw`: 78 chord segments in F# major; a guitar tab of 1,475 notes and a bass tab of
  591 notes (hand travel 302 frets, 882 before the hand window); lrclib.net has no entry, so
  the lyrics were transcribed: 36 lines in 13.2 s on CUDA, 35 lines in 19.9 s and 19.6 s on the
  CPU. The lrclib.net lookup itself, run on its own for a well-known song: synced lyrics in
  0.17 s (nothing of it kept).
- `scripts/playalong-check.mjs` (debug desktop build, real clicks and keys through CDP): mock
  engine 24 of 24; real engine, the CC track, 26 of 26 on the final code. Chords 8.3 s, guitar
  tab 9.0 s, lyrics 12.2 s from the click; the chord "now", the tab and the lyric line match the
  player's time in every sampled frame at 1x, 0.5x and in a 4 s A-B loop; keyboard seek from the
  lyrics without moving the mixer's row; transpose +2; reduced motion; reopened from the library
  with everything shown 52 ms after the mixer, no job run; 400 px wide without sideways
  scrolling.
- `npm run tauri build`: passes on the final code (NSIS installer 2.08 MiB). Driven before the
  review fixes, with this branch's engine installed by `install-for-app.ps1 -Target <scratch
  folder>`: saved results shown 63 ms after the card, the chords made in 25.5 s. The scratch
  install was deleted.
- Screenshots at 1440 by 900 in the git-ignored `app/screenshots/`: `playalong-mock`,
  `playalong-real`, `playalong-release`.

**Not verified.** A screen reader on the card; forced colours and 200 % zoom rendered; touch;
macOS and Apple Silicon (faster-whisper's CPU path is the one Apple Silicon would use; not run
there); a song with lyrics on lrclib.net through the app; accuracy on real music against a
reference (the real track was checked by running it, not scored); the clipboard copy in the
app; a fresh interface review after the fixes; the release build driven on the final code. One
CPU lyrics run stopped after 3.3 s with only its start event; two runs afterwards finished, the
cause is unknown.

**Clean-up.** The run folder this work made for the CC track (stems, saved lyrics), the
downloaded song, the WebView2 profile and the scratch engine install were deleted. Other
threads' run folders and the installed engine under `%LOCALAPPDATA%\dev.musicencoder.app` were
left untouched.

**Commands.**
```sh
cd engine
uv run pytest -q --basetemp <temp folder>
uv run python eval/eval_playalong.py --out <file> --songs 20      # about 8 minutes on this PC
uv run music-encoder-engine chords <run folder> --json
uv run music-encoder-engine tab <run folder> --part guitar --json
uv run music-encoder-engine lyrics <run folder> --artist "<artist>" --title "<title>" --json
cd ../app
npm test && npx tsc --noEmit
cd src-tauri && cargo test && cd ..
npx vite --port 1447 --strictPort           # 1420, 1441 and 9222 were taken by other checkouts
npx tauri dev --config <port.json>          # devUrl 1447; WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9247
node scripts/playalong-check.mjs package.json --port 9247 --out screenshots/playalong-mock              # MUSIC_ENCODER_ENGINE = mock engine
node scripts/playalong-check.mjs <a CC-licensed song file> --artist "<artist>" --title "<title>" --port 9247 --out screenshots/playalong-real
npm run tauri build
```

**Against item 7.** Tab for guitar or bass from Basic Pitch with a hand-movement DP, synced,
following speed, loop and seek, marked as a draft: met. Chords from chroma templates with the
detected key, synced: met. Lyrics from lrclib.net, else faster-whisper `small` (fits the 6 GB
RTX 4050; runs on the CPU), synced, chords above the lines: met, lrclib.net in the app not run
end to end. Stored with the track and reopened at once: met. Measured on generated audio and
one real CC track, licences recorded: met.

**Open items.**
1. PyAV's wheel bundles FFmpeg built with libx264 and libx265 (GPL projects); FFmpeg itself
   reports LGPL 3. Packaging should decide whether to ship it as is or use a build without them
   (THIRD_PARTY_NOTICES.md).
2. The chords took 25.5 s on the first run of a fresh install against 8 s in development; not
   investigated (likely first-load caches).
3. Accuracy on real recordings with reference chords and tabs, if a CC set with annotations can
   be found.

## 2026-12-05: packaging (branch `packaging`, from `loop-2`)

Goal (`IMPROVEMENT_LOOP.md`, packaging task): a downloaded app that works without installing
Python or running a script, on Windows now and on Apple Silicon Macs later; the user-facing docs
renamed **Toolshed**. Full reasoning and evidence: [docs/justification/app.md](docs/justification/app.md)
sections 30 and 31, [engine.md](docs/justification/engine.md) section 19.

**What was built.**
- The installer carries no Python, PyTorch or model, only the engine's wheel, `pyproject.toml`
  and `uv.lock` (about 95 kB). On first launch the app shows **Set up the engine**, recommends
  the NVIDIA or the processor-only version, checks the free space, then downloads a pinned uv
  and (Windows) a pinned LGPL FFmpeg, both checked by SHA-256, and runs `uv sync --frozen` into
  its own folder with Python 3.12. Progress per step, Cancel, errors that say what to do next,
  and **Set up the engine again** in Settings. Weights are still downloaded at first use.
- Disk sizes on the setup screen come from measurements (CUDA libraries 1.70 times their
  download, CPU 3.41 times, plus uv, FFmpeg and Python), with 10 % extra asked for.
- The engine runs on Apple GPUs (MPS) with a fallback to the processor, and the lock file has a
  CPU and a CUDA PyTorch group.
- macOS: `tauri.macos.conf.json` (arm64 `.app` and `.dmg`, ad hoc signature, macOS 12+), a
  script that builds an LGPL-2.1 FFmpeg 9.1 from its signed source, unix process handling.
- `.github/workflows/release.yml`: tests on Windows and macOS, then the NSIS installer and the
  `.dmg` on a `v*` tag, attached to a draft release. Written only: not pushed, no secrets.
- `app/scripts/fresh-install-check.mjs`: installs a release silently into a new folder and
  drives it as a new user (only Windows' folders on `PATH`, empty weights and WebView2 folders).
- README: **Toolshed**, an install section with sizes, SmartScreen and Gatekeeper steps.
  THIRD_PARTY_NOTICES: what the setup downloads and the two FFmpeg builds, with licences.

**Verified state (final code).**
- Engine `uv run pytest -m "not slow"`: 180 pass, 7 deselected (with `--basetemp` in a private
  folder: pytest's shared temp folder was locked by another process and made 43 tests error).
- App `npx vitest run`: 269 pass (28 files); `npx tsc --noEmit` clean.
- `cargo test`: 77 pass; `cargo clippy --all-targets -- -D warnings` clean.
- Release build `npm run tauri build`: `Music Encoder_0.1.0_x64-setup.exe`, 2,346,315 bytes
  (2.24 MiB); installed folder 5 MB.
- Fresh install, NVIDIA version: setup screen, Cancel during the libraries, setup again, ready
  in 2.3 minutes (2.9 GB downloaded, 5.0 GB on disk); a generated 30-second song separated
  (40.8 s including the 699 MB model download); a Creative Commons link (Naan Moons, "Rainy
  Day", CC BY) looked up in 1.8 s and separated (99.7 s, with two other branches' apps on the
  same GPU).
- Processor-only version, set up from Settings over that engine: 27 s, 1.3 GB on disk; with an
  empty model cache the same file (22.9 s, including the 55 MB model) and link (54.1 s for
  2:21) were separated on the CPU.
- After the interface review's fixes: focus, the back button, the measured sizes, and no
  sideways scrolling at 400 px, checked in the rebuilt release.
- macOS logic: unit tests with a mocked platform (sizes, uv and Python pins, no FFmpeg
  download, MPS); the unix code compiled in a separate crate; `actionlint` on the workflow.

**Not verified.**
- **The real Mac build and run: nothing has been built or run on a Mac. That needs Arthur's
  MacBook.**
- The processor-only setup from a first launch (only from Settings, with uv, Python and FFmpeg
  already there); the failure screens in the running app (Rust and markup tests only); a slow
  connection; another Windows account (same user, sanitized environment); the uninstaller; a
  screen reader on the setup screen.

**Clean-up.** The run folders these checks made were deleted by name (four from the NVIDIA runs,
four from the CPU runs); other run folders were left alone. Downloaded weights and WebView2
profiles of the checks were deleted. The installed test app stays in a temporary folder; the
engine this branch set up stays in `%LOCALAPPDATA%\dev.musicencoder.app` (now the processor-only
version, 1.3 GB). No media, weights or secrets in git.

**Commands.**
```
cd engine && uv run pytest -m "not slow" --basetemp <private folder>
cd app && npx vitest run && npx tsc --noEmit
cd app/src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
cd app && npm run tauri build
node scripts/fresh-install-check.mjs --installer "src-tauri/target/release/bundle/nsis/Music Encoder_0.1.0_x64-setup.exe" --dir <new folder> --cache <new folder> --file <generated.wav> --link <CC-licensed link> [--torch cpu] [--cancel-once] --cleanup
```

**Open items.**
1. Build and run on Arthur's MacBook: `cd app && npm ci && npm run tauri build` (Xcode command
   line tools, Rust, Node 24, uv; `scripts/build-ffmpeg-macos.sh` first), open the `.dmg`,
   approve in Privacy & Security, set up, separate a file and a link; measure the sizes.
2. Try the uninstaller on a spare account, and decide whether it should also offer to remove
   the downloaded models in `~/.cache`.
3. A generated licence list of the Rust and npm dependencies (for example `cargo-about`).
4. A first launch with the processor-only choice, a slow connection, and each failure screen.

## 2026-12-05: improvement loop cycle 4 (branch `loop-4`, from `loop-3`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md`. This cycle merged
the two side branches into the loop and took the open items of all three logs, in Arthur's order:
licensing, one app that works as a whole, a runs folder per development build, the time estimates,
practice at 0.5x, a piano for 4-part runs, a fresh interface review, macOS only where Windows can
test it.

**Merged.** `play-along` (13d641e) and `packaging` (aebb7d3) into `loop-4`, keeping every feature of
the three branches; documentation sections renumbered (engine.md 15 to 19, app.md 26 to 31). Then
`loop-4-stretch` (1d0e16a), the pitch corrector written by a subagent in its own worktree and
reviewed and re-checked here.

**Baseline after the merges.** Engine `uv run pytest`: 232 pass. App: 336 tests in 34 files, `tsc`
clean. `cargo test`: 86 pass, clippy clean. Release build: 2.32 MiB installer.

**What was built.**
- Licensing: PyAV (whose wheel ships GPL x264/x265 inside its FFmpeg) is no longer installed;
  faster-whisper imports through a stand-in module (engine.md 20.1). THIRD_PARTY_NOTICES.md: PyAV
  removed, a licence audit of the 70 installed distributions (no GPL), ctranslate2's bundled cuDNN
  and Intel OpenMP runtime.
- One app: the first-launch setup installs the play-along libraries; the size model's ratios were
  re-measured by two fresh installs (app.md 35). The installer's fresh-install check now covers
  play along, and skips a step whose button stays disabled.
- Each development checkout has its own runs and settings; `MUSIC_ENCODER_DATA_DIR` moves all of
  an app's data (app.md 34).
- Time estimates: the 2x explained (another separation on the same GPU); the engine's start and
  the loading of the parts are now counted, the time left follows the separation's pace after
  15 %, first downloads are said and not learned from. The engine says which models are
  downloaded and which runs downloaded theirs (app.md 33, engine.md 20.2).
- Practice at 0.5x: a phase-vocoder pitch corrector with phase locking and a low-delay window
  replaces the granular one, in playback and export (app.md 32).
- A piano for 4-part runs: "Find the piano and the guitar in Other" lets a 6-part model move out
  only the parts the run lacks; the done line names what it found (engine.md 20.3, app.md 36).
- Interface review of the merged app: 2 medium and 2 low findings, all fixed; one of them a real
  bug (the app never received the engine's `downloaded`) (app.md 37).

**Verified state (final code unless said).**

| check | result |
|---|---|
| Engine `uv run pytest` (private `--basetemp`) | 237 pass (135 s) |
| App `npx vitest run`, `tsc --noEmit` | 378 tests in 37 files pass; clean |
| `cargo test`, `cargo clippy --all-targets -D warnings` | 88 pass; clippy clean |
| Release build (`npx tauri build`) | builds; installer 2.33 MiB (2,445,326 bytes) |
| Fresh install, CUDA (installer built at 72a2514, before the piano commit and the merge of the pitch corrector): install, setup, generated file, CC BY link, chords, guitar tab | all pass; setup 1.8 min, 5.15 GB on disk, file 54 s with the 700 MB model download, link 53.1 s, chords 6.3 s, tab 8.0 s. Lyrics: the track has no singing, the button is disabled (the check was ended by hand and counted as not passed) |
| Fresh install, processor only, same installer | all install and separation steps pass; setup 0.9 min, 1.43 GB, file 43.9 s, link 57.3 s; the app's play-along timings of this run are invalid (a script mistake, app.md 35) and were replaced by the installed engine's command line: chords 5.8 s, tabs 7.6 / 6.8 s |
| Whisper in both installed engines, empty cache, generated speech | CUDA 18.2 s with the 464 MB download, 4.9 s after; processor 25.3 s / 9.6 s; lines right; no `av` installed |
| `e2e-cdp.mjs` (dev build, real engine, generated 40 s) | 61 pass; export at 1.00x equals the stems' sum within 1.45e-7 |
| `practice-check.mjs` | 33 pass, after fixing the check's 60 Hz floor (the export was right) |
| New pitch corrector in WebView2 | 55 ms per second of audio, slowest block 1.3 ms of 2.9 ms |
| Estimates, idle GPU, generated 40 s / 150 s, two models each | took 18.6 / 18.3 s and 49.1 / 44.8 s; raw estimates 19.4 / 19.2 s and 47.0 / 46.2 s |
| Piano and guitar inside Other (8 MUSDB sample clips, 4-part `htdemucs_ft`), command line and app | guitar 78.5 %, piano 14.6 % of Other; drums, bass, vocals bit-identical; sum within 1.5e-8; 18.5 s (command line), 21.0 s (app) |

Screenshots (scratch, not in the repository): the setup screens and both mixers of each fresh
install, the practice and end-to-end checks, the Fix panel before and after the piano finder, and
the review set (home, progress, mixer, Play along, 0.5x, export, Settings, 400 px).

**Not verified.** Listening to the new pitch corrector, or any real music through it; glitches on
WebView2's audio thread; a screen reader and a keyboard-only walk of this cycle's controls; the
pace-based time left under contention in the app (tests only); the quality of the piano and
guitar found in Other (no reference); the Mac (nothing built or run there); a slow connection.

**Clean-up.** Both test installs were removed with their own uninstallers (silent). The uninstaller
left `HKCU\Software\musicencoder\Music Encoder` pointing at the removed folder; it was this test's
key and was deleted by hand. The test installs' engines, model caches, WebView2 profiles and run
folders, the MUSDB sample and the joined mix, the generated audio and speech, the exports and the
run folders this cycle's checks made in this checkout's development runs folder were deleted by
name. The shared engine in `%LOCALAPPDATA%` was not touched.

**Commands.**
```
cd engine; uv run pytest -q --basetemp <scratch>
cd app; npx vitest run; npx tsc --noEmit
cd app/src-tauri; cargo test; cargo clippy --all-targets -- -D warnings
cd app; npx tauri build
node scripts/fresh-install-check.mjs --installer <setup.exe> --dir <new> --cache <new> --data <new> --file <wav> --link <CC link> --torch cuda|cpu --port 9223
node scripts/estimate-check.mjs <wav> --again bs_roformer_4stems_ft --port <cdp port>
node scripts/e2e-cdp.mjs <wav> --port <cdp port> --export-dir <dir>   (app started with MUSIC_ENCODER_EXPORT_DIR=<dir>)
node scripts/practice-check.mjs <wav> --port <cdp port> --export-dir <dir>
music-encoder-engine process <mix> --model htdemucs_ft --out <run> --json
music-encoder-engine rework <run> --split other --model bs_roformer_sw --json
```

**Against `IMPROVEMENT_LOOP.md`.**

| item | state after cycle 4 |
|---|---|
| 1. One field | met |
| 2. Progress, time up front, library | met; the estimates are within about 6 % on an idle machine and follow the separation's pace when it is slower |
| 3. Backing track | met |
| 4. Practise | "good quality at 0.5x": much better by every measure on synthetic signals, nobody has listened |
| 5. When it didn't work properly | met, now with a piano for 4-part runs (through a 6-part model, as no piano-only model exists) |
| 6. Export | met |
| 7. Play along | met (from `play-along`); accuracy on real songs with reference answers not measured |
| 8. macOS | prepared (`packaging`), not built or run; needs Arthur |
| Quality bars | tests, release build, justification: met. SDR unchanged (separation code untouched). Interface review: 0 high, 2 medium, 2 low, all fixed; no screen reader |

**Open items for cycle 5, ranked by impact.**
1. Listen to the new pitch corrector at 0.5x on real music (voice, distorted guitar, cymbals),
   and if needed add transient handling for drum hits; measure the audio thread in WebView2.
2. macOS (item 8): build and run on Arthur's MacBook (needs Arthur for the code to reach it).
3. A screen-reader (NVDA) and keyboard-only pass over the mixer, the Fix panel, Play along and the
   setup screens.
4. Score the bleed setting on the MUSDB clips and listen on real music (cycle 3's item 4).
5. The uninstaller leaves `HKCU\Software\musicencoder`; decide whether it should also offer to
   remove the downloaded models and the runs.
6. Play-along accuracy on real recordings with reference chords and tabs, if a CC set with
   annotations can be found.
7. Low review findings left: the progress line shows the engine's raw words ("Loading
   bs_roformer_sw on cuda"), Settings names the default model by its id, long section lists are
   cut in the parts list, and the playhead runs up to 50 ms ahead of the sound when not at 1.00x.
8. A generated licence list for the Rust and npm dependencies (packaging's item 3).

## 2026-12-05: improvement loop cycle 5 (branch `loop-5`, from `loop-4`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md`, starting from cycle
4's open items. No parallel branch was waiting to merge (play-along and packaging were merged in
cycle 4); this cycle's own side branch, `loop-5-packaging` (the uninstaller and the licence list,
done by a subagent in its own worktree), was reviewed and merged here (39650a8).

**Baseline.** Engine `uv run pytest`: 237 pass. App: 378 tests in 37 files, `tsc` clean.

**What was built** (docs/justification/app.md sections 38 to 45).
- Practice at 0.5x on real recordings (open item 1): `eval_stretch.py` scores the practice path
  on the 200 MUSDB 7 s clips against librosa's phase vocoder and Rubber Band 4.0 (GPL, offline, a
  yardstick only). The cycle 4 corrector was closest to the original's spectrum and steadiest in
  pitch of all, but drum hits rose as slowly as on a tape (2.00x the original's rise). Attack
  splices fix that (1.02x; mixes 1.34x to 1.25x) at 0.9 dB more pre-echo on isolated drums, voice
  and spectrum unchanged within 0.1 dB, same CPU. The audio thread in WebView2: 0 underruns at 1,
  0.5, 0.75 and 1.5x (Chromium's playout statistics). (40)
- The playhead, play-along lines and A/B points follow what is heard: output latency (64 ms here)
  plus the corrector's delay (up to 50 ms at 0.5x) are subtracted. (41)
- Cycle 4's low findings: plain words in the progress line and stage labels, the readable model
  name in Settings and About this track, every section of a part reachable. (42)
- Keyboard and accessibility-tree pass over the mixer with Play along, the Fix panel, Settings, the
  start screen and the engine setup screen (release build): all named, focus visible, no trap,
  every control reached. No screen reader driven. (43, 45)
- The bleed setting scored on MUSDB with two models (open item 4): less bleed takes out about 2 dB
  of the other parts at 50 % for 0.2 to 1.1 dB more artefacts; more complete does not make a part
  closer to its true stem on these clips. The hint now says what each end costs. (44)
- The uninstaller removes its registry key and offers to delete the engine, the models, the
  settings and (asked separately, No by default) the separated tracks; a licence list of every
  Rust crate and npm package is generated by the build and installed (38, 39; from
  `loop-5-packaging`).
- Two fresh interface reviews by agents that had not written the code: the first found 0 high,
  2 medium, 3 low; after those fixes the second found 0 high, 1 medium (the model's readable name
  only after Settings had been opened once), 2 low. All fixed and checked in the running app. (45)

**Verified state (final code).**

| check | result |
|---|---|
| Engine `uv run pytest` (private `--basetemp`) | 237 pass (137 s) |
| App `npx vitest run`, `tsc --noEmit` | 443 tests pass, 1 skipped (the eval renderer, needs clips) in 40 files; clean |
| `cargo test`, `cargo clippy --all-targets -D warnings` | 88 pass; clippy clean |
| Release build (`npx tauri build`, runs the licence list) | builds; installer 2.37 MiB (2,480,144 bytes) |
| `e2e-cdp.mjs`, dev build, real engine, CUDA, generated 40 s file | 62 pass (a new check: the model's readable name in About this track) |
| `fix-check.mjs`, CC BY link (Naan Moons, "Rainy Day", SoundCloud) | 40 pass; its first run this cycle failed one check whose wording was stale since cycle 4 (the app was right), fixed |
| `practice-check.mjs` (before the review fixes, which do not touch it) | all pass |
| `audio-thread-check.mjs` | 0 underruns at 1, 0.5, 0.75, 1.5x; audio clock 0.9993 to 1.0002 |
| `a11y-check.mjs`: 4 surfaces (dev, 28 checks) + `--setup-only` (release, empty data, nothing installed) | all pass |
| `eval_stretch.py`, 200 MUSDB clips at 0.5x | table in app.md 40 |
| `eval_bleed.py`, 50 MUSDB clips, BS-RoFormer SW and HT Demucs 6s | table in app.md 44 |
| Separation SDR | unchanged (separation code untouched) |

Screenshots (git-ignored, in this worktree): `app/screenshots/cycle5/` — `e2e-final`,
`fix-cc-final` (final code), `a11y`, `a11y-setup`, `practice`, and the earlier `e2e`, `fix-cc`. No
lyrics in any (a generated track and an instrumental CC track).

**Not verified.** Listening: nobody has heard the pitch corrector or its splices on real music, nor
the bleed setting's two ends. A real screen reader (NVDA is not installed here); Windows high
contrast. Speeds other than 0.5x on real recordings; the audio thread on a slower PC, a Mac or a
Bluetooth output. The uninstaller's dialogs were tested by the side branch's install/uninstall
runs, not again after the label change (string test only). The Mac (nothing built or run there).

**Clean-up.** Deleted by name: the MUSDB sample, the slowed clips and every contender's renders,
the Rubber Band download, the two bleed work folders (separated parts), the exports, the
generated 40 s file, the pytest base folder, the release build's setup-check folders (data, model
cache, WebView2 profile), and the six `cycle5-generated-40s` run folders in this checkout's
development runs folder; `fix-check.mjs` deleted the link's run folders itself. The development
app and Vite were stopped. The shared engine in `%LOCALAPPDATA%` was only read.

**Commands.**
```
cd engine; uv run pytest -q --basetemp <scratch>
cd app; npx vitest run; npx tsc --noEmit
cd app/src-tauri; cargo test; cargo clippy --all-targets -- -D warnings
cd app; npx tauri build
node scripts/e2e-cdp.mjs <wav> --port <p> --out <dir> --export-dir <dir>
node scripts/fix-check.mjs --link <CC link> --port <p> --out <dir>
node scripts/audio-thread-check.mjs <wav> --port <p> --seconds 15
node scripts/a11y-check.mjs <wav> --port <p> --out <dir>
node scripts/a11y-check.mjs --setup-only --port <p> --out <dir>   (release exe, empty MUSIC_ENCODER_DATA_DIR, MUSIC_ENCODER_CACHE, WEBVIEW2_USER_DATA_FOLDER)
cd engine; uv run --group eval python eval/eval_stretch.py prepare|references|score ...
cd engine; uv run --group eval python eval/eval_bleed.py <musdb> <work> [--model htdemucs_6s]
```

**Against `IMPROVEMENT_LOOP.md`.**

| item | state after cycle 5 |
|---|---|
| 1. One field | met |
| 2. Progress, time up front, library | met; the progress line now in plain words |
| 3. Backing track | met |
| 4. Practise | met by measurement: at 0.5x the closest to the original of every contender including Rubber Band on spectrum and pitch, drum hits as sharp as the original, no audio glitch; not confirmed by ear |
| 5. When it didn't work properly | met; the bleed setting now measured, and its hint says what it costs |
| 6. Export | met |
| 7. Play along | met; accuracy on real songs with reference answers still not measured |
| 8. macOS | prepared, not built or run; needs Arthur |
| Quality bars | tests, release build, justification: met. SDR unchanged. Keyboard and accessibility tree: met on every surface; no screen reader. Review: the second fresh review found 1 medium, fixed; no third review has confirmed a clean result |

**Open items for cycle 6, ranked by impact.**
1. Listen at 0.5x on real music (needs Arthur's ears): drum hits with splices (1.3 dB pre-echo on
   isolated drums may read as a soft flam), sung consonants (0.9 splices per second), distorted
   guitar, cymbals. Item 4 is met by measurement only.
2. macOS (item 8): build and run on Arthur's MacBook; needs Arthur to get the code there. Settle
   the objc2 crates' Apple SDK licence question at the same time (app.md 39).
3. A third fresh interface review of the whole app, to confirm the stop condition (the second
   found one medium, now fixed).
4. A real screen reader (NVDA) over the same surfaces; make the progress line announce stage
   changes only, not every piece; give the Keep pitch explanation a visible place (both
   pre-existing, low).
5. Play-along accuracy on real recordings with reference answers (GuitarSet, CC BY 4.0, has
   chords and notes for guitar).
6. "More complete" did not bring a part closer to its true stem on MUSDB with either model: listen
   to it on a weak separation, and drop or rename the end if it does not help there either.
7. The playhead on pause switches from the heard position to the sources' (64 to 130 ms ahead);
   check whether that is visible and hold the heard position while the corrector's tail plays.
8. Tauri's own uninstaller strings ("Click OK to kill it") in plain words.

## 2026-12-05: improvement loop cycle 6 (branch `loop-6`, from `loop-5`)

Local only: nothing pushed, tagged or published. Target: `IMPROVEMENT_LOOP.md`, starting from cycle
5's open items. No parallel branch was waiting to merge (play-along and packaging were merged in
cycle 4, `loop-5-packaging` in cycle 5).

**Baseline.** Engine `uv run pytest`: 237 pass. App: 443 tests, `tsc` clean. `cargo test` 88 pass,
clippy clean.

**What was built** (docs/justification/app.md sections 46 to 48, engine.md section 21).
- Cycle 5's small items (app.md 46): the progress line announces the stage only, not every piece;
  Keep pitch says what it does in view ("same key at any speed"); the playhead no longer jumps
  64 to 130 ms forward on pause (it stops at what was heard); Tauri's own installer and
  uninstaller strings are in plain words ("Music Encoder is open. Click OK to close it…").
- **"More complete" dropped** (app.md 47, open item 6). Scored again on MUSDB, now per clip and on
  the weak separations: over the 71 parts the model left thin, "more complete" at 50 % gained more
  than 0.5 dB on 1; it cannot do better by design (it only takes sound back where the part already
  holds most of it). Redoing the part with the other model gained more than 0.5 dB on 22 of 35.
  The slider now runs one way, "As separated" to "Less bleed", and the hint sends a thin part to
  another model. **For Arthur:** this narrows item 5 of `IMPROVEMENT_LOOP.md` ("a less bleed /
  more complete setting") to "less bleed, and another model for a thin part", on evidence; say if
  you want the other end back.
- **Play along measured on real playing** (engine.md 21, open item 5): GuitarSet (CC BY 4.0, all
  360 takes, a clean solo guitar, so a best case). Notes F1 0.843 on melodies and 0.726 on
  strummed chords; chords right (root and major/minor) 0.768 of the time, about 0.9 on rock and
  singer-songwriter, about 0.5 on jazz and funk; key exact in 45 % of takes. The data was deleted.
- **Eight rounds of fresh reviews** (app.md 48), each by new agents that had not written the
  code, with the interface-review and better-accessibility skills (rounds 1 to 3 one agent each,
  round 4 accessibility only, rounds 5 to 8 one agent for both):
  - round 1: interface 1 high, 8 medium, 8 low; accessibility 1 high, 5 medium, 6 low. Among them:
    silent parts drawn as full waveforms, the selection wash on the wrong rows, the engine's path
    on the start screen, developer fields in Settings, speed and loop a screen away from Play
    along, lyric lines read as one run-together string, focus lost at every stage of a
    separation, a 1 px focus ring in high contrast. All fixed but "Show in folder" after an
    export;
  - round 2: interface 0 high, 2 medium (the Play along header at 400 px, its Loop unusable
    there); accessibility 0 high, 1 medium (self-disabling buttons still dropping the focus).
    Fixed;
  - round 3: interface **0 high, 0 medium**, 5 low; accessibility 0 high, 1 medium (Clear solo and
    the mixer's Stop and Dismiss, missed by round 2). Fixed, with most lows of both;
  - round 4 (accessibility only): 0 high, 1 medium, new: at 320 CSS px (400 % zoom) the M button
    covered the part names in the mixer. Fixed;
  - rounds 5 to 7 (both kinds): each found one more thing at 320 px that no round had tried,
    round 5 a found link's card and search results (high) and long button labels (medium),
    round 6 the "Choose another upload" list (high), round 7 a lyric rule of round 6 that a later
    rule silently overrode (medium). Fixed, and `scripts/narrow-check.mjs` now checks these
    screens at 320 px in the running app;
  - **round 8: 0 high, 0 medium**, 3 low (two more narrow rules silently overridden, fixed after
    it; one left).

**Verified state (final code).**

| check | result |
|---|---|
| Engine `uv run pytest` (private `--basetemp`) | 237 pass (163 s) |
| App `npx vitest run`, `tsc --noEmit` | 460 tests pass, 1 skipped (the eval renderer, needs clips) in 40 files; clean |
| `cargo test`, `cargo clippy --all-targets -D warnings` | 89 pass (a new test: the missing-file message); clippy clean |
| Release build (`npx tauri build`, runs the licence list) | builds; installer 2.37 MiB (2,482,081 bytes); not installed or run this cycle |
| `e2e-cdp.mjs`, dev build, real engine, CUDA, generated 40 s file | 62 pass |
| `fix-check.mjs`, CC BY link (Naan Moons, "Rainy Day", SoundCloud) | 40 pass (its first run this cycle failed: the script pressed ArrowRight, missing from its key table since the slider turned one-way; fixed) |
| `practice-check.mjs`, `playalong-check.mjs`, `a11y-check.mjs`, `library-check.mjs` | 33, 21, 29, 37 pass |
| `narrow-check.mjs` (new), 320 CSS px in the running app: start screen, lyric lines, a link's card, search results, a picked result's other uploads, the mixer page, Export, the same in the "Open a track" dialog | 8 pass |
| The open Fix panel at 320 px (measured in the running app) | indent 8 px, padding 16 and 12 px, no sideways scroll |
| In the running app: the run's status region and focus | "Separating cycle6-generated-40s.wav." with the focus on the progress heading; "Ready: 6 parts in the mixer." with the focus on the mixer's heading; a missing file: the error's words, focus on its heading |
| `eval_playalong_guitarset.py`, 360 GuitarSet takes | engine.md 21 |
| `eval_bleed.py`, per clip and weak separations | app.md 47 |
| Separation SDR | unchanged (separation code untouched; one model label renamed) |

Screenshots (git-ignored, in this worktree): `app/screenshots/cycle6/` — final code: `r8-fix-cc`,
`r8-narrow` (every 320 px screen), `r8-fix-panel-320.png`, `r7-e2e`, `r7-playalong`, `r6-practice`,
`r6-a11y`, `r6-library`; earlier rounds: `r7-narrow`, `r6-*`, `r5-*`, `r4-*`, `r4` (the mixer
and Fix panel at 320 and 400 px), `r3-*`, `r2-*`,
`final-*`, `e2e-a11y`, `e2e-fixes`, `practice-fixes` (after round 1) and the first `e2e`,
`practice`, `a11y`, `fix-cc`, `playalong`, `library`. No lyrics in any (a generated track and an
instrumental CC track).

**Not verified.** Listening: nobody has heard the pitch corrector at 0.5x on real music, nor the
bleed setting. A real screen reader (NVDA is not installed here) and when it reads the new status
regions; a real Windows contrast theme (the reviews used Chromium's emulation); real zoom at 400 %.
The installer's reworded dialogs on screen (they need the app open or an older version
installed; string tests only). The Mac (nothing built or run there).

**Clean-up.** Each item below was deleted by its exact name:
- the 32 dev run folders this cycle made (`20261205-203839-cycle6-generated-40s` to `20261205-230437-cycle6-generated-40s`), which leaves the worktree's dev-runs folder empty;
- the scratch folders `cycle6-gen` (the two generated WAVs), `cycle6-exports` and `pytest-base`.

The dev server, `tauri dev` and the app were stopped, and ports 1446 and 9246 are free. The shared engine was only read. The screenshots stay in `app/screenshots/cycle6/`, which git ignores. No media, weights or datasets were committed.

**Commands.**
```
cd engine; uv run pytest -q --basetemp <scratch>
cd app; npx vitest run; npx tsc --noEmit
cd app/src-tauri; cargo test; cargo clippy --all-targets -- -D warnings
cd app; npx tauri build
node scripts/e2e-cdp.mjs <wav> --port <p> --out <dir> --export-dir <dir>   (app started with MUSIC_ENCODER_EXPORT_DIR=<dir>)
node scripts/practice-check.mjs <wav> --port <p> --out <dir> --export-dir <dir>
node scripts/playalong-check.mjs <wav> --port <p> --out <dir>
node scripts/a11y-check.mjs <wav> --port <p> --out <dir>
node scripts/fix-check.mjs --link <CC link> --port <p> --out <dir>
node scripts/library-check.mjs <wav> --search "<artist title>" --link <CC link> --port <p> --out <dir> --runs-dir <dev runs folder>
node scripts/narrow-check.mjs <port> <out dir> <wav>
cd engine; uv run --group eval python eval/eval_playalong_guitarset.py <guitarset folder> <out.json>
cd engine; uv run --group eval python eval/eval_bleed.py <musdb> <work> [--model htdemucs_6s]
```

**Against `IMPROVEMENT_LOOP.md`.**

| item | state after cycle 6 |
|---|---|
| 1. One field | met |
| 2. Progress, time up front, library | met; the library in view for a returning user |
| 3. Backing track | met; the selection now shown on the ticked parts |
| 4. Practise | met by measurement (cycle 5); speed and loop also in Play along; not confirmed by ear |
| 5. When it didn't work properly | met, narrowed on evidence: less bleed, and another model for a thin part ("more complete" dropped) |
| 6. Export | met; silent parts no longer ticked by default; no "Show in folder" yet |
| 7. Play along | met, and now measured on real guitar playing (GuitarSet) |
| 8. macOS | prepared, not built or run; needs Arthur |
| Quality bars | tests, release build, justification: met. SDR unchanged. Reviews: **met**: the eighth fresh review (interface and accessibility, whole app, normal widths and 320 px) found no high and no medium issue |

**Open items for cycle 7, ranked by impact.**
1. Listen at 0.5x on real music (needs Arthur's ears): drum hits with the splices, sung
   consonants, distorted guitar, cymbals; and the bleed setting at 50 %.
2. macOS (item 8): build and run on Arthur's MacBook; needs Arthur to get the code there. Settle
   the objc2 crates' Apple SDK licence question at the same time (app.md 39).
3. A real screen reader (NVDA or Narrator) over the start screen, a separation, the mixer, the Fix
   panel and Play along: the four status regions added this cycle are checked in code and in the
   accessibility tree only.
4. "Show in folder" after an export (opener plugin, a new capability), and only the file name in
   the message, the path under Details.
5. Play along on real songs: comp tabs find 70 % of the notes and a third of their wrong notes
   are octave errors; jazz and funk chords are right about half the time (engine.md 21.3). The
   key is exact in 45 % of takes.
6. Lows left by the reviews (app.md 48): a sticky Play along header (speed a screen above the
   lyrics), single-instrument searches offered on every part, the export's "In the mix" listing
   undetected parts and its cut-off format option, the key line's words, the library as a scroll
   box inside the page, run warnings mounted with their text, the waveforms right after an undo
   (seen blank once, probably mid-swap), the Settings model list saving on every arrow key, the
   model choice and the export format cut off at 320 px, "Now" and "Next" wrapping apart from
   their chords at 320 px, the uploads list's narrow words inside the dialog at 320 px, the steps
   after the buttons on a failed engine setup.
7. The development browser preview (`?preview=`) crashes: its stand-in lacks the library, search,
   link and Play along commands. Reviewers had to build their own markup.

## 2026-12-06: Toolshed v0.2 (branch `v0.2`)

Arthur tested v0.1.1 on his Mac: grainy, slightly slow playback; a slow, laggy app and tab view; a
button near the bottom of the window that "breaks everything". He approved the 15-item plan of the
diagnosis, keeping the look exactly and asking for "About this track" as pills. Details, tables
and the reasons in `docs/justification/app.md` section 50.

- **Sound.** The AudioContext runs at the device's rate; a new Rust crate (`toolshed-pcm`, no
  dependencies) reads the stem WAVs and converts them to it (polyphase windowed sinc, 64 taps,
  13 ms for 20 s of a channel). At 1.00x with no transpose only gains stand between the stems and
  the speakers; the pitch corrector is built at start and crossfaded in when needed. A soft
  limiter on the master; loop changes and seeks hand over at one scheduled instant. An offline
  render of the real graph found two more faults (a start at a fractional frame, which made
  Chromium interpolate every part, and gains smoothed into the first notes), fixed: the mix now
  equals the stems' sum to 121 dB at 44.1 kHz and matches a scipy reference to 101-107 dB up to
  20 kHz at 48 kHz (18 dB before).
- **Speed.** Only moving parts redraw (the playhead outside React state); the pencil wobble is
  computed once per outline instead of by live SVG filters; the tab is drawn on a canvas. In the
  release app, playing: main thread 210 to 35-37 ms/s, DOM changes 3,908 to 52 per second, 44.8
  to 103.6 fps at 4x CPU throttle (longest frame gap 297 to 11 ms); opening a track 5.4-5.7 s to
  3.5-3.7 s; clicks 13-15 to 14-17 ms at 1x and 100 to 77-78 ms at 4x; play/pause at 4x 70 to
  18-19 ms. The window's first paint is not faster (66-90 ms against 40-70). The start no longer
  starts Python to list the models. JS bundle 445 to 466 kB (134 to 143 kB gzip).
- **Interface.** A docked player bar with shortcuts replaces the two scrolling transports; chips
  per part apply the backing track at once ("You hear the parts" and "Only these" gone); chord
  diagrams for the song's chords (the 24 shapes written for the project, recorded in
  THIRD_PARTY_NOTICES.md), lyrics with chords that scroll smoothly and keep following; "About this
  track" as pills, numbers behind Details; the app asks before the 486 MB speech-model download;
  a copy fallback without the clipboard API; one speed control (the mixer's slider went).
- **Name and logo.** Toolshed everywhere a person reads it; the identifier
  `dev.musicencoder.app` and every data folder unchanged. The Windows installer removes an
  install under the old name first, silently, keeping its data. A wrench crossed with a music
  note, in the Pastel Hand-Drawn style, in the top bar and as the app icon. Version 0.2.0 (the
  engine stays 0.1.0, unchanged).
- **Reviews.** A guitarist pass and a fresh interface review (no high, three medium, five low):
  the mediums fixed, two lows fixed, and one older medium fixed (arrow keys on the seek line
  moved 10 ms). Clicks measured slower at first in the desktop app (20-23 ms) were traced to the
  button wash's animated transform, now a snap. The end-to-end run found "Save mix" silent for a
  second on a 48 kHz device; fixed.
- **Verified.** Engine `uv run pytest`: 237 passed (with `--basetemp`, see 2026-12-04). App
  `npx vitest run`: 531 passed, 1 skipped; `tsc` clean. `cargo test`: 100 passed; clippy clean.
  `nsisStrings.test.mjs` and `migrate-check.mjs` pass. `npx tauri build` makes
  `Toolshed_0.2.0_x64-setup.exe` (2.40 MiB). End to end in the release app with the real engine:
  a generated 60 s file (`e2e-cdp.mjs` 60 checks pass, the two failures are development-only
  checks; `playalong-check.mjs` all pass) and a Creative Commons SoundCloud link
  (`practice-check.mjs` all pass); the download was deleted after. Separation is unchanged.
- **Only a Mac can confirm:** the sound in WKWebView, the bottom-of-window bug (never reproduced
  here; its likely causes are gone), WebKit's drawing speed with a GPU, the copy fallback,
  `Toolshed.app`, the `.icns` and the `.dmg`; the old `Music Encoder.app` must be binned by hand.
- **Open:** the lows left by the review (short "A"/"B" labels, the speed value styled as text,
  the bar sticky in windows under 500 px tall, ↑/↓ on the page body, `.seek-list` hover); the
  first paint about 20 ms slower; Arthur's ears on a Mac.

## 2026-12-07: Toolshed v0.3 (branch `v0.3`)

Arthur tested v0.2 on his Mac: the sound "perfect", no freezes, "super smooth", icon and colours
kept; "actually super useful". His list for v0.3 (`next-round.md`) is quality of life: no engine
speed or footprint work, dark mode deferred to v0.4. Details, tables and reasons in
`docs/justification/app.md` section 51 and `engine.md` section 22.

- **Bugs from testing.** The estimate knows an Apple GPU: BS-RoFormer SW says "up to 5 min" on a
  Mac until it has runs of its own (it said about 20 min for a 4:45 song). The key is read from
  the pitched parts (not drums, not vocals), then the mix, then the chord line; "Key unclear"
  when none finds one. Words of synced lyrics are timed from the vocal part: median word-start
  error 0.955 to 0.009 s on generated singing (0.012 s with 15 % bleed), so chords sit over the
  right words.
- **Features.** A metronome on the track's own beats in the Practice card. The model picker keeps
  BS-RoFormer SW and HT Demucs 6, as cards with Speed and Quality gauges and the decided
  subtitles (the engine keeps the others; old tracks open). Chords: key prior 0.06, the key from
  the chord line when the parts give none, power chords (E5; 12 new shapes written for the
  project); no-key triads 0.967 to 0.975, power chords named 0 to 0.25, sevenths 0.961 to 0.947,
  15 % bleed 0.980 to 0.971. Sections (verse, chorus, bridge, instrumental, intro, outro) from
  synced lyrics, the vocal part and the chords, no model: on 9 generated songs shown 9/9 with
  lyrics, accuracy 0.989 median (0.850 min), 0.875 of starts within a beat; nothing shown without
  lyrics or a voice (by design); a sound-only path was tried (0.286 of starts) and left out. Not
  tested on real songs. In Play along: play from a section, loop it. One Fix menu in the top bar
  with a dialog per repair.
- **Polish.** Library | New track as one split pill. Play along opens on Chords, Tab is Beta,
  lyrics are looked up by themselves when artist and title are known (artist, title and length
  sent), "Wrong lyrics?" for the fields, the blurb gone, the tuning note behind (i). Left column:
  About (pills, model included, parts loudest first) and Practice (Keep pitch, Transpose,
  Count-in, Metronome, shortcuts behind "?"). Mixer rows 84 px with full-width waveforms. The
  v0.2 lows: "Set A"/"Set B", the speed as text, the bar not sticky under 500 px tall, ↑/↓ scroll
  the page, hover only on hover devices, the textures encoded after the first frame.
- **Not shipped: the whole-song overview waveform.** Six overlapped parts on one scale: the drums
  filled the height and the rest became stripes; per-part scales would have lied about levels.
  Left out, as the plan said, with screenshots.
- **Cuts.** 4-part and single-stem models from the picker; Original from the player bar (in the
  Fix menu and on O); "Every chord, in order" (the chord line is a keyboard stop instead); M and S
  buttons (chips grey rows out, double-click to solo; the M and S keys stay); the Details drawer.
- **Reviews.** Guitarist pass: no guitar, loop the chorus, metronome are one click each; 0.70x is
  six clicks on "−" (open). A fresh interface review: five high, four medium, one low, all fixed and
  checked live. The updated check scripts found two more (focus lost after a repair dialog; the top
  bar 92 px too wide between 400 and 560 px), fixed.
- **Speed kept** (release app, same script and track as v0.2, five runs at 1x and two at 4x, each
  version in turn): opening a track 3.2-3.9 s (v0.2 3.3-4.0 s); playing at 102-104 fps with the
  longest frame gap 11-12 ms at 1x and at 4x (v0.2 94-103 fps, gaps up to 134-143 ms); main
  thread 32-43 ms/s (29-48); clicks 11-15 ms median at 1x (15-26) and 68-71 ms at 4x (68-79);
  360 DOM nodes (425). DOM changes while playing 52 to 106 per second: the waveforms are twice as
  wide. First paint of the window: a 12 ms PNG encoding moved after the first frame; the shell
  in 54-58 ms against v0.2's 56-80 and v0.1.1's 43-49, first contentful paint the same for all
  three (28-40 ms): the gap to v0.1.1 is narrowed, about 10 ms left. JS 466.0 to 477.8 kB (147.1
  kB gzip), installer 2.42 MiB (2.40).
- **Verified.** Engine `pytest`: 255 passed. App `npx vitest run`: 565 passed, 1 skipped; `tsc`
  clean. `cargo test`: 101 passed; clippy clean. `migrate-check.mjs` passes. `npx tauri build`
  makes `Toolshed_0.3.0_x64-setup.exe` (2.42 MiB). Preview: `e2e-cdp.mjs` 66/66, `a11y-check`,
  `playalong-check` and `practice-check` pass. End to end in the release app with the real
  engine 0.3.0 (CUDA): a generated 60 s file (`e2e-cdp.mjs` 62 pass, the one failure the
  development-only model check; separation 13.5 s; `playalong-check.mjs` 22 of 22) and a Creative
  Commons SoundCloud link (`practice-check.mjs` 29 of 29). That run found a real bug, fixed: the
  Rust shell dropped the engine's beat times, so the metronome waited for the chords on a new
  track. Downloads and runs deleted after.
- **Only a Mac can confirm:** the "up to 5 min" estimate against a real run; the metronome and
  the sound in WKWebView; WebKit's drawing speed with the wider waveforms; the texture deferral
  and the popover and dialog focus in WebKit; `Toolshed.app` and the `.dmg` for 0.3.0.
- **Open:** 0.70x takes six clicks; bridges are named only when their chords differ from the
  verse's (1-2 of 3 on generated songs); sections untested on real songs; DOM changes while
  playing doubled with the wider waveforms (frame rate and main thread unchanged); the first
  paint still about 10 ms behind v0.1.1 (first contentful paint the same); Arthur's ears on a Mac.

## 2026-12-07: night paper, the dark theme (branch `dark-mode`, from `main`)

- **What.** Toolshed follows the system's light or dark setting, live. Dark is "night paper": the
  Pastel Hand-Drawn look on a deep ink-blue paper (`#1E1B2C`, not black), chalk text and pencil
  lines, the six stem washes deep and softly glowing, hatching brighter than its wash, paper grain
  as chalk dust. Light is unchanged. Details and numbers: `docs/justification/night-paper.md`.
- **Where.** Only the design layer, for the v0.3 merge: `design/night.css` redefines the colour
  tokens under `prefers-color-scheme: dark`; two role tokens added to `tokens.css`
  (`--shadow-bar`, `--color-pill-label`); `design/scheme.ts` tells the code-drawn pieces (pencil
  outlines, rasterised textures, waveforms, tab) to redraw on a switch. No layout or component
  change beyond colours read from tokens. No white flash: the desktop window starts hidden and is
  shown on the paper of the system's scheme (`src-tauri/src/paper.rs`), following a switch; the
  title bar follows the system by itself.
- **Found while measuring: the textures in the desktop app.** Since v0.2 the rasterised paper
  grain and pencil tooth were `blob:` images that the CSP's `img-src 'self' data:` refused, so
  the desktop app's paper was flat (one colour in a screenshot); the browser preview has no CSP,
  so nobody saw it. `img-src` now allows `blob:` (made by the page itself; nothing loads from the
  network). A first version of this branch also had an inline `<style>` in `index.html`, for which
  Tauri adds a nonce that turns `'unsafe-inline'` off and blocked the textures' stylesheet; it
  went. Tests keep both.
- **Contrast (measured).** WCAG AA everywhere at night: text on papers 12.45-14.85, on washes
  5.29 and up, the quieter texts 4.59 and up, lines and focus ring 3.15 and up on every wash. A
  rendered audit of 13 screens (`scripts/contrast-audit.mjs`) found one failure, the share on a
  part's pill (3.64 on peach), fixed with its own token; now 0 below AA in both schemes, lowest
  5.10 light and 4.59 dark. The stems are further apart at night than by day for normal,
  protan, deutan and tritan vision (closest pair 0.052-0.076 OKLab against 0.009-0.043).
- **Speed (measured, release desktop app).** No regression against main (with and without the CSP
  fix): playing at 1x and 4x, fps, main-thread time and clicks inside the spread between runs;
  first paint over 40 reloads with the scheme steady 28 against 52 ms (light) and 36 against
  32 ms (dark). A loop that flips the scheme before every reload makes the branch look 20-28 ms
  slower and is not what a user does; every build holds about one load in ten for ~0.5 s. A first
  round of runs was thrown away: its runner left the apps of earlier runs open. CSS +3.9 kB
  (+0.5 kB gzip).
- **Verified** (after merging v0.3.0, `5ea83ff`). `npx vitest run` 594 passed, 1 skipped (new:
  night tokens, theme switch, no hard-coded colour in components, index.html and CSP); `tsc`
  clean; `cargo test --workspace` 103 passed; clippy clean; `npx tauri build` makes
  `Toolshed_0.3.0_x64-setup.exe` (2.42 MiB); `scripts/theme-shots.mjs` (16 screens, light and
  dark, switched live) all checks pass; the contrast audit 0 below AA in both schemes on 13 steps
  in the browser preview and 6 in the desktop app (a library with a track included), lowest 4.64
  light and 4.79 dark; the textures checked in the desktop app, light and night.
- **The v0.3 merge.** The code merged cleanly (this log by keeping both entries); v0.3 added no
  hard-coded colour. One rule changed after it: a section's start time takes
  `--color-pill-label` (4.02 and 4.41 at night on the Verse and Chorus washes, 5.06 and 5.56
  now). The two theme scripts follow the v0.3 interface. Desktop photographs of v0.3's screens in
  both schemes: `app/screenshots/dark-mode/v0.3-final/` (git-ignored).
- **Not verified:** macOS (WKWebView background, title bar, textures in WebKit); a real Windows
  switch (emulated only); native tooltips; link results, the other Fix dialogs and a rework in
  progress in dark; hover states (not shown headless). Arthur decides whether dark mode ships.

## 2026-12-07: v0.3.1 released (dark mode + texture fix)

- Arthur chose to include dark mode; main at 452ea92 (dark-mode merged), then the version bump to 0.3.1 at ec2ca0a, tagged v0.3.1.
- The first Release run (47881027814) failed only because no macOS runner picked up the test job; the gh token can't rerun workflows, so the same tag was deleted and re-pushed on the same commit. The second run (47885545204) passed all jobs.
- Published Toolshed v0.3.1 as Latest with Toolshed_0.3.1_aarch64.dmg (22.1 MB) and Toolshed_0.3.1_x64-setup.exe (2.5 MB); the .dmg download link returns 200.
- Still unchecked, Mac only: title bar and first-paint colour in dark mode, a live light/dark switch, and how the paper textures look in WebKit.

## 2026-12-08: Toolshed v0.3.2 (branch `v0.3.2`, from main at v0.3.1)

- **What.** Arthur's eleven items: a Beta pill on the Metronome; Appearance in Settings (Light,
  Dark, System, saved, the window made in it at launch); no library banner, each
  library row says when and with which model the track was separated; a part the engine did not
  find is scribbled out in pencil; the engine log leaves the progress screen and Settings saves a
  redacted activity log (torch's `sdp_kernel` FutureWarning filtered); the title bar follows
  Appearance; a drum sheet (Beta) beside the guitar and bass tabs; the shortcuts' ? as a small
  round pill at the window's top right; the Fix menu down to two items (the heavier model, or
  "One part isn't separated well…" with one question); "Time 4/4" and "Instruments detected" in
  About this track; the count-in removed. Details: `docs/justification/app.md` 52 and
  `engine.md` 23.
- **The drum sheet.** Kick, snare and hi-hat by signal processing (semi-adaptive NMF with fixed
  drum templates, after Dittmar and Gärtner, DAFx 2014): no model, no weights, nothing to
  download, a few seconds a track. Held-out generated grooves (seeds 0-69, 20 s, 50 ms
  tolerance), F kick / snare / hi-hat: 1.000 / 1.000 / 0.981 clean; 0.974 / 0.924 / 0.969 with
  light bass bleed; 0.969 / 0.729 / 0.956 with heavy bleed (snare precision 0.58: bass makes
  snares). An open hi-hat over four-on-the-floor: hi-hat F 0.88. A snare and a hat both made of
  white noise (the older `chord_song` drums) land on both rows: snare F 0.51, hi-hat F 0.80.
  In the desktop app the whole job took 6.1 s on a 60 s track. Not tried on real recordings.
- **The meter.** From the beats the engine already tracks (onset strength, low onsets, chord
  changes, folded into bars of 3 and 4): right 18 of 18 on generated bands, bar position
  included; clicks, noise and a 6 s clip give "unclear".
- **Found while using it**: the tab as text overflowed and its dashes merged (ligatures); the Fix
  menu wrapped; the drum sheet's bar lines looked like playheads; the focus could fall to the
  page after a Play along job and after "Keep them" (both older than v0.3.2); the Library dialog
  had a stray rule above its heading and "Open now" read like a button ("In the mixer" now); every
  dialog slid away when the page behind scrolled (`.sketch`'s `position: relative` beat the modal's
  `fixed`; older than v0.3.2); the model and link radios were the browser's grey disc at night;
  `is_none_or` needed Rust 1.82 under an MSRV of 1.80. Three check scripts no longer matched the
  interface and were brought up to date.
- **Speed (browser preview, headless Edge at scale 2, v0.3.1 and v0.3.2 alternating).** The same:
  102.6-104.5 fps everywhere; main thread while playing 143-169 against 144-176 ms/s; clicks
  median 41-42 against 39-43 ms; a track opens in 1,407-1,472 against 1,492-1,542 ms; first
  paint median 132 ms for both. The drum sheet in view: 121-123 ms/s, 103 fps. DOM changes while
  playing 913-917 against 1,037-1,045 /s. JS +10.0 kB (+3.0 kB gzip), CSS +1.9 kB; installer
  2.44 MiB. Engine: the meter 0.70-0.76 s on a 3:00 mix.
- **Verified.** Engine `pytest` 291 passed; `scripts/e2e.py --seconds 180 --device cuda` exit 0,
  no contract problem, 54.4 s, separation 41.7 s, 1.77 GB GPU peak, 4/4. App `vitest` 625 passed,
  1 skipped; `tsc` clean; `cargo test` 103 + 8 passed; clippy clean; `npx tauri build` makes
  `Toolshed_0.3.2_x64-setup.exe` (2.44 MiB), whose exe opened in the saved Dark. Preview:
  `theme-shots` 71 of 71 (16 screens, both schemes), `a11y-check` 31 of 31. Desktop app with the
  real engine on a generated 60 s band, separate data folder: `e2e-cdp` 64 of 64,
  `playalong-check` 29 of 29 twice, `fix-check` 43 of 43 (from HT Demucs 6, so the heavier model
  ran: 27.8 s against "about 30 s"), Appearance switched live (title bar measured on the
  window). Runs deleted after or kept in the scratch data folder; the real data folders not
  touched.
- **Only a Mac can confirm:** the title bar and the paper following Light and Dark from Settings
  (NSAppearance) and System following a live switch; no flash at the first frame in WKWebView;
  the scribble, the drum sheet and the dialogs drawn in WebKit, and the drum sheet's sync there;
  `Toolshed.app` and the `.dmg` for 0.3.2.
- **Open:** the drum sheet on real recordings (no annotated drum recording used); snares from bass
  left in the drum part; the open hi-hat over four-on-the-floor; toms and crashes not written
  (crashes may show as hi-hats or as both rows); Arthur's ears on a Mac. README (on `readme-v3`):
  the drum sheet, Appearance, the activity log, the two-item Fix menu, the time signature, the
  scribbled missing parts, no count-in, the library dates, the ? button.

## 2026-12-08: v0.3.2 merged and released, with the new README

- Arthur approved shipping v0.3.2 with the new README overnight, without a screenshot review.
  `main` fast-forwarded from 4560091 to `v0.3.2` (c834be1), then to `readme-v3` (e10623f): a
  README about features only, with 12 light-mode screenshots of v0.3.2 in `docs/images/` (91 to
  151 KiB each, synthetic demo tracks, placeholder lyrics, no real titles, usernames or paths).
- Re-checked on merged `main`: engine `pytest` 291 passed; app `vitest` 625 passed, 1 skipped.
  Commit emails since 4560091 are the GitHub noreply address only.
- Tagged v0.3.2 on 2f53970. Release run 47974115946 passed every job on the first try (tests on
  Windows and macOS, both builds, the draft). Published Toolshed v0.3.2 as Latest with
  `Toolshed_0.3.2_aarch64.dmg` (22.1 MB) and `Toolshed_0.3.2_x64-setup.exe` (2.6 MB); both
  download links return 200.
- Still unchecked, Mac only: the title bar following Light, Dark and System, and the drum sheet and
  scribbled parts drawn in WebKit.

## 2026-12-08: Toolshed v0.4.0 (branch `v0.4-bold`, from main at v0.3.2)

- **What.** The audit's ranked ideas (`audit-v0.3`, `docs/audit/AUDIT-v0.3.md`), biggest measured
  wins first. Engine: BS-RoFormer SW in native half precision on NVIDIA cards (band split and
  mask estimators batched, `F.rms_norm`, the rotary embedding as one fp32 complex multiply; STFT,
  iSTFT and mask kept in fp32; bf16 and CUDA graphs rejected); `models` without importing
  PyTorch (a driver-API CUDA probe, the CUDA build read from `torch/version.py`); Whisper finds
  cuBLAS/cuDNN through `os.add_dll_directory` instead of `import torch`; Basic Pitch eight
  windows per call; chords, tab and drums share one `playalong/beats.json` per run; `process`
  ends with the chords, so Play along opens on them; sections never start past the end. App: the
  parts' transfer blocks freed (peaks copied out), silent parts not decoded, the AudioContext
  suspended 1.5 s after a pause, each part handed to Web Audio as soon as it is read, the
  keep-pitch export's phase vocoder in a Web Worker (in-page fallback), speed presets one click
  away (0.5x to 1.25x, wheel steps), the progress fill drawn with `clip-path`, the setup keeping
  only the FFmpeg files the engine runs. Version 0.4.0 everywhere.
- **Measured, v0.3.2 against v0.4.0, same laptop (RTX 4050 Laptop 6 GB, Ryzen 9 8945HS), same
  inputs, runs alternated.** BS-RoFormer SW per chunk 1,450.5 -> 741.2 ms (1.96x), peak allocated
  1,541 -> 1,103 MiB, largest output difference 0.00044. A 3:00 generated mix, `process` on CUDA:
  separation 39.6-40.1 -> 20.4-20.8 s, engine total 50.1-50.6 -> 30.4-31.3 s, wall 52.7-53.2 ->
  33.0-34.0 s (36.6-36.7 s with the chords now made at the end), torch peak 1,656 -> 1,446 MB.
  `scripts/e2e.py --seconds 180 --device cuda`: 36.6 s wall, separation 21.8 s, 1,561 MB GPU peak
  (v0.3.2 log: 54.4 s, 41.7 s, 1.77 GB). HT Demucs 6 on the CPU unchanged (63.0 against 62.3 s).
  `models --json` 4.27-5.52 -> 1.27-1.78 s, same answer (what is left is Python, imports and a
  cold CUDA driver init of about 0.55 s). Whisper load 3.35 -> 1.58 s, same 12 lines and 208
  words on 78 s of generated speech. Play along on a 3:00 generated band, each a new process,
  chords first: guitar tab 7.75-7.82 -> 4.29-4.39 s, bass tab 7.30-7.36 -> 3.98-4.02 s, drums
  7.17-7.27 -> 5.10-7.86 s, chords 6.2-6.6 s both; all four results identical; Basic Pitch alone
  2.21 -> 1.50 s. Chords inside `process`: +2.75 s, identical to v0.3.2's `chords` (101
  segments, same sections), and no 6-9 s wait when Play along opens. Desktop app (release builds
  with test hooks, the same real 3:00 run replayed, 3 of 6 parts silent): a track opens in
  3.29-3.40 -> 1.71-1.79 s; paused, private memory 1,094-1,096 -> 510-511 MB (working set
  1,347-1,360 -> 751-762 MB) and CPU 2.1-4.3 % -> 0.1-0.3 % of a core; a 0.8x keep-pitch export
  takes the same 17.5-18.0 s but the window draws 1,697-1,733 frames instead of 440-455 (about
  96 fps against 25); its longest gap between frames is still 177-464 ms (465-509 before).
  FFmpeg folder 202.0 -> 162.2 MB. Installer 2.44 -> 2.46 MiB.
- **Quality.** 50 MUSDB18 7 s clips (outside git), BS-RoFormer SW on CUDA: median SDR vocals
  12.13, drums 11.28, bass 10.17, other 8.00 dB before and after; paired per clip the median
  change is 0.0002 dB or less and the largest 0.062 dB. Tabs, drum sheets, chords, sections and
  the model list are byte-for-byte the same results (timings and version aside).
- **Verified.** Engine `pytest` 307 passed; app `vitest` 634 passed, 1 skipped; `tsc` clean;
  `cargo test` 104 + 8 passed; clippy clean; `npx tauri build` makes `Toolshed_0.4.0_x64-setup.exe`.
  Desktop app with the real engine on a generated 60 s band with generated speech, separate data
  folder: `playalong-check` 33 of 33 (it now knows the chords come with the run), `e2e-cdp` 62 of
  63 (it now knows silent parts are not decoded; the one left wants development-only models,
  which a production build with test hooks never shows). Light-mode screenshots in
  `app/screenshots/v0.4/` (git-ignored). The trimmed FFmpeg folder encodes, probes and decodes.
- **Skipped, and why.** The font subset: the file covers only Latin and Cyrillic, and pinning the
  unused SPAC axis saves 20 KB of 727 KB. fp16 safetensors weights, a resident engine, opening
  a track progressively, FLAC stems: medium or large, with contract and migration work. Replacing
  `makeLoopCopy`: loop-seam sound to check by ear, and WebKit's buffers. Batched Whisper: it
  changes the lyric lines and needs real singing. HT Demucs fp16 and a quick BS-RoFormer mode:
  an SDR run each, and HT Demucs runs on the CPU for most users. Practice memory, a Continue card
  and a speed trainer: not started. The `describe` speedups and a lighter `rework --bleed`: not
  started.
- **Only a Mac can confirm:** the AudioContext suspend and resume after a pause in WKWebView;
  the export worker (`?worker` module worker) in WKWebView, else its in-page fallback; the
  speed menu and the `clip-path` progress fill drawn by WebKit; `mps_available_quick` agreeing
  with PyTorch on a real Mac; `Toolshed.app` and the `.dmg` for 0.4.0. The half-precision path is
  CUDA only, so the Apple GPU runs as before.
- **Open:** estimates learned from a machine's older BS-RoFormer runs stay about twice too long
  until new runs outnumber them; chords made before a Fix are not made again (older than v0.4, but
  every run has chords now); the export's longest frame gap (up to 0.46 s, outside the vocoder);
  a cold CUDA init in `models`; Arthur's ears on a Mac.
- **Released.** `v0.4-bold` rebased onto `main` and pushed (fast-forward, noreply emails only).
  The first release run, 48016203182, failed in Tests (windows-latest): the Whisper CUDA-path test
  ran on the processor build of PyTorch, which has no cuBLAS to find. 0ed8e6f skips it where
  PyTorch ships no `cublas64_*.dll`; the tag v0.4.0 was moved onto 0ed8e6f and pushed again. Run
  48017459781 passed every job (tests on Windows and macOS, both builds, the draft). Published
  Toolshed v0.4.0 as Latest with `Toolshed_0.4.0_aarch64.dmg` and `Toolshed_0.4.0_x64-setup.exe`;
  both download links return 200.

## 2026-12-08: chords v2, measured (branch `chords-v2`, from main at v0.4.0)

Arthur, who plays guitar, found the chords in Play along "never right". v0.4.0 had never been
measured on real recordings. Now it is, and the causes were measured one by one before anything
was changed (docs/justification/engine.md section 24).

- **Benchmark.** `engine/eval/eval_chords.py`, mir_eval metrics (eval group only): 180 GuitarSet
  comp takes (real acoustic guitar), 20 Tiny AAM songs from their true stems and from each
  separator, and 36 generated songs (sevenths, sus, slash chords, a band 40 cents sharp, power
  chords). Audio and annotations stay outside git; rebuild steps in section 24.1. Scores in
  `engine/eval/results/chords-*.json`.
- **Before and after (majmin, pooled).** GuitarSet .580 → .783 (→ .841 with the optional chord
  model), AAM .699 → .897 (.911), AAM through HT Demucs .653 → .871 (.902), through BS-RoFormer
  .681 → .879 (.913), generated rich .715 → .760 (.808), generated 40 cents sharp .535 → .717
  (.738). GuitarSet sevenths .476 → .658 (.706), mirex .510 → .709 (.766). Rock .585 → .898,
  singer-songwriter .727 → .908; jazz .477 → .629 (.775) and funk .438 → .602 (.674) stay weakest.
- **Why they were wrong.** First, the power-chord rule (v0.3): it named played triads "E5",
  and turning it off alone gave +17.8 points on GuitarSet and +15.1 on AAM. Second, no tuning
  estimate: +15.3 on the detuned set. Then loud notes drowning the chord (log compression +1.6 /
  +3.8), a key prior twice too strong (+1.5 / +0.4), the beat grid (up to +3.5 with perfect
  beats; not changed), stem bleed (−4.6 with HT Demucs; the chord model halves it), and the
  vocabulary (39 % of GuitarSet's played time is outside maj/min/7/maj7/m7). Not causes: the
  change penalty, wrong labels or enharmonics (5,335 labels checked), the app's names and
  transpose.
- **Changed.** `chords.py` v2: tuning, compression, key bonus 0.03, no power-chord naming,
  sevenths named when clearly there, `bass` and `tuning_cents` in `chords.json`. Optional
  ChordNet (ChordMini, MIT code and weights, 27.5 MB, data not all cleared for commercial use):
  off by default, downloaded only when the user ticks "Use the chord model", added to the
  template scores (alone it only ties v2). BTC and allin1 stay out. **Paste chords**: the user
  pastes a sheet; it is lined up with the beats (any transposition, repeated lines) into
  `chord-sheet.json`. With a complete sheet GuitarSet scores .897 majmin and .890 sevenths;
  with a half sheet or a lead sheet that differs from what is played, about as well as the
  recogniser. **Fix this chord**: root and chord picked by hand, kept in `chord-edits.json`,
  which the engine never writes, so the fixes survive running the chords again. No chord site
  is scraped, and no chord API with suitable terms was found. Contract additive (schema 1):
  `--model`, `--sheet`, new fields and files in CONTRACT.md. Chord diagrams for every quality.
- **Verified.** Engine `pytest` 346 passed (39 new: sheet parsing and alignment, tuning,
  sevenths, slash names, the chord model stubbed); app `vitest` 642 passed, 1 skipped; `tsc`
  clean; `cargo test` 105 passed. The benchmark runs above through the real `chords` command,
  the chord model's pinned download checked against its SHA-256. Browser preview on a generated
  track (the real engine's chords and sheet on the mock engine's tone stems): the sheet line,
  a chord fixed by hand and the paste panel, light-mode screenshots in
  `app/screenshots/chords-v2/` (git-ignored).
- **Quiet interface (rule 7, same day).** The four grey captions the chord tools added are gone:
  the sheet's fit line under the radios, the time span and "kept" line in the Fix panel, the
  "chords fixed by hand" count, and the paste hint. The paste hint and the chord model's
  download and licence note now sit behind an (i) beside "Your chord sheet" and "Use the chord
  model". Instead of the fit line, a sheet that hardly fits (fit below 0.5) is kept but not
  played from; the user can still pick it. "Fix this chord" between two chords takes the
  nearest one instead of showing a "no chord here" caption. The Lyrics captions are left to the
  v0.4.1 branch. Verified: app `vitest` 644 passed, 1 skipped, `tsc` clean; engine `pytest`
  346 passed; screenshots retaken under the same names.
- **Only Arthur on a Mac can confirm:** that the chords now sound right on his songs; the
  chord model's download and speed on Apple Silicon (it runs on the CPU here); the paste and
  fix panels in WKWebView.
- **Open:** jazz and funk voicings; slash, sus and 6 chords from audio; the sheet aligner does
  not use the chord model; GuitarSet may be in the chord model's training data (its gain there
  is the least certain number); with Keep pitch off and the speed changed, the names do not
  follow the pitch. UI changes are kept to a new `ChordTools.tsx` and a few lines of
  `PlayAlong.tsx`, so they rebase onto the v0.4.1 panel work.

## 2026-12-08: Toolshed v0.4.1 (branch `v0.4.1`, from main at v0.4.0)

- **What.** Arthur's list for this round, then two requests that came during it.
  1. Leaving a track always stops and releases its audio. Opening another track from the
     Library dialog skipped the clean-up, so the first song played on.
  2. The other model from the Fix menu. An A/B switch between two versions was built first
     and removed after Arthur saw the screenshots ("i don't want litteral A/B testing"). The
     menu's first item is now "Try the bigger model (BS-RoFormer SW)" from an HT Demucs 6 run,
     "Try the smaller model (HT Demucs 6)" from a BS-RoFormer SW run: the nearest model by
     weights (`download_mb`) each way among the pickable models with the same parts, taken
     from the engine's list, not a pair written in the app. It separates the whole track again
     and opens the result; the first version stays in the library.
  3. A missing part has no scribble, no row and no chip: one grey line under the parts, "Not
     detected: Piano.", with a link to a new Fix item, "A part is missing...". Its dialog offers
     "Try the bigger/smaller model" (same words as the menu), the instrument's own model on
     Other (guitar or piano), or showing what was found anyway, each with an (i) note on why.
  4. Chords and Tab are two cards, Chords above Tab.
  5. A volume slider for the metronome, -30 dB (off) to +12 dB.
  6. Interface size in Settings, 75 % to 175 %, and Ctrl (Cmd) with -, + and 0.
  7. Settings copy rewritten in plain sentences. No licence line under the models and no
     "Refresh the model list". A light callout says why the default is not BS-RoFormer SW; on a
     Mac it gives the one measurement there is, 119.6 s for one song on the Apple GPU, start to
     finish. "What do these do?" explains each engine command in one line.
  8. Version 0.4.1 in the app, the desktop shell and the engine.
  9. "Play a part on repeat" under Practice holds the song's sections.
  10. A capo in the Chords card, up to the 9th fret: names and shapes for the capo, same sound.
  11. A short fact or tip while a track separated was built, then removed at Arthur's request
      ("remove the small funfact idea it's horrible"): the separating screen is v0.4.0's.
  12. Fewer lines of text, after the screenshots ("wayy to heavy on AI slop uselss captions").
      All 91 `hint`/`soft` caption elements in `app/src` were gone through. Removed: the capo
      banner, the descriptions under Find the chords / Build the tab / Make the drum sheet, the
      lyrics' "words with the chords over them", "Click a part to play from it…", the missing-part
      intro, the Fix dialog's "takes out of … the other parts", the New track hint, the A/B hint,
      the engine-commands intro, the start screen's note and lead, the model picker's
      subtitles, the Library's "To play it again…", the link results' "Pick a song…" and "pick
      one" prompts. Moved into a small (i) note: what Get the lyrics sends to lrclib.net, where
      the lyrics came from, the tab's note count and tuning, the drum legend, what the separate
      parts are in Export, the downloading terms, where the engine downloads come from, the
      bleed, redo, finder and split explanations in Fix, the three missing-part reasons, the
      activity log and the engine command. Kept for screen readers only (visually hidden, still
      `aria-describedby`): Keep pitch, the metronome (visible when the track has no beats),
      Appearance, Interface size, Letter keys, the link field. Kept and shortened: progress and
      busy lines, empty states, the draft warnings, the original-note, the Library's empty
      state, Export's speed line, the engine setup leads. Kept as they were: labels, values,
      errors and statuses. "What do these do?" stays, collapsed by default. The (i) note is now
      placed against the window, so a dialog or a card cannot cut it off.
  - **Lag (first priority).** Clicks answer as fast as in v0.3.2 again, or faster. Two causes:
    v0.4.0 suspended the audio context 1.5 s into a pause, so every play had to wake it first;
    and mix changes used a 15 ms time constant (v0.3.2 too), about a 0.1 s fade. The suspend is
    removed; the time constant is 2 ms (about 14 ms to -60 dB).
  - **Play along timing (second priority).** The chord and tab times are identical in v0.3.2
    and this branch on the same generated tracks, so the engine is not the cause. The suspend
    and resume moved the clock the playhead reads. Play along now follows a cue 60 ms ahead of
    the sound while playing, built in, not a setting: chords, tab, drums, lyrics and sections
    light up a little before they sound. Paused, it is the playhead itself.
- **Measured, lag.** Desktop shell on Windows (WebView2, release builds of each version's
  frontend with test hooks, the mock engine's generated A minor loop), `scripts/latency-check.mjs`,
  click to the audio graph's change, median of 5. Play after a 3 s pause, to sound: v0.3.2 33 ms,
  v0.4.0 76 ms (42 to 189; 223 ms in a first single trial), now 33 ms (23 to 36). A part off, to
  -40 dB: 92, 86, 22 ms. A part on: 84, 74, 17. Hear alone: 91, 90, 22. A preset: 82, 83, 20.
  Speed step: 20, 16, 10. A section's loop: 29, 18, 17. Pause: 15, 13, 8. Click to painted frame
  was 8 to 61 ms in all three, no version clearly slower. Separation is untouched.
- **Measured, Play along timing.** Engine, both source trees on 6 generated chord songs and 6
  generated riffs: chord changes 33.6 ms after the truth (78 changes) and notes 4.0 ms before it
  (315 notes), the same in v0.3.2 and now. In the app, where the sound reaching the output is
  when the shown chord changes (getOutputTimestamp; positive is late): v0.4.0 +16 ms right after a
  play that follows a 3 s pause and +15 ms mid-play (an earlier single trial gave +3.5 and +3.6);
  v0.3.2 +8 ms mid-play (its play after a pause did not start under the script); this branch
  without the lead +3 and -6 ms; with the 60 ms lead -53 and -67 ms, ahead as meant. WebView2
  reports an output latency of 48 to 56 ms. On Windows the regression is small (about 10 to 20
  ms); the Mac's WKWebView may take longer to wake a suspended context, which only the Mac can
  show.
- **Verified.** `tsc` clean; app `vitest` 679 passed, 1 skipped (2 workers); `cargo test` 105 + 8
  passed; engine `pytest` 307 passed (one process); `npx tauri build` makes
  `Toolshed_0.4.1_x64-setup.exe` (2.47 MiB). The production exe of that build, with the mock
  engine and a separate data folder, real clicks: a track opened from the start screen and
  played (-9 dBFS out), another opened from the Library dialog while it played; the first
  track's audio context is then closed, nothing plays until play is pressed, and then one
  context plays (6 of 6 checks; the page's AudioContext wrapped to read each context's output).
  The release build before the fix was not run the same way.
- **Round 3, after the round-2 screenshots.** Five changes, nothing else. (1) Lyrics as in
  v0.4.0: they appear by themselves, and the Artist and Title fields with Get the lyrics and
  Transcribe the singing sit behind "Wrong lyrics?", also when there are no lyrics yet; the (i)
  beside the buttons is gone. (2) The Chords and Tab cards start folded; the title is the
  button that opens and closes each, like "Play a part on repeat", and nothing is kept. (3) No
  "Not detected: …" line under the mixer: the Fix menu's "A part is missing…" covers it. (4) The
  Settings note is one sentence, "BS-RoFormer SW separates better but is slower.", with no CUDA
  or timing words. (5) The metronome's Volume label lines up with Transpose, in the same label
  style. Verified: `tsc` clean; app `vitest` 670 passed, 1 skipped (2 workers); the screenshots
  retaken (16 shots: the mixer, Practice, Chords and Tab folded, "Wrong lyrics?" open, Chords
  open with lyrics, Settings); `npx tauri build` again: `Toolshed_0.4.1_x64-setup.exe`, 2.46 MiB.
- **Verified again after the screenshots round** (A/B and facts removed, captions cleaned up):
  `tsc` clean; app `vitest` 672 passed, 1 skipped (2 workers); `cargo test` 105 + 8 passed; the
  engine is untouched, so `pytest` was not rerun; `npx tauri build` makes
  `Toolshed_0.4.1_x64-setup.exe` (2.46 MiB); the production exe of that build passes the same
  6 of 6 audio checks. Light-mode screenshots on generated tracks in `app/screenshots/v0.4.1/`
  (git-ignored, 14 shots, the earlier set replaced): the separating screen, the mixer, the Fix
  menu with "Try the bigger model (BS-RoFormer SW)", its dialog, the missing-part dialog with an
  (i) note open, Practice and the repeat card, Chords with a capo on fret 2 (no banner), Tab
  with its (i) note open, Settings. Found by them: an (i) note opened in a dialog was cut off by
  the dialog's scroller; it is now placed against the window.
- **Machine rules.** The G14 crashed twice during this round. From then on: one heavy job at a
  time, started only with more than 12 GB of free commit, test runners with 2 workers, and every
  app instance closed after use. The tests and the installer build waited for another session's evaluations
  three times.
- **Only a Mac can confirm:** play after a pause answering at once in WKWebView, and the late
  highlight gone; the 60 ms lead feeling right by ear; "Try the bigger model" with a real
  separation; the (i) notes' placement in WKWebView; Interface size and Ctrl/Cmd - + 0 in
  WKWebView; `Toolshed.app` and the `.dmg` for 0.4.1.
- **Open:** the README's screenshots still show v0.4.0 (scribbled Piano, one Play along card,
  the two-item Fix menu) until Arthur picks new ones; `Scribbled.tsx` is no longer used (left in place).

## 2026-12-08: chords v2 merged into v0.4.1 (one release)

- **What.** `chords-v2` (head a370684) merged into `v0.4.1` after round 3 (b5621a2), a merge
  commit, no rebase. The version stays 0.4.1 everywhere.
- **Conflicts.** `PlayAlong.tsx`: the chords v2 line (a pasted sheet or the chords heard, with
  the chords fixed by hand), the chord sheet's progress and `ChordTools` (Paste chords, Fix this
  chord, Use the chord model) now sit inside the folded Chords card, under the chord line; the
  card still starts folded, the lyrics still work as in v0.4.0 with only "Wrong lyrics?", and
  "Find the chords" keeps no description under it (rule 7). The capo's shapes follow the chords
  v2 line. `prefs.ts` and `playalong.css`: both sides kept. This log: both entries kept, in date
  order. `ChordTools.tsx` takes `InfoTip` from its own file, not through `PlayAlong.tsx`.
- **Verified.** `tsc` clean; app `vitest` 680 passed, 1 skipped (2 workers); engine `pytest`
  346 passed (one process, `-p no:cacheprovider`); `cargo test` 106 + 8 passed; each started
  alone, with more than 12 GB of free commit. The first `pytest` run had 91 setup errors, all
  "Access is denied" on the shared `pytest-of-<user>` temp folder; run again with its own
  `--basetemp`, everything passed. Light-mode screenshots retaken in `app/screenshots/v0.4.1/`
  (git-ignored, 17 shots), with the Chords card folded, then open on a track with the chord
  tools and the lyrics; the chords there come from the mock engine, not chords v2.
  `npx tauri build` makes `Toolshed_0.4.1_x64-setup.exe` (2.48 MiB).
- **Only a Mac can confirm:** what the chords v2 entry lists (the chords on Arthur's songs, the
  chord model on Apple Silicon, the paste and fix panels in WKWebView), and the v0.4.1 list above.
- **Released.** `v0.4.1` (with chords v2 merged in) pushed to `main` as a fast-forward to 4fa592d,
  noreply emails only. Rechecked before the push: app vitest 680 passed, 1 skipped; engine pytest
  346 passed. Tag v0.4.1 on 4fa592d; release run 48050255753 passed every job (tests on Windows
  and macOS, both builds, the draft), with no retry needed. Published Toolshed v0.4.1 as Latest
  with `Toolshed_0.4.1_aarch64.dmg` and `Toolshed_0.4.1_x64-setup.exe`; the .dmg link returns 200.

## 2026-12-08: Toolshed for Android (branch `android`)

- **What.** The desktop app on Android, sideloaded (Arthur: "the desktop app but adapted to
  android"; slab phones only). The page is the desktop's `App.tsx`; the Rust core answers the
  desktop's commands and keeps the desktop's library format. Details, the tables of what changed
  and why, and the build commands: `docs/mobile/ANDROID.md`.
- **How.** Tauri 2 Android (arm64-v8a and x86_64 only: Chaquopy has no 32-bit Python). HT
  Demucs 6 runs through ONNX Runtime 1.32.0 in Rust (`app/src-tauri/sep`), same settings as the
  desktop (overlap 0.25, no shifts, 7.8 s windows, 32-bit float); its weights download on the
  first run from the pinned revision, checked by SHA-256, never in the APK. Search and links run
  the engine's own Python (`links/`, yt-dlp 2026.11.23) through Chaquopy 17.2.0 and Python
  3.13; YouTube's JavaScript through QuickJS-NG 0.18.0 built with the NDK. Native playback
  (`app/src-tauri/player`, AAudio, the phase vocoder ported to Rust) keeps playing with the
  screen off. Parts are 16-bit FLAC scaled by `stem_gain` (80 MB for a 4-minute song, against
  526 MB of float WAV).
- **Licences.** No GPL code in the APK (Chaquopy and QuickJS-NG are MIT). ONNX Runtime's
  telemetry is off (`with_telemetry(false)`) and its Android telemetry provider removed from the
  manifest. New crates reviewed in `licenses-reviewed.json` (texts in `licenses-extra/`);
  `THIRD_PARTY_NOTICES.md` gains section 9 for the APK, nothing else changed in it.
- **Checked on the emulator** (Android 15 x86_64, 4 GB): a 4-minute commercial song searched by
  name, matched on YouTube, fetched (4.2 MB Opus) and separated in 194 s (separating 146.7 s);
  sum of the parts against the mix 22.0 dB; six parts in the mixer; play, seek, mute, solo, the
  "No vocals" preset, speed 1.25x (measured 1.246x), A-B loop, playback with the screen off and
  the notification's controls; Light, Dark and System; Interface size; the activity log through
  the share sheet; a shared or picked file keeps its own name.
- **Same separation as the laptop.** Same 44.1 kHz WAV, phone against the desktop engine on the
  processor: SDR 82.2 (drums), 80.4 (bass), 70.3 (other), 78.4 (vocals), 68.9 (guitar), 64.9
  (piano), 77.8 dB over all six; largest difference 2.8 to 12.4 steps of 16 bits; the
  difference sits about 98 dB under full scale. Rounding the laptop's own parts to 16 bits gives
  82.6 to 65.2 dB, so the difference is the 16-bit storage; the rest is ONNX Runtime and PyTorch
  adding in a different order. The laptop's processor against its graphics card: 61.1 dB.
  Laptop processor 77 s, graphics card 9 s, emulator 147 s for the separation.
- **Not on the phone, and why.** Key, tempo, beats and the Metronome; Play along (chords, tab,
  drums, lyrics, sections, Repeat); the Fix menu; other models: they need librosa (numba, scipy,
  scikit-learn), onnxruntime for Python, ctranslate2 or PyTorch, and Chaquopy has none of them
  for Python 3.11+ (yt-dlp needs 3.11). The card says "Key unclear" and "Tempo not found"
  rather than hiding. Not built yet but possible: export (needs Android's save dialog) and the
  A/B with the original. Touch adaptations: no shortcut help or letter keys, no engine command,
  files through the picker and share sheet.
- **Verified.** `tsc` clean; app `vitest` 688 passed, 1 skipped (2 workers); `cargo test -j 2`:
  desktop crate 106 + 1, `toolshed-sep` 13, `toolshed-player` 34 (2 ignored); engine `pytest`
  347 passed (one process, its own `--basetemp`); the licence check passes for both Android targets and the desktop. Each run
  alone with more than 12 GB free. Signed release APK `app-universal-release.apk`, 65.6 MB
  (65,621,824 bytes), certificate CN=Toolshed; the key stays outside the repository.
- **Only a real phone can confirm:** arm64 speed and heat, peak memory, the lock screen and
  notification on the phone's own Android, audio focus, headphones and Bluetooth, YouTube's
  checks on a mobile network, sharing from other apps, the model's download on a slow
  connection (listed in `ANDROID.md`).
- **Released (2026-12-08, Arthur's approval).** The three desktop suites re-run once each on
  this branch (pytest 347, vitest 688 + 1 skipped, cargo all green), `apksigner verify`
  passes (v2 scheme, CN=Toolshed). Branch `android` pushed, tagged `android-v0.1.0`, and
  published as a GitHub pre-release with `Toolshed-android-universal.apk`; desktop v0.4.1
  stays Latest. The release workflow only runs on `v*` tags, so this tag starts no build.

Build (from `app/`, with JDK 21, the Android SDK and NDK 29):

```sh
npx tauri android build --apk --target aarch64 --target x86_64
```

## 2026-12-09: storage prototype (branch `proto-storage`, from main at v0.4.1, not merged)

A research branch for two ideas from `docs/ideas/STORAGE.md`: store the separated parts as
16-bit FLAC, as Android does, and let the Fix menu keep only what undo needs. Nothing of it is
in the desktop app. Details and every number in STORAGE.md section 6.

- **FLAC.** New runs write the original, every part and every Fix edit as 16-bit FLAC
  (`soundfile`, already a dependency) with one gain per run (`separator.stem_gain`, `"format":
  "flac"`), as the Android build does. The engine's analyses, the Fix menu, the app's player
  (`read_stem_pcm`, Symphonia 0.6 FLAC only, MPL-2.0, reviewed in the licence list) and "Export
  the parts" (decoded to the same 32-bit float WAV) all read it. Old float WAV songs open, play,
  export and change as before. `MUSIC_ENCODER_STEM_FORMAT=wav` switches new runs back.
- **Fix menu.** One undo step (`rework.UNDO_STEPS = 1`): the first separation, the parts before
  the last change and the parts now are kept; older changes stay listed as `"undoable": false`
  and the app hides Undo when the last change cannot be undone. "Try the other model" hard-links
  the FLAC original instead of writing it again and offers "Remove it" or "Keep both" for the
  first version. Undo depth is Arthur's call; kept as built until he confirms.
- **Measured** on Tiny AAM 0001 (sparse, 2:03) and RWC-P001 (dense, 3:27), one song at a time
  with `engine/scripts/storage_measure.py`, `storage_tabs.py` and the `open_time` example: a
  song is 303 → 21 MB (6.8 %) and 512 → 117 MB (22.9 %); after four Fix changes 1126 → 52 MB
  and 2266 → 294 MB. Parts 66 dB or more from float, sums identical; chords identical, drums
  208/208 and 1961/1962, bass tab nearly unchanged. Opening is slower than the estimate (+0.1 s
  and +0.7 s on this laptop), splitting +1 to 2 s, a Fix change +1 to 3 s. The dense song is
  about 136 MB per 4 minutes, above the 95 MB planning number.
- **Guitar tab.** On AAM 0001 the FLAC tab has 258 notes against 325; scored against the
  song's MIDI, all 240 true notes are found either way and precision goes 0.74 → 0.93: FLAC's
  rounding drops faint false notes from the separator's noise. Dither (+38 % size) brings them
  back, so plain rounding is kept.
- **Verified.** Engine `pytest` storage, rework and pipeline 50 passed, cli and playalong 78
  passed; `toolshed-pcm` `cargo test` 10 passed, app `cargo test` 109 passed; app `vitest` 680
  passed, 1 skipped; `tsc` clean. No song, part or MIDI file is in git.
- **Only Arthur on a Mac can confirm:** listening to a FLAC song with parts muted and soloed,
  at 1x and at 0.7x keep-pitch with a loop; open time on Apple Silicon; hard links on APFS;
  separation time there; whether one undo step is enough.
- **Open:** v0.4.1 cannot play a FLAC song (shipping needs `schema_version` 2 and a "Compact
  the library" step for old songs); the Library counts a shared original in both versions'
  sizes; clipping after a "more complete" bleed change is logged but not measured on real songs.

## 2026-12-09: chords v3, the chord heard without the bass (branch `chords-v3`, from main at v0.4.1)

Arthur on v2's chords: "it's walking the bass line", and "the ML model works wayyy better".
Backend research only: nothing in `app/` changed, nothing pushed, tagged or released.
docs/justification/engine.md section 25 has the details.

- **Benchmark.** Section 24's sets all have the bass on the root on more than 99 % of the beats,
  so they could not show the complaint. Added (`eval/eval_chords.py`): 36 generated songs with
  walking, running, arpeggiated, root-and-fifth and pedal bass lines (`walking_song`), the 180
  GuitarSet takes with a generated bass that follows each lead sheet, both again through the
  app's HT Demucs separation, and the 100 songs of RWC Popular (CC BY-NC 4.0, measuring only,
  never shipped) separated by the app. Scores only in `engine/eval/results/`.
- **Why v2 walks the bass.** The bass stem is in the chord's chroma and also gives a root bonus
  on every beat, and each beat decides almost alone. On the beats where the bass leaves the
  root, v2 names the bass note as the root 56 to 65 % of the time and finds 1.5 to 2.2 times too
  many chords.
- **Tried** (`eval/chords_v3_lab.py`, same features as the engine): A, the chord from the
  stems without the bass, the bass only for the root and trusted less as it moves; B, a
  harmonic-rhythm prior from the McGill Billboard statistics (CC0); priors on keys and root
  movement from Billboard; pooling repeated passages; a bass bonus where chords start; ChordNet
  alone and added. A wins without a download; A plus the chord model (E) wins with it. B gives
  under a point (the engine's bar starts are right on 40 % of RWC songs); the priors and the
  pooling cost points.
- **Before and after (majmin).** Walking bass, true stems: generated .510 → .791, GuitarSet
  .587 → .862. Through the separation: GuitarSet walking .759 → .863. **100 real songs (RWC):
  .733 → .782, sevenths .505 → .597**; with the chord model .821 / .628 (the model alone .788).
  Section 24's sets: level or better (syn-rich .760 → .912, syn-detuned .717 → .868, gs .783 →
  .784, AAM .897 → .903). The bass note named as the root on off-root beats: .65 → .14
  (generated), .49 → .33 (RWC).
- **Changed.** `playalong/chords.py` method `chroma-templates-hmm/3`: with a bass stem and
  another harmonic part the chord is heard without the bass; the bass note adds to root, fifth
  and third at 0.4 x its trust (1 for a bass on the roots, 0.2 for a walking line); beats carried
  over a quiet intro or ending; C over a bass on A becomes Am7; sevenths judged without the bass.
  `chords.json` gains `harmony_without_bass` and `bass_trust` (CONTRACT.md, additive). With "Use
  the chord model" on, the engine runs E as it is. The sheet aligner is unchanged. About 1.1 s
  more per four-minute song on this PC (3.6 s against 2.5 s).
- **Grounding.** No chord or tab source can be used live by a public MIT app: Ultimate Guitar,
  Songsterr, Chordify, Hooktheory and the others forbid scraping or AI use, Chordonomicon is
  scraped from Ultimate Guitar (CC BY-NC), MuseScore's API is closed. Usable offline: McGill
  Billboard (CC0, measured, no gain), Weimar Jazz Database (ODbL), GuitarSet and AAM (CC BY),
  POP909 (MIT). AcousticBrainz (CC0, frozen 2022) gives a key per recording at most. Next best:
  the user's own sheet (Paste chords).
- **Verified.** Engine `pytest` 361 passed (15 new in `tests/test_chords_v3.py`; one
  process, `-p no:cacheprovider`, its own `--basetemp`, started with more than 12 GB free). The
  real `chords` command run on the separated sets as v2, v3 and v3 with the chord model
  (`eval/results/chords-v2-separated.json`, `chords-v3-separated.json`,
  `chords-v3-chordnet-separated.json`): the lab's figures within .006 everywhere. Not run:
  app tests (nothing in `app/` changed), BS-RoFormer on the new sets.
- **Wiring into the app.** No new screen or setting: the app runs the engine's `chords` command
  and reads `chords.json`, whose shape is unchanged, so an app shipped with this engine gets v3
  for every song whose chords are found from then on. Songs whose chords were already found keep
  their v2 `chords.json` (the app keeps it and never checks `method`) until "Find the chords" is
  run again; a small app change could offer that when `method` ends in `/2`. "Use the chord
  model" then gives E with no change. The mock engine's chords and the `method` comment in
  `app/src/playalong/types.ts` still say v2 (harmless).
- **Only a Mac can confirm:** the chords by ear on Arthur's songs; HT Demucs on Apple Silicon
  giving the same stems (the chords are read from them); the extra second per song on Apple
  Silicon; the chord model with v3 on Apple Silicon.
- **Open:** jazz voicings (maj7 against the minor chord a third up, rootless m7 against the
  relative major); B waits for better bar starts; the sheet aligner could use the picture
  without the bass; BS-RoFormer separations of the new sets not run; the machine rules held
  the separations to one song at a time behind a 12 GB gate (two features workers were killed
  when another session's emulator was running, and were rerun).

## 2026-12-09: v0.5.0-beta.1, the Android work and four prototypes in one beta (branch `nightly`)

Arthur asked for everything from today in one pre-release, desktop and Android together. On top
of `nightly` (v0.4.1 plus the Android parity work), merged one at a time with `--no-ff`:
`proto-storage`, `proto-chords`, `proto-practice`, `proto-countin`. Release notes draft:
`docs/releases/v0.5.0-beta.1.md`.

- **Storage against Android.** Both sides keep parts as 16-bit FLAC at one
  `separator.stem_gain`. Text conflicts (fixes.ts, Cargo.toml/lock, the licence list, this log)
  were merged keeping both. The real break was silent: the phone's Python bridge patched
  `rework.write_wav`/`load_wav`, which storage.py replaced, and `load_mono` would have divided
  the gain out a second time on the phone (the Rust core already undoes it). The bridge now
  patches `storage.read_part` and `storage.write_parts`; the phone test fixture is a real phone
  run (format flac, gain 0.8) so a double division fails the tests.
- **Practice memory on the phone**: `practice_load`/`practice_save` registered in the phone's
  commands over its own library, and `restore` on the native player. Count-in is desktop only
  (it lives in the Web Audio engine); beat-snapped A and B work on both.
- **On by default, off switches kept**: chords v3 (`MUSIC_ENCODER_CHORDS_V3=0`, `chords
  --no-v3`); practice memory and count-in (`vite.config.ts` sets `VITE_PRACTICE_MEMORY=1` and
  `VITE_PROTO_COUNTIN=1` for dev and builds; `=0` turns one off; tests unchanged); FLAC for new
  songs (`MUSIC_ENCODER_STEM_FORMAT=wav`).
- **v0.4.1's library is safe**: the bundle identifier stays `dev.musicencoder.app`, so the beta
  replaces v0.4.1 and keeps its tracks. Old songs are never converted (a change to one is written
  as float WAV), and the one-step undo prunes FLAC runs only, so an old song keeps the
  `previous_stems` lists v0.4.1's undo reads. Songs made by the beta do not play in v0.4.1.
- **Version** 0.5.0-beta.1 everywhere (engine 0.5.0b1); Android versionCode 4901 (preview 4001,
  a final 0.5.0 would be 5000). `release.yml`: a tag with a hyphen drafts a pre-release with
  `--latest=false`; plain tags unchanged.
- **Verified on Windows**: `tsc` clean; vitest 771 passed, 1 skipped; engine pytest 411 passed
  (full suite); `cargo test --workspace`: desktop 114 + 1, toolshed-pcm 10, toolshed-player 42
  (3 ignored), toolshed-sep 20. NSIS installer built (`Toolshed_0.5.0-beta.1_x64-setup.exe`,
  2.6 MB). The built app, on a scratch library (`MUSIC_ENCODER_DATA_DIR`) with a generated
  float WAV track and a FLAC one: both open and play, Keep and Count-in show, the activity log
  says "Toolshed 0.5.0-beta.1 started", the WAV track stays WAV, and the FLAC track reopens
  where it was paused (0:04). The real library was not touched.
- **Verified on Android** (an emulator, Fold 7 cover-screen profile): `cargo build` for the phone
  (it caught the desktop and phone `practice_load` clashing, now desktop-only by `cfg`); release
  APK signed with the preview's key (same certificate digest as android-v0.1.0's build),
  versionCode 4901 / versionName 0.5.0-beta.1. Installed with `adb install -r` over the preview
  build: it kept the 5 tracks in the library, opens one and plays it, writes `practice.json`
  when paused (at 9.3 s), and after the app was restarted the track reopened at 0:09 and played
  on from there.
- **Not verified**: anything on a Mac (listening to FLAC parts at 0.7x, open time, APFS hard
  links, count-in timing, the .dmg over v0.4.1); chords v3 by ear; the beta's engine update
  path on a machine with v0.4.1's engine installed.


## 2026-12-08: a tuner, and Practice becomes Utilities (branch `tuner`, from main at v0.4.1)

- **What.** The Practice card is now Utilities. Keep pitch, Transpose, the Metronome and its
  Volume are unchanged. A "Tuner" box at the bottom turns the microphone on and shows the
  nearest note with its octave, a needle from flat (♭) to sharp (♯) over ±50 cents, and the
  cents as a whole number. Within 5 cents the note, the cents and the needle turn mint with a
  tick (it leaves in-tune only past 7, so it does not flicker at the edge). It is chromatic,
  A = 440, from 38 Hz (under a bass's low E, 41.2 Hz) to 1400 Hz. Ticking it pauses the track.
  Pressing play or unticking it stops the microphone's track and closes its audio context. A
  refused microphone gets one line: "No microphone access. Allow Toolshed in System Settings >
  Privacy & Security > Microphone." on a Mac, the Windows equivalent elsewhere; "No microphone
  found." and "The microphone could not start." for the other failures. No caption, preset,
  tuning, setting or mode (rule 7). The microphone is opened raw: no echo cancelling, noise
  suppression or gain riding. The README says Utilities and has a short tuner paragraph; its
  screenshots still show the Practice card.
- **How it hears.** YIN on the last 80 ms (4096 samples at 44.1 or 48 kHz), 30 times a second,
  with three corrections, each found by measurement: (1) YIN again on the same sound low-passed
  just above the first estimate, because a stiff string's stretched partials pull plain YIN 3 to
  8 cents sharp, drifting as they die; (2) a look at the harmonics of the estimate over the
  last 170 ms, so that two strings ringing together (D3 and G3 repeat at G1) give the newer
  string, not their common period; (3) a check of the dip at twice YIN's period, so a note whose
  2nd harmonic is strongest is not read an octave up. On top, a note is shown only after two
  clear readings agree, then smoothed (median of 3, then 0.35), and held 1.5 s after the sound
  stops. MPM (McLeod) was measured against it and dropped: it missed E1 in the same window and
  went an octave off on a bass with a weak fundamental.
- **Measured** (`app/scripts/tuner-measure.mjs`, generated tones only: sines, an additive
  plucked string with stretched partials and a pick, the same with a weak fundamental, and
  Karplus-Strong; 2160 plucks over bass, guitar and high frets, ±35 cents, clean and with noise
  at 30 and 20 dB, 44.1 and 48 kHz): every pluck but one settles on the right note; the note
  shows 67 to 133 ms after the pluck (median), 200 ms at worst outside Karplus-Strong (one
  Karplus-Strong guitar pluck took 1.6 s); the shown cents are within 1 of the truth (7 once,
  on the pluck that never settles); jitter (sd of the shown cents) 0.41 at most; in-tune
  flips at most 1 per pluck (2 in Karplus-Strong guitar); wrong-note frames 0 in every group
  except Karplus-Strong guitar, 7 frames in 336 plucks (it was 178 before correction 3 and the
  pair rule's tightening). The one pluck that never settles is A5 35 cents sharp at 20 dB of
  noise. E1 at -30 cents is within 2 cents after 200 ms and 1 cent after 300 ms (unit test).
  String by string (four or six strings, muted, damped after 0.3 s, or left to ring): 38 of 40
  runs show exactly the strings in order. The new note shows in 100 to 133 ms when the old
  string is muted, about 400 to 470 ms while it still rings loud (the old note is held
  meanwhile, nothing wrong is shown), and once 2.1 s (Karplus-Strong bass, E1 left ringing,
  then A1). The two other runs have every Karplus-Strong guitar string left ringing at full
  level: with D3, G3 and B3 sounding at once the tuner shows their common root G1 for a few
  frames; muting the other strings, as one tunes, avoids it. Turning a peg at 20 cents a
  second, the readout trails by about 3 cents and is within 1 cent 100 ms after the peg stops.
  One analysis takes about 1.5 to 2 ms in Node on this machine.
- **In a real browser** (`app/scripts/tuner-check.mjs`: Edge with a generated WAV as its
  microphone, the real getUserMedia, AnalyserNode and detector): 14 of 14 checks pass. A2 14
  cents flat reads -13 then -14 and stays A2 for 20 readings; E2 2 cents sharp reads in tune at
  +3 or +4; play stops the tuner and ends the microphone's track; unticking ends it; a refusal
  shows the line above. Light-mode screenshots in `app/screenshots/tuner/` (git-ignored): off,
  A2 flat, E2 in tune, refused.
- **macOS.** `src-tauri/Info.plist` adds NSMicrophoneUsageDescription ("Toolshed listens to your
  instrument for the tuner."); WebKit only offers getUserMedia when it is there. Tauri merges
  it into the bundle and embeds it in dev builds. `src-tauri/Entitlements.plist` adds
  `com.apple.security.device.audio-input`, which the hardened runtime needs, and
  `tauri.macos.conf.json` points the ad-hoc signed bundle at it; the merged config validates
  against Tauri's schema, and CI needs no new secret. wry grants WKWebView's capture request, so
  macOS shows its own prompt.
- **Verified.** `tsc` clean; app `vitest` 710 passed, 1 skipped (2 workers); `cargo test`
  106 + 8 passed; the engine is untouched, so `pytest` was not rerun; `npx tauri build` makes
  `Toolshed_0.4.1_x64-setup.exe` (2.49 MiB; the version is unchanged).
  Each heavy job started alone with more than 12 GB of free commit.
- **Only a Mac can confirm:** that macOS asks for the microphone and the tuner then works in
  WKWebView (getUserMedia, the AnalyserNode); that the entitlement holds in the ad-hoc signed
  `.dmg` (an ad-hoc signature may make macOS ask again after each update); the refusal line
  after "Don't Allow"; real accuracy and steadiness with a real microphone and real strings
  (everything above is generated sound); the CPU use in WebKit.

## 2026-12-10: Sienna Grit, a second theme, and a steady metronome (branch `theme-sienna`, from `nightly` at v0.5.0-beta.1)

- **The tuner.** `proto-tuner` (the `tuner` branch plus its reviewed prototype work: the noise
  and hum fixes, the tunings select) is merged in, not `tuner` alone. Conflicts kept nightly's
  features: the Count-in box and its prop sit beside the tuner's props, and the two tests that
  rendered PracticeCard now render UtilitiesCard.
- **Sienna Grit.** Settings > Theme offers the current look (Pastel Hand-Drawn, the default) and
  Sienna Grit, kept in the webview's storage (`musicEncoder.theme`, `src/design/theme.ts`), not
  shown on the phone. It is one token layer, `src/design/sienna.css`, under
  `<html data-theme="sienna">`.
  - Its light and dark grounds follow the existing Appearance setting. The tokens are the
    design pack's own: its colour engine, run in Node, gives exactly the file's token block.
  - Its component rules cover buttons (painted tile over clay, worn paint), fields (carved
    wells), checks, sliders, cards (slabs with the strata edge), dialogs, tags, the dividers
    (strata band), the split pill and the waveforms.
  - In Sienna the sketcher draws no wobble outlines and rasterises no paper textures. The
    waveform reads its wash offset and line width from the theme.
  - Fonts: Geologica and Spline Sans Mono (SIL OFL 1.1, google/fonts at 1179807, converted to
    WOFF2 with fonttools 4.55.3, not subset). They are bundled in `src/design/fonts/` and their
    OFL texts ship in `licenses/` like Shantell Sans. `scripts/licenses.mjs --check` now
    verifies every bundled font: its licence text is there, it is OFL 1.1, both Tauri configs
    ship it, and THIRD_PARTY_NOTICES names it.
  - `src/design/sienna.test.ts` holds the pack's contrast targets in both grounds: text 4.5:1;
    text on pigments 4.8 including hover; ink on tints 7; lines and focus 3. Each stem fill
    keeps its ink and lines, and the six fills stay distinct.
- **Steady metronome.** The Utilities card gains a steady metronome (`src/metronome/steady.ts`,
  `components/SteadyMetronome.tsx`):
  - Controls: Start/Stop; the tempo as a number and a slider, 30 to 250 BPM; Tap (the average
    of the last four gaps, a 2 s pause starts again); 2 to 7 beats a bar with the first
    accented; its own volume, in the track metronome's range.
  - The click is the track metronome's ping, now shared in `src/mixer/click.ts`. The accent is
    the same ping a fifth higher (1320 Hz) and 3 dB louder.
  - It runs on its own AudioContext, scheduled 0.2 s ahead. A change takes effect from the next
    beat, on the grid, and the bar keeps counting.
  - The start screen has a Utilities card under the library with the steady metronome and the
    tuner, so both work with no song loaded. Starting the tuner stops the metronome.
  - It clicks only while its controls are on screen. The first version kept clicking when the
    engine-update card took the start screen, which left no Stop in sight; the built app showed
    this.
  - The track's Metronome box is unchanged. On Android the steady metronome is not shown,
    because it is untried there.
- **Verified.**
  - `tsc` clean. App `vitest`: 860 passed, 1 skipped (78 files, 4 workers). `licenses --check`
    passes, "3 fonts, each with its OFL text shipped". `cargo test -j 6`: 114 + 1 passed. The
    engine is untouched, so `pytest` was not rerun.
  - `npx tauri build` makes `Toolshed_0.5.0-beta.1_x64-setup.exe` (2.76 MiB). It was built
    twice: the app check below found the bug above.
  - `scripts/theme-shots.mjs --theme default|sienna` (new flag, plus two Utilities screens):
    all checks pass in both themes, 36 shots each, light and dark, mock preview data only.
  - The default theme is pixel-identical to the shots taken before the work wherever the new
    card is not in view. On screens with the card, the differences are confined to the card,
    the page length and the scrollbar.
  - In headless Edge the steady metronome tapped at 500 ms read 118 BPM (CDP clicks land about
    508 ms apart). At 3 beats a bar the pitches ran 1320 880 880 1320 880 880, with even gaps,
    and Stop silenced it at once. Starting a run stops it.
  - In the built Windows app (WebView2, the real CSP), both themes load their fonts (Shantell
    Sans; Geologica and Spline Sans Mono) with no CSP refusal, and the metronome clicks with the
    accent every third beat.
- **Only a Mac can confirm:** the fonts and both themes in WKWebView (rendering, the variable
  font axes, the mask-composite of the worn paint); the steady metronome's timing on macOS
  audio; the tuner's microphone prompt and entitlement (unchanged from the tuner entry above).
- **Then a Utilities side panel** (Arthur: "a small utilities side panel", separate from the
  songs).
  - **The panel.** The top bar gets a Utilities button; the Library | New track pill is
    unchanged. The button opens a 336 px drawer docked to the right edge, between the top bar and
    the player bar, over whatever is open (the start screen, a run, the mixer). That screen stays
    as it is and keeps working, so the metronome can click over a song.
  - **What it holds.** The steady metronome and the tuner, compact (`UtilitiesPanel.tsx`).
  - **Closing and focus.** The button, an X and Esc close it. Opening moves the focus to its
    title; closing gives it back to the button.
  - **Stopping.** Closing stops the metronome and releases the tuner's microphone. Starting the
    tuner stops the metronome. Not on Android.
  - **The cards.** The start screen's Utilities card is gone. The mixer's card keeps only the
    song's own tools, unchanged, under its old name, Practice (`PracticeCard.tsx`).
  - **Verified.**
    - `tsc` clean. `vitest`: 861 passed, 1 skipped. `licenses --check` passes. `cargo test -j 6`:
      114 + 1 passed. `npx tauri build`: `Toolshed_0.5.0-beta.1_x64-setup.exe`, 2.76 MiB.
    - `theme-shots` passes in both themes; its new checks cover the panel's focus, Esc, the X,
      the button and the stop on close. `tuner-check` (generated sound as the microphone, the
      tuner in the panel) passes all its checks. In the built app the panel opens over the
      engine-update screen, clicks, and Esc closes and silences it.
  - **Default theme vs the shots taken before all this work.**
    - Unchanged below the top bar on onboarding and start in light, processing and the error.
    - Changed where expected: the shorter Practice card, the page length it changes (Play along
      moves), and the Fix menu, which moves with the bar's new button.
    - One oddity: with the new button present, the dark start and onboarding cards differ by 1
      to 29 levels of 255 (mostly 1), invisible. Removing the button gives an exact match.
- **Then a narrower window** (Arthur: Toolshed beside another window on a MacBook Air; half
  its screen is about 720 to 735 pt).
  - **The limit.** `minWidth` goes from 880 to 640 in `tauri.conf.json`, which macOS shares.
  - **The top bar**, the only screen part that did not fit. At 640 its actions ran 49 px past
    the window's edge on every song screen.
    - Under 880 px they take the row under the name and wrap inside it.
    - Under 720 px Utilities and Settings keep only their icon. The word stays in the page,
      hidden, so it is still the button's name for a screen reader.
    - Only where the Utilities button is: the phone's bar is unchanged.
  - **The rest** already fitted at 640: library, new track, the mixer, Practice, Chords and
    lyrics, Tab (guitar, bass, drum sheet), Settings, the dialogs, the Fix menu, the error
    screen. The tab as text scrolls inside its own box, as before. The Utilities panel has
    always lain over the page, so at 640 it covers the right half of the song rather than
    pushing it.
  - **`theme-shots`.** Every shot now checks that nothing sticks out past the window's edges
    and the page has no sideways scroll. Steps 7 to 9 open the Chords and Tab cards, which start
    closed: until now those shots showed only their headers. The focus leaves the Utilities
    button after the panel's steps, so its ring is no longer in the later shots.
  - **Verified.**
    - `theme-shots` at 640, 720 and 880 px wide, both themes: every check passes, the edge
      check included. A second script covered the tab as text, bass tab, drum sheet, the bottom
      of Settings and the panel in dark, all at the same widths: nothing past the edges.
    - **Wide layouts unchanged.** At 1440 and 880 px, both themes, shots of this code were
      compared with shots of the previous commit's `App.tsx` and `styles.css`. The only
      differences come from timing: the progress bar mid-run, a blinking text caret, the
      engine-status line. Each one changes between two runs of the same code too.
    - In the built Windows app (WebView2) at 640 CSS px wide, on the engine-update screen, with
      the panel open and closed: nothing past the edges.
    - `tsc` clean. `vitest`: 861 passed, 1 skipped. `npm run licenses` passes. `cargo test
      -j 6`: 114 + 1 passed. `npx tauri build`: `Toolshed_0.5.0-beta.1_x64-setup.exe`, 2.76 MiB.
- **Only a Mac can confirm:**
  - That the window stops at 640 pt when dragged narrower. On Windows a script's resize ignores
    the limit, so this was not tested by dragging either.
  - The layout in WKWebView.
  - Icon-only buttons need `:has()`, which WebKit has from macOS 12.3 (the app allows 12.0).
    On 12.0 to 12.2 the words stay and the buttons wrap onto one more row. Nothing goes past
    the edge.
- **After v0.5.0-beta.2: Sienna Grit by default, and a tuner with a gauge** (Arthur, after
  trying beta.2).
  - **Sienna Grit is the default.**
    - Only choosing a theme in Settings ever saved one. So nothing saved (a fresh install, or
      nobody ever chose) now gives Sienna Grit.
    - A saved Pastel Hand-Drawn (stored as "default", its old name) is kept. An unknown or
      unreadable value gives Sienna Grit.
    - Settings > Theme lists Sienna Grit first.
    - The window's own colour, which shows before the page's first frame, is now Sienna's
      ground, light and dark (`paper.rs`). Its test reads it from `sienna.css`. Someone who
      chose Pastel sees that ground for that moment: the theme lives in the page's storage,
      which the window cannot read.
    - `theme-shots --theme sienna` (now the script's default) clears the saved choice, so it
      also checks the fresh default. `--theme default` saves Pastel, as Settings does.
  - **The tuner** in the Utilities panel looks like a tuner (`TunerGauge.tsx`).
    - **The gauge, in SVG.** An arc from −50 to +50 cents, with a tick every 5 cents (longer
      every 10 and 25). A mark at the centre. The in-tune zone, 5 cents each way. ♭ and ♯ at
      the ends.
    - **Under it:** the note, big, with its octave; the cents; the frequency in Hz, small. The
      tracker now gives the Hz from the note and its smoothed cents.
    - **In tune:** the zone, the centre mark, the needle, the note and the cents turn the
      success colour, and a tick appears.
    - **Out of tune:** the ♭ or the ♯ on that side lights.
    - **The needle** eases to each reading, frame by frame (exponential, 90 ms), with no
      jitter. When the sound stops, the tracker holds the last reading for 1.5 s, dimmed. Then
      the needle goes back to the centre, slower (350 ms), and the gauge dims with "Play a note"
      under it. Under reduced motion it goes straight to each reading.
    - **In a tuning,** the string it tunes to shows beside the cents ("D2 string"), above the
      row of strings.
    - **Unchanged:** the pitch detection, the hum notches and the tunings. Not on Android.
    - Drawn only with the theme's colour tokens. Sienna adds its ink line for the arc, a clay
      stud at the pivot and its data font for the figures.
  - **Verified.**
    - `tsc` clean. `vitest`: 865 passed, 1 skipped. New tests cover the gauge's scale, the
      needle's angle and easing, the sides, the Hz, the target string and the theme default.
      `npm run licenses` passes. `cargo test -j 6`: 114 + 1 passed. `npx tauri build`:
      `Toolshed_0.5.0-beta.2_x64-setup.exe`, 2.76 MiB.
    - **Real microphone path:** headless Edge with a generated sound as its microphone, the
      window 640 px wide, both themes, light and dark. A2 read −14 cents at 109.1 Hz (flat), E2
      +2 at 82.5 Hz (in tune), G2 +18 at 99.0 Hz (sharp), then no signal. The needle's angle
      matched each reading, and nothing went past the panel's edges.
    - `tuner-check` (hum, tunings, microphone release): all 22 checks pass, including the new
      ones (the Hz and the needle agree with the cents; Drop D names the D2 string).
    - **Reduced motion:** sampled every 16 ms for 12 s. With it, the needle sat on the reading
      in every sample (389 of 389). Without it, it was between readings in 47 of 388.
    - `theme-shots`: both themes at 1440 and 640, every check passes.
    - The built Windows app with nothing saved opens in Sienna Grit, on its ground (#EFE2CE).
- **Only a Mac can confirm:** the gauge in WKWebView (`vector-effect`, the SVG text in the
  theme fonts), and the tuner's microphone there (unchanged).
- **Then Android: android-v0.5.0-beta.3** (Arthur: "adapt all the changes to android too, make
  sure it works well"). beta.2's and beta.3's changes in the Android app, on `theme-sienna`
  fast-forwarded to `nightly` at the beta.3 bump.
  - **Sienna Grit on the phone.** It was already the page's default there (main.tsx applies
    the theme everywhere); Settings > Theme is now shown on the phone too. Light and dark
    follow Settings > Appearance or the phone's setting, as before, with the bundled fonts.
    - **The system bars and the splash.** `res/values*/colors.xml`: `paper` is Sienna's
      ground (#EFE2CE, #231705 at night), `paper_pastel` the old paper. The page tells the
      shell its theme (`setTheme` on the bridge, `tellShellTheme` in `mobile/android.ts`), and
      `MainActivity.kt` paints the window behind the page (which the status and navigation
      bars show) in that theme's paper, and keeps the theme for the next start. The splash is
      always Sienna's ground. No pale scrim on the three-button navigation bar any more
      (`isNavigationBarContrastEnforced = false`), and the bars are set again when the night
      mode changes while the app runs.
  - **Utilities on the phone.** The top bar's metronome button (icons only under 720 px, as on
    a narrow desktop window, each 44 px).
    - **Under 700 px:** a sheet from the bottom of the screen, over the player bar, the page
      dimmed behind it; a tap on the page, the X or back closes it. It scrolls inside when the
      tuner's gauge makes it taller than the screen.
    - **From 700 px** (the Fold's inner screen, a phone held sideways): the desktop's drawer on
      the right. It starts at the top once the phone's top bar has scrolled away.
    - **Back** closes an open menu or dialog first, then the panel, then leaves a track.
    - **Out of sight** (the app in the background, the screen off: `visibilitychange`,
      `pagehide`): the metronome stops and its AudioContext is suspended (`sleep()` in
      `steady.ts`), the tuner stops and lets the microphone go. Closing the panel stops both,
      as on the desktop.
  - **The microphone.** `RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS` in the manifest: wry's
    webview client (0.58.2, `RustWebChromeClient.onPermissionRequest`) asks Android for both
    when the page's `getUserMedia` wants the microphone, and grants it only if both are given;
    the second needs no prompt. Refused, the panel says "Tick Listen to be asked again, or
    allow the microphone in Android's settings for Toolshed", and an "Open Android settings"
    button opens Toolshed's page there (`openAppSettings` on the bridge), for when Android no
    longer asks.
  - **Touch targets.** On Android every field, select, box label and slider is at least 44 px
    (`phone.css`), and the speed's "1.00x" button 44 px wide.
  - **Version.** versionCode 4903, versionName 0.5.0-beta.3 (from `tauri.conf.json`).
  - **`scripts/phone-shots.mjs`:** the page as the Android app in a desktop Chromium. A
    stand-in bridge is put on the page before it loads; the preview answers the native player
    and Android's back button (`browserPreview.ts`). Taps are touch events. It checks the
    theme told to the shell, the sheet or drawer, 44 px targets, back's order, the stop when
    hidden, a refused microphone, and Theme in Settings.
  - **Verified on Windows.**
    - `tsc` clean. `vitest`: 871 passed, 1 skipped. New tests: the bridge's theme and settings
      calls (and an older shell without them), the dimmed page behind the phone's sheet,
      Theme in the phone's Settings, the Android words and button for a refused microphone,
      the metronome's `sleep()`. `npm run licenses` passes. `cargo test -j 6`: 114 + 1 passed.
    - **APK.** `npx tauri android build --apk --target aarch64 --target x86_64`, one heavy job
      under a lock. `app-universal-release.apk`, 89,422,463 bytes (beta.1's: 89,033,008).
      `apksigner verify`: v2 scheme, CN=Toolshed, the same certificate digest as beta.1's
      build. `aapt2 dump badging`: versionCode 4903, versionName 0.5.0-beta.3, `RECORD_AUDIO`
      and `MODIFY_AUDIO_SETTINGS` listed. Kotlin compiled `MainActivity.kt` with one warning
      (`navigationBarColor` is deprecated on API 35+, where it does nothing; kept for 26 to
      34). The worktree had no `src-tauri/gen/model/` (git-ignored); the two graphs and their
      manifests (no weights) were copied from beta.1's build, the exporters being unchanged
      since.
    - **`phone-shots`** in headless Edge (fake microphone playing A2 14 cents flat): every
      check passes at 390 x 844 and 750 x 832 (the Fold's inner screen), both themes, light
      and dark, and at 360 x 780 in both themes, light. 56 screenshots of the 390 and 750
      runs in the shared transfers folder (`toolshed-sienna/android`).
  - **Not checked on a device** (no adb or emulator this round): Android's microphone prompt
    and wry's permission flow (the code was read, not run), the tuner through a phone's
    microphone, the metronome's timing on a phone's audio output, the stop when the app goes
    to the background or the screen goes off (simulated in the browser by
    `visibilitychange`), back and the back gesture (simulated through the preview's stand-in
    for Tauri's back-button listener), the system bars' colours and icons, the splash, and
    the Fold itself.

## 2026-12-11: Utilities v2, open tunings and a theme registry (branch `utilities-v2`, from `nightly` at 9e11af9)

- **Arthur's request:** "Make the utilities panel better: resizable, and the rest of the app
  slides over so that everything is still visible. For the tuner I can click a note (either
  chromatic or depending on the instrument/tuning selected) to get its sound. And we add tunings
  (a few open ones, and DADGAD)." Then four themes will be added in parallel, so the theme code
  needed a registry first.
- **Commits** (local only, nothing pushed, tagged or released):
  - `9e899f4` theme: a registry. `THEMES` in `design/theme.ts` lists id, label, grounds and
    `sketched` (Pastel only); `readTheme`, `currentTheme`, `applyTheme`, `useTheme` and the
    sketcher work from it; anything unknown falls back to Sienna Grit, saved choices keep
    working. `main.tsx` loads every `design/themes/*.css`. `theme.test.ts` checks each theme
    has a stylesheet scoped to its `data-theme`. `docs/THEMES.md` says how to add one, what it
    must cover and how to screenshot it. `theme-shots` and `phone-shots` take any id. The
    theme threads can branch from this commit (it passed `tsc` and 880 tests on its own). The
    Android shell still knows only `sienna` and `default` for the system bars' colour.
  - `ef4e868` tuner: DADGAD (D2 A2 D3 G3 A3 D4), Open D (D2 A2 D3 F♯3 A3 D4), Open E (E2 B2 E3
    G♯3 B3 E4), Open G (D2 G2 D3 G3 B3 D4), Open C (C2 G2 C3 G3 C4 E4).
  - `772c607` utilities: the docked, resizable panel and the reference notes.
- **The panel.** Docked on the right, full height; `.app` takes a margin of its width
  (`--utilities-dock`) and is a CSS container, and the page's 13 width rules became
  `@container app` queries, so the mixer, top bar, player bar, tab and play-along follow the
  app's width, not the window's. A PostCSS step in `vite.config.ts` copies each as the old
  `@media` rule inside `@supports not (container-type: inline-size)`, and the panel lies over
  the page there (WebKit before Safari 16). The panel is rendered into `<body>` (a portal), out
  of the container. The fix menu's 520 px rule stays a window query.
  - Resizing (`components/utilitiesDock.ts`): 260 px to half the window, the app never under
    360 px; drag the inner edge, or ← → (Shift ×4), Home, End on the focused separator
    (`role="separator"`, `aria-valuenow/min/max`); double-click resets to 336 px. Kept as
    `musicEncoder.utilitiesWidth`; re-clamped when the window or its scrollbar changes. At the
    640 px minimum (625 px without the scrollbar) the panel is 260 to 265 px.
  - It slides in and out with the app (220 ms) when it opens and closes; drags and keys move it
    at once; reduced motion: no slide. Closing stops the metronome, the tuner and a tone at once.
  - Android: unchanged (sheet under 700 px, drawer over the page above), no handle.
- **Reference notes** (`tuner/reference.ts`). The tuning's strings, or in chromatic the 12 notes
  of an octave (select, 1 to 6, default 4, kept). Each is a button "Play E2" (`aria-pressed`
  while it sounds); while listening the nearest string's button is lit. A click plays the note
  at A = 440 (the tuner's `A4_HZ`): exact harmonics (7 under 110 Hz, 5 under 260, else 4, none
  above 6 kHz), 8 ms rise, exponential fall, silent at 2.2 s, peak 0.24; a second click or
  another note fades it in 40 ms. The tuner ignores the microphone (reading cleared, tracker
  reset, no hum learning) while a tone sounds and 300 ms after (`openTuner`'s `muted`). Play,
  closing the panel and the app going out of sight stop it. The tuning select now shows
  whether or not the tuner listens. Six strings go in two rows of three under 320 px of panel.
- **Verified on Windows** (headless Edge 158 on the browser preview, the mock engine's run):
  - `tsc` clean. `vitest`: 902 passed, 1 skipped (81 files, 2 workers). `npm run licenses`
    passes. `vite build`: 13 `@container app` rules, each with its fallback. Rust and the
    engine untouched: `cargo test`, `pytest` and `tauri build` were not run.
  - `scripts/utilities-check.mjs` (new): 142 checks pass in Sienna and Pastel at 1440 and 640,
    light and dark: docked, the app ending at the panel's edge, nothing under it or past the
    window, nothing in the panel wider than it; keys, a 120 px drag, double-click, the width
    after a reload; reduced motion; waveforms and the tab redrawn at their new widths (canvas
    pixels = CSS width), the chord shapes beside it; A4 plays 440 Hz; E2 and E1 rendered
    offline read −0.04 and +0.71 cents on the tuner's detector, start and end at silence with
    no step, A4 stopped at 0.5 s fades with no step; with the microphone hearing A2, all 28
    samples while a tone sounds show nothing, then A2 again; every tuning's buttons.
  - `theme-shots` (both themes, 1440 and 640): all pass (92 and 129 checks), including the new
    "docked beside" checks. `tuner-check`: all 21 pass. `phone-shots` at 390 x 844 and
    750 x 832, both themes: all pass. Settings opens over the docked panel in both themes at
    640 and 1440 (Pastel's dialog has the same 11 px of overflow with or without the panel).
  - Screenshots (git-ignored, in this worktree's `app/screenshots/`): `utilities/<theme>-<width>/`
    (`u01` closed, `u02` open, `u03` widest, `u04`/`u05`/`u06b` mixer at default, widest and
    narrowest, `u06` tab, `u06c` chords, `u07` A4 playing, `u08` Open D listening, `u09` Open G
    with G2 playing, `u10` chromatic), `utilities/settings/`, `theme-<theme>-<width>/`,
    `phone-<theme>-<width>/`, `tuner/`.
  - Commands: `node mock-engine/mock-engine.mjs process package.json --out mock-output/preview
    --json`, then `chords`, `tab --part guitar|bass`, `lyrics`; `npx vite --port 1437`; Edge as
    in `tuner-check.mjs` on port 9333; `node scripts/utilities-check.mjs --url
    "http://localhost:1437/?preview=mock-output/preview" --port 9333 --theme sienna --width 640`.
- **Only a Mac can confirm:** container queries and the docked layout in WKWebView (macOS 12 with
  Safari 15 should get the fallback and the panel over the page; Safari 16.0 to 16.x may still
  apply layout containment to `.app`, which would pin the drop overlay to the app instead of the
  window); the reference tones on macOS audio and their level on a MacBook's speakers; the
  tuner ignoring the tone through a real microphone (here the fake microphone never heard it);
  the drag handle with a trackpad; overlay scrollbars beside the docked panel.
- **Not checked on Android:** the panel stays a sheet or drawer, verified only in the
  browser's Android preview; no APK was built.

## 2026-12-11: the Super Glass theme (branch `theme-super-glass`, from `utilities-v2` at 2e189df)

- **Request:** add Arthur's "Super Glass" design pack (draft 2: nearly clear glass over a
  black-and-white world, one signal colour) as a theme through the registry, light and dark,
  self-contained (other themes were being added on their own branches at the same time).
- **What it is:** `app/src/design/themes/glass.css` (every rule under `[data-theme="glass"]`)
  and one `THEMES` entry, `{ id: "glass", label: "Super Glass", schemes: ["light", "dark"] }`,
  after Pastel in Settings. Dark is the pack's "Black" palette (ink #FFFFFF, signal #FF3D2E),
  light its "White" palette (ink #0A0A0A, signal #C01C11). Panels are glass (the tint at the
  pack's opacity, 50 % dark and 62 % light, frosted 14 px, with the edge highlight from the top
  left and the frit band of shrinking dots on cards and dialogs); buttons are glass capsules
  that swell and squash with the pack's liquid ease; the primary button is the one solid (ink)
  thing; fields and checkboxes are wells; progress is a row of dots; the top and player bars
  float as glass; the Utilities panel is a glass sheet; dialogs rise over a dimmed page.
- **Adapted where the app needs what the pack does not define** (each written at the top of
  the stylesheet): a fixed dot-field scene behind the page for the glass to frost; blur only on
  the surfaces on the page or floating over it (cards, alerts, bars, panel, dialogs, menus,
  pop-overs), tint without blur for glass inside glass, buttons and fields, so a laptop's
  webview has a few blurred layers, not dozens; no liquid edge (the pack's lens is a
  Chromium-only script, and WKWebView drops a backdrop-filter that names one); system fonts
  instead of Geist, Geist Mono and Doto (bundling them touches the licence check, both Tauri
  configs and THIRD_PARTY_NOTICES.md, which this branch was not to change), numbers in the
  mono face; six smoked tints for the parts (the pack has one colour); "in tune" shown by
  shape (the needle's pivot fills, the zone fills) since success is the ink; dialogs rise
  without fading (a fading element cannot frost what is behind it, so it flashed clear).
- **Contrast** (worked out as the pack does: the glass over pure black and pure white behind,
  no credit for the blur): light ground, ink 9.80, soft ink 4.75, error text 4.53; dark
  ground, ink 11.17, soft ink 5.94, the extra muted ink #ADADAD 4.98, error text 4.89; lines
  3.02 and 3.32, the signal 3.04 and 3.17; ink on the six part tints 10.7 to 15.4. Focus is the pack's ink ring between two halos (the ring
  alone on titles that take the focus to be read out).
- **Shared files touched:** `theme.ts` (the entry); three tests that pinned the list of themes
  (`theme.test.ts`, which also used "glass" as its example of an unknown id; `sienna.test.ts`;
  `settings.test.tsx`), now checking Sienna then Pastel first; the Android shell
  (`MainActivity.kt`: `setTheme` accepts "glass", `paintPaper` picks `paper_glass`, #F2F2F0
  light and #000000 night in `colors.xml`) and the comment in `mobile/android.ts`.
- **Verified on Windows** (headless Edge 158 on the browser preview, mock engine run reused from
  the utilities-v2 worktree; `node_modules` and `mock-output` linked from there, not copied):
  - `npm run typecheck` clean; `npx vitest run --maxWorkers=2`: 902 passed, 1 skipped
    (81 files), including the registry's scoping test.
  - `theme-shots --theme glass`: all 92 checks pass at 1440 and at 640, light and dark.
    `utilities-check --theme glass`: all 142 pass at 1440 and 640 (Edge with the tuner's
    generated WAV as its microphone). `phone-shots --theme glass` at 390 x 844 and 750 x 832,
    light and dark: all pass (21, 20, 21, 20). One earlier light 390 run failed once on the
    close button measuring under 44 px and passed on the next two runs (likely caught mid
    squash/swell animation).
  - Fixed after looking at the screenshots: the Fix menu ran 18 px past a 640 px window (the
    pack's smaller buttons put Fix further right; under 720 px of app it now spans the app, as
    the base does on a phone); on the phone the top bar's glass covered the whole page (the
    phone makes the bar static); the dialog showed the page sharp behind it during its fade;
    dark halos behind focused titles; text peeking above the floating top bar; the dot meter
    cut mid-dot.
  - Screenshots (git-ignored, in this worktree's `app/screenshots/`): `theme-glass/`,
    `theme-glass-640/`, `utilities/glass-1440/`, `utilities/glass-640/`,
    `phone-glass-<390|750>-<light|dark>/`, with each run's log beside them.
- **Only a Mac can confirm:** how smooth the blurred layers are in WKWebView while scrolling the
  mixer, playing (the waveforms move under the floating player bar) and dragging the Utilities
  panel; that WebKit draws the frit, the highlights and the `-webkit-backdrop-filter` as Edge
  does; the system fonts (SF Pro and SF Mono) in place of Geist; the glass on a Retina screen.
  Not checked: Windows high contrast and the reduced-transparency and more-contrast fallbacks
  (written, not looked at); the Android build (no APK was built, the Kotlin change is
  untested); a real track (the mock engine's tones only).

## 2026-12-11: Analog-Digital, a third theme (branch `theme-analog-digital`, from `utilities-v2` at 2e189df)

- **Arthur's request:** add the "Analog-Digital" design pack (draft 3, Signal palette) as a theme,
  following `docs/THEMES.md`, light and dark, text at WCAG AA. Three other themes were added in
  parallel on their own branches.
- **Commits** (local only, nothing pushed, tagged or released):
  - `2c61388` fonts: Host Grotesk, Azeret Mono and Bitcount Grid Single from google/fonts at
    `97b86ff`, shipped as the unmodified TTFs (414 KB; no WOFF2 compressor at hand, and no new
    Python environment was made for one), with their OFL texts in both Tauri configs, rows in
    `THIRD_PARTY_NOTICES.md` and `FONTS` entries in `scripts/licenses.mjs`. The theme declares
    them itself, so `fonts.css` is untouched and other themes never load them. Bitcount Prop
    Single was left out: the app has no heading of 40 px or more, the pack's minimum for dots.
  - `2790310` theme: `design/themes/analog-digital.css` and one `THEMES` entry
    (`analog-digital`, "Analog-Digital", light and dark). The pack's Signal tokens as `--ad-*`,
    the app's tokens pointed at them, and the components: flat surfaces with hairline edges,
    mono caps pill buttons (ink-filled primary), sunken fields, a 2 px ink focus ring, 20 px
    checkboxes, tick-scale sliders with an accent needle and an ink knob, a dot meter for
    progress, mono badges, the top bar on a short tick scale and the player bar hanging one, film
    grain at 4 %, a lamp (accent dot) on pressed toggles, the open Utilities button, the sounding
    reference note and the brand, and the tuner's note as a Bitcount readout over its unlit dots
    with an accent needle. Not in the pack and derived: six pale part fills of one lightness
    (OKLCH L 0.915 C 0.04; dark L 0.235 C 0.05) with hatches 45 %/40 % towards ink, faint status
    washes, a selection wash; info is ink-soft on the sunken well (Signal has no info colour).
    `analog-digital.test.ts` measures them all in both grounds (text 4.5:1, lines, focus and
    accent 3:1). `theme.test.ts` and `sienna.test.ts` now check that Sienna and Pastel come
    first, not that they are the only two themes. At an app width under 420 px small buttons
    tighten and the player bar's stay on one line (mono caps had wrapped "Set A").
  - this commit: the Android shell knows `analog-digital` (`setTheme`, `paintPaper`,
    `paper_analog_digital` #F1F0EC / night #0D0D0C), and this entry.
- **Verified on Windows** (headless Edge 158, the browser preview on the mock run):
  - `npm run typecheck` clean; `npx vitest run` (2 workers): 921 passed, 1 skipped, 82 files;
    `npm run licenses`: 6 fonts, each with its OFL text shipped.
  - `theme-shots --theme analog-digital` at 1440 and 640: all checks pass.
    `utilities-check` at 1440: all pass; at 640 one run failed the slide-in sample (x 0 instead
    of mid-slide), the rerun and a Sienna control both passed: a timing flake, not the theme.
    `phone-shots` at 390 x 844 and 750 x 832, light and dark: all pass.
  - Looked at the shots: mixer, tab, chords, settings, dialogs, Utilities and tuner in both
    grounds. Fixed the wrapped "Set A / Set B" at 640 with the panel open.
  - Screenshots (git-ignored, `app/screenshots/`): `theme-analog-digital/`,
    `theme-analog-digital-640/`, `utilities/analog-digital-1440/`, `utilities/analog-digital-640/`,
    `phone-analog-digital-{390,750}-{light,dark}/`.
- **Only a Mac can confirm:** the TTF variable fonts (Bitcount's `ELSH` axis and dot weight) in
  WKWebView; `backdrop-filter` on the top bar, player bar and dialog backdrop in Safari; the
  sliders' needle thumb (only `::-webkit-slider-*` is styled, as before); the grain overlay's
  cost when scrolling on a Retina screen; how the unlit-dot grid lines up with the lit dots at
  Retina scaling.
- **Not checked:** an Android APK (only the browser's phone layout); Windows high contrast
  (rules written, not looked at); `tauri build` and `cargo` (not run).

## 2026-12-11: Ultramarine, a theme from the Digital Pixelated pack (branch `theme-ultramarine`, from `utilities-v2` at 2e189df)

- **The request:** add the pack's Ultramarine palette as a theme through the registry
  (`docs/THEMES.md`). Three other themes were being added in parallel on their own branches, so
  this change is kept to its own files plus the few shared lines the guide requires.
- **The source:** the "Digital Pixelated" design pack, palette Ultramarine (draft 1,
  2026-12-05: `DESIGN.md`, `tokens.css`, `preview.html`). It lives outside the repository and is
  not copied into it.
- **What it looks like.**
  - A cool off-white screen and near-black ink. Ultramarine marks actions, links and anything
    selected. Lime is used only for highlights (marked words, the Beta label, text selection).
    The keyboard focus ring is a square magenta 3 px ring, used for nothing else.
  - Every box (cards, alerts, dialogs, buttons, fields, checkboxes, pills) has corners cut as a
    two-step pixel staircase, drawn with the pack's background stack. Buttons sit on a
    one-pixel shadow of blue dots and drop into it when pressed. The dialog has a two-pixel dot
    shadow over a checker-dimmed page and draws in from the top in four frames.
  - What is on (a preset in force, the panel open, a reference note sounding) gets the pack's
    selection handles: a tint fill, an ultramarine edge, four square handles in the corners,
    and bold text.
  - Dividers and the mixer's row separators are dotted lines. Progress is drawn as whole cells.
    Sliders are a sunken track with a square knob. Motion moves in steps, never a glide.
  - **Type.** Doto, a dot-matrix face, is used only for h1 and h2 (28 px panel titles and up)
    and the tuner's big note. Labels, buttons and pills use Martian Mono at 87.5 % width.
    Everything that is read uses Atkinson Hyperlegible Next: body text, fields, times, lyrics,
    and the tab and chord canvases, which read it as `--font-hand`. A test holds the
    dot-matrix face to those three places.
  - **Dark.** The pack defines only a light ground for this palette, so the dark one is ours. It
    keeps the same roles on a near-black blue screen, with a lighter ultramarine (#8F92FF) for
    actions and links, the same lime, a lighter focus pink (#FF5C9A) and lighter status colours.
    Settings > Appearance switches it like the other themes.
  - **The six parts' colours** are not in the pack. They are six pale fills (rose, apricot,
    blue, ultramarine, green, lime) that ink and muted ink read on, each with a deeper hatch.
- **Files.**
  - `app/src/design/themes/ultramarine.css`: A, the pack's tokens as `--um-*`, light and dark;
    B, the app's tokens pointed at them; C, the components (stepped box, dithered shadow,
    handles, fields, checks, sliders, pills, progress, the split pill, the Utilities panel and
    its docked edge, the phone's sheet, the tuner gauge, forced colours).
  - The dithered shadow is a CSS mask of 3 px cells on `::after`, not the pack's SVG filter:
    the filter needs markup in the page, which a theme file cannot add.
  - One entry in `THEMES` (`ultramarine`, light and dark).
  - `themes/ultramarine.test.ts`: the light ground equals the pack's palette value for value,
    and the status backgrounds equal its 13 % mix. In both grounds every text colour is at least
    4.5:1 on paper, surface, wells and tint; edges, focus and primary at least 3:1. Ink and each
    status colour are at least 4.5:1 on that status's background. The six part fills keep ink,
    soft and muted ink at 4.5:1 and line and focus at 3:1, and stay distinct. The test also
    checks that nothing is loaded from the network, and where the dot-matrix face is used.
- **Fonts.** Doto, Martian Mono and Atkinson Hyperlegible Next (upright only), all SIL OFL 1.1
  with no Reserved Font Name.
  - Source: google/fonts at `97b86ff`. Compressed to WOFF2 with wawoff2 2.0.1 (fontTools was not
    installed; nothing subset). 8.8, 63 and 48 KB.
  - Declared with `@font-face` in the theme's own stylesheet, so no other theme reads them.
  - Their OFL texts are in `fonts/`, shipped by both Tauri configs, listed in `licenses.mjs` and
    `THIRD_PARTY_NOTICES.md`. `fonts/README.md` gives the source and WOFF2 SHA-256 of each.
- **Shared files touched**, each by a line or a row: `theme.ts` (the entry);
  `theme.test.ts`, `sienna.test.ts` and `settings.test.tsx` (the list of themes they expect);
  `licenses.mjs` and `licenses.test.mjs` (three fonts); both Tauri configs (three licences);
  `THIRD_PARTY_NOTICES.md` (three rows); `fonts/README.md` (a section).
- **Android.** The system bars' colour: `paper_ultramarine` in `res/values*/colors.xml` (#F2F1EC,
  #111219 at night). `MainActivity.kt` accepts `ultramarine` in `setTheme` and paints that paper.
  Not changed, and now out of date: the sentences in `docs/THEMES.md` and `mobile/android.ts`
  that say the shell knows only `sienna` and `default`.
- **Found and fixed while looking at the screenshots:**
  - A checked radio lost its edge: the base's dark fill and inset ring covered the stepped box.
  - The 24 px dot-matrix panel titles were thin, so h2 is 28 px in this theme.
  - On the phone the Utilities sheet kept its rounded top corners, and its edge line was on the
    left. It is now square, with the line along the top.
  - Muted ink on the dark "other" part measured 4.43:1. The fill was darkened to 4.86:1.
- **Verified on Windows** (headless Edge 158 on the browser preview, Vite on port 1461, the mock
  run reused from `utilities-v2` through a junction, as was `node_modules`):
  - `tsc` clean. `vitest` (2 workers): 919 passed, 1 skipped (82 files), including the
    registry's scoping test and the new contrast tests. `npm run licenses` passes: "6 fonts, each
    with its OFL text shipped".
  - `theme-shots --theme ultramarine`: every check passes at 1440 and 640, 92 checks each.
  - `utilities-check`: every check passes at 1440 and 640, 142 checks each.
  - `phone-shots`: every check passes at 390 x 844 (21) and 750 x 832 (20), light and dark.
  - Screenshots (git-ignored, in this worktree's `app/screenshots/`): `theme-ultramarine-1440/`,
    `theme-ultramarine-640/`, `utilities/ultramarine-1440/`, `utilities/ultramarine-640/`,
    `phone-ultramarine-{390,750}-{light,dark}/`.
  - Not run: `cargo test`, `tauri build` and the Android build. No Rust changed. The Kotlin was
    not compiled.
- **Only a Mac can confirm:** the three fonts in WKWebView, in particular Martian Mono's width
  axis (`font-stretch: 87.5%`) and Doto's `ROND` axis. Also the stepped boxes'
  `calc()`/`max()`/`min()` background sizes and the masks of the dot shadow (`-webkit-mask` is
  set) in Safari 15 and 16. Also the `repeating-conic-gradient` backdrop.
- **Not checked on Android:** the system bars in Ultramarine's paper on a device (the Kotlin
  change was not compiled or run); the theme in Android's WebView beyond the desktop Chromium
  stand-in.

## 2026-12-11: Tube Amp, a warm valve-amplifier theme (branch `theme-tube-amp`, from `utilities-v2` at 2e189df)

- **Arthur's request:** "something a bit more music oriented, warm, tube amp vibe". There was no
  design pack, so this is an original design that copies no maker's trade dress. One of four
  themes added in parallel on their own branches.
- **Commits** (local only, nothing pushed, tagged or released):
  - `f47acb1` theme: `design/themes/tube-amp.css` and the entry
    `{ id: "tube-amp", label: "Tube Amp", schemes: ["light", "dark"] }` after Pastel.
    `themes/tube-amp.test.ts` measures contrast in both grounds. `themes/tube-amp.md` is the
    design note (palette, choices, fonts). `theme.test.ts` and `sienna.test.ts` now check the
    first two entries instead of the whole list, so a theme can be added after them. Every
    theme branch needs that same one-line change.
  - `6d359d6` android: `paper_tube_amp` in `colors.xml`, day and night, and `"tube-amp"` in
    `MainActivity`'s new `SHELL_THEMES` set.
- **The look.** Light is a cream control panel with dark brown printing. Dark is the brown
  cabinet covering at night, with cream lettering. Amber, the colour of valves and pilot lights,
  marks what is on. Cards are raised panels with a thin straight edge. Buttons are bakelite plates
  lit from above, with round knobs for icon buttons. The divider is the cabinet's piping. The
  page has a faint grille-cloth weave (an SVG data URI). Slider handles are knobs with a pointer.
  A ticked box is a lit amber jewel. The tuner's gauge is a backlit cream meter face in both
  grounds, with a dark needle, a brass pivot, green when in tune and a red flat or sharp sign.
  The fonts are the bundled Geologica (sharpness 0) and Spline Sans Mono (figures), so no new
  font or licence ships.
- **Verified on Windows** (headless Edge 158 on the browser preview, the mock engine's run):
  - `tsc` clean. `vitest`: 920 passed, 1 skipped (82 files, 2 workers), including the
    registry's scoping test, `colourLiterals` and `tube-amp.test.ts` (18 tests).
    `npm run licenses` exits 0.
  - `theme-shots --theme tube-amp` at 1440 and 640: all checks pass. `utilities-check` at 1440
    and 640: all checks pass (142 at 1440) with `tuner-check --make-wav` as the fake microphone.
    Without that file, the 3 microphone checks fail, as expected. `phone-shots` at 390 x 844 and
    750 x 832, light and dark: all pass. I looked at the screenshots: mixer, tab, chords, lyrics,
    dialogs, Settings, Utilities, tuner and focus ring. I changed two things after looking: the
    reference-note buttons went back to Geologica (the mono face spaced "D 2" apart), and the
    radio's amber dot is now centred and larger.
  - Screenshots (git-ignored, in this worktree's `app/screenshots/`): `theme-tube-amp/`,
    `theme-tube-amp-640/`, `utilities/tube-amp-1440/`, `utilities/tube-amp-640/`,
    `phone-tube-amp-<390|750>-<light|dark>/`.
  - Not run: `cargo`, the Android build (Kotlin untouched by any compiler here), `tauri build`.
- **Only a Mac can confirm:** WKWebView drawing `color-mix()` (Safari 16.2 and later; older
  WebKit drops the declarations that use it: the scrim, the plates' sheen and the glows, not
  the colours themselves), the knob's `-webkit-slider-thumb` gradient layers, the grille weave
  on a Retina screen, and Geologica's `SHRP` axis at 0 in WebKit.

## 2026-12-11: all six themes on one branch (branch `themes-all`, from `utilities-v2` with `theme-super-glass` merged at 4f7f44c)

- **Request:** merge `theme-analog-digital`, `theme-ultramarine` and `theme-tube-amp` (each built
  from `utilities-v2` in parallel) into `themes-all`, keeping every theme, then check the whole
  set for real.
- **Commits** (local only, nothing pushed, tagged or released): `e26016d` merge
  theme-analog-digital, `d63df18` merge theme-ultramarine, `c7ffac1` merge theme-tube-amp,
  `03604c3` Super Glass's figures back in the mono face, `9c2c1b7` THEMES.md.
- **Conflicts**, all additive, resolved by keeping both sides: `THEMES` (Sienna Grit, Pastel
  Hand-Drawn, Super Glass, Analog-Digital, Ultramarine, Tube Amp, in that order), `theme.test.ts`,
  `sienna.test.ts`, `android.ts`, `colors.xml` day and night (five papers besides Sienna's),
  `MainActivity.kt` (Tube Amp's `SHELL_THEMES` set, now holding all six ids), and for the fonts
  `THIRD_PARTY_NOTICES.md`, `licenses.mjs` and its test, both Tauri configs and `fonts/README.md`.
  The log entries above stay in merge order (all four are dated 2026-12-11).
- **Found and fixed:**
  - `settings.test.tsx` merged without a conflict into a wrong state (Ultramarine's row under
    a `slice(0, 2)`), and its pattern `\w+` skipped hyphenated ids. It now checks every
    theme of the registry in order (in the Ultramarine merge commit).
  - Super Glass named "Doto" first in the stack for its small figures, meaning to fall back to
    its mono face. Once Ultramarine bundled a Doto, `@font-face` (which no `data-theme` scopes)
    drew Glass's 11 px dB values, time, Hz and BPM in dots. Glass now names the mono face
    only, and `theme.test.ts` fails if any theme names a family that only another theme
    bundles (checked: it fails on the old `glass.css`).
- **Checks run (measured, Windows, Edge 158 through the browser preview):**
  - `npm run typecheck`: clean. `vitest run --maxWorkers=4`: 957 passed, 1 skipped (84 files).
    `npm run build`: built. `npm run licenses`: 9 fonts, each with its OFL text shipped. I read
    the nine licence files myself: each is SIL OFL 1.1 with no Reserved Font Name, and each font
    is in the notices and in both Tauri configs.
  - `theme-shots.mjs` for each of the six themes at 1440 and at 640 px, light and dark, the
    Utilities panel included (screens 17 and 18): every check passes (92 each, 129 for Pastel,
    which also checks its pencil outlines). The first Sienna run had 6 failures (canvases not
    redrawn after a switch, a focus check). They went away once Edge was started with
    `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding
    --disable-background-timer-throttling`: Edge throttles a window that other windows cover.
  - A switching check written for this merge (not committed; a copy is in
    `app/screenshots/themes-all/_checks/`). For every theme, light and dark, it loads the page
    fresh in each of the other five, picks the theme in Settings with a real click while the
    Utilities panel is open, then compares about 20 computed properties of 12 elements against
    a fresh load of that theme. The properties include fonts, backdrop-filter, border-image,
    box-shadow, clip-path, mask and pseudo-elements. It also checks that no pencil outline is
    left inline, and that the choice is still there after a reload. Result: 332 ok, 0 failed.
    Each theme also draws differently from every other.
  - I looked at the screenshots of the Utilities panel, Settings and the tab for all six themes
    in both grounds.
- **Screenshots** (git-ignored): `app/screenshots/themes-all/<theme>/` and `<theme>-640/`.
- **Not verified:** no APK was built and the Kotlin merge was not compiled. `cargo` and
  `tauri build` were not run. Real tracks were not used, only the mock engine's tones. The
  phone layout (`phone-shots.mjs`) was not run on the merged branch.
- **Only a Mac can confirm** what each theme's own entry lists. In short: WKWebView's
  backdrop-filter and blur performance (Super Glass); `color-mix()` and the slider-thumb layers
  (Tube Amp); variable-font axes in WebKit (Bitcount's dot shape, Doto's roundness, Martian Mono's
  width, Geologica's sharpness); the TTF fonts of Analog-Digital in WebKit; container queries and
  the docked Utilities panel in older Safari.

## 2026-12-12: v0.5.0-beta.4 released (pre-release, from `themes-all`)

- Arthur said go ahead. `themes-all` (Utilities v2, open tunings, six themes) got the version bump
  in `9af8edb`, was pushed to `nightly` (fast-forward from 9e11af9; the Gmail base 7d8ecaa is not
  an ancestor) and tagged `v0.5.0-beta.4`. Notes: `docs/releases/v0.5.0-beta.4.md`.
- Before the push: `npm run typecheck` clean, `vitest run --maxWorkers=2` 957 passed, 1 skipped.
- Release run 48943193988: tests on macOS and Windows, the Apple Silicon .dmg (22.8 MB) and the
  Windows installer all succeeded, no retry needed. Published as a pre-release, not Latest; the
  .dmg link answers 200.
- Not checked: the Mac look and sound (see the release notes); Android was not rebuilt.

## 2026-12-12: stem lanes per theme, Tube Amp redrawn, a tuner signal dot (branch `themes-polish`, from `nightly` at 34fd8f7)

- **Request:** (1) the mixer's stem lanes looked the same in every theme ("not super super
  fitting" in Analog-Digital): make the chips, dot, fader, waveform, playhead and rows belong to
  each theme, keep Sienna Grit and Pastel as they are, keep the parts apart with enough contrast
  in every theme and ground; (2) redraw Tube Amp, "too hand-drawn" and too close to Sienna Grit,
  towards "a crisp, warm, Apple GarageBand style look" (a direction, nothing copied); (3) a small
  dot in the tuner that shows it hears the microphone before a note locks.
- **Commits** (local only, nothing pushed, tagged or released): `78c06cd` tuner signal dot,
  `7b92f6e` stem lanes per theme, `26d80bc` Tube Amp redrawn, then the docs commit with this
  entry. Each of the first three was tested on its own in a temporary worktree (the relevant
  test files; the lanes commit counts the old Tube Amp as a pencil theme until the next one).
- **Lanes:** the waveform canvas reads `--wave-*` tokens from the theme's `.waveform-wrap`
  (`waveformPaint.ts`): contour with or without wobble, bars, or LED cells; fill, edge gradient,
  line, sheen, centre line; how played audio and a silent part look. Rows expose `--deep`, the
  part's strong colour. Glass: an even contour through a glass gradient, a lens playhead.
  Analog-Digital: thin bars in a sunken well with graticule ticks, a pointer playhead, square
  lamps. Ultramarine: LED cells, dithered until played. Tube Amp: coloured regions, a crisp
  gradient waveform, an amber playhead. Sienna and Pastel set nothing and draw as before (looked
  at side by side with the shots taken before the change). A `crisp` registry flag drops the
  icons' and start drawing's wobble in the four crisp themes.
- **Tube Amp:** a warm studio console: ivory panels on warm aluminium (light), walnut and
  leather (dark), brushed-metal or walnut bars, glossy buttons, amber glow, turned-metal knobs and
  fader caps, an amber LCD for the time and the note. No textures, offsets or rotation. Type is
  the system stack (SF Pro / SF Mono on a Mac), so no font was added and none of the bundled
  ones is named. Android bar colours `#E8E3DB` / `#171310`. Notes: `tube-amp.md`.
- **Signal dot:** a ring, then half lit, then lit with a pulse (a wider halo when loud); rises
  at once, steps down every 150 ms. Steady under reduced motion; `aria-hidden`; a border and
  `Highlight` in forced colours.
- **Found and fixed:** before the first playhead frame, the played overlay covered the whole
  lane. `theme-shots.mjs` compared a canvas by its most common colour, exactly: Chromium redraws
  a canvas on the CPU once a script has read it back (a probe showed it in Sienna too), and on
  Super Glass's 1.25 px line and Tube Amp's gradient that moved the measure by up to 10 levels
  after a light-dark-light round trip, although the pixels differ by 1 level when no readback
  intervenes. It now uses a coverage-weighted mean colour, within 8 levels.
- **Checks run (measured, Windows, Edge 158 headless with the flags of the 2026-12-11 entry plus
  a fake microphone playing `tuner-check.mjs`'s tone):**
  - `npm run typecheck` clean; `vitest run --maxWorkers=2` 1022 passed, 1 skipped (85 files;
    957 at beta.4). New: `stemLanes.test.ts` (every theme and ground: waveform colours at 3:1 on
    the card and the well, Tube Amp's on its own region too, six parts apart in OKLab, at most two
    close pairs under simulated protan, deutan or tritan vision), `waveformPaint.test.ts`, bar and
    cell geometry, six signal-dot tests, new Tube Amp contrast tests (LCD figures 7:1).
    `npm run build` built. `npm run licenses` 9 fonts, exit 0.
  - `theme-shots.mjs` for all six themes, light and dark, at 1440 and 640 px: every check passes
    (92 each, 129 for Pastel).
  - I looked at the lanes in every theme and ground, Tube Amp's whole UI at both widths, and the
    Utilities panel with the tuner listening in all six themes (the dot lit in each).
- **Screenshots** (git-ignored): `app/screenshots/themes-polish/<theme>-1440/` and
  `<theme>-640/` with a log beside each, `before/`, `iter1/`, `iter2/` (lane close-ups) and
  `tuner-signal/`.
- **Not verified:** no APK was built and Kotlin was not compiled (only `colors.xml` changed);
  `cargo` and `tauri build` were not run; the phone layout (`phone-shots.mjs`) was not run; only
  the mock engine's tones, no real tracks.
- **Only a Mac can confirm:** how WKWebView resolves `color-mix()` through the canvas's computed
  colour (the lanes of Glass and Tube Amp use it); `-apple-system` and `ui-monospace` in Tube
  Amp; the `-webkit-slider-thumb` fader caps and conic-gradient knobs; Glass's backdrop blur over
  the new lanes; the signal dot with a real microphone and a real guitar.

## 2026-12-12: v0.5.0-beta.5 released (Latest, from `themes-polish`)

- `themes-polish` (themed stem lanes, Tube Amp redrawn as a crisp studio console, a tuner signal
  dot) got the version bump in `d85d692`, was pushed to `nightly` (fast-forward from 34fd8f7; the
  Gmail base 7d8ecaa is not an ancestor) and tagged `v0.5.0-beta.5`. Notes:
  `docs/releases/v0.5.0-beta.5.md`.
- Before the push: `npm run typecheck` clean, `npx vitest run --maxWorkers=2` 1022 passed,
  1 skipped. Screenshots reviewed: Tube Amp mixer light/dark, Glass mixer dark, Tube Amp Utilities
  panel, tuner signal strip for all six themes.
- Release run 48951820123: tests on macOS and Windows, the Apple Silicon .dmg (22.8 MB) and the
  Windows installer all succeeded. GitHub won't mark a pre-release as Latest, so beta.5 was
  published as a full release marked Latest (as beta.3 was); `/releases/latest` now points to it
  and the .dmg link answers 200.
- Not checked: the Mac look (see the release notes) and the signal dot with a real microphone;
  Android was not rebuilt.

## 2026-12-14 — Nightly fixes after the beta.5 audit

Started clean at `562f157a9f2a6d0ee71a2396588ea99b2057d3d4`. Checked with
`git rev-parse HEAD`, `git status --short` and `git diff --name-only v0.5.0-beta.5 HEAD`.
Only this log differed from the tag. The fixes target `nightly` with no release or version bump.

### Findings, changes and evidence

- **P0 · First install on Apple Silicon.** Set the bundle minimum, FFmpeg deployment target,
  native setup check, developer installer, documentation and release workflow to macOS 14.0.
  `engine/scripts/check_macos.py` checks the pins and dry-runs the frozen CPU group in CI.
  With uv 0.13.9, from `engine`, set `MACOSX_DEPLOYMENT_TARGET` in turn to 12.0, 13.0
  and 14.0 and run `uv sync --dry-run --offline --no-install-project --no-default-groups --group cpu --frozen --python 3.12 --python-platform aarch64-apple-darwin`.
  12 and 13 failed with exit 2 at torch 2.14.1. 14 resolved 63 packages, exit 0.
  The locked ARM64 ONNX Runtime wheel also targets 14. `UV_OFFLINE=1 python engine/scripts/check_macos.py`
  passed on Windows. This establishes wheel availability only.
- **P0 · Wrong chord under the fingers.** `PlayAlong.tsx`, `ChordTools.tsx`, `ChordDiagrams.tsx`
  and `chordShapes.ts` use the corrected audio or sheet line, including above lyrics. The
  editor converts shapes back to concert pitch, queues saves in order and resets its picker
  when the selection changes. Shift the root and slash bass together, omit unsupported
  inversions. Covered by `playalong.test.tsx` and `chordShapes.test.ts`. In the running
  preview Am x02210 became Gm 355333 with capo 2. A correction at 2.35 s to D appeared
  above the words and on the diagram, then as E after removing the capo.
- **P1 · Empty or misleading guitar tabs.** `playalong/tab.py` considers both presence and
  energy. A missing or weak dedicated part can use Other, or summed parts when Piano
  dominates. Auto guards fallback audio against sustained pads and suppresses near-silent
  absent Guitar. These are heuristics. Manual Guitar, Other and All parts bypass the guard.
  Wired through CLI, desktop, Android, mock and the tab source selector with Rebuild.
  `test_playalong.py` checks sources, pad rejection, re-generation and failed replacement.
  See the paired runs below, including the Auto regression.
- **P1 · Damaged drafts.** Nested instrument, statistics, note, beat and duration checks in
  `playalong.rs` and `state.ts` cover loads and job completion. A bad tab is isolated from
  the rest of the song. Before atomic replacement, `tab.py` saves an unreadable draft as
  a unique sibling .bak or fails without replacing it. Tested incomplete and malformed
  objects in the reducer and component suites and original bytes in the engine.
- **P1 · Practice loss.** `practiceStore.ts` serializes writes, retains failed snapshots per
  track, saves the newest state after an in-flight save and supports Retry. Unreadable
  practice data is left alone. The native close gate waits for the right attempt and asks
  before discarding on failure or timeout. `practiceStore.test.ts` covers ordering, refusal,
  retry and reopen. Native gate tests await Cargo.
- **P1 · Export hangs and different device rates.** `ExportPanel.tsx`, `usePlayer.ts`,
  `exportFlow.ts`, `api.ts` and the pitch worker use the same playable parts at either
  device rate, surface failed reads and worker errors, cancel during read/render/write,
  ignore superseded reads and abort unfinished output. A changed part counts as loaded
  only after replacement succeeds. Export describes a full track from the parts, independent
  of loop and Original. Covered by export flow and worker tests and the browser checks below.
- **P1 · Old notation after repair.** Repair, undo and reset stamp a fresh stem revision.
  `common.py`, the notation writers, section inputs, native loader and keyed PlayAlong
  view reject mismatched derived results, including legacy edited runs. Practice data,
  manual chord edits and original sheet text remain separate. Engine tests check the
  revision and phone parity. Native tests cover old and new manifests.
- **P2 · Playability and timing.** `fretting.py` considers ringing strings and stretch
  across attacks, choosing another string when possible and ending conflicting sustains
  when necessary. E4/F4 and E2/F2 fixtures cover both paths. `playhead.ts` converts the
  60 ms visual lead to song time at playback speed and wraps it at B. Covered by
  `playhead.test.ts`. No measured hardware latency claim.
- **P2 · Interaction and privacy.** Tab and drum timelines have keyboard seeking, focus
  and accessible values. Kept room for the track name, used the Mac paste shortcut and
  exposed model licence information to screen readers and on hover. Automatic LRCLIB queries require
  opt-in in Settings. Activity logs strip HTTP(S) links on write and report export.
  Track names may remain. Component and settings tests, preview keyboard check and
  native redaction tests cover these changes to different degrees.
- **P2 · Library, metadata and reporting.** `library.rs` adds three 16 KiB content samples
  hashed with SHA-256 to file metadata. This reduces collisions, but cannot distinguish
  changes outside the samples. Older unsampled entries remain available in the library
  and may need manual opening. The decoder keeps selected local tags, the library and
  lyrics form consume artist/title, and the pipeline publishes atomic manifests with total
  time including chord precomputation. See decode, pipeline and native library tests.
- **P2 · Documentation and test coverage.** Updated the READMEs and engine contract for
  FLAC, one undo on new runs, older WAV runs, the chord default, setup, export, privacy and
  evaluation scope. The harder remix subset was selected using both models, so its margin
  is exploratory. Recomputing pooled v3 RWC scores from saved results gave 0.7806/0.5959
  versus 0.782/0.597 previously quoted. No fresh corpus evaluation. CI now tests pull
  requests without packaging, includes the beta practice flags and runs Rust workspace tests.

### Paired end-to-end tab evaluation

Windows CPU, Python 3.12, torch 2.14.1, shipping weights, 12 s generated fixtures.
Each mix went through one real separation, then both tab implementations read the exact
same stored parts. This controls separator variation. The audited riff reused its existing
Demucs run. The reference row supplies true parts directly. No training, user audio or
model files in the changes. No annotated held-out real songs found locally in the project
or evaluation resources. These are development checks. Source thresholds were informed
by these fixtures. They cannot establish accuracy on real bands.

Run `python engine/eval/eval_tab_source.py riff <fresh-run> --separate --model htdemucs_6s`
for a single new case. Use `bs_roformer_sw` for SW or replace the separation flags with
`--present` for the reference riff. Re-score with
`python engine/eval/eval_tab_source.py riff <same-run>`, first with the audited snapshot's
`engine/src` on PYTHONPATH and then the changed source. Use the same evaluator throughout.
Each invocation replaces only the scratch tab on an existing run. Set `--source mix`,
`--source other` or `--source guitar` on the changed engine to force a choice.

`eval_playalong.note_scores` matches exact MIDI pitch and onset within 50 ms one-to-one.
Each score below is **hits / extras / misses / F1**. A dash means no true notes.
HT Demucs 6 is the default on Apple Silicon and CPU. SW is the NVIDIA default.
Both ran here on CPU. Auto is used unless labelled otherwise.

| Separator | Fixture | True notes | 562f157 | Local | Local input |
|---|---|---:|---|---|---|
| HT Demucs 6 | riff 17, original failure | 26 | 0 / 4 / 26 / 0 | 26 / 5 / 0 / .9123 | Other |
| HT Demucs 6 | rhythm 47, bass and drums | 0 | 0 / 4 / 0 / — | 0 / 0 / 0 / — | quiet Guitar suppressed |
| HT Demucs 6 | pad 51, no guitar | 0 | 0 / 60 / 0 / — | 0 / 0 / 0 / — | Other gated |
| HT Demucs 6 | lead 83, soft clipping | 26 | 14 / 14 / 12 / .5185 | 24 / 5 / 2 / .8727 | All parts |
| HT Demucs 6 | poly 29, polyphonic | 41 | 3 / 1 / 38 / .1333 | 40 / 29 / 1 / .7273 | All parts |
| HT Demucs 6 | strum 73, full band with sevenths | 30 | 0 / 8 / 30 / 0 | 14 / 38 / 16 / .3415 | Other |
| HT Demucs 6 | power 93, overdriven fifths | 48 | 10 / 12 / 38 / .2857 | 46 / 4 / 2 / .9388 | All parts |
| BS-RoFormer SW | riff 17 | 26 | 0 / 0 / 26 / 0 | 23 / 16 / 3 / .7077 | Other |
| BS-RoFormer SW | pad 51, no guitar | 0 | 0 / 0 / 0 / — | 0 / 0 / 0 / — | gated |
| BS-RoFormer SW | power 93 | 48 | 1 / 2 / 47 / .0392 | 0 / 0 / 48 / 0 | quiet Guitar suppressed |
| BS-RoFormer SW | power 93, forced | 48 | 1 / 2 / 47 / .0392 | 46 / 4 / 2 / .9388 | All parts |
| True stems | riff 17, present Guitar | 26 | 26 / 0 / 0 / 1 | 26 / 0 / 0 / 1 | Guitar |

- **Regression and limits.** SW put 98.66% of power fixture energy in Bass. Auto lost
  the one former hit. Deliberately avoided automatically treating a bass-dominated track as
  guitar. Manual All parts recovers 46 notes. The strum still has 38 extras, and poly has
  29. An earlier ungated SW pad fallback produced 66 extras. Sustained guitar can also be
  gated out and keyboards can still pass. Tabs remain drafts.
- **Fingering.** Only power has known strings and frets. Exact position hits rose from
  7 to 28 of 48 on Demucs. SW stayed at 0 on Auto and reached 28 of 48 with All parts.
  No emitted note violated tuning plus fret or fret bounds. Same-string overlaps fell
  from 6 to 0 on true stems and 3 to 0 on the Demucs pad. All other rows had zero.
  These checks do not establish a player's actual fingering, comfortable stretches or
  correct note lengths.
- **Regeneration.** Against the same Demucs riff, forcing Guitar gave 0 hits and 4 extras,
  All parts 26 and 19, Other 26 and 5, and returning to Auto 26 and 5. All parts on
  the strum gave 12 hits and 44 extras. A universal mix fallback would be worse there.
  Also called the real CLI entry point with `tab <same-run> --part guitar --source <source> --json`
  for guitar, mix, other and auto in sequence. All four returned 0 and the files contained
  4, 45, 31 and 31 notes respectively.

### Verification and open checks

- In an isolated app copy, `npm run typecheck` passed and
  `npm test -- --maxWorkers=2 --reporter=dot` passed 1,035 with one skip.
  `VITE_PRACTICE_MEMORY=1 VITE_PROTO_COUNTIN=1 npm test -- --maxWorkers=2 practiceStore practiceMemory playhead repeatCard`
  passed all 54. Used the existing audit dependencies, two workers maximum.
- Started Vite on loopback with the beta flags and opened the generated 24 s preview in
  a private browser session. Checked chord changes above, malformed saved tab recovery
  to Build, source changes from All parts to Other through mock IPC, and keyboard seek
  from 2.35 to 2.50 s. Forced a practice storage failure, retried and reopened at 7.4 s.
  A malformed practice file received zero writes.
- Exercised a failed part read at 48 kHz and a stalled read. Cancel enabled retry while
  the old read was pending. Retry saved exactly once and the late 404 did not overwrite
  success. At simulated 44.1 and 48 kHz, 0.9x exports used the same five parts excluding
  Piano and produced 44.1 kHz 16-bit WAVs of 4,704,044 bytes each. This verifies selection
  and format, without assuming bit identity or measuring hardware playback.
- `TAURI_ENV_PLATFORM=macos vite build --outDir <fresh-temp-dir>` passed, with a size
  warning for the main JS chunk (599 kB minified). This builds only the web assets.
- From `engine` ran `pytest -q -p no:cacheprovider -m "not slow" --tb=short -rs`
  on `tests/test_{apple_silicon,playalong,phone_playalong,pipeline,chord_sheet,rework,sections,storage,decode,chords_flag}.py`
  in complementary `-k "not cli"` and `-k cli` runs. 187 + 9 passed, one CUDA-only
  skip. Warnings concerned short FFT windows and repeat Numba compilation. Used Python
  3.12 and the isolated audit packages with thread and worker limits, a 7 GiB job cap
  and serial description analysis. Apple GPU tests here simulate device behaviour.
  The isolated workspace including dependencies, caches and evaluation files measured
  about 7.3 GiB. No new engine virtual environment.
- Parsed every changed Rust file with tree-sitter-rust and checked the pinned dialog
  API. Native compilation and `cargo test --workspace --locked -j 2` remain blocked here
  by missing Cargo, Rust compiler and Windows SDK. CI and packaging were not run locally.
- **Physical checks still needed.** Install a fresh Apple Silicon DMG on macOS 14,
  verify Gatekeeper, FFmpeg, engine setup, model downloads, offline restart and real MPS
  speed/memory. Exercise WKWebView workers, exports on actual 44.1/48 kHz devices, A–B
  sync at different speeds, microphone consent and tuner, VoiceOver, theme rendering,
  native file dialogs, repair/reopen, cancellation and failed/slow saves on close and
  Cmd+Q. Also check the native Windows installer and Android build. No listening panel
  or held-out annotated full-mix benchmark was available.

## 2026-12-14 — Targeted follow-up on empty guitar tabs and rendered playback

### SW power 93 and controls

Kept Auto unchanged. SW marked Guitar absent at −106.2 dBFS and attributed 98.66%
of the energy to Bass and 1.34% to Drums. A strong bass track and repeated attacks
alone cannot identify guitar. None of the available negative controls matched that
bass dominance. A rule based on this one example would have no independent check.
An unconditional All parts fallback would turn the three correct empty controls
into 149 spurious notes. The automatic regression on this fixture remains.

Reused the stored parts and reference run from the paired evaluation above. In the
isolated Python 3.12 environment, called `run_tab(..., "guitar", reporter, source=...)`
with JSON output captured in memory, then used the same `fixture` labels and
`note_scores` matcher. No new separation, audio writes, stem copies or training.
Reused the existing Auto control results and checked forced All parts against each.
The present control is a diagnostic comparison. Its nonempty Auto tab has no shortcut.

| Existing run | Truth | Auto hits / extras / misses / F1 | All parts hits / extras / misses / F1 |
|---|---:|---|---|
| BS-RoFormer SW power 93 | 48 | 0 / 0 / 48 / 0 | 46 / 4 / 2 / .9388 |
| HT Demucs 6 rhythm 47 | 0 | 0 / 0 / 0 / — | 0 / 10 / 0 / — |
| HT Demucs 6 pad 51 | 0 | 0 / 0 / 0 / — | 0 / 67 / 0 / — |
| BS-RoFormer SW pad 51 | 0 | 0 / 0 / 0 / — | 0 / 72 / 0 / — |
| True stems riff 17 | 26 | 26 / 0 / 0 / 1 | 24 / 23 / 2 / .6575 |

The earlier beta.5 SW power score was 1 hit, 2 extras and 47 misses (.0392).
The manual retry yielded 51 raw candidates and 50 displayed notes, with 28 of 48
exact intended string/fret matches versus zero on Auto. F1 is undefined on empty truth.

### Rendered checks on Windows

- Added **Try All parts** beside an empty guitar result in `PlayAlong.tsx`. The click
  updates the selector and explicitly requests `mix` in the same event. It does not
  wait for React to update the selection. No shortcut for a populated tab, bass or
  an already summed result. The draft warning appears only when there are notes.
  `npm run typecheck` passed. `npm test -- --maxWorkers=2 --reporter=dot src/components/playalong.test.tsx`
  passed all 40 cases, including the new empty-tab test.
- Ran Vite on loopback in the isolated app copy with
  the beta flags, using the private browser preview. Supplied SW power presence and
  energy values to the preview mixer. Selected Guitar and clicked Build. Its Auto
  response drew the empty state without a tab canvas. One click on **Try All parts**
  sent exactly one further guitar job with source `mix`. Passed that captured source
  to the real engine on the existing SW parts and returned its JSON to the pending
  preview request. The selector changed to All parts, the shortcut disappeared and
  the canvas showed the 50 notes at 34 distinct onset times. The preview used its
  generated audio for transport and a simulated IPC bridge, with no native process launch.
- With playback running and output muted, sought from 3.75 to 3.98 s at 0.5×, 1× and
  1.5×. On the 1–4 s loop the cue read 1.01, 1.04 and 1.07 s. On the 0–4 s loop it
  read 0.01, 0.04 and 0.07 s. All six checks showed Am on the strip, Now and its
  accessible value. Pausing at 3.98 s restored F. Also held the Web Audio clock at
  the boundary to inspect the highlight. This checks rendering, not speaker latency.
- Corrected F to D at 2.35 s and confirmed D over the words. Sent a simulated drums
  bleed repair through the app with **unchanged directory and stem paths**, using a
  revision from the previous engine repair test. The engine's `sections._read` revision
  check rejected all six old preview documents. Supplied those filtered results over
  mock IPC and retained the saved correction separately in memory. The old chord and
  tab elements unmounted. Chords, tab and lyrics stayed absent on library reopen.
  A fresh simulated chord line deliberately supplied G at that time. The corrected
  diagram, highlighted chord and Now showed D after regeneration and a second library
  reopen, with one edit save total. This exercises the UI reload and edit application.
  Native filtering and on-disk persistence were outside this check.

The earlier paired results and verification section cover unchanged code. No native
toolchain, installer or physical Mac checks were repeated.

### Final frontend verification for nightly

After adding **Try All parts**, `npm run typecheck` passed and the full
`npm test -- --maxWorkers=2 --reporter=dot` run passed 1,036 tests with one skip
across 86 passing test files and one skipped file. This includes the new retry test.

## 2026-12-14 | Toolshed beta.6 installer preparation

Release from 816d0a4 on nightly. The shared play-along UI and Android bridge changed, so the Android build uses version code 4906. Desktop requires macOS 14 on Apple Silicon or Windows. In app/, npm ci, npm run typecheck and npx vitest run src/identity.test.ts --maxWorkers=2 passed (2 tests). Desktop installers use the tagged Release workflow. Android uses npx tauri android build --apk --target aarch64 --target x86_64. Device checks remain outstanding.

## 2026-12-15 | Toolshed beta.7: Caldera Glacier and Hearth themes

Branch themes-glacier-hearth from nightly 8e96743 (beta.6). Two themes from Arthur's design
systems join Settings > Theme after the six already there; Sienna Grit stays first and the
default. Both have light and dark grounds and are crisp. The packs' prints (Polar night, End
grain) and Bayer-dither ramps ship as data URLs in each theme's stylesheet and sit only on the
start card's masthead, the rule under the top bar and the Utilities panel's top edge: static,
pixelated, never behind text, hidden in high contrast. No font is bundled: Caldera Glacier uses
Avenir Next and DIN Alternate (macOS), Segoe UI and Bahnschrift (Windows), Roboto (Android), and
names the iA Writer faces only for machines that have them installed (they are OFL with the reserved
name "iA Writer", and the pack's embedded copies could not be shown to be unmodified originals).
Hearth uses Charter, then Cambria and Georgia; Cambria comes before Georgia because Georgia's
old-style figures made "0.0 dB" read as "o.o". The Android shell paints both papers, light and
dark (colors.xml, paintPaper, SHELL_THEMES). Android uses version code 4907.

Measured on Windows (G14), in app/:

- `npm run typecheck` passed.
- `npx vitest run --maxWorkers=2 --reporter=dot`: 1,095 tests passed and 1 skipped, in 88 passing
  files and 1 skipped file. This includes the new caldera-glacier.test.ts and hearth.test.ts
  (contrast in both grounds: text 4.5:1, lines and focus 3:1, part waveforms 3:1 on their regions,
  the six parts apart for red-green and blue-yellow colour blindness).
- `npm run licenses` passed: 9 fonts, each with its OFL text; no new font.
- `cargo test -j 2` in src-tauri passed: 116 unit tests and 1 integration test.
- Browser preview (mock engine run folder, Vite, headless Edge 159):
  `node scripts/theme-shots.mjs --theme <id>` at 1440 and at `--width 640` passed 92 of 92 checks
  for each theme at each width, light and dark. `node scripts/phone-shots.mjs --theme <id> --scheme
  light|dark` at 390 x 844 passed 22 of 22 in each of the four runs, including the new check that
  Settings lists all eight themes. Two problems found in the screenshots were fixed before these
  runs: Hearth's Fix menu ran 3 px past a 640 px window, and its beats-per-bar select was 40 px wide
  on the phone.

The Android APK is built from the release commit with
`npx tauri android build --apk --target aarch64 --target x86_64`. Not checked: a physical Mac, so
Avenir Next, DIN Alternate and Charter were seen only through their Windows stand-ins, and
WKWebView's handling of the masks and pixelated artwork is unconfirmed. Also not checked: a
physical Android phone, and Windows high contrast mode in a real session.

## 2026-12-18 | Toolshed beta.8: Caldera Glacier and Hearth redesigned

Glacier keeps Polar Night and adds a soft aurora, dot-matrix readouts and a pixel character
for each stem. Hearth replaces the wood print with illustrated cards and a woven pattern
around plain panels. Both use upright and italic Fraunces from the prototype under the SIL
Open Font License. Glacier reuses Doto. No iA Writer fonts were bundled. The Android system
bar colours follow the new grounds. Theme IDs, defaults and the other six themes stay the same.

Local checks with mock tracks:

- `npm run typecheck` passed. Vitest with two workers passed 1,109 tests, with one skipped,
  including checks for 4.5:1 text contrast and 3:1 focus contrast in both appearances.
- `npm run licenses` passed for 11 font files, 278 crates and five npm packages, with 24
  crate flags. `cargo test -j 2` passed 116 unit tests and one integration test.
- `theme-shots` passed 92 checks per theme and width at 1440 and 640 px, light and dark.
  `phone-shots` passed 22 checks per theme and appearance at 390 x 844. Review caught an
  8 px overhang on either side of Glacier's phone start card. The artwork and status strip
  now match the card padding. The final runs produced 172 screenshots and passed 456 checks.

Version 0.5.0-beta.8 uses Android versionCode 4908. The screenshots use Edge, not a physical
Android device or macOS. No audio separation or model evaluation was run.

## 2026-12-23 | Desktop updates (local desktop-updates branch)
Extended the version-tag workflow to publish signed Windows x64 and Mac ARM64 packages and latest.json. Stable feed only. The button is on the idle start screen to avoid interrupting a track. See docs/DESKTOP_UPDATES.md for key setup and release commands. No push, tags, secrets or publication.
Verified in app/: npm ci, npm run engine-bundle, npm run build, npm test -- --maxWorkers=2 (1109 passed, one skipped), node scripts/licenses.mjs --check for Windows and with --target aarch64-apple-darwin, and in src-tauri/ cargo check --locked -j 2 (CARGO_PROFILE_DEV_DEBUG=0). Parsed workflow YAML and exercised node app/scripts/update-feed.mjs <fixture-folder> v0.5.0 CaillouMalade/Toolshed in a temporary directory with disposable Tauri CLI signatures on fixture files. No native launch, live update, installer or GitHub run tested.
2026-12-23: One release channel on main from 0.5.0. Only plain vX.Y.Z tags trigger publishing. Existing nightly branch retained for history.

## 2026-12-24 | Guitar rankings, 0.5.1

Trained both tasks on Sim and selected boosted string trees and a guarded chord network. See docs/ACOUSTIC_RESEARCH.md for splits and limits. On Windows, npm run build passed. With a local authorized recording and cached parameters, python -m pytest -q tests/test_acoustic.py passed all eight tests including CLI transcription. Confirmed combined rankings matched the two training exports on 50 rows per task. The parameter archive ships as a release asset.

## 2026-12-25 | Saved songs, chord places, word times, agent docs

Based on f68009a. No version bump, tag or release.

### A finished song survives what fails after it

The engine writes `result.json` before the chords. Stop, an engine error or a crash in that last
step now returns the saved track instead of an error or a deleted folder. The library lists a
finished track it cannot open on its own line, and the clean-up of unfinished runs refuses any
folder with a `result.json`. See `docs/justification/app.md` 23.1. The mock engine gained
`MOCK_ENGINE_AFTER_RESULT=fail|crash|hang`. `engine/CONTRACT.md` is unchanged by this part.

Checks: `cargo test --workspace --locked -j 2` passed 194 tests with three ignored, on the GNU
toolchain, not CI's MSVC. The Android copy of the guard in `mobile/mod.rs` was not compiled.

### Every chord change over a lyric line is drawn

A word could show one chord, so a second change over a held word replaced the first. Each other
change now has its own place in the line. See `docs/justification/app.md`, H1.

Checks: `npm run typecheck` passed; `npm test -- --maxWorkers=2` passed 1,117 tests with one
skipped; the run with both beta flags passed 54. In the browser preview, words at 0 and 3 s with
chords at 0, 1 and 2 s showed all three chords, each lit at its time while playing.

### Word times from the voice, for held words and breaths too

`playalong/wordtimes.py` now finds the best path of a line's words through the vocal onsets
instead of snapping an even share. Word times in an enhanced LRC are kept, and an unreadable
vocal part falls back to syllables. Contract (`lyrics.json`, schema stays 1): `word_times` is
also `null` when the LRC timed every word, because nothing was estimated. `BRIDGE_CHORDS` went
from 0.5 to 0.55. Method and table: `docs/justification/engine.md` 22.3 and 22.4.

On generated singing (2,904 words, seeds not used for tuning) the median error went from 0.160
to 0.011 s, and the words within 0.15 s from 49 to 88 %. Legato with 15 % bleed has a worse
median (0.021 to 0.046 s). Singing with several notes a syllable stays weak (64 to 70 % within
0.15 s). No real singing was measured. Saved lyrics keep their old times until fetched again.

Checks: `python -m pytest -q -m "not slow"` passed 408 tests, 7 skipped and 9 failed, in a
borrowed Python 3.13 with newer libraries, not the locked 3.12 environment. The nine failures
need packages missing there (`faster_whisper`, `yt_dlp`, `deno`, `rotary_embedding_torch`), and
`test_fast_roformer.py` was left out for the same reason. `eval_sections.py` was not run (it writes
audio and the disk was nearly full), so the table in 22.4 predates the new threshold.

### AGENTS.md and ARCHITECTURE.md

Added both, for agents and new contributors: rules, commands, pitfalls, checks by task, and a map
of the modules and invariants. Written against this version of `main`: CI triggers, tags that
publish directly, and the hand-built Android APK. Every repository path they name was looked up.
The macOS, Windows installer and Android commands in them were not run.

### Build up speed (practice drills)

Added a speed ladder on an A-B loop, on the desktop: `drill.ts`, `drills.ts`, `DrillPanel.tsx`,
scheduled passes in `audioEngine.ts`, `drills_load` and `drills_save` in Rust, and `drills.json` in
the run folder. The engine contract is unchanged. Decisions and measurements:
`docs/justification/app.md` 54. Removing a kept loop now offers Undo.

Checks, on Windows with Node 22 (the guide asks for 24):

- `npm run typecheck`, and `npm test -- --maxWorkers=2`: 1,174 passed, 1 skipped. With both beta
  flags on, `practiceStore practiceMemory playhead repeatCard drill`: 102 passed. `vite build` passed.
- `scripts/drill-check.mjs` in the native debug app, twice: 34 of 34 each time. It covers clicks,
  keys, the saved file, closing and reopening, Undo, and unreadable files left byte for byte.
  With `--render-only`: 11 of 11, with 2 ms allowed for the music with keep pitch on.
- `cargo test --lib`, run without the tests that write audio: 89 passed, 34 left out.

The Rust build used a borrowed GNU toolchain, not MSVC, and the app was built from a copy with
`crate-type = ["rlib"]`, because that linker cannot export the debug DLL. Its parts were generated in
memory. Not run: Rust tests that write audio (runner, export, some of `lib.rs`, `pcm`, `player`,
`sep`), because the disk was nearly full; the engine suite, as no Python changed; the Android build,
so `mobile/playalong.rs` was not compiled; macOS; and listening.

## 2026-12-26 | Desktop vocal timing and chords over lyrics

Sim only. Fast-forwarded a clean `main` to `origin/main` at `efff4ac`. The check at
`8935e58` includes the engine work in `aefb348` and the UI work in `2b5c527`. No locally
authorized, labelled singing fixture was available. All inputs were generated, with local
LRC replies. No personal recordings, downloaded music, weights, training or new dependencies.

### From the saved part to the line on screen

`pipeline.process` records the shared gain and part paths in `result.json`. For synced lines
that need timing, `run_lyrics` reads the vocal part through `common.load_mono` and
`storage.read_part`, undoes the gain, mixes to mono and resamples to 16 kHz. The envelope,
onsets and syllables feed `time_lines`. No usable voice falls back to syllables. Plain text
uses `align_plain` between heard words. Complete supplied timings stay intact.

The engine writes `playalong/lyrics.json` and `chords.json` separately. The desktop Rust
loader checks the document and stem revision. React's `chordLine` applies the chosen source
and saved edits. `lyricLines`, `lineEnds` and `chordsOverLine` place the displayed names.
`LyricsList` follows the player's cue, with a 60 ms lead while playing and none when paused.
The file contract and saved user data are unchanged. Existing saved analyses keep their
word times. Only a fresh lyrics analysis uses the revised estimates.

- Before the fix a held pulse, rest and two repeated tokens at 0.680, 3.250 and 3.650 s
  yielded 0.680, 1.260 and 1.840 s. All three now match. A distractor after an empty 5.500 s
  tag moved a token at 5.000 s to 5.600 s. Now it lands at 5.010 s. Keep distinct voiced
  returns across a rest, stop at markers and pickups, and fit short and simultaneous lines.
- Keep valid partial LRC anchors on the matching repeat. Bound missing words by the preceding
  end and next start. In a millisecond sweep of 10,000 half-second pickups (line tags 0.501
  through 10.500 s), rejected tags fell from 667 to 0 and preceding syllable overruns from
  1,499 to 0. The regression also checks one millisecond outside the window.
- A delayed entry displayed G before C. A pickup used the prior row, two coincident rows
  could draw the same change, and the final row lost the exact one-second endpoint. The
  first chord now keeps its place before a late voice. A chord over a word keeps its own
  cue. The row, seek and follow boundaries agree. Use the published time for section
  headings, so an early chorus entry keeps its name. See `docs/justification/app.md` H1
  and `docs/justification/engine.md` 22.3.

### Measurements

From `engine/`, ran `python eval/eval_wordtimes.py --songs 4 --first-seed 300`, the same
with `--desktop`, and `python eval/eval_wordtimes.py --desktop --songs 8 --first-seed 811`.
For the before comparison the same evaluator imported the three old play-along modules
from `git show efff4ac:engine/src/music_encoder_engine/playalong/<file>` in scratch space.
The desktop check starts with a 44.1 kHz stereo FLAC at gain 0.625, calls the real lyrics
command offline and reads back the validated result. Counts include all three bleed levels.

| Synthetic word starts | Median absolute error in ms | p90 in ms | Under 150 ms |
|---|---:|---:|---:|
| Direct helper, seeds 300–303 | 11 → 11 | 209.7 → 209.7 | 2,568 → 2,568 / 2,904 |
| Stored part, same seeds | 12 → 12 | 219.7 → 219.7 | 2,565 → 2,565 / 2,904 |
| Stored part, seeds 811–818 | 12 → 12 | 262.0 → 262.0 | 5,164 → 5,164 / 5,886 |
| Separate fixed-pitch pulse controls, seed 62047 | 17 → 11 | 2,398.8 → 30.7 | 275 → 378 / 384 |
| Noisy pulse controls, seed 20261226 | 16.9 → 16.1 | 1,342.5 → 1,097.5 | 542 → 554 / 718 |

The original 88% is synthetic. Both singing-style sets are unchanged on the final rule.
Melisma remains weak at 60.6–66.8% on the additional seeds. The simple pulse controls
isolate boundaries and do not measure accuracy for human singers.

A broader rule scored 384 of 384 on the simple controls but reached into a second break
or took a distractor after a short word. The final rule bridges only one long rest after
a sound at least as long as that rest. Two further offline stress runs varied the held
token, added short echoes, noise, a continuous tone, split attacks and extra pulses after
lines. Under 150 ms rose from 253 to 259 of 361 (seed 937231) and 529 to 539 of 717
(seed 87529). The latter still missed 87 of 192 starts with split attacks. These two
exploratory runs informed the guard. The corresponding failure cases are in
`tests/test_wordtimes.py`. The noisy control in the table was run after choosing the rule.
All 12 additional successes came from holds followed by rests. The other three groups
stayed flat, including just 87 of 176 with split attacks. Both pulse sets run with
`--desktop` and are scored separately.

The app tests exercise saved edits, the accessible names and the timing data. Also ran
`node --experimental-strip-types` on temporary comparisons importing both versions of
`timeline.ts`. Change identities, row and time were scored separately. The cutoff includes
one second after the last word. Exclude silence and later instrumental changes, and count
a held chord restated on the next row as context.

| Controls | Eligible | Lost | Duplicated | Wrong row | Rows out of order | p90 absolute cue error |
|---|---:|---:|---:|---:|---:|---:|
| Nine boundary cases at eight offsets | 424 | 48 → 0 | 8 → 0 | 8 → 0 | 8 → 0 | 330 → 0 ms |
| Six lines through saved lyrics and control chords | 17 | 1 → 0 | 0 → 0 | 1 → 0 | 1 → 0 | 250 → 0 ms |

These are cue timestamps for matched changes (376 → 424 and 16 → 17), independent of
screen latency. The six lines also lost one spurious gap label. The seeded test in
`timeline.test.ts` checks all 24,147 eligible cues on 1,500 rows against integer milliseconds.
Extending it to 30,000 rows found 10,155 → 0 missed changes out of 484,462. A second sweep
with silence and carries (seed 249653, 40,000 rows) found 16 → 0 misses out of 269,628,
1,243 → 0 order reversals and zero duplicates in either version.

### Running app

Ran the development UI with Vite on loopback, a job-local public directory and an
incognito preview. The built-in `?preview=<run>` mock replaces native IPC and loads WAV
parts. Generated runs used the real `run_lyrics` command, the real React mixer and Web
Audio with the test channels muted. One set used `chords.finish` on known changes so
that exactly timed boundaries could be checked independently of chord recognition.
The first row changed from G, C, F, D to C, G, F, D, B. Seeking the pickup row landed
at 7.750 s. The row changed once between 10.499 and 10.500 s. A saved edit in
the silent fallback lit at 5.300 s and its word at 5.400 s.

Also ran `run_chords(model="none")` on a separate part with 11 isolated harmonic test
blocks. All 11 roots were in order. Absolute detector onset error was 30 ms median and
469 ms p90. Four starts were 425–474 ms early across silences. No detector change was
made. The lyric rows showed ten eligible changes plus two carried labels. The strip
also showed the change in the instrumental gap.

Using `__musicEncoderTest.player().seek(t)`, checked rows, chord strip, word and chord
emphasis at cues and 1 ms before. All 57 control, 33 fallback/edit and 49 detector
samples matched. No overlapping lyric slots or horizontal overflow at 1280 × 800.
Repeated the checks on the final code and checked backward seeks. A first word at 3.850 s
before the 4.100 s chorus took the pointer and the click at 3.850 s while keeping “Chorus”
in both the heading and the accessible name.

The unattended preview sometimes painted only once a second and skipped short states.
While actively sampling the visible list, 26 DOM updates at 1× and 0.5× matched the
player cue. The 15 observed strip transitions at 1× were 0–220 ms after their cue
(median 30 ms), and five at 0.5× were 0–41 ms after it in track time. These timings
include browser scheduling. They do not establish native display or audio latency.

### Verification on Sim

Used existing Python 3.12.10 with the CPU and dev wheels from `engine/uv.lock` installed
by hash into a temporary `uv pip install --target` directory. No virtual environment.
The packaging subprocess drops `PYTHONPATH`, so the first two package checks could not
import NumPy. A job-local `PYTHONUSERBASE` exposed the same wheels to the child, with no
engine source on that path. All three packaging checks then passed. Node 22.23.1 used a
temporary dependency tree from an identical lockfile. The project guide specifies Node 24.
Commands used at most two concurrent workers, a 7 GiB Windows job limit and CPU execution.

- In `engine/`, `python -m pytest -q tests/test_wordtimes.py` gave 14 failures and
  seven passes against the original modules, then 21 passes on the fix. The final
  `python -m pytest -q -rs -m "not slow"` gave 442 passes, nine skips (authorized recording,
  cached weights or CUDA unavailable), seven slow tests deselected and eight warnings.
- In `app/`, `npm test -- --maxWorkers=2 timeline.test.ts playalong.test.tsx` passed all
  76 checks. Confirmed the UI failures before changing placement and cue handling.
  `npm run typecheck` passed. `npm test -- --maxWorkers=2` passed 1,183 tests with one
  skipped. With `VITE_PRACTICE_MEMORY=1` and `VITE_PROTO_COUNTIN=1`,
  `npm test -- --maxWorkers=2 practiceStore practiceMemory playhead repeatCard drill`
  passed all 102 tests.
- The live check used the app's Vite server with temporary generated fixtures, isolated
  mock IPC and test hooks. Rust loading was traced in source only. No native or production
  build, real separation, speech recognition, listening, device test or Mac access.
  The repository's disk and Mac build rules are now recorded in `AGENTS.md`.

### Resources and cleanup

On Sim, `Get-PSDrive C` showed 79,614,222,336 bytes free on entry, 79,492,612,096 before
temporary setup and 78,190,256,128 before the first evaluation. Checked free space and
Windows commit headroom before tests, kept jobs serial and used no more than two workers.
The largest observed job commit was 1,491.4 MiB. No audio was written near the 50 GB floor.

Stopped only the job's loopback server and closed its isolated preview tabs. Removed the
job's temporary `app/node_modules`, wheels, caches, synthetic runs, scratch source copies
and test outputs. Verified the two temporary roots were gone, no ignored output remained,
no `target`, `dist`, `build`, virtual environment or cache directories appeared in the
checkout, and the 12 existing worktrees remained. No shared cache, keys or user files
were removed. Free space immediately after cleanup was 78,404,120,576 bytes. Volume free
space fluctuated independently of the verified job paths.
