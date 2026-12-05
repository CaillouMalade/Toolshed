# Logic justification: how to read these documents

Music Encoder takes a file with music in it (an MP4, for example), splits it into parts (drums,
bass, vocals, guitar, piano, the rest), describes the track, and shows the parts in a mixer. This
folder explains **why** each piece works the way it does: what was chosen, what else was
considered and why it lost, and what evidence there is.

| document | covers |
|---|---|
| [engine.md](engine.md) | the Python program that does the audio work: decoding, separation, the description (tempo, key, loudness, which parts play when), its speed, the list of models, links and the search by artist or title (section 14), the kept original and changing a run's parts afterwards (`rework`, section 15), play along: the draft tab, the chords and the lyrics (sections 16 to 18), Apple Silicon and the two PyTorch builds (section 19), and cycle 4: no PyAV, which models are downloaded, a piano for 4-part runs (section 20) |
| [app.md](app.md) | the desktop program: how it runs the engine, progress and errors, synchronised playback, speed and pitch, export, the model picker, keyboard shortcuts, the backing track and the practice tools (sections 19 to 21), how a release build finds its engine (section 22), the library of separated tracks and the search by artist or title (sections 23 to 25), the A/B with the original, fixing a part or the whole track, and time estimates (sections 26 to 28), the Play along card (section 29), the installer and the engine set up on first launch (section 30), macOS (section 31), the phase-vocoder pitch corrector for 0.5x (section 32), time estimates explained and fixed (section 33), a runs folder per development checkout (section 34), fresh installs with play along (section 35), finding the piano and the guitar in Other (section 36), and the cycle 4 interface review (section 37) |
| [../../engine/CONTRACT.md](../../engine/CONTRACT.md) | the agreement between the two: command line, progress lines, `result.json` |

## The whole thing in one picture

```mermaid
flowchart LR
    U[You: drop a file] --> A[Desktop app<br/>Tauri: Rust core + web UI]
    A -->|starts a process:<br/>process FILE --out DIR --json| E[Engine<br/>Python + PyTorch]
    E -->|one JSON line per step| A
    E -->|stems/*.wav + result.json| D[(run folder)]
    D --> A
    A --> M[Mixer: volume, mute, solo,<br/>speed, waveforms]
    M --> X[Export: the mix as one WAV,<br/>or chosen parts]
    A -.->|models --json| E
```

The two halves only meet at the contract. The engine does not know an app exists; the app does
not import any Python. Each can be replaced, tested and reasoned about alone:

- the engine is tested with generated audio and its own contract checker;
- the app is tested with a **mock engine** (a small script that follows the same contract and
  writes generated tones), so UI work never waits for a neural network;
- the end-to-end run then puts the real halves together.

## The decisions that shape everything else

1. **Two programs, one contract.** The heavy audio and machine-learning libraries exist in
   Python; a responsive desktop UI is easiest in web technology. A command line plus JSON lines
   is the thinnest joint that lets each side use what it is good at.
   ([app.md section 2](app.md), [engine.md section 1](engine.md))
2. **The separator is a plug.** Everything outside `engine/.../separation/` sees a separator as
   "audio in, named parts out". The default is the pretrained `bs_roformer_sw` on a machine
   with a CUDA graphics card and `htdemucs_6s` without one (the engine picks). A different
   model is one new class plus a registry line and a `MODEL_INFO` entry, and it then appears in
   the app's model list by itself.
   ([engine.md sections 3, 8, 11 and 13](engine.md), [app.md section 12](app.md))
3. **Parts play in sync because they are scheduled together.** All stems start on the same audio
   clock tick, at the same offset; speed is one control that applies to all of them.
   ([app.md sections 5 and 6](app.md))
4. **What you export is what you hear, computed exactly.** The exported mix is the sum of the
   parts with the mixer's gains, done as plain arithmetic, so "all parts at full volume" is
   provably the sum of the stems. ([app.md sections 9 to 11](app.md))
5. **Honest description.** Tempo, key and loudness come with the limits of the methods, and the
   key comes with a confidence, so the app can say "probably" instead of pretending.
   ([engine.md section 7](engine.md))

## How the evidence is labelled

Both documents use the same three words.

- **Measured**: a number or a pass/fail from a run on the development laptop (Windows 11,
  RTX 4050 Laptop GPU, Ryzen 9 8945HS), with the command to repeat it.
- **Cited**: a source says so, and the link is given.
- **Unmeasured**: a judgement that has not been tested. These are listed again at the end of
  each document so they are easy to find.

One limit applies to almost every measurement: **the automated tests and the app measurements
use generated audio** (sine tones, noise bursts, click tracks), because no music may be stored
in the repository. The exception is engine.md section 11: it scores the separators by SDR on
7-second excerpts of MUSDB18 and on GuitarSet recordings, and times them on a file made of
those excerpts. Both datasets stay outside the repository. That is short excerpts and one
number: no full song was scored and nobody has listened to the stems critically. Tempo, key
and the "present" thresholds were never checked on real music (*unmeasured*). That needs songs
with known answers and is the main open item.

## The headline numbers (all measured on generated audio)

