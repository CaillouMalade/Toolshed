# Toolshed for Android

The desktop app on a phone, Android only, sideloaded from GitHub (no app store). Arthur's rule
(2026-12-08): the Android app is the desktop app adapted to Android, the same features and the
same flow; only what a phone cannot run, and the layout, change. This page covers what changed
and why, how it is built, what was checked on the emulator, and what only a real phone can
confirm. The outer screen of a foldable and slab phones get the phone layout; the Galaxy Z Fold's
inner screen gets the desktop window's two columns. The plan it started from is
[MOBILE-PLAN.md](MOBILE-PLAN.md).

## The same app

The page is the desktop's `App.tsx`, with its components, reducer and words. The Rust core
answers the desktop's commands under the same names, with the same arguments and answers
(`src/api.ts`), and keeps the same library: run folders, `result.json` and `track.json`, read by
the desktop's own `library.rs` and `contract.rs`. A run folder made on the phone opens on the
desktop (`app/src-tauri/tests/phone_result.rs`).

- **Find a song, paste a link.** The same field and cards as the desktop: type an artist or a
  title (Deezer search), pick a song, check the YouTube upload it was matched with, start. A
  YouTube, YouTube Music, Deezer, SoundCloud or Bandcamp link works too, pasted or shared to
  Toolshed from another app (the share sheet's text). This runs the desktop engine's own links
  code (`engine/src/music_encoder_engine/links`) and yt-dlp, inside the app.
- **Or a file.** "Choose a file…" opens Android's picker; any app can share an audio or video
  file to Toolshed.
- **The model on the first run.** As on the desktop, the start screen says HT Demucs 6 downloads
  about 55 MB first; the first separation downloads it in its "Loading the model" stage, from the
  same pinned Hugging Face revision, checked against the SHA-256 fixed in the app. The weights
  are never in the APK or the repository.
- **The mixer and the player bar,** the same components: mute, solo, volume per part, speed with
  the pitch kept, the A-B loop, the backing-track presets, the waveforms.
- **The theme (since android-v0.5.0-beta.3).** Sienna Grit by default, Pastel Hand-Drawn kept
  for whoever chose it, in Settings > Theme as on the desktop, both light and dark with Settings
  > Appearance (or the phone's setting), the same bundled fonts. The page tells the shell its
  theme (`setTheme` on the bridge), and `MainActivity.kt` paints the window behind the page,
  which the status and navigation bars show, in that theme's paper, and keeps it for the next
  start; the splash (`res/values*/colors.xml`) is Sienna Grit's ground, #EFE2CE or #231705.
- **Utilities (since android-v0.5.0-beta.3).** The top bar's metronome button opens the steady
  metronome and the tuner's gauge. On a phone held upright it is a sheet from the bottom of the
  screen over the dimmed page (a tap on the page, the X or back closes it); from 700 CSS px
  (the Fold's inner screen) it is the desktop's drawer on the right. The app going to the
  background or the screen going off stops the metronome (its audio output let go) and the
  tuner (the microphone let go).
- **The tuner's microphone.** `RECORD_AUDIO` (and `MODIFY_AUDIO_SETTINGS`, which the webview
  asks for with it) in the manifest. The first tick on Listen makes the page's `getUserMedia`
  ask, and wry's webview client asks Android for the permission; refused, the panel says so and
  ticking Listen asks again, and once Android stops asking, "Open Android settings" opens
  Toolshed's page in Android's settings (`openAppSettings` on the bridge).

## What a phone forces

| | desktop | Android | why |
| --- | --- | --- | --- |
| separation | the Python engine (PyTorch), any of its models | HT Demucs 6 through ONNX Runtime in Rust (`app/src-tauri/sep`), on the processor, in 7.8 s windows streamed to disk | no PyTorch on Android; HT Demucs is the one model light enough for a phone (Arthur: no BS-RoFormer on the phone) |
| links and search | the engine's `resolve`, `search` and fetch, in its Python | the same Python files, run by Chaquopy inside the app | Python cannot be installed beside an Android app |
| the track's analysis (tempo, beats, meter, key, loudness, each part's activity) | the engine's `describe.py` on librosa, SciPy and pyloudnorm | the same `describe.py`, run by Chaquopy on NumPy 1.26.2 and soxr, with `engine/android/phone_compat` in place of librosa, SciPy, pyloudnorm and soundfile, on the separation's unrounded parts and mix | Chaquopy has no SciPy, numba or scikit-learn for Python 3.11 and later, so librosa cannot be installed; the stand-ins are its algorithms in NumPy, checked against it (`engine/tests/test_phone_compat.py`) |
| YouTube's JavaScript | Deno (a Python package) | QuickJS-NG 0.18.0, built from source with the NDK (`gen/android/quickjs`) | Deno has no Android build; yt-dlp-ejs supports QuickJS-NG |
| decoding | FFmpeg | Rust (symphonia) for AAC, MP3, FLAC, Vorbis, WAV, ALAC; Android's MediaCodec for the rest (Opus, YouTube's usual audio) | no FFmpeg in the APK |
| the parts on disk | 32-bit float WAV, and the original as `mix.wav` | 16-bit FLAC, and the original as `mix.flac`, all scaled by `separator.stem_gain` in `result.json` so the loudest part or the original fits, which the native player undoes | for a 4-minute song the six float WAVs take 526 MB, the six FLACs 80 MB |
| playback | Web Audio in the page | native (`app/src-tauri/player`, AAudio), with the desktop's phase vocoder ported to Rust | the page's sound stops when the screen locks; the native player goes on, with lock-screen and notification controls |
| a run Android stops | - | carries on from its last window ("Carry on" on the start screen) | Android may stop an app in the background |
| the model's download | in the engine | Kotlin (`ModelDownload.kt`), asked by the Rust run | the Rust core has no HTTP client of its own |
| files in | drop, or a file dialog | Android's picker and the share sheet, copied into the app | no file paths on Android |
| Export | the page renders the mix from the parts it decoded (exportMix.ts, wav.ts) and saves it through a save dialog; the parts are copied | the same render in Rust (`player/src/export.rs`, identical to the TypeScript sample for sample), written into the file chosen in Android's save dialog; the parts are written as 32-bit float WAV from the FLAC parts | the phone's page holds no decoded parts (the native player streams them); Android has no file paths |
| Play along's chords, Paste chords, sections, tabs, drum sheet, lyrics | the engine's `chords`, `tab`, `drums` and `lyrics` commands (librosa; the chord model in PyTorch, Basic Pitch in onnxruntime for Python) | the engine's own play-along code run in the app's Python over `phone_compat`, on the parts decoded by Rust into raw float files; the chord model's and Basic Pitch's networks through ONNX Runtime in Rust, their input and output handled by the engine's own Python | no PyTorch or librosa on Android |
| the Fix menu's less bleed, undo and reset | the engine's `rework` (PyTorch's STFT), writing float WAV edits (`stems/<part>.e<N>.wav`) | the same `rework.py` in the app's Python, its STFT on NumPy (`phone_compat/torch.py`), in 6 s blocks read from the parts' raw files (QUALITY.md, loop 2); the parts it changes come back as raw floats and Rust writes them as `stems/<part>.e<N>.flac` at the run's `stem_gain`, then puts the engine's `result.json` in place | no PyTorch on Android, and only Rust writes FLAC |
| the window's layout | two columns above 1040 px: About this track, Practice and Repeat on the side, the mixer beside them, Play along under both | one column on a phone's or a folded Fold's screen; two columns from 700 CSS px wide (a Fold's inner screen, or a phone held sideways), the side 330 to 380 px wide because Practice's volume row needs about 330 at the phone's text size (`src/mobile/phone.css`) | a phone screen is narrower than the desktop's breakpoint, a Fold's inner screen is not much narrower |
| a run that fails or is stopped | the file stays where it was; a failed run's folder is kept (its path in Details) | the file goes back where it arrived (the phone had moved it into the run's folder) and the folder goes, partial parts and all; the free space the run needs is checked once the track is read, before separating (QUALITY.md, loop 1) | the phone keeps a picked file inside the app so a run Android stops can carry on; a phone's storage is small, and a failed run's raw parts take hundreds of MB |
| the back button | none: a window has no back | closes an open menu or dialog, then the Utilities panel, then leaves a track's page for the start screen; with nothing to go back from, it puts the app away without closing it, so a separation carries on (`MainActivity.kt`) | Android's own back button and gesture; closing the app at the start screen would stop a separation running in it |
| the A/B with the original | the O key | an Original button in the mixer's heading; the original plays as one more source of the native player, silent unless heard | no keyboard |

