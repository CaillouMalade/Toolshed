# Practice memory prototype (branch `proto-practice`, 2026-12-09)

A prototype of idea 1 in `NEXT.md`, "Pick up where you left off": a track reopens as it was
left (parts, speed, transpose, A and B, position), and a loop can be kept in "Play a part on
repeat". It sits on `ideas-n1` (v0.4.1 plus `NEXT.md`) and is not merged into the desktop
app.

**Only step 1 was built**: the web code, with the file kept in the web view's storage. Step 2
(`practice_load` and `practice_save` in Rust, writing `practice.json` into the run folder)
needs a `cargo` build, which is a heavy job. Free commit memory on the build machine read
between 5.9 and 9.8 GB each time it was checked, under the 12 GB the machine rules ask for, so step 2 was
not started. No Rust was written.

Everything below was measured on the Windows build machine, on a 60-second track generated
by the mock engine. No real song, no Mac, no WKWebView.

## Turning it on

Off by default. It is on when the build was made with `VITE_PRACTICE_MEMORY=1`, or when the
web view's storage holds `musicEncoder.practiceMemory` set to `on` (in the dev tools console:
`localStorage.setItem("musicEncoder.practiceMemory", "on")`, then reload). Every part of the
feature asks `readPracticeMemory()` in `app/src/prefs.ts`. Off, nothing is read and nothing is
written, and the app is v0.4.1.

## What was built

- **The file** (`app/src/practiceMemory.ts`, pure functions): the shape from the plan
  (`schema_version`, `kind`, `speed`, `keep_pitch`, `transpose`, `channels`, `loop`,
  `position_s`, `loops`), with `toPractice`, `applyPractice`, `validPractice`, `keepLoop`,
  `removeKeptLoop`, `loopLabel`, plus `canKeep`, `runningKept` and `restoredPosition`.
- **Where it is kept** (`app/src/practiceStore.ts`): `loadPractice(runDir)` and
  `savePractice(runDir, file)`, in the web view's storage under
  `musicEncoder.practice.<run folder name>`, as the capo is kept. `PracticeSaver` decides
  when to write: half a second after the last change that made the file different from what
  was written, and at once when the track is left.
- **The mixer** (`app/src/state.ts`): `keptLoops` in the mixer state, and the actions
  `practice_restored`, `keep_loop` and `remove_kept_loop`. `set_speed` and `step_speed`
  write the new speed to the kept loop that is running.
- **Opening a track** (`app/src/App.tsx`, `app/src/usePlayer.ts`): once the parts are loaded,
  the file is read. The mixer takes its values, and the player moves to the saved position
  without playing (`restoreAt`; not if play was already pressed). Saving follows the mixer
  and the last pause. The track being left (another track, the start screen) and the window
  closing (`pagehide`, `beforeunload`) write at once, with where the playhead is.
- **Keep** (`app/src/components/PlayerBar.tsx`): a "Keep" button at the end of the loop
  group, in the same style as Set A and Set B. It is visible only when A and B are set, that
  loop is not kept yet, and fewer than twelve are kept. **K** does the same
  (`app/src/mixer/shortcuts.ts`). It is listed in the shortcuts help only when the flag is on,
  and it is turned off with the other letter keys.
- **The kept loops** (`app/src/components/RepeatCard.tsx`, `app/src/styles.css`): pills
  after the sections, the same pills as the sections ("1:12 to 1:24", then "0.70x" when the
  speed is not 1.00x). Each has a loop button and a remove button ("Remove this loop" for
  screen readers). The card now shows for a song without sections once a loop is kept. One
  CSS rule was added, a margin above the pills, with existing tokens. There is no new colour
  and no caption.

`PlayAlong.tsx` and `PracticeCard.tsx` are untouched.

## Choices the plan left open (the simplest was taken)

1. **`keptLoops` is optional** in the mixer state: absent for a new track rather than `[]`.
   That leaves v0.4.1's state test, which compares the whole mixer, untouched.
2. **A file the app cannot read** is ignored and also not written over for the rest of that
   visit, so a file from a newer version is never lost. A cut-off file therefore stops the
   track from remembering until it is fixed by hand. Step 2's temporary-file-then-rename
   write should make cut-off files rare.
3. **"Within a tenth of a second"** means both ends within 0.1 s. That counts as the same
   loop: Keep is hidden for it, and K replaces it.
4. **A thirteenth loop is refused**: Keep is hidden at twelve, and K does nothing.
5. **Loops that no longer fit**: a kept loop that starts past the end of the song is dropped,
   and one that runs over the end is cut at the end (through `setLoopPoint`). A or B past the
   end of the song leaves no A and B.
6. **Keep opens "Play a part on repeat"**, so the new pill is seen. Opening the card was not
   in the plan.
7. **A kept loop's pill**: a click plays from its start, as a section's does. Its loop button
   loops it and sets the speed it remembers. Pressed again, the loop stops and the speed
   stays.
8. **The position** is saved on pause and on leaving. A seek while paused is not saved until
   the next pause, the track being left or the window closing.
9. **Keep keeps its place in the bar** (second commit). Shown and hidden by turns, it changed
   the seek line's width each time. Now, like the 1x and clear buttons, it stays in the layout
   and is hidden (`visibility: hidden`, so neither seen nor reached by Tab) when there is
   nothing to keep. The cost, at 1280 px wide: with the flag on the seek line is about 90 px
   wide; it is 158 px with the flag off.

## The six measurements

