# Tuner prototype (branch `proto-tuner`, 2026-12-09)

A prototype on top of the `tuner` branch (the Utilities card's chromatic tuner). It is
not merged into the desktop app. Two goals: measure the tuner harder on generated sound and
fix what fails, and try tunings (with a bass mode) as the simplest control there is.

Everything below was **measured on generated sound** on the Windows build machine:
additive plucked strings with stretched partials, Karplus-Strong strings, sines, white and
pink noise and mains hum. No recordings, no real instrument, no Mac. What only a Mac and a
real instrument can settle is listed at the end.

## How to rerun

From `app/` (plain Node 24, no browser, about 150 MB; `--min-hz 29` measures with the Bass
tuning's floor):

- `node scripts/tuner-stress.mjs [--only latency,noise,hum,lowbass,decay,soft,harmonics] [--rate 44100] [--debug]`
  for the harder cases below (about 20 minutes for everything).
- `node scripts/tuner-measure.mjs [--quick]` is the original measurement (2,160 plucks and the
  string-by-string runs), used here as the regression check.
- `npx vitest run src/tuner src/components/tuner.test.tsx` for the unit tests.

"First" is the time from the pluck to the right note on screen. "Stable" is the time until
the reading is the right note within 3 cents of the truth and stays so until 2 s after the
pluck. Times come in steps of 33 ms, because the tuner reads 30 times a second.

## What failed, and what changed

| Case | Before (the `tuner` branch) | After |
| --- | --- | --- |
| White noise, 20 dB SNR | 3 of 18 never stable; 90 wrong-note frames (a semitone up); errors up to 30 c | 18 of 18 stable in 133 ms; 0 wrong; max 1 c |
| White noise, 12 dB | stable only after ~1.8 s; 88 wrong frames; up to 58 c | 18 of 18 stable in 100 to 133 ms; 0 wrong; max 2 c |
| White noise, 6 / 3 / 0 dB | 7 / 0 / 0 of 18 plucks named | all named; 0 wrong frames; max error 4 to 6 c |
| Pink noise, 6 dB | 11 of 18 stable, up to 16 c | see "Still weak": named every time, but wanders |
| 5-string B0 (30.9 Hz) | never named (the floor was 38 Hz) | in the Bass tuning: named in 133 ms every time; within 3 to 5 c |
| Hum alone, -50 to -30 dBFS | shown as G1 (50 Hz) or B1 (60 Hz) in 87 of 90 frames | nothing shown |
| Note with 50 Hz hum 30 dB under it | right, but G1 shown before and after: 310 wrong frames | 0 wrong frames |
| Note with hum 20 dB under it | 11 of 21 stable; 509 wrong frames | 21 of 21 stable; 0 wrong; max 1 c |
| Note with hum 12 or 6 dB under it | 0 to 3 of 21 stable | 21 of 21 stable (one run of 11 wrong frames at -6 dB) |
| Bass picked at the bridge, very bright (roll-off 0.5) | first reading at 367 to 567 ms; errors up to 22 to 27 c | 133 ms; max 2 c |
| Bass with almost no fundamental, very bright | first reading at about 470 to 530 ms | 133 ms; max 2 c |

The changes, all in `app/src/tuner/pitch.ts` (and the graph in `useTuner.ts`):

1. **Noise bias.** YIN's normalised difference d' leans with its own `tau / sum` factor.
   Once noise fills the dip, that lean moves the bottom by tens of cents (E1 read 27 c sharp
   at 20 dB of white noise). The period is now refined on the difference divided by the two
   windows' energy, which neither noise nor a decaying note tilts.
2. **The refinement guard.** The second, low-passed pass was thrown away whenever it moved
   the first estimate by more than a quarter of a semitone. A bright, stiff bass string pulls
   the first pass 27 c sharp, so the right answer was being discarded. The guard is now 0.45
   semitone (`REFINE_SEMITONES`). The clearer of the two passes' clarities counts, because a
   bright string is far more periodic once low-passed. That is what took its first reading
   from about 470 ms to 133 ms.
3. **B0, in the Bass tuning only.** The Bass tuning's floor is 29 Hz (`BASS_MIN_HZ`; B0 50 c
   flat is 30.0 Hz). The 85 ms block already holds two periods of B0 (65 ms), so the block
   length and the latency did not change. Chromatic and the guitar tunings keep 38 Hz
   (`MIN_HZ`). A 29 Hz floor everywhere was tried first. It broke one of the original
   string-by-string runs: at 44.1 kHz, with a guitar's E2 and A2 ringing together, the tuner
   showed D1 for about a second. Their common root, A0 at 27.5 Hz, is below even 29 Hz, so
   YIN settled on a near-period at 36.9 Hz that the two-string check cannot untangle. The
   floor now goes to the detector on every block, from the chosen tuning.
4. **Hum.** Two parts. (a) An estimate within 15 c of 50 or 60 Hz is not a note
   (`mainsOf`): no string in these tunings is near (A1 is 165 c from 50 Hz and 151 c from
   60 Hz). (b) Once the tuner has heard clear hum on its own for a third of a second
   (`HumWatch`, 10 blocks), four notches (Q 30) on that mains and its 2nd to 4th harmonics go
   in front of the analyser as Web Audio `BiquadFilterNode`s, for the rest of the session.
   Always-on notches were measured first and dropped: each notch rings for about 0.2 s after
   a pluck, which slowed the stable bass reading from 133 to about 330 ms and gave B0 wrong
   frames.
5. **Octave down in rumble.** When no dip clears YIN's threshold, the old code took the
   deepest one. Bass-heavy noise deepens the longer periods, so E2 came out as E1. Now a dip
   at a half or a third of that period wins when it is at most 1.3 times shallower
   (`FALLBACK_RATIO`). On 40 pink-noise plucks at 6 dB this took the plucks showing a wrong
   octave from 9 to 3, and wrong frames from 233 to 65.

## Measured after the changes

Final runs on the committed code: 48 kHz unless marked, Chromatic's 38 Hz floor except where
the Bass tuning is named. The full tables are in the scripts' output.

- **Latency, clean plucks** (bass and guitar strings, -40 to +40 c, additive plucks with
  normal and weak fundamentals, Karplus-Strong; 168 plucks): every note named in 100 to 133
  ms and stable at once (median 100 to 133 ms, worst 133 ms). Max error 1 c. 0 wrong frames.
- **The original measurement, as a regression check** (`tuner-measure.mjs`, 2,160 plucks):
  the same as on the `tuner` branch. Every pluck but the same one settles (A5 35 c sharp at
  20 dB of noise). Wrong-note frames are 0 in every group except Karplus-Strong guitar, still
  7. Settling takes 67 to 200 ms at the median, and the shown cents stay within 1 c (4 c
  on the one pluck that never settles). String
  by string: 38 of 40 runs, the two misses being the known one below. Turning a peg at 20 c/s,
  the reading trails by 3.0 to 3.3 c and is within 1 c 100 ms after the peg stops.
- **Bass tuning, string by string** (`--min-hz 29`, 24 bass runs at 48 and 44.1 kHz):
  every run shows exactly the strings in order.
- **Room noise**: white noise from 20 down to 0 dB SNR names all 18 plucks every time, with
  0 wrong frames and errors up to 5 c (at 0 dB, 18 and 16 of 18 settle at 48 and 44.1 kHz).
- **Hum**: with nothing played, 50 or 60 Hz hum from -60 to -30 dBFS shows nothing. Under a
  note, 50 or 60 Hz hum from 40 down to 6 dB below it: 21 of 21 stable in every case, max
  error 1 to 3 c. The only wrong frames are 10 G1 frames at -6 dB (50 Hz).
- **Late decay** (12 s of ringing over a -72 dBFS noise floor and -78 dBFS hum, 24 strings):
  0 wrong-note frames, including in the quiet tail. Additive plucks are still read at 12 s
  and about -50 dBFS, within 1 c. Weak-fundamental bass strings read until 10 to 11 s, where
  they fall under the -54 dBFS gate.
- **Soft plucks** over a -72 dBFS floor: peaks at -30 and -40 dBFS are read normally. At
  -46 dBFS, 11 of 15 are named and only 5 are stable. At -50 dBFS nothing is named. This is
  the `minRms` gate (0.002, about -54 dBFS RMS), left as it was on purpose: lowering it
  would let more of a quiet room through.
- **Harmonics-heavy plucks** (picked at 0.05 of the length, partials rolling off as 1/n^0.5
  or 1/n^0.8, fundamental at 0.1 or missing, or picked at a third): all 150 named in 100 to
  133 ms, max error 2 c, 0 wrong frames.
- **B0** (Bass tuning's floor): named in 133 ms in all 33 runs. On a string twice as stiff as a usual low B
  (B = 1.2e-3) with a weak fundamental, the reading settles 4 to 5 c sharp. There the 2nd
  partial really is 3 c sharp of the fundamental, so this is the string as much as the tuner.
- **44.1 kHz**: the final run (noise, hum and low bass sections) gives the same picture
  within a frame or a cent. B0 again takes 133 ms in all 33 runs, and hum alone again shows
  nothing. The other sections ran at 44.1 kHz only before the floor change (with a 29 Hz
  floor for every tuning). They matched 48 kHz then: 168 clean plucks stable in 133 ms, 0
  wrong frames in the decays, the same soft-pluck limits, and 150 bright plucks in 133 ms.

## Still weak

- **Bass-heavy noise.** With pink noise 12 to 3 dB under the note, the note is named every
  time and the wrong octave is rare (3 frames at 6 dB in the final 48 kHz run, 2 at 44.1
  kHz). But the cents wander: only 6 to 15 of 18 plucks hold within 3 c, and errors reach 12
  to 31 c. At 0 dB, 2 to 4 of 18 are named. White noise at the same levels is fine; the trouble is rumble in the
  low strings' own range. That needs a real room to judge before anything more is tried.
- **Very loud, drifting hum.** Hum at 50.2 Hz 6 dB under the note: 7 or 8 of 21 stable,
  about 350 wrong frames on bass notes (59.8 Hz: 11 to 17 of 21, about 95). At the exact 50 or 60 Hz, or 20 dB or more under the note, it is
  clean. The notches are 1.7 Hz wide at 50 Hz, so a 0.2 Hz drift leaves about -13 dB of the
  hum through.
- **Hum louder than the note but never heard alone** (plugged in while already playing):
  the notches only go in after a third of a second of hum without a note, so until a pause
  the tuner behaves as before.
- **Every string left ringing together** (Karplus-Strong guitar, original string-by-string
  run): G3 and B3 are interrupted by a few frames of a note between or below them (C2 and G1
  at 48 kHz, D3 at 44.1 kHz), from the strings still sounding together. This is the same run
  that failed on the `tuner` branch. Muting the strings, as one does while tuning, avoids
  it.

## Tunings (the control)

One `<select>` beside the Tuner box, shown only while the tuner listens: **Chromatic**,
**Guitar**, **Drop D**, **Half-step down**, **Bass**. There is no caption and no label text
beside it; its accessible name is "Tuning". Off, the tuner is still a single box.

- Chromatic is as before.
- In a tuning, a row of that tuning's strings, lowest first (E A D G B E; D A D G B E;
  E♭ A♭ D♭ G♭ B♭ E♭; E A D G), sits under the meter. The nearest string is inked on a sky
  wash, and turns mint with the rest of the readout when in tune.
- The big note stays what is being played. The cents and the needle are measured against
  the nearest string, so they can pass ±50. E2 in Drop D reads "+200" with the needle pinned
  sharp: the low string has to come down two semitones. In tune means on that string's own
  note, within the same 5 c band as before.
- Half-step down spells notes with flats (E♭2, not D♯2).
- "Nearest" is plain distance in cents from the smoothed reading; a tie goes to the lower
  string. No hysteresis was needed, because a tie only happens two semitones or more from
  any string.
- "Bass mode" is the Bass tuning. It is also the one choice that changes detection: its
  floor is 29 Hz instead of 38, so it reads a 5-string's B0 (shown as B0, far flat of the E
  string, which is the nearest of E A D G). Chromatic does not read B0. A "Bass, 5 strings"
  entry (B E A D G) would be one line in `tunings.ts`, if wanted.