### What the phone does not do, and why

Arthur's rule: what can be like the desktop is like the desktop. These cannot run on the phone
as the desktop runs them, checked on 2026-12-08 against the packages Chaquopy publishes for
Android (chaquo.com/pypi-13.1). The app needs Python 3.11 or later, because yt-dlp 2026.11.23
requires it, and for 3.11 and later Chaquopy has numpy 1.26.2, soxr and cffi but **no scipy,
no scikit-learn and no numba** (its newest scipy and scikit-learn are for Python 3.10, its only
numba for 3.8), and no soundfile, onnxruntime, ctranslate2 or torch.

| desktop feature | why not on the phone |
| --- | --- |
| Transcribing the singing, and timing lyrics lrclib.net has only without times | faster-whisper with ctranslate2 has no Android wheel; the lrclib.net lookup and the word timing of synced lyrics run as described above, and the phone says where the speech model would be needed |
| The Fix menu: try another model, redo a part, look inside Other | they run the other models (BS-RoFormer and the specialists, PyTorch; Arthur: HT Demucs only on the phone); less bleed, undo and reset run as on the desktop |
| Other separation models | PyTorch; HT Demucs 6 is the one model on the phone, through ONNX Runtime |

Adapted for a touch screen: files arrive through Android's picker and share sheet instead of
being dropped on the window; the keyboard shortcuts (their help and the letter keys in Settings)
are not shown; the engine's command and arguments (Advanced engine settings) have nothing to
point at. Appearance and Interface size are saved in the desktop's settings file with the
desktop's checks, and applied through Android's night mode and the WebView's text zoom. The
activity log is the desktop's (`activity.rs`, next to the settings file, with each run's start
and end); "Save the activity log…" hands the redacted log to Android's share sheet (Files,
Drive, mail), the phone's way of saving a file. Where the desktop says "this computer" or names a keyboard shortcut,
the phone says "this phone" and leaves the shortcut out. The A/B with the original, the
O key on the desktop, is an Original button in the mixer's heading.

