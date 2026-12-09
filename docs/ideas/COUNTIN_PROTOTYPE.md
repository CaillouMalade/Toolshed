# Count-in and beat-snapped loop points: prototype notes

2026-12-09, branch `proto-countin` (from `ideas-n1`, which is v0.4.1 plus the ideas note). This is
idea 2 of `docs/ideas/NEXT.md`. It is a prototype behind a flag that is off by default. Nothing here
is merged into the desktop app's branches.

## In short

- A and B now move onto the nearest beat when they are set within a fifth of a beat of one. They
  never move to a bar line.
- A "Count-in" box sits under the metronome. With it ticked, pressing play gives a bar's worth of
  clicks on the song's own beats, then the music comes in.
- On generated songs, every snapped loop was a whole number of beats long, to within 0.011 ms. In
  600 count-ins, the last click came exactly one beat before the first beat of the music. The loop
  seam did not click more often.
- Not checked: how it sounds. Nobody has listened to it, and it has not been run in the built app.
  That part needs the Mac (see the end).

## How to turn it on

The flag is `PROTO_COUNTIN` in `app/src/flags.ts`. It is true only in a build made with
`VITE_PROTO_COUNTIN=1` in the environment (for example `VITE_PROTO_COUNTIN=1 npm run tauri dev`).
In any other build, nothing below happens, and the app behaves exactly as v0.4.1.

## What it does

**Loop points that land on the beat.** When A or B is set (with the player bar's buttons or the
A and B keys), the time is moved onto the nearest beat if it is within 0.2 of a beat of it.
"A beat" here is the gap between the two beats around that point, so the window follows the song
where it speeds up or slows down. A point further out stays where it was put. Only beats are used,
never bar lines, because the engine's bar starts are right on only about 40 % of songs (chords v3
notes). Nothing new is shown on screen. Looping a song section from Play along ("Play a part on
repeat") is not snapped: those loops come from the sections as they are.

**Count-in.** It is one tick box, "Count-in", with no caption, under the metronome's volume. It is
hidden on a track with no beats. When it is ticked, pressing play does three things:

- It plays one bar's worth of clicks first: 3 when the engine found 3/4, otherwise 4. It counts
  beats and does not claim to know where bar one is.
- The clicks carry the track's own beat grid backwards. The last click falls on the track's beat
  just before the playhead. When the start is between two beats, the music comes in part-way
  through that last beat, and its first beat lands where the next click would have been. The beat
  length used is the track's own gap before that first beat. Where the engine missed a beat (a gap
  over 1.5 times the median), the median beat stands in, so no click can fall after the music has
  started.
- It follows the speed: at 0.5x the clicks are twice as far apart. When the pitch corrector is in
  the sound, the clicks wait for its delay, as the metronome's do.

It happens only when play is pressed, on the first pass only. A seek, a loop change or the loop
going round never counts in. Pausing during the count-in silences the clicks still to come, and the
playhead stays put while it counts. The clicks are the metronome's click at the metronome's volume.
With that slider at Off there is no count-in, because there would be nothing to hear. With the
metronome on as well, its first click is the first beat of the music, one beat after the last
count-in click, so no click is doubled or missed. The box is remembered across tracks, like the
metronome volume, and is off until it is ticked.

Files changed: `app/src/mixer/practice.ts` (`snapToBeat`, `countInClicks`, both pure),
`app/src/mixer/audioEngine.ts` (`setCountIn`, the delayed start in `play()`, cancelling the clicks),
`app/src/state.ts` (an optional `beats` on `set_loop_point`), `app/src/App.tsx`,
`app/src/components/PlayerBar.tsx`, `app/src/components/PracticeCard.tsx`, `app/src/usePlayer.ts`,
`app/src/prefs.ts`, and the new `app/src/flags.ts` and `app/src/mixer/countIn.test.ts`.

## What was measured, and how

Everything below comes from `app/src/mixer/countIn.test.ts`, run with vitest on the Windows laptop.
The test generates its songs from a seeded random generator, so every run gives the same numbers.
There are 30 songs of 24 s each, at 70 to 170 BPM. Half have a steady tempo. The other half drift
by up to 8 % over the song, and their reported beats carry up to 10 ms of jitter, the way a beat
tracker's do. The audio has a kick on every beat, a hi-hat between beats, a bass line and a held
chord. No real recording was used.

