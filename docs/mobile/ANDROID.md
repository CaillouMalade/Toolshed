# Toolshed for Android

The phone app from [MOBILE-PLAN.md](MOBILE-PLAN.md): phase 0 and the MVP, Android only. It is
sideloaded from GitHub (no app store). This page covers how it is built, how it works, and what
only a real phone (Arthur's Galaxy Z Fold 7) can confirm.

## What it does

- **Files in.** "Choose a song" opens Android's file picker (audio and video). Any app can share a
  file to Toolshed through the share sheet; with Seal, download the song in Seal, then share it to
  Toolshed. Toolshed does not download from YouTube itself. A shared file is copied into the app.
  Opus files (Seal's usual format), and anything else the Rust decoder does not read, are first
  decoded to WAV by Android's MediaCodec.
- **The model, on first use.** HT Demucs 6 (`htdemucs_6s`). The app downloads its weights (about
  55 MB) once, when the user taps Download, from the same pinned Hugging Face revision as the
  desktop, and checks them against a SHA-256 fixed in the app. The weights are never part of the
  APK or the repository. BS-RoFormer stays desktop-only.
- **Separation, on the processor.** ONNX Runtime 1.32 (CPU, memory pool off) runs the network
  between the STFT and the inverse STFT, which are done in Rust (`app/src-tauri/sep`). The track
  goes through in 7.8 s windows with 25 % overlap, as on the desktop. Each window's output is
  streamed to disk with a checkpoint, so a run that Android stopped can carry on ("Carry on" on
  the start screen). The parts are kept as 16-bit FLAC (about 5 MB per 30 s for all six parts).
  A foreground service with a progress notification keeps the run going with the screen off; when
  the phone gets hot (thermal headroom from Android) the run rests between windows.
- **The library.** The same run folders and `result.json` as the desktop (`engine/CONTRACT.md`),
  read by the desktop's own `library.rs` and `contract.rs`.
- **Playback, native.** `app/src-tauri/player`: the six FLAC parts are streamed and mixed in one
  audio callback (AAudio through cpal), so they stay sample-locked. Mute, solo (double-tap a
  part's chip) and volume per part; speed from 0.25x to 2x with the pitch kept (the desktop's phase
  vocoder, ported to Rust) or following the speed; an A-B loop. The sound keeps playing with the
  screen locked, with play, pause and seek on the lock screen and in the notification, a pause when
  headphones are unplugged and when another app takes the sound.
- **Two screens.** The page follows the window's width, not the device: one column below 700 CSS
  px (the cover screen), the library beside the track above it (the inner screen). Folding or
  unfolding does not restart the app (`configChanges`), so the music goes on.

## How it is built

| Part | Where |
| --- | --- |
| Separation core (decode, STFT, ONNX Runtime, overlap-add, FLAC, result.json) | `app/src-tauri/sep` (crate `toolshed-sep`) |
| The network without its weights, and where each weight goes | made by `app/src-tauri/sep/export/export_graph.py` into `app/src-tauri/gen/model/` (git-ignored, embedded in the Android build) |
| Native player (streaming, mixing, phase vocoder, loop) | `app/src-tauri/player` (crate `toolshed-player`) |
| The phone's Tauri commands and the JNI functions | `app/src-tauri/src/mobile/` (Android only; the desktop's `run()` is unchanged) |
| Android shell: file picker, share sheet, model download, services | `app/src-tauri/gen/android/app/src/main/java/dev/musicencoder/app/` |
| Phone screens | `app/src/mobile/` (chosen in `main.tsx` when the Android shell is there; the desktop's `App.tsx` is unchanged) |

The page reaches Android through `window.ToolshedAndroid` (a `JavascriptInterface`); the
services read the run's progress and the player's state straight from Rust through four small JNI
functions, so they work while the page is asleep.

### Build commands

Needs the Android SDK (platform 36), NDK 29, JDK 21, Rust with the `aarch64-linux-android` and
`x86_64-linux-android` targets, and Node. On this laptop:

```sh
# Once: the network graph (needs the engine's Python with torch and demucs, and the onnx package)
python app/src-tauri/sep/export/export_graph.py --out app/src-tauri/gen/model --check

# The APK (from app/), one heavy job at a time
export JAVA_HOME=<jdk21> ANDROID_HOME=<sdk> NDK_HOME=<sdk>/ndk/29.0.14206865 CARGO_BUILD_JOBS=2
npx tauri android build --apk --target aarch64 --target x86_64
# -> app/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

Signing: the release build is signed when a properties file with `storeFile`, `storePassword`,
`keyAlias` and `keyPassword` exists at `$TOOLSHED_ANDROID_SIGNING`, else at
`~/.toolshed-android-signing/keystore.properties`. The key and its passwords never go in the
repository. Gradle is set to two workers, 2 GB of heap and Kotlin in process.

Install on a phone: allow installs from the file manager, open the APK. Or `adb install -r <apk>`.

### Tests

```sh
cd app/src-tauri
cargo test -j 2 -p toolshed-sep          # STFT, chunking, FLAC, activity, the pipeline
cargo test -j 2 -p toolshed-player       # sync, mute/solo, seek, loop, speed, pitch, peaks
cargo test -j 2 --test phone_result      # the desktop reads a phone run folder
cd .. && npx vitest run --maxWorkers=2   # includes src/mobile/mobile.test.tsx
```