## How it is built

| Part | Where |
| --- | --- |
| Separation core (decode, STFT, ONNX Runtime, overlap-add, FLAC, result.json) | `app/src-tauri/sep` (crate `toolshed-sep`) |
| The network without its weights | made by `app/src-tauri/sep/export/export_graph.py` into `app/src-tauri/gen/model/` (git-ignored, embedded in the Android build) |
| The desktop's analysis on the phone | `engine/src/music_encoder_engine/describe.py` as is, over `engine/android/phone_compat` (NumPy ports of the librosa 1.0.1, SciPy, pyloudnorm and soundfile functions it calls); `toolshed_android.analysis` runs it on the run's raw parts before they are deleted |
| Play along's chords on the phone | `app/src-tauri/src/mobile/playalong.rs` decodes the parts and runs the chord model's network (`sep/src/chordnet.rs`); `toolshed_android._playalong` runs the engine's `cli.run_playalong` in process, its JSON events forwarded as progress |
| The tabs' note transcription | `toolshed_android._tab_input` records the windows the engine's `transcribe()` cuts; `sep/src/basicpitch.rs` runs them through the desktop's `nmp.onnx`; `_playalong` replays the outputs to the engine's `tab` command in place of its onnxruntime session |
| The chord model's network without its weights | made by `app/src-tauri/sep/export/export_chordnet.py` into `app/src-tauri/gen/model/` (git-ignored, embedded); the weights are read in place from the downloaded checkpoint |
| Native player (streaming, mixing, phase vocoder, loop, metronome) | `app/src-tauri/player` (crate `toolshed-player`) |
| The desktop's commands on the phone, and the JNI functions the services read | `app/src-tauri/src/mobile/` (Android only; the desktop's `run()` is unchanged) |
| What Rust asks of Android: Python, the model's download, the services | `ToolshedPlugin.kt` (a Tauri plugin) and `toolshed_android.py` |
| The picker, the share sheet, the services | `app/src-tauri/gen/android/app/src/main/java/dev/musicencoder/app/` |
| The page | `app/src/App.tsx`; `app/src/mobile/` holds the native player hook and `phone.css` (loaded only on Android, everything under `html.android`) |

