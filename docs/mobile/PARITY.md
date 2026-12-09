# Android parity with the desktop app

Arthur's rule (2026-12-08): "If something can be like the desktop app, it should be like the
desktop app." Same features, same flow, same words; only what Android forces changes (layout,
files through the picker and the share sheet, no keyboard shortcuts). Separation stays HT Demucs
only on the phone. Results should match the desktop's on the same song, not just exist; slower
is fine.

This list was made from the desktop app itself: the screens and cards in `app/src` (`App.tsx`,
`components/`, `playalong/`), the commands the desktop's Rust core answers (`app/src-tauri/src`)
and the engine's commands (`engine/src/music_encoder_engine/cli.py`). The state is the
`android-parity` branch's; [ANDROID.md](ANDROID.md) says how the phone app is built.

States: **done**, **missing** (to build, in the queue below), **out of scope** (Arthur's call),
**adapted** (Android forces a different form of the same thing), **cannot run** (nothing that
runs on Android does it; the app says so where the desktop would do it).

## How the phone runs the desktop's analysis

The desktop's analysis (key, tempo, beats, chords, tab, drums, sections, lyrics timing, less
bleed) is the engine's Python, built on librosa, SciPy, pyloudnorm, soundfile and ONNX Runtime
for Python. Chaquopy has none of those for the phone's Python 3.13, only numpy 1.26.2 and soxr.
So that the phone gives the desktop's answers, the phone runs **the engine's own files**, and a
small package, `engine/android/phone_compat`, stands in for the libraries underneath: a numpy
port of the librosa 1.0.1 functions the engine calls (same algorithms, same defaults, same
dtypes), the SciPy filters it calls, pyloudnorm's meter, soundfile's WAV reading, and the few PyTorch spectrogram calls of the
bleed setting (`torch.py`, put in place for that job only);
the phone's FLAC parts are decoded by Rust into raw float files the engine reads in place, and
the networks run through ONNX Runtime in Rust (the chord model since loop 3). Each
stand-in is checked against the real library on the desktop (`engine/tests/test_phone_compat.py`)
and the whole analysis against the desktop engine on real songs (numbers in ANDROID.md).

## The feature list

### Start screen and separation

| feature (desktop) | Android | why |
| --- | --- | --- |
| Find a song by artist or title (Deezer), check the YouTube match, start | done | the engine's `links` code in Chaquopy |
| Paste a YouTube, YouTube Music, Deezer, SoundCloud or Bandcamp link | done | same; also shared to the app as text |
| Drop a file, or Choose a file… | adapted | Android's picker and the share sheet; no drop |
| Library: open, delete, the same song found again | done | the desktop's `library.rs` |
| Progress per stage, time estimate, Stop | done | the contract's stages and events |
| Separation with HT Demucs 6 | done | ONNX Runtime in Rust, SDR 77.8 dB against the laptop |
| Other separation models, the model picker, Try the bigger/smaller model | out of scope by Arthur | HT Demucs only on the phone |
| Engine setup (Python and PyTorch) | adapted | the phone's engine is built in; nothing to install |
| A run Android stopped carries on ("Carry on") | phone only | Android may stop an app in the background |
| Retry with the lighter model after a failure | out of scope by Arthur | there is one model |

### About this track

| feature (desktop) | Android | why |
| --- | --- | --- |
| Length, parts detected and where, the model | done | Rust port of the engine's `stem_activity` |
| Tempo (BPM), beats, time signature | done | the engine's `describe.py` over `phone_compat`; the same 472 beats as the desktop on the test song |
| Key (from the pitched parts, else the mix) | done | the same; the chords' key as fallback comes with the chords |
| Loudness (LUFS) and peak | done | the same |

### Practice and the player

| feature (desktop) | Android | why |
| --- | --- | --- |
| Play, pause, seek, skip | done | native player |
| Speed with the pitch kept, presets | done | phase vocoder ported to Rust |
| A-B loop | done | |
| Transpose by semitones | done | the transposed key's name is shown in Play along, as on the desktop |
| Metronome on the track's beats, with its volume | done | the desktop's click (880 Hz, 35 ms, its levels) in the native player, after the pitch shifter, following the speed and the loop |
| Play a part on repeat (sections) | done | the Repeat card, from the sections the chords bring |
| Keyboard shortcuts and their help | adapted | no keyboard |

