# Desktop app: logic justification

Why `app/` is built the way it is. Each section gives the decision, the reasoning, the alternatives
rejected, and the evidence. **Measured** means run on this PC (Windows 11, Node 24, Rust 1.100.1,
Edge/WebView2 Chromium 158) on 2026-12-04; **unmeasured** means reasoning or documentation only.

## 1. Tauri 2 rather than Electron

**Decision.** Tauri 2: a Rust core plus the system webview (WebView2 on Windows, WKWebView on macOS),
with a React + TypeScript UI.

**Why.** The plan already settles this (`docs/V1_PLAN.md`). The app needs two things: a process
supervisor for the Python engine and a web UI for the mixer. Tauri gives Rust for the first and
TypeScript for the second. It does not ship a browser engine, because it uses the webview the OS
already has.

**Alternatives.**
- **Electron.** It would also work: Node can spawn the engine and Chromium plays Web Audio. But each
  build bundles its own Chromium and Node. Size and memory are the usual argument (unmeasured here),
  and there is nothing Electron would give us that we need.
- **Native UI in Rust** (egui, iced). We would have to write the audio mixing, waveforms and layout
  from scratch. The Web Audio API already handles sample-accurate scheduling (section 5).

**Evidence.** Tauri says it "provides very small binaries" by default
(<https://v2.tauri.app/concept/size/>). The installer size measured for this app is in
`PROJECT_LOG.md` once the Windows build exists. Windows prerequisites (MSVC Build Tools, WebView2,
the MSVC Rust toolchain) are from <https://v2.tauri.app/start/prerequisites/>.

## 2. The engine is a separate process, not embedded

**Decision.** The app runs `music-encoder-engine process <input> --out <dir> --json` as a child
process. The engine's stdout JSON and its `result.json` (`engine/CONTRACT.md`) are the only coupling.

**Why.** The separator is PyTorch (pretrained models now, the group's own SCNet model later).
Running Python in
its own process keeps the GPU memory, crashes and library noise out of the UI process. A run can be
cancelled by killing the process. The two threads can also build the app and the engine in parallel
against a written contract.

**Alternatives.**
- **Embed Python** (PyO3): the UI process would load PyTorch, and an engine crash would take the
  window down with it. Rejected.
- **Port inference to Rust** (ONNX Runtime or candle): a possible later optimisation, already
  noted in the plan. It is not needed for V1 and would freeze the model before the research is done.
- **Local HTTP server for the engine:** more moving parts (ports, startup, health checks) to send
  one job at a time. Rejected.

**How it is launched.** The Rust core spawns the process with `tokio::process`. We do not use
Tauri's shell plugin, so the webview has no general permission to start processes. It can only
call the app's twelve commands (`src-tauri/src/lib.rs`): `engine_status`, `set_engine_command`,
`set_engine_model`, `engine_models`, `start_run`, `cancel_run`, `read_stem`, `export_begin`,
`export_chunk`, `export_finish`, `export_abort` and `export_stems`. That is not a sandbox:
`set_engine_command` stores the command line that `start_run` and `engine_models` then run, so
code running in the webview could make the app start any program. What limits this is that the
webview loads only the app's own bundled UI and no remote content (the content security policy
is `default-src 'self'`). Tauri's *sidecar* bundling (a binary named with a
target-triple suffix, <https://v2.tauri.app/develop/sidecar/>) is how milestone 3 can ship a frozen
engine. Until then the command is configurable (section 3).

## 3. Engine command, output folders, cancel

- **Command:** env `MUSIC_ENCODER_ENGINE` first, then `engine_command` in `settings.json` (editable
  in the app's Settings), then (V2, debug builds only) the engine in this checkout's `engine/.venv`
  (section 13), then `music-encoder-engine` on `PATH`. The value is a command line, so
  `node ...\mock-engine.mjs` and `...\.venv\Scripts\music-encoder-engine.exe` both work: switching
  to the real engine is a one-line change. Options the engine only accepts after `process`
  (`--device cpu`, `--model hpss-baseline`) come from `MUSIC_ENCODER_ENGINE_ARGS` or the settings
  field "Extra engine options", and are appended after `--json`. Settings shows the saved
  command and options as they were typed, quotes included (`settings.test.tsx`).
- **Missing engine:** before spawning, the program is resolved: a path is checked directly, a bare
  name is searched on `PATH` (with `PATHEXT` on Windows, using the `which` crate). The UI shows
  "Engine not found" on the start screen and a Settings button on the error panel. Tests:
  `config::tests::finds_programs_by_path_or_name`, `runner::tests::missing_program_is_engine_not_found`.
- **Output folder:** each run gets `<app data>/runs/<UTC YYYYMMDD-HHMMSS>-<sanitised file name>`
  (Windows: `%APPDATA%\dev.musicencoder.app\runs`). V1 has no saved sessions, so the app keeps the
  last 5 runs and deletes older ones when a new run starts. It only deletes folders whose names
  match its own pattern (test: `prunes_only_old_run_folders`). A run is about 0.35 MB per second
  per stem by contract, so about 500 MB per 4-minute song: an unbounded history would fill the disk.
  A cancelled run's folder is deleted. A failed run's folder is kept and its path is shown in the
  error details, for debugging. Known and left as is: pruning is not aware of a second running
  instance of the app.
- **Cancel:** kills the whole process tree (`taskkill /T /F` on Windows, a process-group kill on
  Unix). The reason: a Python console-script `.exe` on Windows is a launcher that starts
  `python.exe` as a child. Killing only the launcher could leave the separator running on the GPU
  (unmeasured for the real engine; process-tree kill is the safe default). Measured with the mock
  engine: cancel returned to the start screen in 211 ms (browser preview) and in the Rust test
  `cancels_quickly`, which bounds it at 4 s. Since V2, closing the window during a run kills the
  engine's process tree the same way (test: `kill_now_stops_the_engine_before_it_returns`).

## 4. Progress streaming and error handling

**Progress.** `start_run` streams messages over a Tauri **Channel** and resolves once with the
parsed result. Tauri documents channels as "designed to be fast and deliver ordered data", with
child-process output as an example use
(<https://v2.tauri.app/develop/calling-frontend/#channels>). Global events were rejected: they are
not tied to one call, so a late event from a cancelled run could reach the next run. The reducer
also ignores engine events unless a run is active (test: `ignores engine events when no run is
active`).

**Parsing rules (from the contract).** Each stdout line is parsed as an event. Blank lines, a UTF-8
BOM and CRLF are tolerated. Unknown fields are ignored. `percent` is clamped to 0..100, and the UI
also keeps it monotonic. A non-JSON line on stdout is a contract violation, but it is shown in the
log rather than killing the run: one stray `print` from a library should not lose a 2-minute
separation. stderr is never parsed. Its last 40 lines become the "Details" of an error. Tests:
`contract::tests::*` (12 tests, including the contract's own `result.json` example and the
model-specific `separator` settings of the V2 models). Since V2 the line reader keeps a
half-read line when the other stream is served first (test:
`a_line_survives_a_reader_future_dropped_half_way`). Known and left as is: a stage or event
name the app does not know, from a newer engine, gets no special handling.

**One error type.** Every command fails with `{kind, message, engine_error_type, details}`. `kind`
is one of `engine_not_found`, `spawn_failed`, `engine_failed`, `cancelled`, `bad_result`, `busy`,
`invalid_input`, `io`. The UI picks its advice from `kind` and from the engine's `error_type`
(decode, model, device...) and always shows `message` as is. Mapping:

| situation | result |
|---|---|
| exit 1 with an `error` event | `engine_failed`, message and `error_type` from the event |
| exit != 0 without an `error` event (crash, kill) | `engine_failed` "stopped unexpectedly (exit code N)" |
| exit 2 | `engine_failed`: argument mismatch, so the app and engine versions probably differ |
| exit 0 without a `done` event | `bad_result` |
| result.json invalid, missing stem file, stem path escaping the folder | `bad_result` |
| program missing | `engine_not_found` (checked before spawn and on spawn `NotFound`) |

All of these are covered by Rust tests that run the mock engine (`runner::tests`).

**Path safety.** Stem paths in `result.json` must be relative, use `/`, and contain no `..`
(`resolve_stem_path`). `read_stem` only serves files inside the runs folder, checked after
canonicalising the path (test: `stem_reads_are_confined_to_the_runs_folder`). The webview cannot
use the app to read arbitrary files.

## 5. Web Audio sync strategy

**Decision.** Every stem is fully decoded into an `AudioBuffer`. On play or seek, one
`AudioBufferSourceNode` per stem is created, and all of them are started with the same
`start(when, offset)` on the one `AudioContext` clock, with `when = currentTime + 50 ms`. Speed
changes are scheduled with `setValueAtTime(rate, t)` at the same `t` for every source. The playhead
is computed from that shared clock (`mixer/clock.ts`), not from timers.

**Why.** The sources are rendered by the audio thread from one clock, so nothing on the UI thread
can make them drift. The 50 ms delay makes sure every source is scheduled before the start time,
even if the main thread is busy.

**Alternatives.**
- **One `<audio>` element per stem:** each element has its own clock and buffering. Keeping six of
  them aligned needs constant correction, and it is never sample-exact. Rejected.
- **Mixing to one buffer in JS:** sync would be trivial, but every volume or mute change would mean
  re-mixing the whole song. Rejected.
- **Streaming decode** (MediaSource / WebCodecs): less memory, much more code. Kept for later if
  memory becomes a problem.

**Evidence (measured).**
- Sample alignment: in Edge's Web Audio (the same Chromium engine as WebView2), two sources of the
  same buffer, one inverted, scheduled like the app does it (same `when`/`offset`, then a shared
  `playbackRate` change mid-way) sum to **exactly 0** (residual peak 0 against a signal peak of 0.70).
  This is `scripts/e2e-cdp.mjs`, check "sources sample-aligned".
- In the running UI: all 6 sources had identical `{when, offset}` after play and after a seek. The
  playhead advanced 1.001 s per wall-clock second at 1x and 0.509 s at 0.5x.
- Cost: six 4-minute stems (485 MB of float32 WAV) took **3.1 s** from "engine done" to "mixer
  ready" (fetch, decode, waveform peaks) in the browser preview. The JS heap was about **568 MB**
  afterwards (`performance.memory`). On the desktop the bytes come through the `read_stem` IPC
  command instead of HTTP; that path is timed in `PROJECT_LOG.md` once the desktop build runs.
  Memory grows with song length (about 0.35 MB per second per stem, decoded as float32), which is
  acceptable for songs, not for hour-long recordings. Known and left as is: there is no length
  guard, so a very long track is still decoded into memory.
- Transport edge cases (V2, `mixer/audioEngine.test.ts`): play pressed twice while the audio
  context is waking up starts each stem once, and pause pressed before the context is ready
  stays paused.
- Spec: "All scheduled times in the Web Audio API are relative to the value of `currentTime`"
  (<https://webaudio.github.io/web-audio-api/>).

## 6. Speed change: one control, pitch kept by a master-bus corrector

**Decision.** Speed (0.5x to 1.5x) sets `playbackRate` on every source, which changes tempo *and*
pitch, like a tape. When "Keep pitch" is on (the default), the summed mix then goes through one
**granular pitch shifter** in an `AudioWorklet` with ratio `1 / speed`, which brings the pitch back.

**Why this shape.** The pitch correction sits on the master bus, after the stems are mixed. Sync
therefore stays exactly as in section 5: one clock, one rate. Per-stem volume, mute and solo are
applied before it. It costs one cheap processor, not one per stem.

**Why a granular shifter.** It is small (about 60 lines, `mixer/pitchShifter.ts`), O(1) per
sample, has no FFT and no dependencies. It uses two read taps on a ring buffer, half a 60 ms window
apart, crossfaded with sin²/cos² weights. Unit tests feed sines through it in 128-sample blocks, as
the worklet does, and check that the pitch moves by the requested ratio: within 1% for ratios up to
1.25, about +3% for an octave up. They also check that the energy near the old pitch is under 1% of
the energy near the new pitch, and that the level stays steady.

**Trade-off (be honest).** Granular shifting adds audible warble and smearing on sustained notes,
worst at 0.5x (an octave of correction) and on bass. Measured: a 55 Hz sine corrected an octave up
keeps only about 3% of its energy in the ±10% band around 110 Hz; the rest goes to sidebands spaced
by the grain rate. For a practice tool this beats the alternatives below. "Keep pitch" can be turned
off for clean varispeed. Latency is up to one window (60 ms), the same for all stems, so it does not
affect sync. The playhead can read up to about 60 ms ahead of what is heard (unmeasured perceptually).

**Alternatives.**
- **`HTMLMediaElement.preservesPitch`:** browser-quality time-stretch, but only on media elements,
  which breaks sync (section 5). Rejected.
- **Phase vocoder or WSOLA (e.g. SoundTouch) in a worklet:** better quality, more code or an LGPL
  dependency. It is the upgrade path. The worklet slot and the `ratio` parameter stay the same.
- **Re-render time-stretched stems offline on each speed change:** best quality, but there would be
  seconds of delay per change and six times the memory. Rejected for an interactive slider.

**Evidence that `playbackRate` alone shifts pitch (measured):** a 440 Hz sine rendered at
`playbackRate = 0.5` came out at 219 Hz (zero-crossing count, Edge). MDN only says the node
"resamples the audio" (<https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode/playbackRate>).

## 7. State management

**Decision.** One pure reducer (`src/state.ts`, React `useReducer`) holds everything the screen
shows: the phase (idle, running, loading_audio, ready, error), progress, result, error, and the
mixer (volume, mute, solo per stem; speed; keep pitch). The imperative `AudioEngine` follows the
reducer through effects (`usePlayer.ts`). The 60 fps playhead is local component state, not in the
reducer.

**Why.** The whole app is one screen with one flow. A reducer makes each transition a plain
function that vitest can check without a browser, Tauri or audio device (13 tests in
`state.test.ts` since V2). Examples: late
events after a cancel are ignored, progress never goes backwards, speed is clamped, and the speed
preference survives a new track. Since V2, "Open another file" keeps the current track until a
file is really picked.

**Alternatives.** Redux, Zustand, XState: more dependencies for one component tree with no shared
global stores. Keeping audio nodes in React state was rejected: audio objects are mutable and
long-lived, and re-rendering must never restart playback.

**Mixer rules** (`mixer/gains.ts`, tested): mute always wins. When any stem is soloed, only soloed
stems play. The volume slider is in dB (-40 to +6), and -40 means silence. Gain changes use a 15 ms
time constant (`setTargetAtTime`) to avoid clicks.

## 8. Development without the real engine

- **Mock engine** (`app/mock-engine/mock-engine.mjs`, Node, no dependencies). It follows
  `CONTRACT.md`: same arguments, `--json` stream, exit codes 0/1/2, a `result.json` of the same
  shape, and 44.1 kHz stereo float32 WAVs. Its six stems are generated tones (an A minor loop at
  120 BPM), so nothing copyrighted is ever produced. Vocals are only active in two sections and
  piano is silent, which exercises the activity ranges and "not detected". Env knobs simulate a slow
  run, a failure at any stage, or a crash without an error event. It ignores the input's content and
  says so in the summary.
- **Browser preview** (`src/dev/browserPreview.ts`, dev builds only). Tauri's `mockIPC` replaces
  the Rust commands, so the real UI and Web Audio code run in Edge. Its only use is to check the UI
  when the Rust toolchain is unavailable, and it is how sections 5 and 6 were measured.
- **E2E script** (`app/scripts/e2e-cdp.mjs`). It drives the app through the Chrome DevTools
  Protocol, which Edge and WebView2 both expose, using only Node built-ins. It does not drive the
  native file dialog or OS drag-and-drop. Those call the same `processFile` function the script
  calls. V2 added real key events, the model list, and export checks that read the written files
  back and compare them with the stems (sections 9 to 14).

---

# V2 additions (2026-12-04)

Sections 9 to 16 cover what V2 added: export, the model picker, keyboard shortcuts, clearer
errors, and how the app finds the engine in a development checkout. **Measured** now also covers
the real desktop app talking to the real engine (section 16 says exactly which build).

## 9. Export of the mix: plain arithmetic in TypeScript

**Decision.** "Save mix as WAV" renders the mix with a small pure function
(`src/mixer/exportMix.ts`): for each output sample, add up `gain x stem sample` over the stems
you can hear. The gains are the same ones the mixer plays with (`effectiveGains`: volume, mute,
solo). No `AudioContext` is involved.

**Why.**
- *It can be tested without a browser.* The requirement "all stems at unity equals the sum of the
  stems" is a vitest test that runs in Node in milliseconds.
- *It is exact at 1.00x.* The export is the float sum of the samples, nothing else. There is no
  resampler, limiter or smoothing in the path.
- *It gives the same file every time.* No audio clock, no render quantum, no worklet timing.
- The stems are already decoded in memory for playback, so the export reads the same
  `AudioBuffer` channels (`AudioEngine.stemAudio()`); nothing is loaded twice.

**Speed.** Playback changes speed with `AudioBufferSourceNode.playbackRate`, which reads the
buffer faster or slower (section 6). The export does the same thing explicitly: output sample `i`
reads the source at position `i x speed`, interpolating linearly between the two neighbours.
With "Keep pitch" on, the summed mix then goes through the same `GranularPitchShifter` class the
player's worklet uses, with ratio `1 / speed`. The shifter delays audio by half a grain (30 ms);
the export feeds it that much extra silence and drops the same amount at the start, so the file
stays lined up with the track. The file is `ceil(frames / speed)` samples long.

**Alternatives.**
- **`OfflineAudioContext`** (render the real audio graph offline). It is the obvious choice and
  it was rejected for three reasons. It does not exist in Node, so the equality test would need a
  browser. The pitch corrector is an `AudioWorklet`, which must be loaded into each offline
  context, and its output depends on 128-sample render blocks. And the mixer's gain smoothing
  (15 ms, section 7) would be rendered into the start of the file.
- **Render in Rust.** Rust already has the stem files, and the result would not cross the IPC
  boundary. But the mixer state lives in the UI, and the resampler and the pitch shifter would
  exist twice, in two languages, and could drift apart. One implementation of each is worth one
  60 MB transfer.
- **Record the live output** (`MediaRecorder`). Takes as long as the song, depends on the audio
  device, and gives a lossy format. Rejected.

**Evidence (measured).**
- Unit test `equals the sum of the stems when every stem is at 0 dB`: six stereo noise stems, the
  render against a float64 reference sum, maximum difference below 1e-6 (float32 rounding of a
  six-term sum). `exportFlow.test.ts` repeats it through the whole export path, including the WAV
  writer.
- Desktop app, real engine, 3:00 track (six stems of 7,938,000 samples): the exported float WAV
  was read back from disk and compared with the sum of the six stem files. Maximum absolute
  difference 1.43e-7; same sample rate, same length. Mock-engine stems: 2.09e-7.
- Volume, mute and solo: one stem at -6 dB and one muted, 16-bit export, compared with the
  weighted sum: maximum difference 1.53e-5, which is half a 16-bit step.
- The linear interpolation matches Chromium's own `playbackRate` rendering: a two-tone signal
  rendered by `OfflineAudioContext` at 0.5x, 0.75x, 1.25x and 1.5x against `addResampled`,
  maximum difference 0 at all four speeds (Edge 158 and WebView2). So the exported speed change
  is what you heard.
- Time for the 3:00 mix in the desktop app, from click to file on disk (two runs): 1.7 and 1.8 s
  at 1.00x (60.6 MB float), 3.6 and 3.4 s at 0.80x with pitch kept. In the browser preview, where nothing is written to
  disk, the render and encode alone took 0.3 s.
- Lengths: 0.5x gives exactly twice the samples; 0.8x gives `ceil(frames / 0.8)`.

**Unmeasured.** Whether the pitch-kept export is sample for sample what the worklet plays. It is
the same class with the same grain, but the worklet processes 128-sample blocks starting wherever
playback started, so grain boundaries can fall elsewhere. The test only checks that the note
stays at its pitch and the length follows the speed. Exports longer than a few minutes, and
memory use on long tracks (the render holds the whole mix in memory: about 21 MB per minute of
output, twice that with pitch correction, plus the encoded file).

## 10. File formats: 16-bit by default, 32-bit float on request

**Decision.** Two WAV formats (`src/mixer/wav.ts`). 16-bit is the default: every player opens
it and it is half the size (about 10 MB per minute). 32-bit float is the exact mix, the same
format as the engine's stems (about 21 MB per minute).

**Mixes louder than full scale.** Six stems at 0 dB can add up above 1.0 (the mock stems peak at
1.97). Float keeps such values. 16-bit cannot, so a mix that would clip is turned down by exactly
`1 / peak`, and the dialog says by how many dB. A mix that fits is written at unity gain.

**Alternatives.**
- *Always normalise to full scale.* It would change the level of every export, including quiet
  mixes the user set on purpose. Rejected.
- *Let it clip.* Audible distortion from a button that says "save what I hear". Rejected.
- *A limiter.* It changes the sound and needs tuning. Turning the whole file down is transparent.
- *MP3, FLAC, Ogg.* Each needs an encoder dependency. WAV needs 44 bytes of header. Not in V2.
- *Dither for 16-bit.* Not done: the rounding error is at -96 dB. *Unmeasured* whether anyone
  can hear the difference on this material.

**Evidence.** `wav.test.ts` (5 tests): header layout including the `fact` chunk float WAV needs,
exact float round trip, the turn-down rule, no change when nothing clips, and refusal of empty,
ragged or NaN input. In the end-to-end run the dialog showed the turn-down note exactly when the
reference peak was above 1.0 (1.125 with mock stems: "turned down by 1.0 dB"; 0.452 with the real
track: no note).

## 11. Getting the file onto disk

**Decision.**
1. The **Rust side shows the save dialog** (`export_begin`). The webview never chooses a path and
   never gets general write access to the disk.
2. The WAV travels in **raw 8 MB pieces** (`export_chunk`, a binary request body, no JSON).
3. Rust writes to **`<name>.part`** and renames it when the last piece has arrived
   (`export_finish`). A cancelled or failed export deletes the `.part` file and leaves any
   existing file with that name untouched.

**Why.** A 3-minute float mix is 60 MB and a half-speed one is 127 MB. Sent as one JSON message
it would be an array of numbers several times that size, copied more than once. Pieces keep
memory flat and give a progress bar. The `.part` file means a half-written export never looks
like a finished one.

**Alternatives.** The Tauri `fs` plugin with a path picked in the webview: it works, but it
needs a write permission scope wide enough for wherever the user saves, which is the whole disk.
A single `invoke` with the whole file: simplest, rejected for the memory reason above. Base64:
33 % bigger and slower for no benefit when raw bodies exist.

**Separate parts.** "Save parts to a folder" copies the engine's stem files as they are (`fs::copy`)
under the names `<song>-<stem>.wav`. They are not re-rendered: a stem export is for use in other
software, where the original, unprocessed file is what is wanted, and a copy is exact and
instant. The mixer's volume and speed are deliberately not applied, and the dialog says so. A
name that already exists is never overwritten: the copy becomes `name (2).wav`. If one copy
fails, the copies already made in that call are removed. Paths are checked the same way as for
playback: only files inside the runs folder can be copied (section 4).

**Automation.** With `MUSIC_ENCODER_EXPORT_DIR` set, exports go to that folder without a dialog.
It exists so the end-to-end script can check real files; native dialogs cannot be driven.

**Evidence (measured).** Rust tests `export::tests::*` (8): the `.part` and rename sequence,
abort and empty exports leaving an existing file alone, a missing folder failing cleanly, safe
file names, unique names, stems copied without overwriting, a failed copy cleaning up. Desktop
run: four mix files written (63.5 MB, 31.8 MB, 127 MB, 79.4 MB), the second one saved as
`band-mix (2).wav` beside the first, and two stem copies byte-identical to the engine's files.

**Unmeasured.** The native save and folder dialogs themselves (not automatable here), and what
happens when the disk fills up mid-export (the write error is passed to the UI and the `.part`
file is removed, by code reading only).

## 12. Model choice comes from the engine

**Decision.** Settings has a "Separation model" list. The app fills it by running
`<engine> models --json` (`engine_models`), stores the choice as `engine_model` in
`settings.json`, and passes it as `--model <name>` right after `--json`.

**Why.** New separators were added to the engine on another branch while this was built, and
more will follow. Because the list comes from
the engine, a model registered there shows up in the app with no app change, and a model the
installed engine lacks is never offered. See `docs/justification/engine.md` section 13 for the
command itself.

**Details.**
- The list is asked for when Settings opens, not at start-up: it takes about 3 s (Python has to
  import PyTorch) and most sessions never open Settings. It is remembered per engine command.
- "Engine default" is its own first entry and stores nothing, so a future engine can change its
  default without the app pinning the old one. With it selected the app passes no `--model`.
- The engine's default depends on the machine, and the entry names the model that will really
  run: the list's `default` (`bs_roformer_sw` with a CUDA graphics card, `htdemucs_6s` without),
  or its `default_cpu` when the extra engine options contain `--device cpu`. When the engine
  sends a `note` (it does when its default is not `bs_roformer_sw`), Settings shows that
  sentence as is. `accelerator`, `default_cpu` and `note` are optional; an engine that does
  not send them still works (engine.md section 13).
- Models the engine marks `development_only` are hidden in release builds and labelled
  `[development]` in debug builds.
- When the engine provides them, the picker shows a readable name, the download size on first
  use and a licence note. All three are optional. For the default with CUDA the download is
  699 MB the first time.
- A saved model the current engine does not list stays selected with a warning, instead of
  being silently replaced.
- Extra engine options are appended after the model, so a `--model` typed there wins; the dialog
  says so when that is the case. It is recognised the ways the engine's argument parser accepts
  it: `--model x`, `--model=x` and unambiguous abbreviations such as `--mod x`.
- An "Ask the engine again" link is always shown and reloads the list, for after the engine was
  installed or updated.
- An engine older than the `models` command exits with code 2. The app shows "This engine cannot
  list its models" and keeps working with the default.

**Alternatives.** A hard-coded list in the app (drifts from the engine). Reading names from
`--help` (no stems, no flags). Asking at start-up (3 s of Python for every launch).

**Evidence (measured).** Rust tests: `lists_the_mock_engines_models`,
`an_engine_without_the_models_command_is_reported_clearly`, `the_chosen_model_reaches_the_engine`,
`builds_engine_arguments_with_the_chosen_model_before_the_extras`, `parses_the_contract_model_list`.
TypeScript tests: `settings.test.tsx` renders the picker with and without CUDA, with
`--device cpu` in the extra options, with `--model` written three ways, and checks the reload
link; `engineArgs.test.ts` covers the option parsing; `models.test.ts` the labels and the
download note.
Desktop app with the real engine, before the two V2 branches were merged: the list showed
`htdemucs_6s` and `hpss-baseline [development]`;
with `hpss-baseline` chosen, the next run's `result.json` named that separator and the mixer had
its three rows. After the merge (measured, section 16) the list showed the engine's eight
models with "Engine default (bs_roformer_sw)" first, a run with nothing chosen used
`bs_roformer_sw` on the graphics card, and `hpss-baseline` chosen in Settings was the model the
next run used.

## 13. Finding the engine in a development checkout

**Decision.** Order of precedence: `MUSIC_ENCODER_ENGINE`, then the Settings field, then, **in
debug builds only**, `engine/.venv/Scripts/music-encoder-engine.exe` of the checkout the app was
built from, then `music-encoder-engine` on `PATH`.

**Why.** After `uv sync` in `engine/`, `npm run tauri dev` should just work. The path is derived
from the source folder at compile time, which is right for a developer's build and wrong for an
installed app: a release build would carry the path of the machine that built it. So release
builds skip this step.

**Evidence (measured).** `config::tests::dev_checkout_engine_sits_between_settings_and_path`,
`finds_the_engine_virtualenv_of_a_checkout`. The desktop end-to-end run set no engine variable
and no setting; the app found the real engine by this rule and Settings showed where it came
from.

## 14. Keyboard shortcuts and the highlighted row

**Decision.** Space plays or pauses. Up and Down move a highlight through the mixer rows. M and S
mute and solo the highlighted row. The mapping is one pure function (`mixer/shortcuts.ts`), and
the highlighted row is part of the reducer state (`mixer.focused`).

**Why.** "M mutes the focused row" needs a definition of focus that survives clicking a slider
or a waveform. Browser focus does not: it moves to whatever was clicked last. A highlight held in
state, moved by arrows or by clicking a row, is always visible and never lost. The first row is
highlighted when a track loads, so M and S work immediately.

**Shortcuts never steal keys.** Typing in a text field does nothing. Space on a focused button,
checkbox or list is left to that control. Arrows on a slider move the slider. Keys with Ctrl, Alt
or the Windows key are ignored. Shortcuts are off while a dialog is open or no track is loaded.

**Alternatives.** Key handlers on each row (needs DOM focus on the row, lost as soon as a slider
is used). Number keys per stem (does not scale to models with other stem counts, and the stems
are not numbered on screen). Global M and S acting on "the last touched row" (invisible state).

**Evidence (measured).** `shortcuts.test.ts` and the row-focus tests in `state.test.ts`. The
end-to-end script sends real key events through the browser's input pipeline: Down moves the
highlight, M mutes only that row, S solos it and the other gains in the audio graph drop to 0,
Up stops at the first row, Space starts and pauses playback, Space on a focused Mute button
presses that button and does not start playback, and M does nothing while Settings is open.

**Per-stem waveforms** were already in V1 (drawn from the decoded samples, with the playhead and
click-to-seek); V2 did not change them.

## 15. Error states say what happened and what to do

**Decision.** Every failure goes through one function (`src/errors.ts`, `explainError`) that
returns a title in plain words, a hint, and which buttons make sense. The engine's own message is
always shown unchanged below, with the technical details one click away.

| what went wrong | title | offered |
|---|---|---|
| engine program missing | The engine was not found | retry, Settings |
| file unreadable, or no audio in it | This file could not be opened / No audio could be read from this file | another file |
| GPU unusable | The graphics card could not be used | retry, Settings (to remove `--device cuda`) |
| model download or load failed | The separation model could not be loaded | retry, Settings |
| engine crashed without an error event | The engine stopped unexpectedly | retry |
| options rejected (exit code 2) | The engine did not accept its options | retry, Settings |
| missing or invalid input path | This file cannot be used | another file only |

**Why.** V1 showed the raw message and the same two buttons for everything. "Try again" on a file
that does not exist cannot help, and "exit code 2" does not tell anyone that the chosen model is
unknown to this engine.

**Evidence (measured).** `errors.test.ts` covers every kind and engine error type. End to end:
a missing input shows "This file cannot be used" with only "Choose another file". During
testing the real engine also crashed once for real (a DLL clash caused by the test environment's
`PATH`, not by the app): the app showed "The engine stopped unexpectedly (exit code -1)" with the
engine's last log lines and the run folder, which is the intended behaviour for a crash.

**Unmeasured.** The wording has not been tried on anyone but its author.

## 16. How V2 was verified, and what was not

| check | result |
|---|---|
| `npm test` (vitest) | 100 tests in 15 files pass (84 in 12 files when V2 was first verified) |
| `npx tsc --noEmit`, `npm run build` | clean |
| `cargo check`, `cargo test --lib` | clean; 47 tests pass (40 when V2 was first verified; GNU toolchain, see below) |
| browser preview, mock-engine output | 64 end-to-end checks pass (63 when V2 was first verified) |
| browser preview, real-engine output (3:00 generated track) | 63 checks pass (not repeated after the merge) |
| **desktop app (debug build), real engine, 3:00 generated MP4**, before the two V2 branches were merged | 62 checks pass, with `htdemucs_6s` |
| **the same after the merge, on a fresh 3:00 generated MP4, no model chosen** | 62 checks pass; the engine ran `bs_roformer_sw` on the graphics card (its `result.json`: 47.8 s in all, 39.5 s of separation) |
| closing the window while the engine separates (desktop, once) | the engine's three processes were gone 4 s later and the GPU memory was back at its idle level |

Tests added since V2 was first verified. TypeScript: the Settings and model picker rendering
(`settings.test.tsx`), the extra-options parsing (`engineArgs.test.ts`), the transport while
the audio context wakes up (`audioEngine.test.ts`). Rust: the line reader survives a dropped
read (`a_line_survives_a_reader_future_dropped_half_way`), `kill_now` stops the engine, the
model-specific `separator` settings reach the UI, and a first-run download and a device error
come through the mock engine.

**Which desktop build.** The Microsoft C++ Build Tools were not installed when V2 was verified
(the installer was waiting for an administrator approval), so the MSVC Rust toolchain could not
link anything. The Rust code was compiled instead with the GNU Rust toolchain
(`stable-x86_64-pc-windows-gnu` 1.100.1) and MinGW binutils, both kept in a temporary folder
outside the repository. That produced a working debug `music-encoder.exe` using the same
WebView2 runtime. One temporary, uncommitted change was needed for it: the library's crate type
was reduced to `rlib`, because the GNU linker cannot build the debug DLL ("export ordinal too
large"). Nothing in the repository depends on the GNU toolchain.

**Not verified.**
- The MSVC build, the release build and the NSIS installer (`npm run tauri build`), and
  therefore installer size and the release-only behaviour (no dev engine path, development
  models hidden, production CSP).
- The native file, save and folder dialogs and OS drag-and-drop (not automatable; they call the
  same functions the script calls).
- The app on real music, and macOS. (The engine's separators were scored on real excerpts,
  engine.md section 11; the app was only run on generated audio.)
- A first-run download of the default model's weights from the app: they were already in the
  cache, so the download messages were only seen through the mock engine.
- Whether the engine kept running after the window was closed before the fix: the fix was
  checked on the desktop, the earlier behaviour was not reproduced there.
- From the desktop runs: time from choosing the 3:00 file to a ready mixer was 28.9 s and
  29.7 s with `htdemucs_6s` (two runs, the engine reports 13 to 14 s of it), and 55.0 s with
  the V2 default `bs_roformer_sw` (one run, the engine reports 47.8 s). The rest is loading and
  decoding six 63.5 MB stems in the webview: about 15 s in the first two runs and about 7 s in
  the third. Why it differs was not investigated, and it was not broken down further.