### Build commands

Needs the Android SDK (platform 36), NDK 29, JDK 21, Rust with the `aarch64-linux-android` and
`x86_64-linux-android` targets, Node, and Python 3.13 (Chaquopy compiles the Python files with
it, and it builds QuickJS-NG). On this laptop:

```sh
# Once: the network graph (needs the engine's Python with torch and demucs, and the onnx package)
python app/src-tauri/sep/export/export_graph.py --out app/src-tauri/gen/model --check
# Once: the chord model's graph (the same Python, the checkpoint in the engine's model cache)
python app/src-tauri/sep/export/export_chordnet.py --out app/src-tauri/gen/model --check

# The APK (from app/), one heavy job at a time
export JAVA_HOME=<jdk21> ANDROID_HOME=<sdk> NDK_HOME=<sdk>/ndk/29.0.14206865 CARGO_BUILD_JOBS=2
npx tauri android build --apk --target aarch64 --target x86_64
# -> app/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
```

The Gradle build also downloads, at pinned versions: Python 3.13 for Android and Chaquopy 17.2.0
(Maven Central), yt-dlp 2026.11.23, yt-dlp-ejs 0.8.0 and certifi 2026.11.20 (the engine's
`uv.lock` versions, from PyPI), and the QuickJS-NG 0.18.0 source (GitHub, checked against its
SHA-256 before it is compiled).

Signing: the release build is signed when a properties file with `storeFile`, `storePassword`,
`keyAlias` and `keyPassword` exists at `$TOOLSHED_ANDROID_SIGNING`, else at
`~/.toolshed-android-signing/keystore.properties`. The key and its passwords never go in the
repository. Gradle is set to two workers, 2 GB of heap and Kotlin in process.

Install on a phone: allow installs from the file manager, open the APK. Or `adb install -r <apk>`.

### Tests

```sh
cd app/src-tauri
cargo test -j 2 -p toolshed-sep          # STFT, chunking, FLAC, activity, the pipeline
cargo test -j 2 -p toolshed-player       # sync, mute/solo, seek, loop, speed, pitch, peaks, metronome
cargo test -j 2 --test phone_result      # the desktop reads a phone run folder
cd .. && npx vitest run --maxWorkers=2   # includes src/mobile/mobile.test.tsx
node scripts/phone-shots.mjs --url "http://localhost:1420/?preview=mock-output/<run>" --width 390 --height 844 --theme sienna --scheme light
                                         # the page as the Android app in a desktop Chromium (see the script's header)
cd ../engine && uv run pytest tests/test_bundled_tools.py   # yt-dlp finds QuickJS when the app gives it
uv run pytest tests/test_phone_compat.py   # each stand-in against librosa, SciPy, pyloudnorm, soundfile; describe() identical
uv run pytest tests/test_phone_playalong.py   # chords, sheet, drums over phone_compat; the bridge, the tab's record and replay, less bleed, undo, reset
```

## Checked on the emulator (2026-12-08)

An Android 15 x86_64 emulator with 4 GB of memory, on this laptop's processor, the signed
release APK. The test song: a 4-minute commercial song (248.4 s), searched by name in the app.

- **Search and fetch.** The Deezer search answered from inside the app; the YouTube match came
  through yt-dlp and QuickJS-NG; 4.2 MB of Opus, decoded by MediaCodec.
- **Separation.** 43 windows of 7.8 s. Decode 1.0 s, loading the model 2.7 s, separating 146.7 s,
  writing the FLACs 43.7 s: 194 s for the whole song. The sum of the six parts against the mix:
  22.0 dB, as on the desktop. All six parts opened in the mixer with their waveforms.