### Mixer

| feature (desktop) | Android | why |
| --- | --- | --- |
| Mute, solo, volume per part, the backing presets, waveforms | done | |
| A/B with the original | adapted | the O key on the desktop; an Original button in the mixer's heading on the phone. The run keeps the original as `mix.flac`; runs from before it hear the parts at full volume, as the desktop does without `mix.wav` |
| Export the mix you hear, as one file | done | the desktop's render (exportMix.ts, pitchCorrect.ts, wav.ts) ported to Rust: identical samples and WAV bytes on generated parts; on the emulator, a real song's mix saved through Android's save dialog is byte for byte the desktop's render of the same six parts (16-bit, turned down 1.1 dB by the same rule) |
| Export separate parts, one file each | done | 32-bit float WAV, as the desktop's, written from the FLAC parts at the track's level, into a folder chosen in Android's folder picker; checked on the emulator: each file is its FLAC part times 1/`stem_gain`, exactly |

### Fix menu

| feature (desktop) | Android | why |
| --- | --- | --- |
| One part isn't separated well → less bleed | done | the engine's `rework.py` in the app's Python, its spectrograms on NumPy (`phone_compat/torch.py`, within 1e-5 of PyTorch); the changed parts written as FLAC at the run's `stem_gain` by Rust; the player reopens them where it was |
| One part isn't separated well → redo with the other model | out of scope by Arthur | another model |
| One part isn't separated well → find an instrument in Other | out of scope by Arthur | other (specialist) models |
| A part is missing → try the other model, look in Other | out of scope by Arthur | other models |
| A part is missing → show what was found anyway | done | the page's, as on the desktop |
| Changes made, undo, back to the first separation | done | the engine's `rework --undo` / `--reset`; the edit files nothing points to are removed as the engine removes its WAV files |
| Try a bigger or a smaller model | out of scope by Arthur | the menu lists none on the phone (HT Demucs is its one model), as the desktop does when no other model makes the same parts |

### Play along

| feature (desktop) | Android | why |
| --- | --- | --- |
| Find the chords (template chord finder), chord line in time, diagrams, capo | done | the engine's `chords` command run in the app's Python over `phone_compat`; the test song's `chords.json` is the desktop's, change for change |
| Use the chord model (ChordNet, optional download) | done | the same 27.5 MB checkpoint, downloaded on first use and checked against its SHA-256; the network runs through ONNX Runtime in Rust (`sep/src/chordnet.rs`), the rest is the engine's `chordmodel.py`; the same `chords.json` as the desktop on the test song |
| Paste chords (a chord sheet lined up with the beats) | done | the engine's `sheet.py`; the same `chord-sheet.json` |
| Fix this chord | done | the page's, saved to `chord-edits.json` |
| Sections (verse, chorus...) and Repeat | done | the engine's `sections.py`, from the chords and the lyrics |
| Guitar tab and bass tab (Basic Pitch), the tab as text | done | the engine's `tab` command in the app's Python; Basic Pitch's network (the desktop's pinned `nmp.onnx`, downloaded on first use) through ONNX Runtime in Rust (`sep/src/basicpitch.rs`); on the same parts the desktop gives the same `tab-guitar.json` and `tab-bass.json`. Copying the text was not tried on the emulator |
| Drum sheet | done | the engine's `drums.py` over `phone_compat`; on the same parts the desktop gives the same `drums.json` |
| Lyrics from lrclib.net, synced, words timed on the vocal part | done | the engine's `lyrics` command in the app's Python (lrclib.net over HTTPS, the word timing over `phone_compat`); on the same parts the desktop gives the same `lyrics.json` and `sections.json` |
| Lyrics that lrclib only has unsynced (timed by a speech model), or transcribed singing | cannot run | faster-whisper (CTranslate2) has no Android build and the `small` model is a 486 MB download; the phone does not offer "Transcribe the singing" or the download, and where lrclib.net has only unsynced lyrics it says "timing them needs the speech model, which does not run on the phone". A port (Whisper through ONNX Runtime) would give other words and times than the desktop's, so it is left out rather than made different |

