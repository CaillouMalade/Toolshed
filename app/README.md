# Music Encoder desktop app

Tauri 2 app (Rust core in `src-tauri/`, React + TypeScript UI in `src/`). You drop in a video or
audio file. The app runs the engine (`engine/`, see `engine/CONTRACT.md`) and then shows a
description of the track and a mixer with every separated part. Design decisions:
[`docs/justification/app.md`](../docs/justification/app.md).

## Prerequisites (Windows)

- Rust stable with the MSVC toolchain (`rustup default stable-x86_64-pc-windows-msvc`)
- Visual Studio 2022 Build Tools, "Desktop development with C++" workload
- WebView2 runtime (already present on Windows 11)
- Node 24 / npm 11

Then, in `app/`: `npm install`.

## Choosing the engine

The app runs `<engine command> process <file> --out <run folder> --json <extra options>`.

| setting | env var (wins) | Settings field | default |
|---|---|---|---|
| engine command | `MUSIC_ENCODER_ENGINE` | Engine command | `music-encoder-engine` on `PATH` |
| extra options | `MUSIC_ENCODER_ENGINE_ARGS` | Extra engine options | none |

Mock engine (generated test tones, no Python needed), PowerShell:

```powershell
$env:MUSIC_ENCODER_ENGINE = "node $PWD\mock-engine\mock-engine.mjs"
npm run tauri dev
```

Real engine from its virtualenv (see `engine/README.md`):

```powershell
$env:MUSIC_ENCODER_ENGINE = "C:\path\to\repo\engine\.venv\Scripts\music-encoder-engine.exe"
# optional, for quick tests without model weights: $env:MUSIC_ENCODER_ENGINE_ARGS = "--model hpss-baseline"
npm run tauri dev
```

Runs are stored in `%APPDATA%\dev.musicencoder.app\runs\` (the 5 most recent are kept).

## Commands

```sh
npm test                 # vitest: mixer, state, description, pitch shifter
npm run typecheck        # tsc --noEmit
npm run build            # type-check + Vite production build of the UI
cd src-tauri && cargo test   # Rust: contract parsing, config, runner (spawns the mock engine via node)
npm run tauri dev        # desktop app in dev mode
npm run tauri build      # release build + NSIS installer (src-tauri/target/release/bundle/nsis)
```

Mock engine on its own (writes stems into the git-ignored `mock-output/`):

```sh
node mock-engine/mock-engine.mjs process any-existing-file --out mock-output/run1 --json
# knobs: MOCK_ENGINE_DURATION=24  MOCK_ENGINE_STEP_MS=150  MOCK_ENGINE_FAIL=<stage>  MOCK_ENGINE_CRASH=<stage>
```

## Automated end-to-end check

`scripts/e2e-cdp.mjs` drives the running app through the DevTools protocol. It processes a file,
checks progress, the description and the mixer (play, speed, solo, mute, seek, sample alignment),
then cancel and an error case, and saves screenshots to the git-ignored `screenshots/`.

Desktop app (PowerShell):

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
$env:MUSIC_ENCODER_ENGINE = "node $PWD\mock-engine\mock-engine.mjs"
npm run tauri dev            # in one terminal
node scripts/e2e-cdp.mjs mock-output\input.mp4 --port 9222 --out screenshots\desktop   # in another
```

Browser preview without Rust (dev only; the Rust commands are replaced by Tauri's `mockIPC`):

```sh
node mock-engine/mock-engine.mjs process package.json --out mock-output/preview --json
npm run dev
# open http://localhost:1420/?preview=mock-output/preview in Edge/Chrome
```

The native file dialog and OS drag-and-drop are not automated. They call the same function the
script uses.
