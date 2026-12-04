# Music Encoder desktop app

Tauri 2 app (Rust core in `src-tauri/`, React + TypeScript UI in `src/`). You drop in a video or
audio file. The app runs the engine (`engine/`, see `engine/CONTRACT.md`) and then shows a
description of the track and a mixer with every separated part. Design decisions:
[`docs/justification/app.md`](../docs/justification/app.md).

What it does:

- **Mixer:** one row per part with its waveform, volume, mute and solo; one speed control for
  everything, with or without keeping the pitch.
- **Keyboard:** Space plays or pauses; Up and Down choose a row; M mutes and S solos that row.
- **Export:** "Export..." saves the mix you hear (chosen parts, volumes, mute/solo, speed) as one
  WAV, 16-bit or 32-bit float, or copies chosen parts to a folder as separate files.
- **Model choice:** Settings lists the separation models the engine reports
  (`music-encoder-engine models --json`). A model added to the engine appears there by itself.

## Prerequisites (Windows)

- Rust stable with the MSVC toolchain (`rustup default stable-x86_64-pc-windows-msvc`)
- Visual Studio 2022 Build Tools, "Desktop development with C++" workload
- WebView2 runtime (already present on Windows 11)
- Node 24 / npm 11

Then, in `app/`: `npm install`.

## Choosing the engine

The app runs `<engine command> process <file> --out <run folder> --json [--model <model>] <extra options>`.

| setting | env var (wins) | Settings field | default |
|---|---|---|---|
| engine command | `MUSIC_ENCODER_ENGINE` | Engine command | see below |
| model | none | Separation model | the engine's default |
| extra options | `MUSIC_ENCODER_ENGINE_ARGS` | Extra engine options | none |

Default engine command: in `npm run tauri dev` (debug builds), the engine of this checkout,
`../engine/.venv/Scripts/music-encoder-engine.exe`, if it exists. So after `uv sync` in `engine/`
there is nothing to configure. Otherwise, and always in release builds, `music-encoder-engine` on
`PATH`. Settings shows which command is in use and where it came from.

Mock engine (generated test tones, no Python needed), PowerShell:

```powershell
$env:MUSIC_ENCODER_ENGINE = "node $PWD\mock-engine\mock-engine.mjs"
npm run tauri dev
```

Real engine from another place than this checkout's virtualenv (see `engine/README.md`):

```powershell
$env:MUSIC_ENCODER_ENGINE = "C:\path\to\repo\engine\.venv\Scripts\music-encoder-engine.exe"
# optional, for quick tests without model weights: $env:MUSIC_ENCODER_ENGINE_ARGS = "--model hpss-baseline"
npm run tauri dev
```

Runs are stored in `%APPDATA%\dev.musicencoder.app\runs\` (the 5 most recent are kept).

## Commands

```sh
npm test                 # vitest: mixer, state, description, pitch shifter, export, WAV, shortcuts, errors
npm run typecheck        # tsc --noEmit
npm run build            # type-check + Vite production build of the UI
cd src-tauri && cargo test   # Rust: contract parsing, config, export, runner (spawns the mock engine via node)
npm run tauri dev        # desktop app in dev mode
npm run tauri build      # release build + NSIS installer (src-tauri/target/release/bundle/nsis)
```

Mock engine on its own (writes stems into the git-ignored `mock-output/`):

```sh
node mock-engine/mock-engine.mjs process any-existing-file --out mock-output/run1 --json
node mock-engine/mock-engine.mjs models --json     # bs_roformer_sw (default), htdemucs_6s, mock-duo, mock-dev (development only)
# knobs: MOCK_ENGINE_DURATION=24  MOCK_ENGINE_STEP_MS=150  MOCK_ENGINE_FAIL=<stage>  MOCK_ENGINE_CRASH=<stage>
#        MOCK_ENGINE_NO_MODELS=1 (behave like an engine older than the models command)
#        MOCK_ENGINE_NO_CUDA=1 (behave like a machine without CUDA: htdemucs_6s becomes the default)
#        MOCK_ENGINE_DOWNLOAD_MB=699 (show the progress messages of a first-run weights download)
```

## Automated end-to-end check

`scripts/e2e-cdp.mjs` drives the running app through the DevTools protocol. It processes a file,
checks progress, the description and the mixer (play, speed, solo, mute, seek, sample alignment),
the keyboard shortcuts (real key events), the model list, export (it reads the written files back
and compares them with the stems), then cancel and an error case, and saves screenshots to the
git-ignored `screenshots/`.

Desktop app (PowerShell):

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
$env:MUSIC_ENCODER_ENGINE = "node $PWD\mock-engine\mock-engine.mjs"   # leave unset to use the real engine of this checkout
$env:MUSIC_ENCODER_EXPORT_DIR = "$env:TEMP\music-encoder-exports"   # exports go here without a save dialog
npm run tauri dev            # in one terminal
node scripts/e2e-cdp.mjs mock-output\input.mp4 --port 9222 --out screenshots\desktop --export-dir "$env:TEMP\music-encoder-exports"   # in another
# add --pick-model mock-duo (or hpss-baseline with the real engine) to check that the chosen model reaches the engine
```

`MUSIC_ENCODER_EXPORT_DIR` exists for this script only: native save dialogs cannot be driven.
Delete the folder afterwards; a 3-minute run leaves about 430 MB of WAV files in it.

Browser preview without Rust (dev only; the Rust commands are replaced by Tauri's `mockIPC`):

```sh
node mock-engine/mock-engine.mjs process package.json --out mock-output/preview --json
npm run dev
# open http://localhost:1420/?preview=mock-output/preview in Edge/Chrome
```

The native file dialog and OS drag-and-drop are not automated. They call the same function the
script uses.
