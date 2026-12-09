# Practice memory prototype (branch `proto-practice`, 2026-12-09)

A prototype of idea 1 in `NEXT.md`, "Pick up where you left off": a track reopens as it was
left (parts, speed, transpose, A and B, position), and a loop can be kept in "Play a part on
repeat". It sits on `ideas-n1` (v0.4.1 plus `NEXT.md`) and is not merged into the desktop
app.

Both steps of the plan were built:

- **Step 1** is the web code. It was built first, while free commit memory was under 12 GB.
- **Step 2** is `practice_load` and `practice_save` in Rust, writing `practice.json` into the
  run folder. It was built once the machine had its 63 GB commit limit. Running it in the
  desktop app showed that a change made just before the window closed was lost, so step 2
  also got a small close handshake (below).

Everything below was measured on the Windows build machine, on a 60-second track generated
by the mock engine. No real song, no Mac, no WKWebView.

## Turning it on

Off by default. It is on when the build was made with `VITE_PRACTICE_MEMORY=1`, or when the
web view's storage holds `musicEncoder.practiceMemory` set to `on` (in the dev tools console:
`localStorage.setItem("musicEncoder.practiceMemory", "on")`, then reload). Every part of the
feature asks `readPracticeMemory()` in `app/src/prefs.ts`. Off, nothing is read, nothing is
written, closing the window is not held, and the app is v0.4.1.

## What was built

- **The file** (`app/src/practiceMemory.ts`, pure functions): the shape from the plan
  (`schema_version`, `kind`, `speed`, `keep_pitch`, `transpose`, `channels`, `loop`,
  `position_s`, `loops`), with `toPractice`, `applyPractice`, `validPractice`, `keepLoop`,
  `removeKeptLoop`, `loopLabel`, plus `canKeep`, `runningKept` and `restoredPosition`.
- **Where it is kept** (`app/src/practiceStore.ts`): `loadPractice(runDir)` and
  `savePractice(runDir, file)`.
  - In the desktop app they call the two new commands, so the file is
    `<run folder>/practice.json` and goes with the track when it is deleted from the library.
  - In the browser preview, which mocks the Tauri internals but has no run folders (it marks
    itself with `window.__musicEncoderPreview`), the file stays in the web view's storage
    under `musicEncoder.practice.<run folder name>`.
  - `PracticeSaver` decides when to write: half a second after the last change that made the
    file different from what was written, and at once when the track is left.
- **The commands** (`app/src-tauri/src/playalong.rs`, registered in `lib.rs`):
  - `practice_load` answers `{status: "none"}`, `{status: "ok", file}` or
    `{status: "invalid"}`.
  - `practice_save` writes through a temporary file and a rename, as `save_chord_edits` does.
  - Both accept only run folders inside the library (`checked_run_dir`).
  - `valid_practice` checks the file against the app's own ranges: speed 0.5 to 1.5,
    transpose a whole number from -12 to 12, volume -40 to +6 dB, at most 64 parts and twelve
    kept loops, 64 KB at most.
  - A save is refused when the file already there cannot be read, so a newer version's file
    is never written over.
- **The mixer** (`app/src/state.ts`): `keptLoops` in the mixer state, and the actions
  `practice_restored`, `keep_loop` and `remove_kept_loop`. `set_speed` and `step_speed`
  write the new speed to the kept loop that is running.
- **Opening a track** (`app/src/App.tsx`, `app/src/usePlayer.ts`):
  - Once the parts are loaded, the file is read. The mixer takes its values, and the player
    moves to the saved position without playing (`restoreAt`; not if play was already
    pressed).
  - Saving follows the mixer and where the track waits: the last pause, or a seek made while
    paused. It never follows the position while the song plays.
  - Leaving the track (another track, the start screen) and closing the window write at once,
    with where the playhead is.
- **The window closing** (`onWindowClosing` in `practiceStore.ts`; `CloseGate`, `hold_close`,
  `practice_watch_close` and `practice_flushed` in `playalong.rs`; two hooks in `lib.rs`):
  - In the desktop app the save is an async command, and the page cannot finish it once the
    window is gone.
  - With practice memory on, the page asks to be told first. A window close request or an app
    exit request is then held, the page is told (`practice-flush`), writes, and answers, and
    the close goes on. If the page doesn't answer, the close goes on after 2 s at most.
  - With the flag off nothing asks, and closing is as in v0.4.1.
  - In the browser preview the page's own `pagehide` and `beforeunload` events do it.
