# Chords v3 prototype (2026-12-09)

Branch `proto-chords`, from the finished research branch `chords-v3`. Nothing here is merged into
the app's branches. The research itself, with its five approaches and why four of them were
dropped, is docs/justification/engine.md section 25.

## What it is

Chords v3 hears the chord from every part except the bass, then uses the bass only to confirm the
root. How much it trusts the bass depends on how much the bass moves: full weight for a bass on
the roots, a fifth of it for a walking line. It also carries the beat grid over a quiet intro or
ending, and calls C over an A in the bass Am7.

In the engine it now sits behind a switch, **off by default**:

- command line: `music-encoder-engine chords <run> --v3` (with `--model chordnet` for the
  optional chord model as well);
- Python: `run_chords(run_dir, reporter, model="none", v3=True)`.

With the switch off, `chords` writes the same `chords.json` (and `sections.json`) as v0.4.1, byte
for byte: method `chroma-templates-hmm/2`, and neither `harmony_without_bass` nor `bass_trust`.
`engine/tests/test_chords_flag.py` checks this against a frozen copy of v0.4.1's `chords.py`
(`engine/tests/chords_v2_reference.py`) on three generated songs (a walking bass, a bass on the
roots, a bass with no other harmonic part). `process` still finds the chords ahead of time with
v2; only an explicit `chords --v3` uses v3.

**No app setting.** The app would need a new field in the Rust job arguments
(`playalong.rs`, `job_args`), the TypeScript call and a switch in the Chords card: more than the
"tiny and trivial" this prototype allows, so it was left out. To try v3 in the app today, run the
command line on a song's folder and reopen the song (below).

## Numbers

### Measured in this prototype: partial, 20 songs (2026-12-09)

The full run (376 songs, the switch off, on, and on with the chord model) waited all night for
memory: the build laptop had about 7 GB free of 36 GB, and the machine rules need 12 GB for a
heavy job. So a subset ran as a light job instead: **10 of the 100 real songs and 10 of the 60
walking-bass songs**, both separated by HT Demucs as in the app, the first ten of each set in
file order. It ran on one worker with one math thread, which keeps each song under half a gigabyte.
Each song went through the real command (`chords <run>` and `chords <run> --v3`) in a fresh
process. Results: `engine/eval/results/chords-prototype-subset-2026-12-09.json`; script:
`engine/eval/chords_prototype.py`. Songs are named "song 001" and so on, never by title.

| | switch off (v2) | switch on (v3) |
|---|---|---|
| real songs, right chord (majmin, pooled, 10 songs) | 73.0 % | **79.7 %** |
| real songs, right root | 77.2 % | 79.4 % |
| real songs, sevenths | 48.9 % | 60.9 % |
| walking-bass songs, right chord (10 songs) | 75.8 % | **87.1 %** |
| time per real song, whole command (median) | 4.25 s | 5.12 s (+0.87 s) |
| of which the engine's own analysis (median) | 2.99 s | 3.81 s (+0.82 s) |
| time per walking-bass take (about 30 s of music) | 2.65 s | 2.92 s |
| peak memory per real song (working set, median / max) | 388 / 494 MB | 508 / 630 MB |
| peak commit per real song (median) | 368 MB | 490 MB |

- **The switch off gives v2's earlier scores on 20 of 20 songs, and the switch on gives v3's
  research scores on 20 of 20** (`same_as_earlier` in the results). The research numbers below
  were therefore made by the same code that the switch now turns on.
- The times are single-threaded and include the command's imports. With every math thread, as in
  the app, the research run measured 2.3 s → 3.5 s per real song (two songs at a time).
- Not measured here: the chord model with v3 (`--v3 --model chordnet`). It needs PyTorch, about
  1.7 GB per song, and the memory guard stopped it on a smoke test. The 370 other songs and the
  true-stem walking-bass set were not measured either.

### From the chords v3 research (full sets, same code, `chords-v3` branch, 2026-12-08)

| | v2 | v3 | v3 + chord model |
|---|---|---|---|
| 100 real songs (RWC Popular, separated), right chord | 73.3 % | 78.1 % | 82.1 % |
| 60 walking-bass songs, separated | 75.9 % | 86.1 % | 84.6 % |
| 180 walking-bass songs, true parts (the research lab, not the command) | 58.7 % | 86.2 % | 84.4 % |
| time per real song (median, all threads, 2 at a time) | 2.3 s | 3.5 s | 5.0 s |

