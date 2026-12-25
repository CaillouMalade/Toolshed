# Toolshed desktop app

Tauri 2 app (Rust core in `src-tauri/`, React + TypeScript UI in `src/`). You search for a song,
paste a link, or drop in a video or audio file. The app runs the engine (`engine/`, see `engine/CONTRACT.md`) and then shows a
description of the track and a mixer with every separated part. Design decisions:
[`docs/justification/app.md`](../docs/justification/app.md).

What it does:

- **About this track** (left column): key, tempo, length and the model as pills, then the parts
  present, loudest first. "Key unclear" when no key was found.
- **Mixer:** one row per part with its volume and a big waveform (click to jump); a row greys
  out when its part is not heard. The player bar at the bottom holds play, skip, the seek line,
  the speed (0.5x to 1.5x, with or without keeping the pitch) and the A-B loop.
- **Backing track:** a preset (Everything, No vocals, No guitar, No drums, No bass, Drums and
  bass, shown only when the track has those parts), or a part's chip: click takes it out of the
  mix or brings it back, double-click hears it alone (again: everything). Volumes are kept.
- **Practice** (left column): keep pitch, transpose (-12 to +12 semitones), a one-bar count-in
  at the track's tempo, and a metronome that clicks on the track's own beats (it follows the
  speed and the loop). The keyboard shortcuts are behind the "?". Transpose is in the exported
  mix too.
- **Utilities** (the top bar's button, with or without a song): a panel docked on the right edge;
  the app narrows beside it, so nothing is hidden. Drag its inner edge (or focus it and use the
  arrow keys, Home and End) between 260 px and half the window; a double-click puts it back to
  336 px, and the width is remembered. It holds a steady metronome (30 to 250 BPM, tap tempo, 2
  to 7 beats a bar with the first accented, its own volume) and a chromatic tuner with tunings
  (standard, drop D, half-step down, DADGAD, open D, E, G and C, bass): a needle gauge from −50
  to +50 cents, the note with its octave, the cents and the Hz, green when in tune (5 cents each
  way), and in a tuning the string it tunes to. Under it, reference notes: the tuning's strings,
  or the twelve notes of an octave in chromatic; a click plays the note (A = 440 Hz) for about
  two seconds, a second click stops it, and the tuner ignores the microphone while it sounds.
  The metronome keeps clicking while the song is looked at or played; closing the panel (the
  button, its X or Esc) stops everything in it. On a phone it is a sheet from the bottom.
- **Keyboard:** Space plays or pauses; left and right skip 10 s; Up and Down choose a mixer row
  from inside the mixer (elsewhere they scroll the page); M takes that row's part out or back and
  S hears it alone; `[` and `]` set the loop start and end at the playhead, L turns the loop on
  and off; - and + change the speed; O switches between the parts and the original.
- **Export:** "Export…" saves the full-length parts mix (volumes, speed, transpose) as one
  WAV, 16-bit or 32-bit float, or copies chosen parts to a folder as separate files.
- **Model choice:** Settings offers two models as cards with a speed and a quality gauge:
  BS-RoFormer SW ("Slower but better") and HT Demucs 6 (quick backing tracks), with the time for
  a 3-minute song (this computer's own once it has runs). Tracks made with the engine's other
  models still open.
- **Links:** paste a YouTube, YouTube Music, SoundCloud, Bandcamp or Deezer link in the field
  next to "Choose a file…", or press Ctrl+V anywhere in the window, or drop a browser's `.url`
  shortcut. The engine's `resolve` answer is shown as a card (picture, title, artist, length,
  source); for Deezer, the YouTube upload it was matched with, why, and the other candidates to
  choose from; for an album or a playlist, its tracks. "Separate this track" starts the run,
  whose first step is "Fetching the audio". Over the mixer, the same field opens in a dialog and
  the loaded track stays until the new run starts. Pictures arrive from the engine as `data:`
  URIs: the window itself still loads nothing from the network. Downloading from YouTube and
  other sites may go against their terms of use; the app says so under the field.
- **Search:** words in the same field ("Search" instead of "Look up") list the matching songs
  from Deezer (`music-encoder-engine search`); picking one looks up its Deezer link, so the
  YouTube match and its alternatives are shown as for a pasted Deezer link. "Back to the
  results" returns to the list.
- **Library:** every finished run (`%APPDATA%\dev.musicencoder.app\runs\<run>`, with a
  `track.json` saying what it was) is a track in "Your library", on the start screen and in the
  dialog the top bar's "Library" opens over the mixer: picture, title, artist, length, tempo,
  key, date, size. "New track", beside it, opens the search and link field.
  The words in the field narrow it. A file separated before opens from the library at once
  (unless Settings names a different model); a link separated before shows "Already in your
  library" with "Open from your library" and "Separate again". Tracks are deleted only by the
  user, one at a time, after a confirmation; the run in progress and the track in the mixer
  cannot be. Runs that did not finish are listed apart, with a button to remove them.
- **When a part did not come out right:** the **Fix** menu in the top bar: less bleed in a part,
  redo a part with the other model, pull guitar or piano out of Other, compare with the original
  (or O: plays the original track instead of the parts, at the same point), the list of changes
  with undo, and separating the whole track again with the other model into a new library
  track. Each repair opens a dialog with a part picker; changes run while the mixer plays and
  only the changed parts are read again. A failed run in the model or the graphics card offers
  the lighter model in one click.
- **Play along:** opens on Chords: a guitar shape for each chord of the song (power chords
  too), Now and Next, the chord line (a keyboard slider: left and right go chord by chord), and
  the lyrics with the chords over the words. Automatic LRCLIB lookup by artist and title is opt-in under
  Settings. "Wrong lyrics?" corrects them; a local transcription is offered
  otherwise. When the lyrics show a chorus that comes back, the sections (Intro, Verse, Chorus,
  Bridge, Instrumental, Outro) sit above the chords: the name plays from there, the loop button
  loops it. Tab (Beta) draws a guitar or bass tab. Change the guitar source to rebuild it.
- **Time estimates:** from this machine's own past runs (else the speeds measured on the
  development laptop), on a link's card before it starts, as the time left while a run goes,
  next to each fix and each model. Settings can turn the letter-key shortcuts off.