- The choice is kept in the webview's storage (`musicEncoder.tunerTuning`), so it is still
  there next time. If the storage cannot be read, the tuner falls back to Chromatic.

Tested in `src/tuner/tunings.test.ts` (string choice, cents, flats, fallback) and
`src/components/tuner.test.tsx` (the select only while listening, the lit string, the
pinned needle, what a screen reader hears, for example "E2 string, D2, flat").
`scripts/tuner-check.mjs` now also picks Drop D and Guitar in a real browser, and puts hum
under its sound so that the notches go in; see the browser note in the last section.

## The macOS microphone permission

Unchanged and checked: `app/src-tauri/Info.plist` still has `NSMicrophoneUsageDescription`
("Toolshed listens to your instrument for the tuner."), `app/src-tauri/Entitlements.plist`
still has `com.apple.security.device.audio-input`, and `tauri.macos.conf.json` still points
the bundle at it. The new notches are ordinary Web Audio nodes; they ask for nothing more.

## What Arthur should check on his Mac, with his real instrument

1. **Permission.** In a build from this branch, tick Tuner: macOS asks once for the
   microphone with the sentence above. After "Allow", the readout listens. After "Don't
   Allow" (reset it with `tccutil reset Microphone` and try again), the plain line about
   System Settings appears and the box unticks.
