# Working in Toolshed

Toolshed splits a song into parts and plays them in a practice mixer. `engine/` is the Python audio engine, `app/` is the Tauri 2 app (React in `app/src`, Rust in `app/src-tauri`), and the Android build reuses both. Read [ARCHITECTURE.md](ARCHITECTURE.md) before crossing one of those boundaries.

## Rules

- **Leave the machine as you found it.** On G14, Sim and MacBook, record free disk space and existing outputs before builds or tests. After verification, remove all outputs created by the job, including `target`, `dist`, `build`, temporary `node_modules`, caches, scratch directories, clones, worktrees and test outputs. Keep requested apps and relevant deliverables. Preserve shared caches, keys, user files and anything that was there before. Verify the paths against the baseline and record free space again.
- **Mac builds run on the MacBook through T3.** Never use GitHub Actions macOS runners. Ask once for each Mac build and wait for an explicit yes. Build, sign and test on the MacBook. Upload only for an authorized release, verify the downloads, then clean up as above.
- **The contract comes first.** The desktop app and the engine meet only at [engine/CONTRACT.md](engine/CONTRACT.md). Any change to it goes in `PROJECT_LOG.md` with the date, what changed and why. Adding an optional field keeps `schema_version`; changing or removing a field bumps it. Readers ignore unknown fields.
- **Explain behaviour changes.** Update the matching section of `docs/justification/app.md` or `docs/justification/engine.md` in the same commit: decision, reason, alternatives, and a measurement with its command or the word *unmeasured*.
- **Log the work.** Add what changed, what ran and what stayed unverified to `PROJECT_LOG.md`. Never report a check that did not run.
- **Never commit audio, model weights, imported tabs or secrets.** Tests use generated audio. No pretrained separator is cleared for commercial use. Weights download at run time from pinned sources and are never bundled.
- **Never lose a finished song.** A run folder with a `result.json` is the user's. Only the user deletes it.
- **Keep the old identity.** The product is Toolshed, but `dev.musicencoder.app`, `music-encoder-engine` and the `MUSIC_ENCODER_*` variables stay: user data and installs depend on them.
- **Keep the window offline.** The page loads nothing from the network (see the CSP in `app/src-tauri/tauri.conf.json`). The engine sends link pictures as `data:` URIs, and update checks run in native code.
- **Do not reformat.** No formatter or linter is configured. Match the file you are in. Comments explain why, in plain words.
- Commit subjects are one plain sentence that says what changes, such as `Package the storage and tab checks modules in the Android app`.

## Setup and tests

Needs uv, Node 24, stable Rust (MSVC on Windows), and `ffmpeg` and `ffprobe` on `PATH`. These are the CI commands from `.github/workflows/release.yml`.

| Directory | Command |
|---|---|
| `engine/` | `uv sync --frozen --no-default-groups --group dev --group cpu` |
| `engine/` | `uv run --frozen --no-sync python -m pytest -q -m "not slow"` |
| `app/` | `npm ci` |
| `app/` | `npm run typecheck` |
| `app/` | `npm test -- --maxWorkers=2` |
| `app/` | `npm test -- --maxWorkers=2 practiceStore practiceMemory playhead repeatCard`, with `VITE_PRACTICE_MEMORY=1` and `VITE_PROTO_COUNTIN=1` set |
| `app/src-tauri/` | `cargo test --workspace --locked -j 2` |

CI runs them on Windows and macOS for a pull request, a `vX.Y.Z` tag or a manual run. A push to `main` runs nothing, so run them yourself first. CI never builds the Android app.

Narrow runs:

- `engine/`: `uv run --frozen --no-sync python -m pytest -q tests/test_storage.py`
- `app/`: `npm test -- src/state.test.ts`
- `app/src-tauri/`: `cargo test --locked -p toolshed-player`

On a small machine run one heavy job at a time.

## Run and build

| Directory | Command | Notes |
|---|---|---|
| `app/` | `npm run tauri dev` | Uses `engine/.venv` when it exists |
| `app/` | `npm run dev` | UI only; the preview needs a mock run, see `app/README.md` |
| `app/` | `npm run build` | Typecheck and web bundle |
| `app/` | `npx tauri build --bundles nsis` | Windows installer |
| `app/` | `npx tauri build --bundles app,dmg` | Apple Silicon Mac only; builds FFmpeg first |
| `app/` | `npx tauri android build --apk --target aarch64 --target x86_64` | SDK, NDK, JDK, signing and generated graphs: `docs/mobile/ANDROID.md` |

To work on the app without Python, set `MUSIC_ENCODER_ENGINE` to `node <absolute path>/app/mock-engine/mock-engine.mjs`. Set `MUSIC_ENCODER_DATA_DIR` to an empty folder to keep a check away from the real library, settings and engine.

A desktop release build also needs uv and the network, because `npm run engine-bundle` asks for wheel sizes. `npm run licenses` fails on any unreviewed licence flag: review it, then record it in `app/scripts/licenses-reviewed.json`.

## Pitfalls