### Settings

| feature (desktop) | Android | why |
| --- | --- | --- |
| Appearance, Interface size | done | Android night mode, WebView text zoom |
| Activity log, Save the activity log… | adapted | the share sheet |
| Separation model | out of scope by Arthur | one model |
| Letter keys, Advanced engine settings, "What do these do?" | adapted | no keyboard, no engine command to point at |

### Screen

| feature (desktop) | Android | why |
| --- | --- | --- |
| The desktop window's layout (the side and the mixer side by side, Play along under both) | done | on the Fold 7's inner screen and any screen 700 CSS px or wider; the outer screen and slab phones keep the phone's single column (ANDROID.md) |

## The queue

1. ~~Key, tempo, time signature, beats, loudness (About this track); the Metronome in the native
   player.~~ Done: on the test song the phone's run gives the desktop's description field for field
   (ANDROID.md).
2. ~~Export a mix or the parts through Android's save dialog; the A/B with the original.~~ Done.
3. ~~Play along, chords: the chord finder, the chord model, Paste chords, Fix this chord,
   sections, Repeat.~~ Done: on the test song the phone's `chords.json` (with and without the
   model), `chord-sheet.json` and `sections.json` are the desktop's (ANDROID.md).
4. ~~Guitar and bass tabs (Basic Pitch) and the drum sheet.~~ Done: on the phone's parts the
   desktop engine gives the phone's `tab-guitar.json`, `tab-bass.json` and `drums.json` exactly
   (ANDROID.md).
5. ~~Lyrics: lrclib and the word timing; say plainly what cannot run.~~ Done: synced lyrics as
   on the desktop; transcribing the singing cannot run (above).
6. ~~The Fix menu: less bleed, undo and reset, show a missing part.~~ Done: the phone's
   changed parts and `result.json` are the desktop engine's on the same parts (ANDROID.md).
7. ~~The Fold 7's inner screen.~~ Done: the desktop window's two columns from 700 CSS px wide;
   checked on the emulator resized to the inner screen (ANDROID.md).

## Licences of what the phone adds

The Android build is GPL-3.0. Checked when each piece arrives; nothing here bundles weights.

| piece | licence | how it is used |
| --- | --- | --- |
| librosa 1.0.1 | ISC | functions ported to numpy in `phone_compat` (notice kept in the file) |
| SciPy (median, maximum, uniform filters; `argrelmax`) | BSD-3-Clause | behaviour reproduced in numpy, no code copied |
| pyloudnorm 0.2.0 | MIT | meter ported (notice kept) |
| numpy 1.26.2 (Chaquopy) | BSD-3-Clause | |
| python-soxr 0.4.0 and libsoxr (Chaquopy) | LGPL-2.1-or-later | resampling, as librosa does; compatible with GPL-3.0 |
| ChordMini ChordNet 2E1D (code and weights) | MIT; trained partly on audio and labels not licensed for commercial use, so personal use only, as on the desktop | the network exported without its weights (`sep/export/export_chordnet.py`); the checkpoint is downloaded on first use from a pinned revision and checked against its SHA-256 |
| ONNX Runtime (through the `ort` crate) | MIT (`ort`: MIT or Apache-2.0) | already used by the separation |
| Basic Pitch v0.4.0 (code and `nmp.onnx`) | Apache-2.0, compatible with GPL-3.0 | the engine's vendored decoder with its LICENSE and NOTICE, packed in the app; the model downloaded on first use from the pinned commit and checked against its SHA-256 |
| flacenc 0.5 with its `par` feature, and crossbeam-channel 0.5 | flacenc: Apache-2.0; crossbeam-channel: MIT or Apache-2.0 | the parts' FLAC frames encoded on several threads (quality loop 1) |
| libc 0.2 | MIT or Apache-2.0 | `statvfs`, for the free space a run needs (quality loop 1) |