2. **Guitar, standard.** Pick Guitar. Pluck each open string: the right string lights within
   a moment, the needle settles and stays still, and in tune turns green. Detune the low E
   by ear and tune it back with the needle; then check against another tuner (a clip-on or a
   phone app) that "green" agrees within about 5 c.
3. **Drop D and half-step down.** Pick Drop D, play the low E: it should read about +200 on
   the D string, needle pinned sharp. Tune down until green. Same idea for half-step down
   (all strings one semitone flat, names spelled with flats).
4. **Bass, if there is one** (with a 5-string's B if possible): Bass tuning, each string,
   through the built-in microphone and, if available, through an audio interface. Note how
   long the low E (and B) take to read, and whether the reading drifts as the note dies.
5. **Hum.** With an electric instrument plugged into an interface, or in a room with a hum:
   with the strings muted, the tuner should show nothing. Then play: are the readings steady?
   If the hum is loud, does it get better after a second of silence (the notches going in)?
6. **A noisy room.** Tune with a fan, a TV or traffic in the background: is the needle still
   usable? The generated tests say bass-heavy noise is the weak spot.
7. **Soft playing and long decays.** Pluck softly, and let a note ring out: the reading should
   stay right until it fades, then hold for 1.5 s and clear, never jumping to another note.
8. **The control.** Is one select beside the box simple enough? Should the tuning be visible
   (and choosable) before ticking Tuner? Is the string row clear without any caption?
9. **CPU.** With the tuner on for a minute, Activity Monitor's CPU for the app's web
   content process (one analysis took about 2 ms in Node here; WebKit is unmeasured).

## Not verified

- Nothing ran on macOS or in WKWebView. No real instrument, microphone or room was used.
- **The browser check was not rerun.** `scripts/tuner-check.mjs` was extended (hum under its
  sound; Drop D and Guitar checks; screenshots 04 and 05), but running it needs Vite, Edge and
  the generated preview data (`mock-output/`, not in this worktree). Free commit memory on
  the build machine stayed between 1.8 and 8.5 GB all session, under the 12 GB the machine
  rules ask for. So the select, the string row and the `BiquadFilterNode` notches were
  checked only in unit tests (rendered markup and a fake audio graph), not in a real
  browser.
- No app build, no `cargo` and no full test suite. The Rust side and the macOS files are
  untouched. Run: `tsc` (clean), and `vitest` on `src/tuner`,
  `src/components/tuner.test.tsx` and `src/components/mixer.test.tsx` with one worker (63
  passed).