**Python**
- The desktop engine is Python 3.12 only (the Android app embeds 3.13). The `cuda` and `cpu` groups conflict, and `cuda` is the default. After a `cpu` sync, a plain `uv run` or `uv sync` switches back to CUDA PyTorch, so keep `--frozen --no-sync`.
- `tauri dev` runs that same `engine/.venv`. An installed app has its own copy and does not see your engine edits.
- With `--json`, stdout carries only events. Send logs to stderr and never `print` from engine code.
- `models`, `resolve`, `search` and `version` must not import PyTorch. Keep heavy imports inside functions.
- Tests refuse the network. Slow tests skip when weights are not cached, and one acoustic test needs a local recording (`LOCAL_GUITAR_WAV`), so check the skips with `-rs`.
- Do not add PyAV. `engine/pyproject.toml` excludes `av` because its wheel carries GPL codecs.

**Audio**
- New desktop runs are 16-bit FLAC scaled by one `separator.stem_gain`; old runs are float WAV. Read through `storage.read_part` in Python, or divide by `contract::stored_gain` in Rust. The original can have its own `mix.gain`.
- Never normalise parts one by one: they must still add up to the mix.
- Take part names and paths from `result.json`. Never assume six parts or a file extension.

**App and packaging**
- Rust tests that need the mock engine return early when `node` is missing, and still count as passed.
- `app/src-tauri/src/mobile` compiles only for Android. A green desktop `cargo test` says nothing about it.
- Chaquopy packs only the Python files listed in `app/src-tauri/gen/android/app/build.gradle.kts`. When shared engine code gains an import, lazy ones included, add the file there. `engine/tests/test_android_package.py` checks the list; the other phone tests run against the full source tree.
- Stop the engine with `runner::kill_tree`. On Windows the launcher starts a second process, so killing only the child can leave Python running.
- Colours come from tokens in `app/src/design`; a test rejects literals elsewhere.
- Practice memory and count-in are on in builds and off in Vitest (`BETA_FLAGS` in `app/vite.config.ts`).
- The app turns the trained guitar decoder on (`TOOLSHED_ACOUSTIC=1`); the engine alone leaves it off.

## Verify by task

Run the row for your change, then the full suite for each folder you touched.

| Change | Check |
|---|---|
| Contract or CLI | Engine: `test_cli.py`, `test_pipeline.py`. Update `engine/src/music_encoder_engine/contract.py`, `app/src-tauri/src/contract.rs`, `app/src/contract.ts` and `app/mock-engine`, then run the Rust and app suites |
| Part storage or `rework` | `test_storage.py`, `test_rework.py`, `test_phone_playalong.py`; `cargo test -p toolshed-pcm` |
| Separators | `test_registry.py`, `test_chunking.py`, `test_weights.py`; the slow tests with cached weights |
| Chords, tabs, drums, lyrics | `test_playalong.py`, `test_sections.py`, `test_chord_sheet.py`, `test_chords_v3.py`, `test_acoustic.py`, `test_phone_playalong.py`; accuracy with `engine/eval` |
| Word times | The row above, `test_wordtimes.py`, then `eval/eval_wordtimes.py` before and after. Add `--desktop` to check temporary FLAC runs and the saved lyrics. |
| `describe.py` | `test_describe.py`, `test_phone_compat.py` |
| Links | `test_links_ranking.py`, `test_links_resolve.py`, `test_links_pipeline.py` |
| Stop, errors, library clean-up | `cargo test --locked` with `node` on `PATH` (the mock engine's `MOCK_ENGINE_AFTER_RESULT`), `npm test -- library` |
| Resampler, vocoder, export | Tests on both sides of the TypeScript and Rust pair listed in `ARCHITECTURE.md` |
| Tauri command | `cargo test --locked`, `npm run typecheck`, then `npm run tauri dev` |
| UI flow | Vitest, then the matching check in `app/scripts` against the running app (`app/README.md`) |
| Colours or themes | `npm test -- src/design`, then `theme-shots.mjs` and `contrast-audit.mjs` |
| Installer or first launch | `cargo test --locked setup`, then `fresh-install-check.mjs` on Windows |
| Android | `test_android_package.py` and the phone tests in `engine/`, `cargo test -p toolshed-sep -p toolshed-player`, `cargo test --test phone_result`, an APK build, then a device |

Engine tests are in `engine/tests`. Automation cannot cover native file dialogs, listening, WKWebView or a real phone: say so when a change needs one.

## Versions and releases

- The app version is in `app/package.json`, `app/package-lock.json` (twice), `app/src-tauri/tauri.conf.json`, `app/src-tauri/Cargo.toml` and `app/src-tauri/Cargo.lock`. `app/src/identity.test.ts` checks that they agree.
- The engine version is in `engine/pyproject.toml`, `engine/src/music_encoder_engine/__init__.py` and `engine/uv.lock`. Android also has `versionCode` in `app/src-tauri/tauri.android.conf.json`, which must grow with every release.
- There is one channel: `main`, with plain `vX.Y.Z` tags. A tag must equal the `tauri.conf.json` version. **Pushing one publishes**: CI tests, builds both installers and puts them on GitHub as the latest release, with the signed feed that installed apps update from. There is no draft step.
- The Android APK is built and signed by hand and added to the same release. Steps: `docs/DESKTOP_UPDATES.md`.
- Do not tag, publish, or change versions or signing keys without being asked.