## Design

The interface has two looks from Arthur's design packs, picked in Settings > Theme. "Sienna Grit"
is the default since v0.5.0-beta.3: flat earth colours, ink outlines, worn paint over clay, the
fonts Geologica and Spline Sans Mono. "Pastel Hand-Drawn", the app's first look, has cream paper,
pencil-line boxes, pastel washes a little off the lines, and the font Shantell Sans. Someone who
chose it before keeps it.

- `src/design/tokens.css` is the one place colours, sizes, fonts and textures are defined. It
  mirrors the design pack, which lives outside this repository; change the pack first, then
  mirror the change. What the app adds is in the file's last part.
- `src/design/fonts/` holds the fonts (SIL Open Font License 1.1, licence texts beside them). The app
  loads nothing from the network.
- `src/styles.css` holds the pack's components, then the app's screens.
- Each separated part has one pastel everywhere it appears (`--stem-<name>` in the tokens).
- Sienna Grit is one token layer,
  `src/design/sienna.css`, active under `<html data-theme="sienna">`: it maps the app's variables
  to the pack's tokens and restyles only buttons, fields, checks, sliders, cards, dialogs, tags and
  the waveforms. It follows the same light or dark setting. The choice is saved on this computer
  (`src/design/theme.ts`); with nothing saved it is Sienna Grit. `src/design/sienna.test.ts` holds its
  contrast checks.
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
   (`%LOCALAPPDATA%\dev.musicencoder.app\engine` on Windows). An installed app puts it there
   itself: on first launch the start screen shows **Set up the engine**, which downloads uv,
   Python, the locked libraries (CUDA or CPU PyTorch) and, on Windows, an LGPL FFmpeg, then
   checks the engine starts (`src-tauri/src/setup.rs`, `src/components/EngineSetup.tsx`,
   docs/justification/app.md section 30). From a checkout,
   `powershell -ExecutionPolicy Bypass -File engine\scripts\install-for-app.ps1` (or
   `sh engine/scripts/install-for-app.sh`) installs it there too.