- **About this track.** Key B minor, 116 BPM, 4/4, as on the desktop (below). The Metronome
  turns on and the track plays with it; the clicks themselves (their times, pitch, level, the loop
  and the speed) are checked by the player's tests, not by ear on the emulator.
- **Playback.** Play, pause and seeking; mute, solo and the "No vocals" preset; speed 1.25x
  measured at 1.246x (13.73 s of song in 11.02 s); the A-B loop; playback goes on with the
  screen off and in the background, with the notification's controls.
- **Settings.** Light and Dark apply at once, System follows the phone; Interface size 125%
  enlarges the page; "Save the activity log…" opens the share sheet with the redacted log.

### The same description as the laptop

The same WAV again, on the 4 GB emulator with the `android-parity` APK (NumPy 1.26.2 and soxr
0.4.0 from Chaquopy): the phone's `result.json` against the desktop engine's (0.4.1, laptop
processor) holds the same `description` and the same activity for each part, field for field:
116.1 BPM, 472 beats with every time identical, 4/4 (confidence 0.82, first downbeat 1.741 s),
B minor (correlation 0.642, runner-up F# minor), from the pitched parts, -10.5 LUFS, the same
summary. Describing took 10.5 s on the emulator after a 166 s separation; 4.3 s on the laptop
through `phone_compat`, 5.3 s through librosa. The 16-bit storage does not enter: the phone
describes the unrounded parts and mix from its work folder before deleting them, as the desktop
describes its float parts. On a 2.5 GB emulator Android stopped the app during the separation
itself (low memory), before any of this runs.

### The same chords as the laptop

The same run as above, on the `android-parity` APK, against the desktop engine's `chords` on the
same parts: Find the chords gives the desktop's `chords.json` change for change (136 changes,
B minor, 472 beats); with "Use the chord model" the phone downloads the 27.5 MB checkpoint,
checks it, and gives the desktop's `chords --model chordnet` again exactly (129 chords, the same
times, labels and key). Paste chords ("Bm D F#m E") gives the desktop's `chord-sheet.json` (4
placed); `sections.json` is the desktop's; Fix this chord saves `chord-edits.json`; Stop stops.
The chord model's graph, through ONNX Runtime, against PyTorch: largest logit difference
2.4e-6, the same class on every frame. Finding the chords took 9.1 s on the emulator against
7.9 s on the laptop. The parts' temporary float files are deleted after each job.

### The same tabs and drum sheet as the laptop

The phone's run of the same song, its 16-bit parts pulled from the emulator and given to the
desktop engine at the track's level: the desktop's `tab --part guitar`, `tab --part bass` and
`drums` give the phone's `tab-guitar.json`, `tab-bass.json` and `drums.json` exactly. Against
the desktop's own separation of the song, whose parts differ a little (above), the tabs stay
close: 1,644 of 1,646 guitar notes and 491 of 506 bass notes on the same string and fret within
30 ms, all 1,780 drum hits on the same drum. The first tab downloads Basic Pitch (230 KB).

### The same lyrics as the laptop

The test song's names are not known, so a public lrclib.net entry of the same length (4:08)
stood in: the phone looked it up over the network, timed its words on the vocal part and named
the sections from it, and the desktop engine on the phone's parts gave the same `lyrics.json`
and `sections.json`, with the same chords (with the chord model), tabs and drum sheet. The
words are not this song's; the check is that the same code gives the same result. "Transcribe
the singing" is not shown; the wording when lrclib.net has nothing, or only unsynced lyrics, is
checked by the tests (`playalong/state.test.ts`, `engine/tests/test_phone_playalong.py`), not
on the emulator.

### The same change of parts as the laptop

