# Music Encoder desktop app

Tauri 2 app (Rust core in `src-tauri/`, React + TypeScript UI in `src/`). You drop in a video or
audio file. The app runs the engine (`engine/`, see `engine/CONTRACT.md`) and then shows a
description of the track and a mixer with every separated part. Design decisions:
[`docs/justification/app.md`](../docs/justification/app.md).

What it does:

- **Mixer:** one row per part with its waveform, volume, mute and solo; one speed control for
  everything, with or without keeping the pitch.
- **Backing track:** select parts (click a name, Ctrl-click or Shift-click, or the row's checkbox),
  then "Only these" or "All except these"; or a preset: Everything, No vocals, No guitar, No drums,
  No bass, Drums and bass (shown only when the track has those parts). Volumes are kept.
- **Practice:** transpose (-12 to +12 semitones), an A-B loop (Set A, Set B at the playhead; a seek
  outside the loop turns it off), a one-bar count-in at the track's tempo (off when no tempo was
  found). Transpose is in the exported mix too.
- **Keyboard:** Space plays or pauses; Up and Down choose a row; M mutes and S solos that row;
  Enter selects it, Shift+Up/Down selects more, Ctrl+A and Escape select all and none; `[` and `]`
  set the loop start and end at the playhead, L turns the loop on and off.
- **Export:** "Export…" saves the mix you hear (chosen parts, volumes, mute/solo, speed) as one
  WAV, 16-bit or 32-bit float, or copies chosen parts to a folder as separate files.
- **Model choice:** Settings lists the separation models the engine reports
  (`music-encoder-engine models --json`). A model added to the engine appears there by itself.
- **Links:** paste a YouTube, YouTube Music, SoundCloud, Bandcamp or Deezer link in the field
  next to "Choose a file…", or press Ctrl+V anywhere in the window, or drop a browser's `.url`
  shortcut. The engine's `resolve` answer is shown as a card (picture, title, artist, length,
  source); for Deezer, the YouTube upload it was matched with, why, and the other candidates to
  choose from; for an album or a playlist, its tracks. "Separate this track" starts the run,
  whose first step is "Fetching the audio". Over the mixer, the same field opens in a dialog and
  the loaded track stays until the new run starts. Pictures arrive from the engine as `data:`
  URIs: the window itself still loads nothing from the network. Downloading from YouTube and
  other sites may go against their terms of use; the app says so under the field.

## Design

The interface follows Arthur's design language "Pastel Hand-Drawn": cream paper, pencil-line
boxes, pastel washes a little off the lines, and the font Shantell Sans.

- `src/design/tokens.css` is the one place colours, sizes, fonts and textures are defined. It
  mirrors the design pack, which lives outside this repository; change the pack first, then
  mirror the change. What the app adds is in the file's last part.
- `src/design/fonts/` holds the font (SIL Open Font License 1.1, licence text beside it). The app
  loads nothing from the network.
- `src/styles.css` holds the pack's components, then the app's screens.
- Each separated part has one pastel everywhere it appears (`--stem-<name>` in the tokens).
- Why each choice was made, and the contrast and keyboard checks:
  [`docs/justification/app.md`](../docs/justification/app.md), section 17.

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

Default engine command, first one found:

1. In `npm run tauri dev` (debug builds only), the engine of this checkout,
   `../engine/.venv/Scripts/music-encoder-engine.exe`. So after `uv sync` in `engine/` there is
   nothing to configure.
2. The engine installed for the app, in `<app local data>/engine`
   (`%LOCALAPPDATA%\dev.musicencoder.app\engine` on Windows). Install it once with
   `powershell -ExecutionPolicy Bypass -File engine\scripts\install-for-app.ps1` (or
   `sh engine/scripts/install-for-app.sh` on macOS and Linux). This is how a release build finds
   its engine.
3. `music-encoder-engine` on `PATH`.

Settings shows which command is in use and where it came from, and, when there is none, where to
install it.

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
npm test                 # vitest: mixer, backing track, practice tools, state, description, pitch shifter, export, WAV, shortcuts, errors, design tokens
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
# links (invented answers, no network): a Deezer track link gets a match and alternatives, a
# Deezer album or playlist a track list, any other http(s) link a plain track
node mock-engine/mock-engine.mjs resolve https://www.deezer.com/track/90001 --json
node mock-engine/mock-engine.mjs process https://www.youtube.com/watch?v=x --out mock-output/link1 --json
#        a link with mock-error=<reason> fails with that reason (e.g. ...watch?v=x&mock-error=private)
#        MOCK_ENGINE_RESOLVE_MS=500 (how long resolve takes)  MOCK_ENGINE_NO_RESOLVE=1 (an engine older than resolve)
#        MOCK_ENGINE_FAIL=fetch (a link run that fails while fetching)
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

Two more scripts use the same connection and the same dev-only hooks; they check nothing:

```sh
node scripts/design-shots.mjs package.json --port 9222 --out screenshots/design    # the key screens at 1440x900
node scripts/playback-perf.mjs package.json --port 9222    # frame rate and audio clock while playing, pencil filters on and off
```

The backing track and practice tools have their own script. It clicks (with Ctrl and Shift) and
types like a user, reads the results back from the audio graph, plays a loop and a count-in, and
exports a transposed mix (pass the same folder as `MUSIC_ENCODER_EXPORT_DIR`). It takes a file or
a link:

```sh
node scripts/practice-check.mjs package.json --port 9222 --out screenshots/practice-mock --export-dir <dir>
node scripts/practice-check.mjs <CC-licensed link> --port 9222 --out screenshots/practice-link --export-dir <dir>
```

The link flow has its own script. It checks the card's states, the window's paste handler, the
focus after a lookup and the dialog over the mixer, and takes the screenshots at 1440x900:

```sh
node scripts/link-shots.mjs --port 9222 --out screenshots/links-mock          # with the mock engine: invented links, no network
node scripts/link-shots.mjs --port 9222 --out screenshots/links-real --real   # with the real engine: real links, downloads a CC BY SoundCloud track
```

After a `--real` run, delete its run folder (`%APPDATA%\dev.musicencoder.app\runs\...`): it holds
the stems of someone's music.

If port 1420 is taken (another checkout's dev server, for example), run Vite on another port
and tell Tauri about it with a small JSON file:

```sh
npx vite --port 1431 --strictPort          # in one terminal
# port.json: {"build":{"devUrl":"http://localhost:1431","beforeDevCommand":""}}
npx tauri dev --config path/to/port.json   # in another
```