3. `music-encoder-engine` on `PATH`.

Settings shows which command is in use and where it came from, and offers **Set up the engine**
(again) in an installed app.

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

Runs are stored in `%APPDATA%\dev.musicencoder.app\runs\` (all of them are kept: they are the library, and only the user deletes one).

## Commands

```sh
npm test                 # vitest: mixer, backing track, practice tools, state, description, pitch shifter, export, WAV, shortcuts, errors, design tokens
npm run typecheck        # tsc --noEmit
npm run build            # type-check + Vite production build of the UI
cd src-tauri && cargo test   # Rust: contract parsing, config, export, runner (spawns the mock engine via node)
npm run tauri dev        # desktop app in dev mode
npm run tauri build      # release build + NSIS installer (src-tauri/target/release/bundle/nsis); on a Mac, the .dmg
node scripts/fresh-install-check.mjs --installer <setup.exe> --dir <new folder> --cache <new folder> --file <audio> --link <url> --cleanup
                         # installs it fresh and drives first launch, setup, a file and a link (see the script's header)
```

Mock engine on its own (writes stems into the git-ignored `mock-output/`):

```sh
node mock-engine/mock-engine.mjs process any-existing-file --out mock-output/run1 --json
node mock-engine/mock-engine.mjs models --json     # bs_roformer_sw (default), htdemucs_6s, mock-duo, mock-dev (development only)
# knobs: MOCK_ENGINE_DURATION=24  MOCK_ENGINE_STEP_MS=150  MOCK_ENGINE_FAIL=<stage>  MOCK_ENGINE_CRASH=<stage>
#        MOCK_ENGINE_AFTER_RESULT=fail|crash|hang (go wrong during the chords, once result.json is written)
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
# play along on a finished mock run (Am F C G at 120 BPM, placeholder words, never a real song's):
node mock-engine/mock-engine.mjs chords mock-output/run1 --json
node mock-engine/mock-engine.mjs tab mock-output/run1 --part bass --json
node mock-engine/mock-engine.mjs lyrics mock-output/run1 --json
#        MOCK_PLAYALONG_STEP_MS=120 (delay between its events)  MOCK_PLAYALONG_FAIL=1 (fail with an input error)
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
A new run stores FLAC parts and the original. Folder size depends on the audio.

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

The app follows the system's light or dark setting (night paper: `src/design/night.css`, the
numbers in `docs/justification/night-paper.md`). Two scripts check it against the browser
preview, with the setting emulated; both need a run folder with play-along files and exit 1 on a
failure. `&setup=fresh` on the preview URL shows the first-launch engine setup:

```sh
node mock-engine/mock-engine.mjs process package.json --out mock-output/preview --json
node mock-engine/mock-engine.mjs chords mock-output/preview    # then `tab` and `lyrics`, the same way
node scripts/theme-shots.mjs --url "http://localhost:1420/?preview=mock-output/preview" --port 9222 --out screenshots/theme      # 16 screens, light and dark, switched live
node scripts/contrast-audit.mjs --url "http://localhost:1420/?preview=mock-output/preview" --port 9222 --out contrast.json      # every visible text against what is behind it
```

The backing track and practice tools have their own script. It clicks (with Ctrl and Shift) and
types like a user, reads the results back from the audio graph, plays a loop and a count-in, and
exports a transposed mix (pass the same folder as `MUSIC_ENCODER_EXPORT_DIR`). It takes a file or
a link:

```sh
node scripts/practice-check.mjs package.json --port 9222 --out screenshots/practice-mock --export-dir <dir>
node scripts/practice-check.mjs <CC-licensed link> --port 9222 --out screenshots/practice-link --export-dir <dir>
```

"Build up speed" has its own, on Windows. It starts the debug app itself, muted, on an empty
folder, with parts made in memory (nothing is written as audio), clicks and types, reads
`drills.json` back, closes the window and opens it again. With `--render-only` it renders the
ladder offline through the real pitch corrector and measures it. `npm run dev` must be running:

```sh
node scripts/drill-check.mjs <debug app .exe> <empty folder> --port 9222 --shots screenshots/drill
node scripts/drill-check.mjs <debug app .exe> <another empty folder> --port 9222 --render-only
```

The library and the search have their own script. It separates the file, opens it again and a
moved copy of it from the library, filters the list, removes an unfinished run (a folder it
makes), searches, separates a link and opens it again from the library, checks the keyboard and
the focus, shows a track whose folder went away, and deletes everything it made through the
interface (it never touches the run folders that were there before):

```sh
node scripts/library-check.mjs <file> --search "sea glass" --link https://soundcloud.com/mock/night-drive --port 9222 --out screenshots/library-mock
node scripts/library-check.mjs <file> --search "<artist and title>" --link <CC-licensed link> --port 9222 --out screenshots/library-real
```

Fixing parts has its own script (real engine recommended). It separates the file or the link,
checks the A/B with O through the audio graph's gains, opens a Fix panel from the keyboard,
applies less bleed, redoes a part with another model and runs the guitar specialist on Other
while playing, checks a refused change and Stop, undo and back to the first separation, the
focus, 400 px wide, and "Try another model…"; it deletes only the run folders it started:

```sh
node scripts/fix-check.mjs <file> --port 9222 --out screenshots/fix-real
node scripts/fix-check.mjs --link <CC-licensed link> --port 9222 --out screenshots/fix-link
```

Two more checks read the running app rather than drive a feature. `audio-thread-check.mjs`
plays a separated track at 1, 0.5, 0.75 and 1.5x and reads WebView2's own playout statistics
(underruns, the audio clock against the wall clock; docs/justification/app.md section 40).
`a11y-check.mjs` reads Chromium's accessibility tree and walks each surface with real Tab presses
(names, focus rings, no trap, every control reached, dialogs; section 43); with `--setup-only` it
checks the engine setup screen of a release build started with an empty `MUSIC_ENCODER_DATA_DIR`
(set `MUSIC_ENCODER_CACHE` and `WEBVIEW2_USER_DATA_FOLDER` to new folders too), installing
nothing:

```sh
node scripts/audio-thread-check.mjs <file> --port 9222 --seconds 15
node scripts/a11y-check.mjs <file> --port 9222 --out screenshots/a11y
node scripts/a11y-check.mjs --setup-only --port 9222 --out screenshots/a11y-setup
```

Play along has its own script. It stops a job part-way, makes the chords, a tab and the lyrics,
then plays the track at 1x, at 0.5x and in an A-B loop and reads the chord named "now", the tab
strip's position and the current lyric line against the files the engine wrote; it also checks
the keyboard in the lyrics, the transpose, reduced motion, the track opened again from the
library, and 400 px wide. With the mock engine, start the app with `MOCK_PLAYALONG_STEP_MS=500`
so there is time to press Stop:

```sh
node scripts/playalong-check.mjs package.json --port 9222 --out screenshots/playalong-mock
node scripts/playalong-check.mjs <a CC-licensed song file> --artist "<artist>" --title "<title>" --port 9222 --out screenshots/playalong-real
```

The results stay in the track's run folder. After a real run, delete the run folder: it holds
the stems, and the lyrics, of someone's song.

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