| # | What | Flag off | Flag on |
| --- | --- | --- | --- |
| 1 | Getting back to work: actions until a 12 s passage (0:20 to 0:32) loops at 0.70x with the guitar muted, browser preview | **7 actions** (seek, Set A, seek, Set B, open the speed menu, 0.70x, guitar chip); 0.42 s by script | **1 action** on a later visit (Loop, or L: the track opens at 0.70x, guitar out, A and B set); 0.13 s from the mixer appearing, 39 ms of it for reading the file. **2 actions** through the kept loop when the card is folded (open the card, the loop's button); 0.06 s |
| 2 | Exact round trip, 1000 seeded mixer states through the file and back | not applicable (nothing written) | **0 of 1000** came back different |
| 3 | Saves | **0 writes** in the browser for the whole flag-off path | Fake timers: **0** in 60 s of playback, **1** for a one-second slider drag, **1** on leaving. Browser (real playback, looping at 0.70x): **0 writes in 64 s of playback**, 1 on pause, 0 for a seek while paused, 1 when the page closed (the seek's 25.5 s, read back on reopening) |
| 4 | Size, twelve kept loops and six parts | no file | **1109 bytes** (under 2 KB) |
| 5 | Bad files | nothing read | see the table below: no case throws, none deletes the file |
| 6 | Flag off is v0.4.1 | Player bar and repeat card: **18 renders, 0 differ** from v0.4.1's markup (captured before any change, compared after each commit). The existing tests in the changed files pass untouched. | Additions only: Keep (hidden or shown), the kept-loop pills, K in the help |

The seconds in measurement 1 are the script's, with 30 to 50 ms pauses between actions. They
show the app is not slow; they are not a person's time. Measurement 1's flag-on visit came
after a first visit that did the flag-off path and pressed Keep, then a reload (as closing and
reopening).

**Bad files** (measurement 5, `practiceMemory.test.ts` and `practiceStore.test.ts`):

| Case | What the app did |
| --- | --- |
| Empty | Not read (not JSON); the track opens as in v0.4.1; the file is left and not written over |
| Cut off mid-way | The same |
| A newer `schema_version` (2) | The same |
| Another `kind`, `null`, an array, a speed that is not a number | The same |
| A part that no longer exists (`banjo`) | Read; that part is dropped, the others restored; the new parts at 0 dB |
| A loop past the end of the song (400 to 410 s in 183 s) | Read; that loop dropped; one running over the end is cut at the end |
| A speed of 9 | Read; 1.50x (the fastest), through `clampSpeed` |
| Storage that throws | Nothing read, nothing kept, nothing thrown |

## Tests run

All with `npx vitest run <files> --maxWorkers=2` and `npx tsc --noEmit` (clean), after the
last commit: **9 files, 156 tests, all passed.**

- New: `src/practiceMemory.test.ts`, `src/practiceStore.test.ts`,
  `src/components/repeatCard.test.tsx`.
- Changed (tests added, existing ones untouched): `src/state.test.ts`,
  `src/components/playerBar.test.tsx`, `src/usePlayer.test.ts`,
  `src/mixer/shortcuts.test.ts`.
- Existing, run because they render the changed components: `src/components/playalong.test.tsx`
  (the repeat card) and `src/components/mixer.test.tsx` (the shortcuts help, the player).

**The full test suites were not run.** They are heavy jobs, and free commit memory never
reached 12 GB. No app build, no `cargo`.

The browser check ran on Vite (localhost only, port 1437, stopped afterwards) with the browser
preview's mock IPC and a 60 s mock-engine track (deleted afterwards). The flags and practice
keys it wrote to that origin's storage were removed.

## Not verified

- **Step 2 was not built**: no `practice_load` or `practice_save`, no file in the run folder,
  no Rust tests. In the desktop app, step 1 keeps the file in the web view's storage, as the
  capo is kept. Deleting a track from the library does not delete its practice entry.
- **Nothing ran on macOS or in WKWebView.** Whether Cmd+Q fires `pagehide` or `beforeunload`
  there is unknown. If it does not, a change in the last half second, or the position while
  playing, can be lost on Cmd+Q. Every other change is written half a second after it is made.
- **Nothing ran in the Tauri app on Windows either**: no app build.
- **The restore comes just after the mixer appears** (39 ms in the browser). For that moment
  the speed shows the carried-over value before the track's own. This was not seen by eye.
  With step 2's command it would take one IPC round trip longer.
- **Opening from the Library** was not tried in the browser: the preview's library is empty,
  so both visits went through "open a file". The restore is keyed on the run folder and runs
  the same way after `library_opened` (the reducer test covers a new track starting with no
  kept loops), but no browser run did it.
- **Changing the parts with Fix** while practice memory is on was not tried (the preview
  cannot run the engine).
- Narrow windows: the extra button in the player bar was only looked at 1280 px wide.

## For Arthur, on the Mac

Turn it on in a dev build (`VITE_PRACTICE_MEMORY=1 npm run tauri dev`), or in the web
inspector with the storage key above, then:

1. **Does reopening at the old speed feel right?** Slow a track to 0.70x, mute a part, set A
   and B, pause somewhere, open another track, then come back. It should be paused where you
   left it, at 0.70x, the part out, A and B set and the loop off, with one press of L to
   start. Is landing at 0.70x on a song you last played slowly welcome, or a surprise?
2. **Is "Keep" in the right place and the right word?** It sits at the end of the player
   bar, after the loop's clear button. It shows only with A and B set, and its place is kept
   so the seek line doesn't jump, which makes the seek line shorter. Would "Save" or a loop
   icon be clearer? Should the card open when you keep?
3. **Are the last settings still there after Cmd+Q?** Change the speed, wait a second,
   Cmd+Q, reopen the app and the track. Then the hard case: play, seek, and Cmd+Q *while it
   plays*, then reopen. Does it come back near where you were, or at the last pause?
