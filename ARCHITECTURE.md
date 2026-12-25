# Architecture

This is the map. Reasons and measurements are in [docs/justification](docs/justification/README.md), the engine agreement is [engine/CONTRACT.md](engine/CONTRACT.md), and commands are in [AGENTS.md](AGENTS.md).

## System

```text
Desktop
  React UI (app/src)
    | Tauri commands and event channels
  Rust core (app/src-tauri/src)
    | child process: CLI arguments in, JSON lines out
  Python engine (engine/src/music_encoder_engine)
    | writes
  run folder -> Rust reads and resamples -> Web Audio mixer

Android
  the same React UI, same command names
    | Tauri commands
  Rust core (app/src-tauri/src/mobile)
    |-- toolshed-sep: HT Demucs 6 through ONNX Runtime
    |-- toolshed-player: native playback and export
    `-- Kotlin and Chaquopy: selected engine Python files
```

On the desktop, neither side imports the other, so each can be tested alone. `app/mock-engine` implements the same contract with generated tones.

## Modules

| Path | Owns |
|---|---|
| `engine/src/music_encoder_engine/cli.py` | Arguments, event stream, exit codes (0 done, 1 failed, 2 bad usage) |
| `engine/src/music_encoder_engine/pipeline.py` | `process`: decode, separate, write, describe, chords |
| `engine/src/music_encoder_engine/storage.py` | Part files, gain, reading old and new formats |
| `engine/src/music_encoder_engine/rework.py` | Changes to a finished run, undo, reset |
| `engine/src/music_encoder_engine/separation` | `Separator` interface, `REGISTRY`, `MODEL_INFO`, pinned weights |
| `engine/src/music_encoder_engine/links` | Link lookup, Deezer to YouTube matching, yt-dlp |
| `engine/src/music_encoder_engine/playalong` | Chords, sections, tabs, drums, lyrics; `wordtimes.py` places the words of synced lyrics |
| `app/src-tauri/src/lib.rs` | Desktop commands, app setup, cancel, close, what survives a failed run |
| `app/src-tauri/src/runner.rs` | Engine processes, events, killing the process tree |
| `app/src-tauri/src/config.rs` | Engine lookup, data folders, settings |
| `app/src-tauri/src/setup.rs` | First-launch engine install |
| `app/src-tauri/src/library.rs` | Run folders as the library |
| `app/src-tauri/src/updates.rs` | Desktop update check and install |
| `app/src-tauri/pcm` | WAV and FLAC reading, resampling, waveform peaks |
| `app/src-tauri/sep`, `app/src-tauri/player` | Phone separation; phone playback and export |
| `app/src/state.ts` | App state as one pure reducer |
| `app/src/usePlayer.ts`, `app/src/mixer` | State to Web Audio, gains, loops, export |
| `app/src/playalong` | Play along views; `timeline.ts` puts each chord at its place in the lyrics |
| `app/src/mobile` | Android page code over the native player |
| `engine/android/phone_compat` | NumPy stand-ins for libraries the phone lacks |

## Separating a song

1. `start_run` takes the single run slot, creates a run folder and writes `track.json`.
2. `runner.rs` starts `<engine> process <input> --out <folder> --json`. A link is fetched first. FFmpeg decodes to 44.1 kHz stereo float.
3. The separator returns named parts. `--device auto` falls back to the processor when CUDA runs out of memory or the Apple GPU fails. Naming a device never falls back.
4. The engine writes the parts and the original, describes the track, writes `result.json`, then tries the chords. A chord failure does not fail the run.
5. Rust validates `result.json` and returns it. If the engine fails, crashes or is stopped after writing a valid one, Rust returns that saved track. A stopped run with no `result.json` is removed.
6. The UI asks for each part with `read_stem_pcm`, which undoes the gain and converts to the device rate. All parts start at one audio clock time. The playhead lives outside React state.

Without `--model`, the engine picks `bs_roformer_sw` on CUDA and `htdemucs_6s` elsewhere, the Apple GPU included.

## Run folder

| File | Writer | Notes |
|---|---|---|
| `result.json` | Engine; `toolshed-sep` on the phone | Source of truth for parts and paths |
| `mix.*`, `stems/<name>.*` | Same | First separation; never overwritten by `rework` |
| `stems/<name>.e<N>.*` | `rework` | One file per changed part |
| `track.json` | App | Where the song came from |
| `playalong/*.json` results | Engine | Chords, sections, tabs, drums, lyrics, and a beat cache |
| `playalong/chord-sheet.txt`, `playalong/chord-edits.json` | App | User work; the engine must not write them |
| `practice.json` | App | Practice memory |
| `drills.json` | App | "Build up speed" ladders of the kept loops (`app/src/drills.ts`, checked again in `playalong.rs`) |

The library sorts folders by what they hold:

- **Track:** `result.json` is valid and every listed part exists.
- **Damaged:** there is a `result.json`, but the track cannot be opened. It is listed apart, and only its own button deletes it.
- **Unfinished:** no `result.json`. "Remove" clears these, and never touches the other two.

Development builds keep runs under `dev-runs/<checkout id>` in the app data folder, not in `runs`.

## Invariants

- **Parts add up.** One gain per run, and `rework` moves sound between parts without changing their sum.
- **A saved result is safe.** `result.json` is replaced in one step, by `process` and by `rework`, which writes its new part files first. Nothing that fails afterwards deletes it.
- **Progress never goes down,** and a run ends with exactly one `done` or `error`. A process that dies without either has failed.
- **Every chord change over a lyric line is drawn once, in time order,** except changes more than a second after its last word, which only the chord strip shows.
- **Known word times are kept.** Only words without a time are placed, from the vocal part or, without one, by syllables. This works offline.
- **Export matches playback:** the same gains, speed and pitch rules. Exports are written to a `.part` file, then renamed.
- **File access is checked.** `read_stem_pcm` serves only files inside the runs folder, and library ids must name a run folder.
- **Downloads are pinned.** Setup tools and direct model downloads carry a SHA-256; the desktop Demucs and speech models use a pinned Hugging Face commit. Desktop updates must match the signing key built into the app.
- **Deezer audio is never downloaded.** Deezer supplies details and YouTube supplies the audio.

## Code that must change together

| Source | Counterpart | Guard |
|---|---|---|
| `app/src/mixer/resample.ts` | `app/src-tauri/pcm/src/lib.rs` | `app/src/mixer/resample.golden.json`, both sides |
| `app/src/mixer/phaseVocoder.ts` | `app/src-tauri/player/src/vocoder.rs` | `app/src-tauri/player/tests/vocoder_parity.rs` |
| `app/src/mixer/exportMix.ts`, `pitchCorrect.ts`, `wav.ts` | `app/src-tauri/player/src/export.rs` | `app/src-tauri/player/tests/playback.rs`; its TypeScript parity test is ignored by default |
| `stem_activity` in `describe.py` | `app/src-tauri/sep/src/activity.rs` | `toolshed-sep` tests |
| `separation/chunking.py`, `demucs_separator.py` | `app/src-tauri/sep/src/chunks.rs` | `app/src-tauri/sep/export/parity.py`, by hand |
| Libraries used by `describe.py` | `engine/android/phone_compat` | `engine/tests/test_phone_compat.py` |
| Imports of shared engine files | The file list in `app/src-tauri/gen/android/app/build.gradle.kts` | `engine/tests/test_android_package.py` |
| yt-dlp versions in `engine/uv.lock` | `app/src-tauri/gen/android/app/build.gradle.kts` | None |
| Command in `app/src-tauri/src/lib.rs` | `app/src-tauri/src/mobile/mod.rs`, `app/src/api.ts`, `app/src/dev/browserPreview.ts` | Typecheck covers TypeScript only |

Register a desktop command in `generate_handler!`; Android has its own list. Plugin permissions are in `app/src-tauri/capabilities/default.json`.

## Platforms

| | Windows | macOS (Apple Silicon) | Android |
|---|---|---|---|
| Separation | PyTorch, CUDA or CPU | PyTorch, Apple GPU or CPU | ONNX Runtime, CPU, HT Demucs 6 only |
| Page | WebView2 | WKWebView | Android WebView |
| Playback | Web Audio | Web Audio | AAudio through `toolshed-player` |
| FFmpeg | Downloaded at setup | Built into the app | None: Symphonia, then MediaCodec |
| Stop | `taskkill /T` | Process group | In-process cancel |
| Package | NSIS | Ad-hoc signed `.dmg` | Sideloaded signed APK |
| Updates | Tauri updater | Tauri updater | `AppUpdates.kt`, then the system installer |

All three read `latest.json` on the latest GitHub release. CI fills in the desktop entries and the Android one is added by hand ([docs/DESKTOP_UPDATES.md](docs/DESKTOP_UPDATES.md)). A desktop build without `TOOLSHED_UPDATE_PUBLIC_KEY` skips the check.

The desktop installers carry the engine wheel and lock file, not Python, PyTorch or weights. `setup.rs` installs those on first launch with a pinned uv. The Android graphs in `app/src-tauri/gen/model` are git-ignored, so a clean checkout cannot build the APK until both export scripts in `app/src-tauri/sep/export` have run.

## Known gaps

Read in source on 2026-12-25, not reproduced. Delete each line when it is fixed.

- **Settings can be lost:** `save_settings` in `app/src-tauri/src/config.rs` writes the file in place, and settings that cannot be read load as defaults.
- **Android is outside CI:** nothing compiles `app/src-tauri/src/mobile` or builds the APK on a pull request.