| what | number | where |
|---|---|---|
| Separation of a 3-minute track on the GPU with `htdemucs_6s` (the V1 default) | 6.2 to 6.7 s (27 to 29 times faster than real time) | engine.md sections 5 and 12 |
| The same with `bs_roformer_sw` (the V2 default with CUDA) | 40.0 and 40.3 s (4.5 times faster than real time), 1656 MB of GPU memory | engine.md section 5 |
| Description of the same track, V1 then V2 (measured with `htdemucs_6s` stems) | 7.0 s, then 1.4 to 1.6 s, same results | engine.md section 12 |
| Whole engine run with `htdemucs_6s`, V1 then V2 | 17.8 s, then 12.5 to 13.7 s | engine.md section 12 |
| Whole engine run with the V2 defaults | on the GPU (`bs_roformer_sw`) 48.4 and 48.6 s; with `--device cpu` (`htdemucs_6s`) 58.2 s | engine.md section 5 |
| Exported mix against the sum of the stems (3 minutes, real engine output) | largest difference 1.43e-7 | app.md section 9 |
| Exported speed change against the browser's own playback resampling | identical (difference 0) at four speeds | app.md section 9 |
| Stems started together: residual when one is inverted | 0 (silent) | app.md section 5 |
| A-B loop seam on the stems of a real CC BY track, the one row not on generated audio (91 seams): jumps larger than the music's own 99th-percentile step | 46 of 91 plain, 1 of 91 crossfaded | app.md section 21.2 |
| Release build with no engine variable, engine installed by `install-for-app.ps1`: a CC BY link from paste to mixer | 56.8 s, `bs_roformer_sw` on CUDA | app.md section 22 |
| Fixing a part of the 2:21 CC BY track in the running app (real engine, CUDA): less bleed / redo with another model / the guitar specialist on Other | 11.0 s / 48.2 s / 26.6 s, the parts always adding up to what they did | app.md section 28, engine.md section 15 |
| Time to save a 3-minute mix | 1.7 to 1.8 s (3.4 to 3.6 s with pitch kept at 0.8x) | app.md section 9 |
| Play along on generated songs with known answers (20 per set): chords right (major/minor, by time) | 0.975 median on triads, 0.969 with sevenths, 0.982 with 15 % bleed | engine.md section 17 |
| Play along: notes of the tab, F1 (exact pitch, onset within 50 ms) | 0.994 to 1.0 guitar riffs, 0.966 bass riff, 0.977 / 0.944 guitar / bass of a band song; 0.582 / 0.843 with 15 % bleed from the other parts | engine.md section 16.4 |
| Play along in the app on a real CC BY song: chord, tab position and lyric line against the player's time at 1x, 0.5x and in an A-B loop | the same in every sampled frame | app.md section 29.1 |
| Time estimates on an idle GPU, from the click to the mixer (generated 40 s and 150 s tracks) | within 4 to 6 % (raw); a second separation on the same GPU made runs 1.5 to 2.2 times longer, which explains cycle 3's 2x | app.md section 33 |
| Fresh install of the installer, CUDA / processor only: setup, then on disk | 1.8 min, 5.15 GB / 0.9 min, 1.43 GB; no PyAV installed | app.md section 35 |
| Pitch kept at 0.5x, new against old corrector (synthetic signals): SNR on a 6-harmonic tone; cost in WebView2 | 50.2 dB against -10.2 dB; 55 ms per second of audio (about 5.5 % of a core) | app.md section 32 |
| Piano and guitar found inside Other of a 4-part run (8 MUSDB clips) | guitar 78.5 %, piano 14.6 % of Other's energy; the other parts bit-identical, the sum within 1.5e-8 | engine.md section 20.3 |
| Automated checks (after cycle 4) | engine 237 tests, app 378 (TypeScript) and 88 (Rust); 61 end-to-end and 33 practice checks on the desktop app with the real engine; two fresh installs of the installer | PROJECT_LOG.md, cycle 4 |

## What is not verified yet

- Quality on real music beyond SDR on short excerpts (engine.md section 11): no listening
  test, no full song. Tempo, key, and the thresholds that decide whether a part is "present"
  were not checked on real music at all.
- The release build and installer of the desktop app, and the build with Microsoft's compiler:
  V2 was verified on a debug build made with the GNU Rust toolchain
  ([app.md section 16](app.md)).
- Play along on real music: the tab and the chords of the one real song were not compared
  with a tab or chord sheet a musician wrote, and the transcribed lyrics were not compared with
  the published words (engine.md sections 16 to 18).
- The native open, save and folder dialogs and drag-and-drop, which automation cannot drive.
- macOS.
- A first-run download of the default model's 699 MB from the app (the weights were already
  cached when it was run), and the app on real music.
- A real GPU out-of-memory error (the fallback to the processor is tested with a fake
  separator only) and a machine that really has no CUDA graphics card
  ([engine.md sections 5 and 13](engine.md)).

## Keeping this up to date

A decision that changes how the engine or the app behaves gets a section (or an edit) in the
matching document in the same commit as the code: the decision, the reason, the alternatives,
and either a measurement with its command or the word *unmeasured*. A change to
`engine/CONTRACT.md` is also noted in `PROJECT_LOG.md`.