The walking-bass "59 % to 86 %" is the true-parts set (engine.md 25.3). Through the app's
separation the bass leaks into the other parts, v2 follows it less, and the gain is 76 % → 86 %.

## The optional chord model

ChordNet 2E1D from ChordMini (`chords --model chordnet`). This was already a download on first
use in chords v2, and stays one:

- pinned to commit `aa6e3a8d7b017f082fd2aaff9329d5c26af49c03` of `ptnghia-j/ChordMini`, file
  `checkpoints/2e1d_model_best.pth`, 27,523,646 bytes, SHA-256
  `ecc3de5e7b5b4affdd8e903106e11c24440631e5f43cf22d2a5975b3f160229a`
  (`playalong/chordmodel.py`). The download is hashed as it arrives and refused if the hash
  differs; a cached file that fails to load is hashed again and removed if it is not the pinned
  file (`separation/weights.py`).
- never bundled: it goes into the model cache (`~/.cache/music-encoder/models`) only when the
  user asks for the chord model. A new test checks that `--v3` alone never loads it.
- **Licence, checked again on 2026-12-09:** the `LICENSE` file at that commit is MIT
  ("Copyright (c) 2026 ChordMini contributors"), for the code and the checkpoints in the
  repository; the checkpoint at that commit still has the pinned size. The README says the
  model was trained partly on audio and labels that are not licensed for commercial use (DALI's
  YouTube audio, pseudo-labels from a teacher trained on commercial recordings, and a labelled
  set with restricted access). So the licence allows the download, and Toolshed keeps treating
  it like HT Demucs: optional, the user's choice, personal use, never shipped
  (THIRD_PARTY_NOTICES.md already says so). If Toolshed ever became commercial, it would have
  to stay off.

## Songs already stored

- A song whose chords were already found keeps its `chords.json` until "Find the chords" (or the
  chord-model switch) runs again. Nothing rewrites stored results on its own, and with the switch
  off, running again gives the same file as before.
- Run again with `--v3`, only `chords.json` and `sections.json` change. The user's own fixes
  (`chord-edits.json`, written only by the app) and a pasted sheet (`chord-sheet.json`) are left
  as they are. Fixes are stored by time (start and end), so they still apply over the new chord
  line.
- The new file only adds two fields and a new `method` value. The schema stays 1. The app reads
  `chords.json` as loose JSON in Rust and ignores the extra fields in TypeScript. v3's chord names
  (Am7 for C over A, for example) are already in the app's vocabulary.
- Run again without `--v3`, the song goes back to v2's file exactly.
- Checked by `test_old_and_new_results_mix`: a generated song found with the v0.4.1 code, a fix and
  a pasted sheet added, found again with v3 and then again with the switch off. Both files pass
  the contract check, the fix and the sheet are unchanged, and the last file equals the first.
  Not checked: opening such a song in the real desktop app (see below).

## Android plan (nothing changed on the Android branch)

How the phone finds chords today (branch `android-parity`, read only): the Android app runs the
engine's own `chords.py` in the phone's Python (Chaquopy, `toolshed_android.py`, `_playalong`),
with `engine/android/phone_compat/librosa.py` standing in for librosa. The optional chord model
runs in the Rust core through ONNX Runtime (`sep/src/chordnet.rs`), on the same pinned
checkpoint the user downloads.

What would change:

1. **The engine file.** Bring the new `chords.py` (with the switch) into the Android branch's
   engine. The phone passes the engine's own argument parser (`cli.build_parser`), so
   `chords <run> --v3` works there with no other code change.
2. **The phone's librosa stand-in.** v3 calls only functions it already has (`cqt`, `rms`,
   `filters.cq_to_chroma`), but with new sizes: a 4-octave constant-Q picture of the bass (v2
   uses 3) and a second full-size picture of the parts without the bass. Add those sizes to
   `engine/tests/test_phone_compat.py`, which compares the stand-in with librosa itself.
3. **The parity test.** "Chords match the desktop on the same song" has to hold with the switch
   on as well as off: the same generated songs as `test_chords_flag.py`, on the phone and on
   the desktop.
4. **The switch in the app** (shared with the desktop): `job_args` adds `--v3` when the setting
   is on, the same way it adds `--model chordnet` today.