On the test song, Fix → One part isn't separated well → the guitar, less bleed 50%, while it
played: the change took 90 s on the emulator (38 s of it the engine's arithmetic; the laptop's
engine takes 9.5 s), all six parts were written as `stems/<part>.e1.flac`, and the player went
on from where it was with the new files. The desktop engine, given the phone's parts before the
change, made the same change: the same measures for every part (present, share, loudness,
active ranges), the same label and list of changed parts, and the same samples once rounded to
16 bits as the phone stores them (at most one step apart, in a few samples); no sample reached
full scale. Undo (3 s) and Back to the first separation put `result.json` back on the first
parts, removed the edit files and reopened the first parts in the player. The Fix menu lists
only "One part isn't separated well…" and "A part is missing…" (none was missing in this song,
so the second was not tried on the emulator; it is the page's own, as on the desktop).

### The same separation as the laptop

The same song as a 44.1 kHz WAV, separated by the desktop engine (`process --model htdemucs_6s`,
the desktop's settings: overlap 0.25, no shifts, 7.8 s segments, 32-bit float) and by the phone
from the same file (same settings, through ONNX Runtime). Both give 10,955,028 samples per part.
Phone against the laptop's processor, after undoing `stem_gain`:

| part | SDR (dB) | largest difference (16-bit steps) |
| --- | --- | --- |
| drums | 82.2 | 5.3 |
| bass | 80.4 | 3.9 |
| other | 70.3 | 12.4 |
| vocals | 78.4 | 5.6 |
| guitar | 68.9 | 4.1 |
| piano | 64.9 | 2.8 |
| all six | 77.8 | |

The difference sits about 98 dB under full scale for every part. Rounding the laptop's parts to
16 bits the way the phone stores them gives 82.6, 80.7, 71.4, 78.8, 69.2 and 65.2 dB on its
own: the difference is the 16-bit storage. Rounded the same way, about 95% of samples are
identical, and the rest differ by a few steps (ONNX Runtime and PyTorch add in a different
order). For scale, the laptop's own processor and graphics card differ by 61.1 dB; the phone
against the graphics card gives 61.0 dB.

Two things are not identical by design: the parts are 16-bit FLAC (above), and a link's audio
is decoded by MediaCodec at 48 kHz and resampled in Rust where the desktop uses FFmpeg. Speed:
the laptop's processor separates the song in 77 s, its graphics card in 9 s, the emulator in
147 s.

### The Fold's inner screen

The emulator set to the Fold 7's inner screen (`adb shell wm size 1968x2184`, `wm density 420`:
750 by 832 CSS px) shows the desktop window's two columns: About this track, Practice and
Repeat on the side, the mixer beside them, Play along under both, and Search beside the link
field on the start screen. Turned sideways (832 by 750) it keeps the two columns. Set back to
the outer screen it shows the phone's single column, as before.

## What only a real phone can confirm

The emulator runs x86_64 code on the laptop's processor, with the laptop's memory and no
battery, so these wait for a phone:

- **Speed on arm64:** the separation time of a 4-minute song, and whether it slows down as the
  phone warms up.
- **Peak memory** during a separation (the model, the window and the parts written as they go);
  whether Android stops the app in the background on a phone with less memory, and "Carry on".
- **Less bleed on arm64:** its time (the page's estimate is the emulator's 90 s for a 4-minute
  song) and its peak memory, not measured yet: the engine holds every part, the original and
  the changed parts in memory at once, as on the desktop.
- **The lock screen and the notification:** play, pause and seek from them, on the phone's own
  Android skin; the sound staying in time after a long time locked.
- **Audio focus and outputs:** a call or another app's sound pausing Toolshed, unplugging
  headphones or a Bluetooth device pausing it, the delay of Bluetooth.
- **YouTube on a mobile network:** whether YouTube asks a phone's address to sign in or check
  it is not a bot more often than a home connection.
- **Sharing from other apps:** a link from the YouTube app or a file from the phone's own file
  manager.
- **The model's download** on a slow or interrupted mobile connection.
- **Utilities (android-v0.5.0-beta.3):** Android's microphone prompt on the first Listen, a
  refusal and "Open Android settings"; the tuner's readings through a phone's microphone; the
  steady metronome's timing on a phone's audio output; both stopping when the app goes to the
  background or the screen goes off; back and the back gesture closing the panel first; the
  system bars' colours in each theme. Checked only in a desktop Chromium at phone sizes
  (`app/scripts/phone-shots.mjs`), no emulator or phone.
- **The Fold's inner screen** on the phone itself: the emulator only resized its screen, and a
  larger display size or font size in Android's settings narrows the page in CSS px (under
  700 it falls back to one column); unfolding and folding while a song plays.