- **Snapped loops are a whole number of beats.** I made 90 loops (3 a song, 2 to 16 beats long),
  each press off by up to 0.19 of a beat, as when A and B are set by ear. All 90 snapped at both
  ends. Their length as the engine really loops them (a whole number of samples, at 44.1 and
  48 kHz) was the beats' length to within **0.011 ms** at worst, which is half a sample. On the
  steady songs it also matched a whole number of the true beat period to within the same margin.
  The bar was 1 ms.
- **Only near presses snap.** With presses anywhere in the beat (up to half a beat off), 60 of 180
  points snapped, and every one of them was within a fifth of a beat of the beat it moved to.
- **The loop seam.** I used the same sample-step measure as v0.2: the jump at the wrap, divided by
  the music's own 99th-percentile step in the loop. I also used a second measure that allows for the
  music's own step into A, because a loop that starts on a drum hit wraps into that hit, and the
  hit is in the song anyway. Over the same 90 loops:

  | Loop | Seams over the music's p99 | Median ratio |
  | --- | --- | --- |
  | Plain copy, no crossfade, points as set | 79 of 90 | 3.74 |
  | Crossfaded, points as set (v0.4.1) | 0 of 90 | 0.134 |
  | Crossfaded, points snapped | 0 of 90 | 0.121 |

  The second measure gave the same counts. So snapping did not make the seam worse here. One
  caveat, which I am keeping because it surprised me: my first version of the test music cut each
  bass note off hard on the beat. With that music, the snapped loops had 10 of 90 seams over the
  p99, against 0 for loops as set. The jump came from the music, not the loop: a snapped loop
  wraps exactly into the click that the hard cut makes, and that click is in the song every time.
  Real notes do not stop on a single sample, so I gave the bass a 5 ms release. Even so, on a real
  track with a very sharp attack exactly on the beat, a snapped seam will sit right on that attack.
  Only listening can say whether that is heard as tight or as a click.
- **The count-in lands one beat before the music.** I ran 600 count-ins: the 30 songs at 0.5x,
  0.75x, 1x, 1.25x and 1.5x, counting 3 and 4, from a beat and from between two beats. Each was
  timed through the audio engine on the unit tests' stand-in audio context, using when each click
  and the music were scheduled. Every count-in had the right number of clicks, all after play was
  pressed and before the music. The last click to the first beat of the music was exactly one beat
  (scaled by the speed) to within **0.0000 ms** at worst, against both the count-in's own spacing
  and the song's own beat before that one. The playhead did not move during the count-in.
- **Hand-over to the metronome.** With both on, a steady song's clicks were one beat apart, within
  1 ms, from the first count-in click through 2 s of music.
- **Flag off is unchanged.** The flag is false in a normal build. When no beats are passed to set A
  and B (which is what the flag off does), the loop is exactly the one v0.4.1 made (90 loops
  compared). With the count-in never set, or set to 0,
  play starts at once with no clicks. Without the prototype the Practice card has no count-in. The
  whole app test suite passes: 700 tests, with 1 skipped in a file this work did not touch. One existing assertion changed
  meaning: the engine test checked that the engine had no `setCountIn` method at all. The method
  now exists but does nothing until it is called, so that check is now "play clicks nothing" (the
  line above it already checked that).

The TypeScript typecheck passes.

## Not measured here

- **Reading the count-in from the audio output.** `NEXT.md` suggests checking the timing the way
  the latency script does, from the real output in the running app. I did not build or run the
  app, so the timings above are from the schedule the engine sets, not from recorded sound. The
  clicks and the music go to the same output, so the output's own delay should move both equally.
  That reasoning is not a measurement.
- **A speed change during the count-in.** The music still starts when it was scheduled, but the
  clicks already scheduled keep the old speed. The last click to the first beat is then a beat at
  the old speed, not the new one. That is untested and left as is.
- **Real songs.** Beat trackers can be steady and wrong (half or double time, or off by an eighth).
  In that case snapping is still exact, but to the wrong grid. The generated songs above do not
  test that.

## Only on Arthur's Mac

- Whether the count-in lands in time by ear, with the Mac's own output delay.
- Whether a snapped loop on a real song feels tight, or cuts off a pick-up note that comes just
  before the beat. A is moved by up to a fifth of a beat, and a pick-up can sit in exactly that
  space.
- Whether a fifth of a beat is the right window, and whether 4 clicks feels right on a slow song
  at 0.5x, where one bar can take several seconds.

## Licences

None. No library, model or asset was added.