5. **The chord model with v3.** Nothing new: the Rust core still works out the network's outputs
   frame by frame, and the engine's Python averages them over v3's beat grid.

Cost on a phone (estimated, not measured): v3 adds one full constant-Q picture (the parts without
the bass), one octave more for the bass, and the bass level. On the desktop that is +0.8 s of
the engine's analysis per real song with one math thread (3.0 s → 3.8 s, +27 %), +1.2 s with
every thread (2.3 s → 3.5 s, +52 %), and +120 MB at the peak (388 → 508 MB). The phone's
stand-in computes the constant-Q in NumPy with dense filters, so the cost should be in the same
proportion or a little higher: if a phone takes T seconds for the chords today, expect 1.3 to
1.5 × T, and some 100 to 150 MB more at the peak for a 4-minute song. Both are estimates. Nobody
has measured the phone's chord time yet, with or without v3.

Order:

1. After the desktop decision (v3 on by default, or behind a setting), merge the engine change
   into the Android branch as part of the normal engine sync. No Android-only code.
2. Extend `test_phone_compat.py` and the chords parity test (switch on and off).
3. Measure on the Fold 7 and on a slab phone: `chords` time and peak memory, off and on, on two
   or three generated songs and one CC-licensed song.
4. Only then add the switch to the phone's Chords card (the same one the desktop gets).

## What was verified, and what was not

Verified on the Windows build laptop (2026-12-09):

- With the switch off, `chords` writes v0.4.1's `chords.json` and `sections.json` byte for byte,
  on three generated songs (`test_off_is_v2_byte_for_byte`). The command switch works both ways,
  and turning it off again gives back the first file.
- v3 never loads the chord model unless asked. With the model, the method is `.../3+chordnet`.
  The download is pinned and hashed (unchanged code from chords v2). The cached file's SHA-256
  matches the pinned one, and the licence at the pinned commit is MIT.
- Old and new results mix (`test_old_and_new_results_mix`).
- 131 engine tests pass: the switch, chords v3, the chord sheet, play along, sections. The
  audio-free tests of the switch run alone with
  `pytest tests/test_chords_flag.py -k switch`.
- Through the real command on 20 separated songs: the switch off scores exactly as v2 did, and on
  exactly as v3 did. The accuracy, time and memory are in the table above.

Not verified:

- **The full measurement** (376 songs, and v3 with the chord model): the laptop had too little
  free memory all night. The waiting script is still set up to run it as soon as 12 GB are free
  (`--workers 2`, every math thread). Its results would go to
  `engine/eval/results/chords-prototype-2026-12-09.json`.
- The `process` command-line tests (`tests/test_cli.py`): the memory guard stopped them while
  they separated a test song, before they reached the chords. `process` still finds the chords
  with v2 (the default), so nothing in them changed, but they did not run to the end here.
- The whole engine test suite (a heavy job, not run).
- Anything in the desktop app: it was not built or opened. There is no app setting, so the app
  always asks for v2.
- Anything on a Mac or a phone.

## What Arthur must check on his Mac

All of these run in a checkout of the `proto-chords` branch (the switch exists nowhere else).

1. **The byte-for-byte test and the engine tests**, on Apple Silicon (NumPy and librosa there use
   other maths libraries):
   `cd engine && uv run pytest tests/test_chords_flag.py tests/test_chords_v3.py tests/test_playalong.py tests/test_chord_sheet.py tests/test_sections.py tests/test_cli.py`
2. **One of his own songs, both ways.** On a song already in Toolshed:
   `uv run music-encoder-engine chords "<the song's folder>"`, then the same with `--v3`. Reopen
   the song in the app after each and play along. Is v3 better on a song with a moving bass
   line? Does anything look wrong in the Chords card? Afterwards, run it once more without
   `--v3` (or press "Find the chords") to go back to v2.
3. **Time and memory on the Mac**, if he wants the numbers there: with the benchmark songs in
   `~/.cache/music-encoder-eval`,
   `uv run --group eval python eval/chords_prototype.py --configs off on on+model --out eval/results/chords-prototype-mac-<date>.json`
   (the full 376-song run that could not start here).
4. **The decision:** keep v3 behind the command switch, give it a quiet switch in the Chords
   card, or turn it on by default (then `process` should use it too).