- **Keep** (`app/src/components/PlayerBar.tsx`): a "Keep" button at the end of the loop
  group, in the same style as Set A and Set B. It is visible only when A and B are set, that
  loop is not kept yet, and fewer than twelve are kept. **K** does the same
  (`app/src/mixer/shortcuts.ts`). K is listed in the shortcuts help only when the flag is on,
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
2. **A file the app cannot read** is ignored, and nothing is written over it for the rest of
   that visit (in the web code, and again in `practice_save`). A file from a newer version is
   never lost. The cost: a cut-off file stops the track from remembering until it is removed
   by hand. The temporary-file-then-rename write makes cut-off files unlikely.
3. **A load that fails** (the command refused, the folder is gone) counts as a file that
   cannot be read: nothing is written that visit.
4. **"Within a tenth of a second"** means both ends within 0.1 s. That counts as the same
   loop: Keep is hidden for it, and K replaces it.
5. **A thirteenth loop is refused**: Keep is hidden at twelve, and K does nothing.
6. **Loops that no longer fit**: a kept loop that starts past the end of the song is dropped,
   and one that runs over the end is cut at the end (through `setLoopPoint`). A or B past the
   end of the song leaves no A and B.
7. **Keep opens "Play a part on repeat"**, so the new pill is seen. Opening the card was not
   in the plan.
8. **A kept loop's pill**: a click plays from its start, as a section's does. Its loop button
   loops it and sets the speed it remembers. Pressed again, the loop stops and the speed
   stays.
9. **The position**:
   - It is written on pause, on leaving the track and on closing the window.
   - A seek while paused counts as a pause and is written half a second later. This was added
     after step 2's first desktop run, so that a quit which nobody is told about loses less.
   - It is never written while the song plays.
10. **Keep keeps its place in the bar** (second commit). Shown and hidden by turns, it
    changed the seek line's width each time. Now, like the 1x and clear buttons, it stays in
    the layout and is hidden (`visibility: hidden`, so neither seen nor reached by Tab) when
    there is nothing to keep. The cost, at 1280 px wide: with the flag on the seek line is
    about 90 px wide; it is 158 px with the flag off.
11. **The file sits in the run folder itself**, next to `result.json`, rather than in its
    `playalong/` folder, as the plan says.

## The six measurements

