# Logic justification: how to read these documents

Music Encoder takes a file with music in it (an MP4, for example), splits it into parts (drums,
bass, vocals, guitar, piano, the rest), describes the track, and shows the parts in a mixer. This
folder explains **why** each piece works the way it does: what was chosen, what else was
considered and why it lost, and what evidence there is.

| document | covers |
|---|---|
| [engine.md](engine.md) | the Python program that does the audio work: decoding, separation, the description (tempo, key, loudness, which parts play when), its speed, the list of models |
| [app.md](app.md) | the desktop program: how it runs the engine, progress and errors, synchronised playback, speed and pitch, export, the model picker, keyboard shortcuts |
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
   "audio in, named parts out". The current default is the pretrained `htdemucs_6s`; a different
   model is one new class and one registry line, and it then appears in the app's model list by
   itself. ([engine.md sections 3, 8, 11 and 13](engine.md), [app.md section 12](app.md))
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

One limit applies to every measurement: **all test audio is generated** (sine tones, noise
bursts, click tracks). No real song has been run through a measured test, because no music may
be stored in the repository. So nothing here says how good the separation, tempo or key are on
real music. That needs songs with known answers and is the main open item.

## The headline numbers (all measured on generated audio)

| what | number | where |
|---|---|---|
| Separation of a 3-minute track on the GPU | 6.2 to 6.7 s (about 28 times faster than real time) | engine.md section 5 |
| Description of the same track, V1 then V2 | 7.0 s, then 1.4 to 1.6 s, same results | engine.md section 12 |
| Whole engine run, V1 then V2 | 17.8 s, then 12.5 to 13.7 s | engine.md section 12 |
| Exported mix against the sum of the stems (3 minutes, real engine output) | largest difference 1.43e-7 | app.md section 9 |
| Exported speed change against the browser's own playback resampling | identical (difference 0) at four speeds | app.md section 9 |
| Stems started together: residual when one is inverted | 0 (silent) | app.md section 5 |
| Time to save a 3-minute mix | 1.7 to 1.8 s (3.4 to 3.6 s with pitch kept at 0.8x) | app.md section 9 |
| Automated checks | engine 53 tests, app 84 tests (TypeScript) and 40 (Rust), 62 end-to-end checks on the desktop app with the real engine | app.md section 16 |

## What is not verified yet

- Quality on real music: separation, tempo, key, and the thresholds that decide whether a part is
  "present".
- The release build and installer of the desktop app, and the build with Microsoft's compiler:
  V2 was verified on a debug build made with the GNU Rust toolchain
  ([app.md section 16](app.md)).
- The native open, save and folder dialogs and drag-and-drop, which automation cannot drive.
- macOS.
- The models added on the separate separation branch, run from the app. The model list was
  checked against them on a trial merge; no run was made.

## Keeping this up to date

A decision that changes how the engine or the app behaves gets a section (or an edit) in the
matching document in the same commit as the code: the decision, the reason, the alternatives,
and either a measurement with its command or the word *unmeasured*. A change to
`engine/CONTRACT.md` is also noted in `PROJECT_LOG.md`.