| # | What | Flag off | Flag on |
| --- | --- | --- | --- |
| 1 | Getting back to work: actions until a 12 s passage (0:20 to 0:32) loops at 0.70x with the guitar muted | **7 actions** (seek, Set A, seek, Set B, open the speed menu, 0.70x, guitar chip); 0.42 s by script in the browser | **1 action** on a later visit: Loop, or L. Browser: 0.13 s from the mixer appearing, 39 ms of it reading the file. Desktop app: one real L key press, after the track was opened again from the Library. **2 actions** through the kept loop when the card is folded (open the card, the loop's button), browser |
| 2 | Exact round trip, 1000 seeded mixer states through the file and back | not applicable (nothing written) | **0 of 1000** came back different |
| 3 | Saves | **0 writes** in the browser and in the desktop app for the whole path | Fake timers: **0** in 60 s of playback, **1** for a one-second slider drag, **1** on leaving. Browser (real playback, looping at 0.70x): **0 writes in 64 s of playback**, 1 on pause, 1 when the page closed. Desktop app: the file unchanged after 3 s of playback; written on pause, on a seek while paused, and on closing the window |
| 4 | Size, twelve kept loops and six parts | no file | **1109 bytes** (under 2 KB). In the desktop app, one kept loop and six parts: 526 to 542 bytes on disk |
| 5 | Bad files | nothing read | see the table below: no case throws, none deletes the file |
| 6 | Flag off is v0.4.1 | Player bar and repeat card: **18 renders, 0 differ** from v0.4.1's markup (captured before any change, compared again after the last commit). The existing tests pass untouched. Desktop app: no Keep, K does nothing, no `practice.json`, no storage keys, the window closed in 43 ms | Additions only: Keep (hidden or shown), the kept-loop pills, K in the help |

The seconds in measurement 1 are the script's, with 30 to 60 ms pauses between actions. They
show the app is not slow; they are not a person's time.

**The desktop app on Windows** ran from a debug build of this branch, as three visits to one
track, with its library and settings in a scratch folder (`MUSIC_ENCODER_DATA_DIR`, deleted
afterwards). DevTools listened on 127.0.0.1 only. The window was closed as the X button closes
it (a `WM_CLOSE`).

| Visit | What happened |
| --- | --- |
| 1 | Set A and B, 0.70x, guitar out, Keep. Pause: 21.38 s written. Seek while paused: 25.5 s written. Seek to 27 s, then the window closed at once: **27 s on disk**, the window gone in 56 ms |
| 2 | Opened again from the Library: paused at **27 s**, 0.70x, guitar out, A and B set with the loop off, the kept loop there. One L press: looping at 0.70x. Played 3 s, the file unchanged; the window closed while playing: **29.10 s on disk** (where it was playing), gone in 53 ms |
| 3 | Opened again: paused at **29.10 s**, 0.70x, the kept loop there; closed in 50 ms |

Before the close handshake, the same first visit left 21.38 s (the last pause) on disk, not
the seek made just before closing.

**Bad files** (measurement 5): `practiceMemory.test.ts` and `practiceStore.test.ts` for the
web code; `playalong.rs` tests for the commands.

| Case | What the app did |
| --- | --- |
| Empty | Not read; the track opens as in v0.4.1; the file is left and not written over (`practice_save` refuses) |
| Cut off mid-way | The same |
| A newer `schema_version` (2) | The same |
| Another `kind`, `null`, an array, a speed that is not a number | The same |
| Larger than 64 KB, or a folder named `practice.json` | The same (commands) |
| A part that no longer exists (`banjo`) | Read; that part is dropped, the others restored; the new parts at 0 dB |
| A loop past the end of the song (400 to 410 s in 183 s) | Read; that loop dropped; one running over the end is cut at the end |
| A speed of 9 | Web code: read, 1.50x (the fastest) through `clampSpeed`. `practice_load`: the app never writes 9, so the file counts as invalid and the track opens as in v0.4.1 |
| Storage that throws (preview) | Nothing read, nothing kept, nothing thrown |
| A path outside the library, or a folder inside a run | Refused by the commands; nothing written there |

## Tests run

- **Web:** `npx tsc --noEmit` is clean. `npx vitest run <files> --maxWorkers=2`, after the
  last commit: **9 files, 165 tests, all passed.**
  - New: `src/practiceMemory.test.ts`, `src/practiceStore.test.ts` (the storage, the
    commands, the close handshake), `src/components/repeatCard.test.tsx`.
  - Changed (tests added, existing ones untouched): `src/state.test.ts`,
    `src/components/playerBar.test.tsx`, `src/usePlayer.test.ts`,
    `src/mixer/shortcuts.test.ts`.
  - Existing, run because they render the changed components:
    `src/components/playalong.test.tsx` and `src/components/mixer.test.tsx`.
- **Rust:** `cargo test -j 6 --lib -- --test-threads 4` in `app/src-tauri`: **111 passed,
  0 failed** (all of the desktop crate's tests, which are in its library; no warnings). Five tests are new, beside
  `chord_edits_are_checked_saved_and_read_back`:
  - `practice_files_are_checked_saved_and_read_back`
  - `a_practice_file_it_cannot_read_is_ignored_and_never_written_over`
  - `practice_files_only_inside_the_library`
  - `the_load_answer_is_what_the_app_reads`
  - `a_close_waits_for_the_page_only_when_it_asked_and_only_once`
- **Builds:** `npm run build` passed (Tauri needs `dist/` to compile). A debug desktop build
  of this branch was made for the desktop runs above. Each build took a heavy-job lock slot,
  released when it ended.
- **Not run:** the full web test suite (`npm test`), the `toolshed-pcm` crate's tests, and a
  release or signed build.

Vite listened on 127.0.0.1 only: port 1437 for the browser preview, 1438 for the desktop
runs. Both were stopped afterwards. The browser preview used its mock IPC and a 60 s
mock-engine track (deleted afterwards). The flags and practice keys written to that origin's
storage were removed.

## Not verified

- **Nothing ran on macOS or in WKWebView.**
- **Cmd+Q on macOS is not covered by the handshake.** Reading tao 0.38: the default menu's
  Quit ends the app through `applicationWillTerminate`, and Tauri raises no close or exit
  request that could be held. On Cmd+Q, two things can be lost: a change made in the last
  half second, and the position while the song plays (it falls back to the last pause or
  paused seek). Cmd+W and the red close button should go through the window's close request
  and be held. That was seen only on Windows. Covering Cmd+Q would mean a Quit item of the
  app's own in the macOS menu.
- **The restore comes just after the mixer appears** (39 ms in the browser). For that moment
  the speed shows the carried-over value before the track's own. This was not seen by eye,
  and the desktop read was not timed on its own.
- **Changing the parts with Fix** while practice memory is on was not tried (the mock engine
  in the desktop run could have done it; this run did not).
- **Narrow windows:** the extra button in the player bar was only looked at 1280 px wide, in
  the browser.
- **A file from before** step 2: a track kept in the web view's storage during step 1 is not
  moved into the run folder. Only the browser preview still reads that storage.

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
   Cmd+Q, reopen the app and the track: it should be there. Then the hard case, which the
   code does not cover: play, and Cmd+Q *while it plays*. It should come back at the last
   pause, not where it was playing. For comparison, close with the red button while it
   plays: that should come back where it was playing. Is the Cmd+Q difference worth a Quit
   item of our own?
