# Desktop app: logic justification

Why `app/` is built the way it is. Each section gives the decision, the reasoning, the alternatives
rejected, and the evidence. **Measured** means run on this PC (Windows 11, Node 24, Rust 1.100.1,
Edge/WebView2 Chromium 158) on 2026-12-04; **unmeasured** means reasoning or documentation only.
Section 17 (the interface's design) was added and measured on 2026-12-05.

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
  (Windows: `%APPDATA%\dev.musicencoder.app\runs`). Until cycle 2 (2026-12-05) the app kept the
  last 5 runs and deleted older ones without asking when a new run started; that is gone. Every
  finished run is now a track in the library (section 23), and a run folder is only ever deleted
  because the user asked. A run is about 0.35 MB per second per stem by contract, so about 500 MB
  per 4-minute song: the library shows each track's size and the total, so the user can see what
  the disk holds. A cancelled run's folder is deleted. A failed run's folder is kept and its path
  is shown in the error details, for debugging; the library lists it apart as a run that did not
  finish, with a button to remove it.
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
**pitch shifter** in an `AudioWorklet` with ratio `1 / speed`, which brings the pitch back. Since
2026-12-05 that shifter is a phase vocoder (section 32); the granular shifter it replaced is
described below as it was, since section 32 measures against it.

**Why this shape.** The pitch correction sits on the master bus, after the stems are mixed. Sync
therefore stays exactly as in section 5: one clock, one rate. Per-stem volume, mute and solo are
applied before it. It costs one cheap processor, not one per stem.

**Why a granular shifter (replaced, see section 32).** It is small (about 60 lines,
`mixer/pitchShifter.ts`), O(1) per sample, has no FFT and no dependencies. It uses two read taps on a ring buffer, half a 60 ms window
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
  dependency. It was the upgrade path, and section 32 took it: a phase vocoder written here, no
  dependency, in the same worklet slot with the same `ratio` parameter.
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
With "Keep pitch" on, the summed mix then goes through the same `PhaseVocoderShifter` class the
player's worklet uses (section 32; until 2026-12-05 the granular shifter of section 6), with ratio
`1 / speed`. The shifter delays audio by a stated amount that depends on the ratio
(`latencyFrames`, 50 ms at 0.5x); the export feeds it that much extra silence and drops the same
amount at the start, so the file stays lined up with the track (tested: a note's energy centroid
lands within 1 ms of its place at 0.5x, 0.8x, 1.5x and +2 semitones). The file is
`ceil(frames / speed)` samples long.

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
the same class, and its output does not depend on the block size (tested), but the worklet's
frames start wherever the ratio last left 1.00x, not at the start of the track, so frame
boundaries can fall elsewhere. The tests only check that the note stays at its pitch and in its
place in time, and that the length follows the speed. Exports longer than a few minutes, and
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
built from, then the engine installed for the app (section 22), then `music-encoder-engine` on
`PATH`.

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
click-to-seek); V2 did not change them. The redesign redrew them (section 17.6); the playhead
and click-to-seek work as before.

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
  models hidden, production CSP). (This was true on 2026-12-04. The Build Tools were installed
  the next day and the redesign was built and run with them: section 17.9.)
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

## 17. The interface: one design system, Arthur's "Pastel Hand-Drawn"

Sections 17.1 to 17.9 were measured on 2026-12-05, on the same PC, with the mock engine
(this checkout has no engine environment). The desktop figures come from a debug build made with
the Microsoft toolchain (`npm run tauri dev`), in a window of 1180 by 840 at 200 % display
scaling, over a remote desktop session.

**Decision.** The app has one look, and it is not invented here: it follows a design pack Arthur
wrote, "Pastel Hand-Drawn" (draft 2). Warm cream paper with a fibre texture, boxes drawn as four
pencil lines that overshoot their corners, pastel washes coloured in a few pixels off those lines,
the font Shantell Sans with its "informal" and "bounce" axes set by role, one saturated blue kept
for the focus ring, and pastel status colours with a darker text of the same hue. There is no
theme switch and no second theme.

**Why one system and not a choice of themes.** The first plan was three directions behind a
switch, one to be picked. Arthur replaced it with his own design language before any direction
was built, so no switch was ever added. A portfolio app that looks like its author's other work
says more than a neutral one, and one set of tokens is one thing to keep correct.

### 17.1 The pack is mirrored, not copied

**Decision.** `app/src/design/tokens.css` is the only place colours, sizes, fonts, textures and
durations are defined. Its parts A and B repeat the pack's token block and texture block value
for value. Part C holds what this app adds. The pack's own file (`preview.html`) lives outside
the repository and is not copied into it; the header of `tokens.css` names it as the source of
truth and says to change the pack first.

`styles.css` follows the same order: first the pack's components (pencil box, button, field,
select, checkbox, alert, dialog, divider, margin note), then the app's own screens built from
them. The two pencil-wobble SVG filters of the pack are in `index.html`.

**What part C adds, and from what.**

| token | value | why it is needed |
|---|---|---|
| `--color-hatch-butter`, `-sky`, `-rose` | `#E8C838`, `#97C2E5`, `#EA9EB7` | The pack has a deeper "hatching pencil" for three pastels only; six parts need six. Derived the way the pack's three relate to their pastel: same hue in OKLCH, lightness minus 0.115, chroma times 1.97 (the mean of the pack's three pairs) |
| `--stem-<name>`, `--stem-<name>-hatch` | one pastel each (17.5) | one wash per separated part |
| `--size-row` 60 px, `--size-waveform` 44 px, `--size-control-xs` 30 px | | a mixer row is denser than anything in the pack (17.4) |
| `--wash-x-sm` 3 px, `--wash-y-sm` 2 px | | the pack's 5 and 4 px offset is too much for a 30 px button or a 44 px waveform |
| `--color-paper-sunken-hover`, `--color-scrim` | `#EFE7D8`, ink at 35 % | two values the pack writes inline in its components, named here so that no colour is written outside the tokens |
| `--app-width`, `--space-single`, `--color-scrollbar` | | page width, the top margin of the one-card screens, the scrollbar thumb |

**Alternatives.** Importing the pack file at build time (it is a preview page, not a stylesheet,
and it is not in the repository). A CSS-in-JS theme object (the pack is plain CSS custom
properties; a second representation would have to be kept in step).

### 17.2 The font is in the app

**Decision.** Shantell Sans is bundled: `app/src/design/fonts/ShantellSans-Variable.woff2`,
taken unmodified from the official repository (arrowtype/shantell-sans, commit `e06acf5`), with
the licence text (`OFL.txt`) and a `README.md` giving its origin and SHA-256 beside it.
`fonts.css` declares it from the app's own files. Nothing is loaded from Google Fonts or any
other server; the pack's preview page does load it from Google Fonts, which is the one deliberate
difference from the pack.

**Why.** The app must work offline, and a desktop app that calls a font server on every start
tells that server when it is used. The licence, SIL Open Font License 1.1, allows bundling with
software as long as the copyright notice and the licence travel with the font: they are in the
repository, in `THIRD_PARTY_NOTICES.md`, and the installer copies the licence text into the app's
folder (`licenses/ShantellSans-OFL.txt`, through `bundle.resources`).

**Which file.** The upstream repository's web build is a single WOFF2 holding both upright and
italic through an `ital` axis: 727 kB. The google/fonts copy is two TTF files, 1.28 and 1.53 MB.
The single file has all five axes (`wght` 300 to 800, `ital`, `INFM`, `BNCE`, `SPAC`).

**The content security policy did not change.** The font is a file of the app (`default-src
'self'`), the textures are `data:` images (`img-src 'self' data:`), and the wobble filters are
referenced inside the same document.

**Evidence (measured).** `tokens.test.ts` reads every `url()` in `tokens.css`, `fonts.css`,
`styles.css` and `index.html` and fails if one is not a `data:` URI, a relative file or a
reference inside the document; it also checks that the font file and the licence text exist.
In the release build, under the production policy, `document.fonts` reports both faces loaded
and no policy violation is raised (17.9); the screenshots of the debug build show the font.

### 17.3 Where the hand shows, and where it does not

**Decision.** The hand-drawn character lives in headings, frames, controls and decoration.
Anything a musician reads fast (times, tempo, key, decibels, percentages, file names, engine
messages) is set in the calmest variation of the font, with tabular figures.

| role | variation (`INFM`, `BNCE`) | used for |
|---|---|---|
| display | 100, 45 | the app name, card titles ("About this track", "Mixer", dialog titles) |
| interface | 60, 15 | buttons, field labels, part names in the mixer, the stage list, fact labels, key caps |
| body | 15, 0 | everything read as data or as a sentence: summary, facts, time, dB, speed, ranges, hints, errors, the file name |
| note | 100, 80, italic | one line of decoration: the list of formats under the drop zone's title |

Numbers that change while being watched (playback time, dB, speed, percentages, ranges) use
`font-variant-numeric: tabular-nums`, so a value does not push its neighbours around.

**Why.** The bounce axis moves letters off the baseline. That is charm in a title and noise in
"0:42 / 3:03" read with half an eye while playing along. The pack itself dials informality by
role; the app only decides which role each piece of text has.

**Sizes.** The pack is written for pages: 17 px body, 36 px section titles. A mixer with six
rows and a description beside it in a 1180 px window is denser, so the app sits lower on the
pack's own scale, without adding sizes: 15 px for the interface, 26 px for card titles, 20 px
for the sub-title "Parts" and for the fact values, 13 px for captions and hints.

**The wobble filter is on lines, never on text.** It displaces the four lines of a pencil box,
a button's outline, the icons and the drop zone's drawing. Text, the waveforms and the sliders
are not filtered: displaced text is harder to read, and a filtered element is rasterised again
whenever it changes, which a waveform does during playback.

### 17.4 Adapting a page design to a dense tool

- **Rows are not boxes.** A box inside the mixer's box for each of six parts would be six frames
  competing with the waveforms. A row is separated from the next by the pack's tapered pencil
  stroke.
- **The row that M and S act on** (section 14) is shaded with the pack's selection wash (butter),
  drawn a little off the row like every wash, and a small arrow points at it. The arrow is the
  cue that does not depend on colour.
- **Mute and solo** are 30 px round buttons, above the 24 px minimum target of WCAG 2.5.8; the
  pack's default control is 44 px, used for Play, the fields and the main buttons. Pressed, a
  button gets a wash (butter for mute, mint for solo) and, as cues that do not depend on colour,
  a bolder outline and heavier letters; a muted part's name is also struck through.
- **Sliders** are a pencil line with a blob to hold, in the part's wash for volume. A small tick
  marks the reference value (0 dB, 1.00x), so "back to normal" can be found without reading.
- **The description gives way to the mixer.** In a window that is not wide, the description
  column narrows first (`clamp(280px, 27vw, 380px)`), and under 1040 px the two cards stack.
  Sample rate and separator are one small line each under the musical facts.
- **One card for one thing.** Drop zone, progress and error are a single centred card; the error
  card takes the danger wash and an icon.

**Found while checking, and fixed.** At the default window size the seek slider had collapsed to
35 px (a later, more general rule cancelled its minimum width) and the waveforms were 130 px
wide. The seek slider now keeps at least 200 px and the speed control moves to a second line;
the waveforms are about 235 px wide at 1180 by 840 (read off the screenshot) and the seek slider
484 px (measured).

### 17.5 One wash per part, the same everywhere

| part | wash | hatching pencil |
|---|---|---|
| vocals | rose `#F9D0DC` | `#EA9EB7` |
| drums | peach `#FFD3BF` | `#F4A584` |
| bass | sky `#CFE5F7` | `#97C2E5` |
| guitar | mint `#CDEFD8` | `#8FD3A8` |
| piano | lavender `#DED5F8` | `#B7A6EE` |
| other | butter `#FFF0B3` | `#E8C838` |

**Decision.** The mapping is in the tokens (`--stem-vocals` and so on). `describe.ts` hands each
row the two custom properties `--wash` and `--hatch`, and everything inside the row uses them:
the swatch and time line in the description, the swatch, slider thumb and waveform in the mixer,
the swatch in the export list. A part with another name (models differ, section 12) takes one of
the six pastels by a hash of its name, so it keeps its colour from one run to the next.

**Why six pastels for six parts.** The default model makes exactly six parts and the pack has
exactly six washes. The pairs follow loose convention where there is one (warm for drums, cool
for bass) and otherwise spread the hues so that neighbours in the list differ.

**Colour is never the only cue.** The pastels are close in lightness, and two of them are hard
to tell apart with some colour vision deficiencies. A part's name is always written next to its
colour; nothing in the interface refers to a part by colour alone.

**Text never sits on a part's wash in a lighter ink.** The muted ink fails 4.5:1 on five of the
six pastels (17.8), so anything written on a wash is in the full ink.

### 17.6 Waveforms in pencil

**Decision.** Each waveform is a pencil outline with the part's wash coloured in 3 px to the
right and 2 px down from it, like every other wash in the app. What has already been played is
hatched in the part's deeper pencil. A part that is not heard (muted, or another part is soloed)
loses its wash and its outline is dashed.

**How.** `mixer/waveformShape.ts` is pure geometry: it reduces the decoded peaks to one point
every 3 px (the largest peak near that point, so a short hit stays visible), smooths lightly, and
adds a wobble of at most 0.7 px that is the same on every redraw, so the line never shimmers.
`Waveform.tsx` draws two canvases once: the wash and outline, and the hatching. During playback
nothing is redrawn: the hatched canvas is revealed, and the playhead moved, by CSS transforms
only. The canvases read the colours from the row's custom properties, so they follow the tokens.

**Why not redraw each frame.** Six canvases redrawn 60 times a second is work that a transform
avoids, and it would rule out ever filtering them. Why not SVG: the outline has a few hundred
points per part and is drawn once; a canvas is the cheaper element for that.

**Evidence (measured).** `waveformShape.test.ts`: the outline spans the width, stays inside the
row, shows a single loud bucket out of 3000 at the right place, draws silence and bad values as
a calm thin pair of lines, and is identical on every call. Playback cost, with
`scripts/playback-perf.mjs` in the desktop app (eight rounds of 5 s with the pencil filters on,
eight with them off, alternating):

| | filters on | filters off |
|---|---|---|
| frames per second (mean) | 31.9 | 31.4 |
| main thread busy | 26 % | 25 % |
| audio seconds per second | 0.999 | 0.999 |

The frame rate is the remote session's ceiling of about 32, not the app's: it is the same with
and without the filters. One frame of 250 to 280 ms appeared in 1 of the 8 "on" rounds and in 4
of the 8 "off" rounds, so it does not come from the filters; its cause was not looked for. A
separate 20 s of uninterrupted playback recorded no task over 50 ms and no gap over 60 ms
between frames after the first.

**Unmeasured.** The frame rate on a local 60 Hz or faster display, and playback cost in the
release build and with a three-minute track (the mock track is 24 s; the waveform cost does not
depend on length, the audio graph's does and is unchanged).

### 17.7 Dialogs are native `<dialog>` elements

**Decision.** Settings and Export are one `Modal` component on the HTML `<dialog>` element,
opened with `showModal()`.

**Why.** The browser then does what a hand-made overlay has to imitate: keyboard focus cannot
leave the dialog, the page behind is inert for the mouse, the keyboard and screen readers, and
Escape arrives as a `cancel` event. The V2 overlay was a `div` with `role="dialog"` and no focus
handling: nothing moved focus into it, kept Tab inside it or closed it on Escape (read from its
code; not tried before it was replaced).

- Focus starts on the dialog's title, not on its first control: a screen reader reads what
  opened, and a key pressed straight away cannot change a field. (This also keeps the mixer's M
  shortcut from reaching the model list, which the end-to-end script checks.)
- Escape and a click on the dimmed page close it, except while an export is being written.
- Focus returns to the button that opened it.
- The box itself never scrolls, because its drawn lines and its wash would be cut; its content
  does, which is what a 620 px high window needs for Settings.

**Evidence (measured).** `design.test.tsx` (markup, the close button's name, disabled while
busy). In the desktop app, with real key events: Enter on "Settings" opens the dialog with focus
on its title and the rest of the page inert; Tab visits the seven controls of Settings and the
twelve of Export and stays inside; Escape closes; focus is back on "Settings" and on "Export…".
The end-to-end script's "shortcuts are disabled while a dialog is open" passes.

### 17.8 Contrast, focus, keyboard, motion, high contrast

**Contrast, measured from the tokens** (WCAG 2 ratio; `tokens.test.ts` computes these on every
test run and fails under the thresholds):

| | paper | white card | input | hovered input | peach | hover peach | butter | mint | sky | lavender | rose |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ink (text) | 13.47 | 13.90 | 12.03 | 11.32 | 10.14 | 8.76 | 12.16 | 11.21 | 10.73 | 9.92 | 9.99 |
| soft ink | 6.88 | 7.10 | 6.15 | 5.78 | 5.18 | 4.48 | 6.21 | 5.73 | 5.48 | 5.07 | 5.10 |
| muted ink | 5.14 | 5.31 | 4.60 | 4.32 | 3.87 | 3.35 | 4.64 | 4.28 | 4.10 | 3.79 | 3.81 |
| pencil line | 9.10 | 9.40 | 8.13 | 7.65 | 6.86 | 5.92 | 8.22 | 7.58 | 7.25 | 6.70 | 6.75 |
| focus blue | 5.55 | 5.72 | 4.95 | 4.66 | 4.18 | 3.61 | 5.01 | 4.62 | 4.42 | 4.08 | 4.11 |

Status text on its own wash: success 6.03, warning 6.77, danger 5.57, info 6.59; on a white
card 7.48 or more.

What follows from the table, and is how the styles are written:
- Text on a wash is the full ink. The muted ink is used on paper, on a white card, in a resting
  input, and on the butter selection wash of the highlighted mixer row (4.64), nowhere else.
- **Found and fixed:** the pack sets placeholders in the muted ink, which is 4.32:1 on a hovered
  input. Placeholders are in the soft ink here (5.78).
- **Found and fixed:** the outline of a part that is not heard was drawn in the faint line colour
  (2.17:1 on a card), which the pack reserves for dividers and disabled lines. Where a muted
  part plays is still worth seeing, so its dashed outline is in the muted ink (5.31).
- The focus ring is 3 px of the one saturated blue, at least 3.61:1 on every background it can
  cross (3:1 is required for a focus indicator).

**Keyboard and names (measured in the desktop app at 1180 by 840).** Tab reaches 32 controls on
the results screen, in reading order, each with the 3 px ring; none ends up under the sticky top
bar. The same audit looked for buttons, fields and links without an accessible name on the empty
screen, the results screen and in both dialogs, and found none; icon-only buttons have an
`aria-label`, and drawn icons are hidden from screen readers.
The smallest targets are the mute and solo buttons (30 by 30 px), the checkbox's drawn box (23 by
23, inside a larger label that is the real target) and two links inside sentences (21 px high,
which WCAG 2.5.8 exempts as inline).

**Reduced motion.** All transitions and the dialog's "pop" take their duration from three
tokens, which the pack sets to 0 ms under `prefers-reduced-motion: reduce`. Measured in the
desktop app: 20 elements have a running transition time with no preference, none with "reduce",
dialog open included. Nothing in the app moves on its own; the only continuous movement is the
playhead, which is the playback position itself.

**Small windows.** No horizontal scrolling at 1180, 880 (the window's minimum), 590 and 400 px
wide (measured: the page is never wider than the window).

**Windows high-contrast mode.** Forced colours remove backgrounds and shadows, which is what the
drawn lines and washes are made of. A block at the end of `styles.css` gives plain equivalents:
outlines for boxes and buttons, borders for fields, a plain line and thumb for sliders, no paper
or pencil textures (on a dark theme they become noise behind the text), and the pressed, ticked
and waveform drawings keep their own colours on their own piece of paper. Checked by screenshot
with Chromium's emulation of forced colours, light and dark.

**Unmeasured.** No screen reader was run (Narrator, NVDA): names, roles and states were read from
the markup and from the DOM, not listened to. High contrast was emulated, not tried with a
Windows contrast theme. Zoom was not tried as such; the narrow-window widths stand in for it.
Whether the six pastels can be told apart with a colour vision deficiency was not simulated,
which is why colour is never the only cue. The look was reviewed by its implementer and has not
been used by a musician.

### 17.9 How the redesign was verified

| check | result |
|---|---|
| `npm test` (vitest) | 129 tests in 18 files pass (section 16 counted 100 in 15 before the redesign) |
| `npx tsc --noEmit`, `npm run build` | clean |
| `cargo test --lib` (Microsoft toolchain) | 47 tests pass |
| browser preview, mock engine, `scripts/e2e-cdp.mjs` | 64 checks pass |
| **desktop app (debug build, Microsoft toolchain), mock engine**, `scripts/e2e-cdp.mjs` | 61 checks pass |
| screenshots at 1440 by 900 (`scripts/design-shots.mjs`), preview and desktop | empty, processing, results with the mixer, mixer in use, solo, focus ring, export, settings, error |
| **release build and installer** (`npm run tauri build`, Microsoft toolchain) | builds; `music-encoder.exe` 4.4 MB, `Music Encoder_0.1.0_x64-setup.exe` 2.0 MB |
| the release `music-encoder.exe`, started by hand | the production content security policy is sent and reports no violation; both faces of the font are loaded; paper texture and wobble filter are applied; Settings lists the engine's models without the development-only one |

The release program was started from the build folder, not installed: the installer itself was
not run. The release build has no test hook, so the processing, mixer and export screens were
looked at in the debug build only; they are the same files.

The two drag states (the drop zone while a file is held over it, and the "drop to process"
overlay over a loaded track) cannot be triggered by a script, because the drag comes from the
operating system. Their styles were checked in the preview by setting their class and markup by
hand.

New tests: `tokens.test.ts` (contrast, the parts' washes, reduced motion, nothing loaded from
the network, font and licence present), `waveformShape.test.ts`, `design.test.tsx` (dialog,
progress, notices, icons, description panel), and the changed cases in `describe.test.ts`. The
end-to-end script needed one change: the export button "None" is now "Select none".

One false alarm is worth recording. The end-to-end check "playhead advances at 1x" failed twice
with "0.815 s per 1 s". The app was right: it keeps the listener's speed from one track to the
next (section 6), and the screenshot script had left the speed at 0.80x. The screenshot script
now puts it back.

**Not verified.**
- The redesign with the real engine and on real music: this checkout has no engine environment,
  so every run used the mock engine's 24 s of generated tones. Long file names, a three-minute
  track and models with other part names were not seen in the new layout.
- The installer was built but not run, and the installed app was not started from the Start menu.
- Native file, save and folder dialogs, and a real drag from Explorer.
- A screen reader, a Windows contrast theme, a 60 Hz local display, macOS (see 17.6 and 17.8).
- Whether the pack's author finds the density adaptations of 17.4 faithful to it: they are this
  implementation's reading of the pack, not rules taken from it.

# Links (2026-12-05, branch `v2-links`)

## 18. A link instead of a file

The user can paste a Deezer, YouTube, YouTube Music, SoundCloud or Bandcamp link instead of
choosing a file. The engine does the work (`resolve` and `process <link>`, engine.md section 14);
the app asks, shows what was found, and starts the run.

### 18.1 Where the link goes in

- **A field next to "Choose a file…"** on the drop zone, with "or" between them. Both ways in are
  visible at once; neither is hidden behind a menu. The field has a visible label ("Or paste a
  link") and a hint under it.
- **Ctrl+V anywhere in the window.** People copy a link and come back to the app; asking them to
  click a field first is a step they do not need. The window's `paste` handler takes the first
  link in the clipboard text (share sheets add words around it: "Listen to … on Deezer:
  https://…"), puts it in the field and looks it up. It ignores pastes into other fields
  (Settings) and text without a link, and it does nothing while a run is going.
- **Over the mixer**, a paste or the "Open a link" button opens the same field and card in a
  dialog. The track in the mixer stays until the new run starts, so a stray Ctrl+V never throws
  away the user's work.
- **A dropped Internet shortcut** (`.url` from a Windows browser, `.webloc` on macOS) is read by
  the Rust side (`link_from_shortcut`, files of 64 kB at most) and handled as a link. A link
  dragged from a browser as text works in the browser preview; whether WebView2 delivers such a
  drag to the page in the desktop app was not checked.
- `youtu.be/abc` without `https://` is accepted for the known sites; anything else must start with
  `http(s)://`. The Rust command checks the link again before it reaches the engine (http or
  https only, a site name, no spaces or quotes, 2 kB at most).

### 18.2 The card: what will be fetched, before anything is

After a lookup the card shows the thumbnail, title, artist, length and source ("From Deezer").
For a Deezer track it adds **"Matched on YouTube"**: the upload that will really be fetched, its
channel and length, the reasons for the choice in plain words ("same title · same length ·
YouTube's official audio copy"), and how sure the match is in one sentence. "Not the right
recording? Choose another upload" opens a radio group of the alternatives with the same facts;
it opens by itself when the best match is only a guess (low confidence). Picking another one
changes the heading to "Your choice on YouTube". The card ends with "Will fetch <url>": the user
can see exactly which page the audio comes from. An album or a playlist shows its tracks as a
list of buttons; picking one looks that track up, and "Back to the album" returns to the list.

The reasons for showing this much: a Deezer link is not fetched from Deezer, and a match can be
wrong (a live version, a cover). Showing the match before the 40 s run, with a way to change it,
costs one glance; finding out from the stems that it was the wrong recording costs a whole run.

### 18.3 Thumbnails without loading anything from the network

The engine downloads each thumbnail (400 kB at most) and returns it as a `data:` URI; the card
shows only `data:image/…` sources and draws an empty pencil frame otherwise. The window's
content security policy stays as it was (`img-src 'self' data:`): the webview still loads
nothing from the network, so a page or a search result can never make the app contact a server
by itself.

### 18.4 Lookups that overlap

Each lookup carries a number; an answer that arrives after a newer paste is dropped
(`linkState.ts`, tested). The lookup has a 90 s limit on the Rust side and is reported as a
network problem when it runs out.

### 18.5 Progress and errors

A link run's checklist starts with "Fetching the audio", with the download size in the progress
line; file runs do not show that step. The run is named after the track ("Artist - Title"), in
the progress title and the top bar (cut short there when long), and its folder is named after
it too.

A failed lookup shows under the field (the field gets the error line and `aria-invalid`), with a
title and one hint chosen by the engine's `reason`: "This video is private. Only its owner can
watch it. Try another upload of the same song." The engine's own sentence follows in smaller
type. A run that fails at the fetch stage gets the same titles on the error panel, which offers
"Back to the link" (to pick another upload) and "Choose a file instead"; "Try again" appears
only where trying again can help (network, rate limit, sign-in, site changed).

### 18.6 Keyboard

Enter in the field looks the link up, Escape empties it. When a lookup started from a paste or
the field ends, focus moves to "Separate this track", so Enter again starts the run. The
alternatives are a native radio group (arrow keys), the album's tracks native buttons. Tab order
after the field, for a direct YouTube link: Look up, Separate this track, Clear, then the rest
of the page (checked in the desktop app).

### 18.7 The note about the sites' terms

Under the field, in the same small type as the other hints: "Downloading from YouTube and other
sites may go against their terms of use. This is for personal use, with music you have the right
to use." It is shown every time, with no checkbox to tick: a fact to know, said once, without a
warning colour.

### 18.8 How it was verified, and what was not

- `npm test`: 159 tests in 21 files, of them 30 new for links (recognising links in text, the
  lookup state, the card's markup, error titles, the checklist, run names, the error panel).
  `npx tsc --noEmit` clean. `cargo test`: 53 pass (link checks, `.url`/`.webloc` reading,
  `resolve` through a fake engine, a link run that streams the fetch stage and a failed fetch
  that keeps its reason).
- `scripts/link-shots.mjs` against the desktop app in development mode, with the mock engine
  (invented links, no network) and with the real engine (`--real`). It pastes a Deezer link on
  the page, checks the card and the focus, opens and changes the alternatives, looks up an
  album, an error (mock only), starts a link run, watches the fetch stage, waits for the mixer,
  then pastes again over the mixer and checks the dialog opens and the mixer stays. Screenshots
  at 1440 by 900 in the git-ignored `app/screenshots/links-mock` and `app/screenshots/links-real`.
- Real engine, from the app: Deezer track card in 2.0 to 2.1 s, Deezer album in 0.8 to 0.9 s,
  SoundCloud track in 1.4 to 1.5 s; the SoundCloud track (CC BY, 2:21) from "Separate this
  track" to the mixer in 48.3 and 48.6 s. That check found the engine bug described in
  engine.md 14.5, fixed before these numbers.
- Found and fixed by looking at the screenshots: the error repeated itself (title, engine
  message and hint said the same thing), the dialog cut off the card's pencil lines, and a long
  SoundCloud title pushed the top bar's buttons onto a second line.

**Not verified.** A real Ctrl+V from the system clipboard (the check sends the browser's own
paste event with the text in it), a real drag of a shortcut or a link from a browser, a screen
reader on the card, the "Back to the link" button in the running app (it is covered by a render
test only), and the installed app (the release build was made, 18.9 in the project log).

# Backing track and practice tools (2026-12-05, branch `loop-1`)

The improvement loop's target (outside this repository, set by Arthur) puts the backing-track
workflow and practice controls first: select parts, play only them or everything else, one-click
presets, then transpose, an A-B loop and a count-in. Sections 19 and 20 are the decisions,
section 21 the evidence.

## 19. Building a backing track

### 19.1 A backing track is a set of mutes

**Decision.** "Only these", "All except these" and the presets set each part's **mute** and clear
every **solo**; volumes are never touched (`mixer/backing.ts`).

**Why mute and not solo.** Solo means "these and nothing else, for now"; a second solo on another
row silently changes what the first meant. Mute is what the rows already show (the name crossed
out, the waveform dashed and colourless, section 17.6), it survives a later solo for a quick check,
and it is exactly what the export reads (section 9). Clearing solo is necessary: a part left soloed
would override the backing track (solo wins over unmuted parts, `gains.ts`). Volumes stay because
the target asks for it and because a musician who turned the bass down wants it down in every mix.

**Alternatives.** A separate "backing track" layer on top of mute and solo (a third state per row
to explain, and the export would need to learn it). Saving named mixes (useful, but not before the
library that would hold them; listed as an open item).

### 19.2 Selecting parts

**Decision.** The selection is its own state (`mixer.selection`: names in row order, plus the
anchor of a Shift range), separate from the highlighted row that M and S act on (section 14).

- Mouse: a click on a part's name or on the row's empty space selects that part alone; Ctrl-click
  (Cmd on macOS) adds or removes it; Shift-click selects from the anchor to it. The file-manager
  rules, so nothing new to learn. Clicks on the row's buttons, slider and waveform keep their own
  job (`onRowSurface` in `Mixer.tsx`).
- A checkbox in each row, named "Select Drums" and so on: the accessible way in, and the visible
  sign of what is selected. Shift-clicking it extends a range too.
- Keyboard: Enter adds or removes the highlighted row, Shift+Up/Down extends from the anchor, Ctrl+A
  selects all, Escape selects none. Enter and Escape are left to a focused button or link
  (`shortcuts.ts`).
- Shift-click would also select the page's text; the row's mouse-down prevents that only for a
  Shift-click on the row's own surface.

**Why separate from the highlight.** The highlight must always exist (M and S need a row) and moves
with every arrow press; a selection can be empty and must not change when the user only walks
the rows. Merging them would make "walk down to the bass and mute it" destroy a selection.

**Why the two actions are disabled with nothing selected.** They do nothing then; the line next to
them says how to select ("Select parts below: click, Ctrl-click or Shift-click their names."), in a
status region that is in the page from the start so the count is announced as it changes.

### 19.3 The presets

**Decision.** Everything, No vocals, No guitar, No drums, No bass, Drums and bass. A preset is shown
only when every part it names exists in this track's result: a 4-stem model has no guitar, so no
"No guitar". The preset in force is pressed (`aria-pressed`, the selection wash and a bolder line,
like mute and solo); pressing it again goes back to Everything, so it behaves as the toggle it
looks like.

**"Rhythm section" is drums and bass.** Those two are in every band's rhythm section. Guitar and
piano can be rhythm or lead and the separator cannot tell which, so a preset that guessed would be
wrong half the time. The button says what it does ("Drums and bass") rather than a term to decode.

**Matching ignores volume.** A preset is "in force" when the same parts are muted and nothing is
soloed (`presetMatches`); a part turned down 3 dB is still in the preset.

## 20. Practice tools

### 20.1 Transpose

**Decision.** Whole semitones from -12 to +12, with - and + buttons around the value, through the
same master-bus shifter as "Keep pitch" (section 6). The ratio is
`(keepPitch ? 1 / speed : 1) * 2^(semitones / 12)` (`pitchRatio` in `practice.ts`), used by playback
and export alike, so the exported file is what was heard. The file name says it
(`song-mix-0.75x-+2st.wav`). Transpose belongs to the track (a new track starts at 0); speed and
keep pitch stay as preferences, as before.

**Why buttons, not a slider.** Twenty-five positions on a 130 px slider are 5 px apart; a click lands
on the wrong one. Two buttons step exactly, and Enter or Space on them repeats. Double-clicking the
value goes back to the original key, the same gesture as the speed slider's reset.

**Range.** The worklet's ratio parameter runs from 0.25 to 4; 0.5x with pitch kept and +12 is exactly
4, so every combination stays inside (tested).

**Trade-off.** It inherited the granular shifter's warble (section 6), also at 1.00x when
transposed, and "good quality at 0.5x" was not met by that cycle. Section 32 replaces the shifter,
which improves speed and transpose together (measured there: at +/-2 semitones the SNR goes from
22 to 31 dB with the old shifter to 30 to 71 dB, and warble on a steady tone back to the ideal's).

### 20.2 The A-B loop

**Decision.** Set A and Set B mark the playhead (keys `[` and `]`, so they can be hit in time while
listening). Setting B turns the loop on; B before A swaps them; B without A loops from 0:00; A moved
past B clears B. Loops shorter than 0.25 s are refused. L or the Loop button turns it off and on
again without losing the points. A seek outside the loop (a click on a waveform or the seek line)
means "play from there": the loop turns off and keeps its points. "Back to start" goes to A while
looping. The loop is drawn as a wash between two pencil lines on the seek line and on every
waveform, dashed when off; the points are shown with tenths of a second (`0:32.4`), since two
points in the same second must not look alike.

**How it loops in sync.** Each stem gets a copy of the loop, `round((B - A) * rate)` frames long
for every stem, played by an `AudioBufferSourceNode` with `loop = true`. All copies have the same
length and start with the same `start(when, offset)` (section 5), so the audio thread wraps every
stem at the same sample, forever, with nothing on the main thread involved. The playhead follows
with the same arithmetic (`positionAt` wraps inside the loop).

**Why the seam is crossfaded.** Jumping from B back to A joins two unrelated samples, which is heard
as a click. In the copy, the last 20 ms are crossfaded (equal power, sin/cos) from the audio just
before B to the audio just before A, so the copy ends on the sample that precedes A and its first
frame follows on smoothly. For a loop that starts at 0:00 there is nothing before A, so the first
20 ms are crossfaded from the audio just after B instead (`buildLoopChannels`). Equal power because
the two sides of a seam are different moments of the music, which add as uncorrelated signals.
20 ms is long enough to hide a jump and short enough not to smear a drum hit across the seam.

**Alternatives.** `loopStart` and `loopEnd` on the original buffers (no copy, but the click stays);
scheduling a new source for each pass with gain ramps from the main thread (exact timing then
depends on a timer and must be redone on every speed change); modifying the original buffers
around B in place (the export reads those samples, and Chromium may copy a buffer when a source
starts). **Cost of the chosen way:** memory for one copy of the loop per stem. Arithmetic, six
stereo stems at 44.1 kHz in 32-bit floats: 6 x 2 x 44100 x 4 bytes = 2.1 MB per second of loop, so
127 MB per minute; a typical 10 to 30 s section costs 21 to 64 MB, a whole 4-minute song looped
about 510 MB on top of the decoded stems. No limit is set; long loops were not tried in the running
app (open item).

**A change while playing** restarts the stems once from the same position (inside the new loop) or
from A; it does not count in again.

### 20.3 The count-in

**Decision.** A "Count-in" checkbox: when on, pressing play first sounds one bar of four clicks at
the track's tempo (from the description), scaled by the speed (at 0.5x the clicks are twice as far
apart), then the music starts on the next beat. The first click is higher (an accent). The clicks
go straight to the master output, so they are never pitch-shifted, and they are scheduled on the
audio clock, so the music comes in exactly on time. The playhead does not move during the
count-in. It is a preference kept across tracks, like speed. It happens only when play is pressed,
never on a seek or a loop restart.

**Without a tempo** (the description found fewer than four beats) the box is disabled and says "no
tempo found" next to it, instead of counting in at a made-up tempo.

**Four beats, not "one bar of the track's metre".** The engine reports a tempo but no time
signature, and 4/4 is the common case. A 3/4 waltz gets four clicks too (an open item: a metre
from the engine).

**Not done:** the count-in does not try to land on the track's beat grid. It ends exactly where the
music starts, so a loop point set on a beat counts in correctly; a start point between beats does
not.

### 20.4 Where the controls are

The mixer card now reads top to bottom: transport (play, back to start, time, the seek line with
the loop on it); one line of practice tools (Speed and Keep pitch, Transpose, Loop, Count-in, each
a labelled group, 8 px inside a group and 24 px between groups); the backing track (Presets, then
"Play: Only these / All except these" with the selection count); the rows. The keyboard shortcuts,
now eight, are folded under a "Keyboard shortcuts" summary: unfolded they took two lines that the
rows need more (at the default 1180 by 840 window, five of six rows are visible with them folded).

## 21. How the backing track and practice tools were verified

### 21.1 Tests

- `npm test`: 215 tests in 24 files (55 new), 218 after the engine-lookup tests and the review
  fixes in 21.4. Selection rules, play only / all except, the presets
  and which is in force (`backing.test.ts`); transpose ratio, loop points, the seam, the clock in a
  loop and through a count-in, the count-in schedule (`practice.test.ts`); the audio engine with a
  fake context: looping copies of equal length, one shared start, restart on a loop change without a
  count-in, the clicks' timing and accent, no end while looping (`audioEngine.test.ts`); transpose in
  the export (`exportMix.test.ts`); the reducer; the shortcuts; the mixer's markup
  (`mixer.test.tsx`: names, pressed states, disabled states and why).
- The seam test cuts a 440 Hz tone at points that are not whole periods: a plain loop jumps 9 times
  further between two samples than the tone ever does; the crossfaded copy's largest step is under
  1.5 times the tone's own, wrap included.

### 21.2 In the running app

`scripts/practice-check.mjs` drives the desktop app (development build) through the DevTools
protocol with real mouse clicks (with Ctrl and Shift) and real key presses, and reads the results
back from the audio graph. 32 checks, all passing, in three runs:

| run | input to mixer | checks |
|---|---|---|
| mock engine (generated tones, 24 s) | not timed | 32 of 32 |
| real engine, `bs_roformer_sw` on CUDA, a generated 40 s file | 18.9 s | 32 of 32 |
| real engine, a CC BY SoundCloud track (Naan Moons, "Rainy Day", 2:21) | 50.1 s from "Separate this track" | 32 of 32 |

What the checks establish (measured, real-engine runs): selecting by click, Ctrl-click, Shift-click,
checkbox, Enter, Shift+Down, Ctrl+A and Escape gives the expected parts, and Shift-click selects no
page text; "Only these", "All except these", "No vocals" and "Drums and bass" leave exactly the
expected gains above zero in the audio graph, and volumes stay; the shifter runs at 1.12246
(2^(2/12)) for +2 at 1.00x and 2.24492 at 0.50x with pitch kept; `[` and `]` during playback set a
1.6 s loop, every stem then plays a looping copy of the same length (72320 frames on the SoundCloud
track) from one shared schedule, and over 3.5 s of playback the playhead stayed inside and wrapped
twice; a waveform click outside turned the loop off and played from there; L jumped back in; the
count-in held the playhead at exactly 4.000 s half-way through the bar and the music was playing
after it; an export of the loudest part transposed +12 kept the track's length to the frame and its
spectrum moved by 12.00 semitones (best correlation of log-frequency spectra, quarter-semitone steps).

**The seam on real music** (measured with the stems of the SoundCloud run, 40 random loops of 1 to
16 s, every audible stem: 91 seams; scratch script, not in the repository): the jump between the
last and the first sample of a plain loop, divided by the music's own 99th-percentile step between
neighbouring samples in that loop, had a median of 1.11 and a 90th percentile of 5.63 (46 of 91
seams above the music's own 99th percentile); with the crossfade, median 0.09 and 90th percentile
0.40 (1 of 91 above, at 1.10). That is a sample-step measure, not a listening test.

The existing end-to-end script (`e2e-cdp.mjs`, file flow, export, keyboard, models, cancel, errors)
still passes in full with the real engine after these changes.

### 21.3 Not verified

- Listening: nobody has listened critically to the loop seam, the count-in clicks or a transposed
  mix. The seam numbers above are a proxy.
- A screen reader on the new controls (names, pressed states and the status line are checked in the
  markup only).
- Loops of several minutes in the running app (memory), a count-in at 0.5x on a slow song, and
  transpose beyond +2 while playing (the export was checked at +12).
- Touch input, macOS (Cmd-click is mapped but was not run).

### 21.4 Interface review, and what it changed

A separate reviewer, given the code and the screenshots but not these notes, reviewed the cycle's
changes (`73909f4..5a9ffa4`) with the `interface-review` skill and the `better-*` skills it routes
to. Verdict: approve, no high finding, one medium and five low, all introduced by this cycle. All
six were fixed in the same cycle:

- **Medium: the transpose buttons went grey with no reason** when the pitch shifter could not
  start, while Count-in next to them says "no tempo found". There is now one visible line, "pitch
  correction could not start, so speed changes the pitch and transpose is off", and Keep pitch and
  both transpose buttons point at it with `aria-describedby`. Keep pitch used to give its reason
  only in a tooltip, so that older gap is closed too.
- The transpose value was an `<output>` with `aria-live` and an `aria-label`. A live region is
  announced from its text, so a screen reader would most likely have said "+2" with no unit. The
  label is gone, the number is `aria-hidden`, and the words ("Up 2 semitones", "Original key") are
  hidden text inside the output. Not checked with a screen reader.
- A true minus sign (U+2212) on screen, next to a button that draws one; file names keep the ASCII
  hyphen (`displaySemitones` against `formatSemitones`).
- Loop "Clear" and the mixer's "Select none" were styled as links meant for text inside sentences.
  They are now ghost buttons, like "Select none" in the export dialog and "Clear" in the link panel.
- In forced colours, the seek line showed the loop points the same way whether the loop was on or
  off. Off is now `GrayText`, the same idea as the dashed band on the waveform. Not rendered.
- The engine-not-found copy named only the Windows script, and the Settings notice gave the `.sh`
  without its folder. Both now give both scripts with their `engine/scripts/` path.

Just before the review (5a9ffa4): each Set A / Set B button is described by the time next to it, and a point not set
yet reads "not set" instead of a dash. Markup tests cover each change; practice-check passed 32 of
32 afterwards, on the mock engine and on the CC BY link with the real engine.

## 22. The release build finds an engine installed for it

**Decision.** `engine/scripts/install-for-app.ps1` (Windows) and `install-for-app.sh` (macOS,
Linux) install the engine into the app's own data folder, `<app local data>/engine`, which is
`%LOCALAPPDATA%\dev.musicencoder.app\engine` on Windows. The app looks there after the debug-only
checkout engine and before `PATH`, so a release build works with nothing set. When no engine is
found, Settings names the script and the folder, and the error hint says the same.

The script is `uv sync --frozen --no-dev --no-editable` with `UV_PROJECT_ENVIRONMENT` pointed at
that folder: exactly the versions in `uv.lock`, no test tools, and the engine copied in rather
than linked to the checkout, so the app keeps working if the checkout moves or is deleted. Running
it again updates the install in place; deleting the folder uninstalls it. It ends by running
`version --json` with the installed program.

**Why.** Before this, a release build only ran if `MUSIC_ENCODER_ENGINE` was set or the engine was
on `PATH`; neither is something a musician should have to do. A fixed per-user folder that Tauri
already resolves on every platform (`app_local_data_dir`) needs no setting and no administrator
rights, and Settings can show it.

**Alternatives considered.**
- *Bundle the engine in the installer* (a frozen Python with PyTorch, as a Tauri sidecar). This is
  the end state, but the CUDA PyTorch alone is several gigabytes (the installed folder measures
  4.4 GB) and freezing PyTorch with PyInstaller is its own project. The installed-engine slot is
  where a bundled or downloaded engine will go, so this step is not thrown away.
- *Download the engine on first launch from the app.* Needs somewhere to host a multi-gigabyte
  environment per platform; later.
- *Look in the folder next to the app's executable.* Program Files is not writable without
  administrator rights, and the path differs per installer.

**Evidence (measured).**
- `config::tests::the_installed_engine_comes_after_the_checkout_and_before_path` and
  `finds_the_engine_installed_for_the_app` (55 Rust tests pass); the Settings notice and source
  label in `settings.test.tsx` ("settings: where the engine comes from").
- `install-for-app.ps1` run on this Windows laptop: it installed the engine (4.4 GB, the package
  as files in `site-packages`, not an editable link) and the installed program answered
  `version --json`.
- The release executable (`npm run tauri build`, `target/release/music-encoder.exe`) started with
  no `MUSIC_ENCODER_ENGINE`, an empty settings file and no engine on `PATH`. Settings showed "In
  use: ...\dev.musicencoder.app\engine\Scripts\music-encoder-engine.exe (from the engine
  installed for this app)". A Creative Commons link pasted on the page (Naan Moons, "Rainy Day",
  CC BY, on SoundCloud) reached the mixer 56.8 s after the paste, separated by `bs_roformer_sw` on
  CUDA. Driven through the WebView2 DevTools protocol; the release build has no test hook, so the
  script pasted the link and clicked the buttons as a person would.

**Not verified.** `install-for-app.sh` on macOS or Linux (only its shell syntax was checked); the
"not found" notice in the running release build (checked in the markup tests only); the NSIS
installer itself (it was built, not installed).

# Library and search (2026-12-05, improvement loop cycle 2, branch `loop-2`)

## 23. A local library of separated tracks

### 23.1 Every finished run is a track, and only the user deletes one

**Decision.** The run folders the app already writes (section 3) are the library. A new file,
`track.json`, is written next to `result.json` when a run starts: the file or link the engine
was given, the link the user looked up when it differs (a Deezer track matched on YouTube),
title, artist, the site's name, the picture as a `data:` URL (kept only under 160,000
characters), and for a file its name, size and modification time. The listing reads
`track.json` and `result.json` (length, tempo, key, model, parts) and the folder's size. Runs
from before this change have no `track.json`; they are listed from `result.json` alone (the
file name, or the link's title and artist). A folder without a readable `result.json`, or
whose result names a stem that is missing, is a run that did not finish and is listed apart.
The run in progress is neither. Nothing is deleted except by the user: the "keep the 5
newest" pruning was removed, with its test.

**A finished track outlives what goes wrong after it (2026-12-25).** The engine writes
`result.json` before it looks for the chords. Stopping the run in that last step deleted the
whole folder, and an engine that failed or crashed there showed an error for a song that was
done. Now, once `result.json` is valid and its parts exist, any error or stop returns the saved
track (`or_saved` in `lib.rs`; the reason goes in the run's log), and a stopped run's folder is
removed only when it holds no `result.json` (`clean_up_run`).

The clean-up of unfinished runs had the same hole: a finished track with one part missing, or a
`result.json` this version cannot read, counted as "did not finish" and went with "Remove it".
Such a folder is now listed on its own line as a track that cannot be opened, deleted only by
its own button, and `library_delete` called for unfinished runs refuses (keeps) any folder with
a `result.json`, whatever the page's list said. *Alternative:* repairing such a track from what
is left; not done, since nothing says which parts can be trusted. Tests: `lib.rs` and
`library.rs` (the mock engine's `MOCK_ENGINE_AFTER_RESULT=fail|crash|hang`),
`library.test.tsx`. The phone's `library_delete` has the same guard, not compiled here.

**Why.** The stems are already on disk in a folder per run; opening a track again is reading
`result.json` and decoding the stems, which is what the end of a run does anyway. No copy, no
database to keep in step with the folders, and no migration: the older runs simply appear.
Pruning deleted a musician's earlier work without asking (cycle 1 open item 1).

**Alternatives considered.** A SQLite index (faster for thousands of tracks, but one more
thing to keep in step with folders a user may delete by hand; a scan of 4 folders is not
measurably slow, and the scan is only run when the list is shown or changes); a size cap
with deletion of the oldest (the same silent loss, later).

### 23.2 Recognising a track that was separated before

- **A file** is its name, size and modification time. That survives the file being moved or
  copied to another folder (copying keeps the time on Windows), and an edited file is a
  different track. Reading the whole file to hash it would cost seconds on a long video for
  the rare case of two different files with the same name, size and time.
- **A link** is a key that ignores how it was written: `youtu.be/ID`,
  `music.youtube.com/watch?v=ID&si=...` and `www.youtube.com/watch?v=ID` are all `youtube:ID`;
  `deezer.com/en/track/1` is `deezer:track:1`; any other link is its host and path without
  `www.`, the query or the fragment. A run is found by the link that was fetched and by the
  link that was looked up, so a Deezer link pasted again finds its YouTube run.
- The newest matching run wins.

Tests: `link_keys_ignore_spelling_and_tracking`,
`finds_a_file_by_name_size_and_date_even_after_it_moved`,
`finds_a_link_by_what_was_fetched_or_what_was_looked_up_newest_first` (`library.rs`).

### 23.3 When the library answers

- **A file** dropped or chosen opens from the library at once, with a notice over the mixer:
  "Opened from your library, separated <date>. Separate it again". It is separated anyway
  when Settings names a model other than the one that made the stored parts: choosing a model
  is a request for that model's parts.
- **A link** is checked against the library as soon as Enter is pressed, before the lookup
  answers, and again with the page the lookup found. The card then says "Already in your
  library: separated <date>", its main button becomes "Open from your library" and the second
  "Separate again". A link always has a card before anything runs, so the choice is shown
  rather than made for the user. A library answer that comes after a newer lookup started is
  ignored (the reducers' sequence number, section 18.4), and a miss never hides a hit.
- "Try again" after a failed run, and "Separate again", always separate.

### 23.4 The list

**Where.** On the start screen, under the field. Over the mixer, the two buttons "Open
another file" and "Open a link" became one, "Open a track", which opens a dialog with the
field, a "Choose a file..." button and the library: getting a track in is one place, whatever
form the track takes.

**Each row:** the picture (a folder icon for a file), the title, then artist, length, tempo
and key, then the date and the size; an Open button and a Delete button, each named with the
track ("Open Sea Glass", "Delete Sea Glass"). When two tracks have the same title (a track
separated again keeps the earlier copy), both rows show the time as well as the date, and the
buttons' names carry it ("Delete Sea Glass, separated 4 Dec 2026, 15:30"). The track in the mixer says "Open now" and has no
Delete, so the player's files cannot be removed from under it; the run in progress cannot be
deleted either (the Rust command refuses it, `delete` returns `Busy`). The header gives the
count and the space on disk.

**Filter.** Words typed in the field (not a link) narrow the list as they are typed: every
word has to appear in the title, artist or file name, ignoring case and accents. The count
("1 of 2 match “take”.") is in a status region that is always in the page, so a screen
reader hears it change; it is updated once the typing pauses for half a second, so it is read
once rather than at every letter.

**Deleting** asks first, in a native dialog: "Delete “<title>”?", the size it frees, "Delete
track" in the danger style and Cancel. Escape closes only that dialog, not the "Open a track"
dialog under it (the nested `<dialog>`'s cancel event no longer reaches the outer one). The
unfinished runs are one line ("1 run that did not finish takes 340 MB. Remove it") with the
same confirmation. After a delete the focus goes to the next track's Open button (the previous
one after the last row), or to the library's heading when the list is empty, never to the page.
The Rust side only deletes a folder whose name is a run folder's, directly inside the runs
folder (`opens_and_deletes_only_run_folders_inside_the_library`).

**Opening.** The clicked Open button goes away with the start screen or the dialog, so the
focus moves to the "Opened from your library" notice (a status region), only when it would
otherwise be lost. A track that cannot be opened (its folder moved or deleted outside the app)
says so inside the library, where the click was, as an alert: "“X” could not be opened: its
folder was moved or deleted outside the app." The list is then read again.

## 24. Search by artist or title, in the same field

**Decision.** The field is labelled "Search for a song, or paste a link". When its text is a
link the button reads "Look up" (as before); otherwise "Search". Words go to the engine's
`search` (engine.md 14.9), which lists Deezer songs with their covers, album and length. The
results card says where they come from ("Songs on Deezer") and what happens next ("Pick a
song: the app then finds the same recording on YouTube."). Picking one resolves its Deezer
link, so the card that follows is the Deezer track card of section 18, with its YouTube match,
its confidence and "Not the right recording? Choose another upload", and a "Back to the
results" button. The focus moves to the first song when the list arrives.

**Why one field.** `IMPROVEMENT_LOOP.md` item 1 asks for it, and it is what a musician does
anyway: type the song's name. The button's word tells which of the two will happen before
Enter is pressed. The Rust command trims the words and refuses an empty or over-long search
before starting the engine.

**Why Deezer first, then YouTube.** engine.md 14.9.

## 25. How the library and search were verified

**Tests.** Engine: 3 new (search); 172 pass. Rust: 9 new in `library.rs` and `config.rs` (the
folder name test) and 1 in `runner.rs` (the words go after `--`); 64 pass. App: new
`library.test.ts` (formatting, the time for repeated titles, the filter),
`components/library.test.tsx` (9: rows, names, names of repeated titles, "Open now", filter and
its count, empty and error states, unfinished runs, the reason an open failed), and new cases in
`linkState.test.ts` (search, results, back to results, library hits that arrive late or after a
newer lookup), `state.test.ts` (opening from the library, refused during a run) and
`linkPanel.test.tsx` (search button and card, hit card); 247 pass, `tsc` clean. The mock engine
answers `search` with invented songs, and can fail with any `reason` or behave like an engine
too old to search.

**In the running app** (`scripts/library-check.mjs`, debug desktop build, driven through the
WebView2 DevTools protocol with real clicks, typing and keys, 1440 by 900). On the mock engine:
37 of 37 checks. On the real engine, with a generated 30 s WAV, the live Deezer search and a
Creative Commons link (Naan Moons, "Rainy Day", CC BY, SoundCloud): 37 of 37 checks, on the
final code. Measured there:

| what | result |
|---|---|
| the file separated | 18.4 s to the mixer |
| the same file again | opened from the library in 0.85 s, no new run started |
| a copy of the file in another folder | opened from the library |
| "daft punk harder better faster" and Enter | 10 songs in 0.77 s, focus on the first |
| picking the first song | "Matched on YouTube" 1.98 s later |
| the CC link separated | 49.1 s |
| the same link pasted again | "Already in your library" 0.17 s after Enter at most |
| "Open from your library" | 3.58 s from the click to the mixer (decoding the 2:21 song's parts); focus on the notice |
| Tab from the field | reaches a track's Open button; Enter opens it; focus on the notice |
| a track whose folder was deleted behind the app's back | the reason shown in the library, the app stays on the start screen |
| deleting both tracks through the interface | their folders gone; focus on the next track, then on the heading; every folder that was there before untouched |
| 400 px wide | no sideways scrolling (0 px) |

`scripts/e2e-cdp.mjs` on the real engine with a generated 40 s WAV, final code: all checks pass
(19.5 s to the mixer; the export at unity within 6.96e-8 of the stems' sum; cancel in 432 ms).
The scripts that time or cancel a run now call a test hook that always separates, since the
same file would otherwise open from the library.

**Release build.** `npm run tauri build` passes (program 4.5 MB, NSIS installer 2.06 MiB). With
the engine installed by `install-for-app.ps1`, no `MUSIC_ENCODER_ENGINE`, an empty settings
file and no engine on `PATH`, the release program used the installed engine, had no test hook,
listed 10 songs for a search in 0.85 s, separated the CC link in 61.5 s from the click to the
mixer (`bs_roformer_sw` on CUDA; the first run of a fresh install), offered it from the
library 0.17 s after it was pasted again, and opened it from there in 3.51 s. Driven by a
scratch script that only types, presses and clicks (not committed). The installed engine and
the run were deleted afterwards.

Screenshots (git-ignored): `app/screenshots/library-mock/`, `app/screenshots/library-real/`,
`app/screenshots/e2e-real/`, `app/screenshots/release-library/`.

### 25.1 Interface review, and what it changed

A separate reviewer read the change and the screenshots against the `interface-review` and
`better-accessibility` skills: "approve with changes", 2 high, 4 medium, 6 low. Fixed:

- High: a failed Open from the dialog showed its reason behind the modal; now it shows in the
  library (23.4). The focus fell to the page after a delete; now it goes to the next track.
- Medium: the focus was lost after opening a track (now on the notice, which is a status
  region); the match count was read at every letter (now after a pause); the link card took the
  focus back when a late library answer or a new upload choice changed it (now once per lookup,
  and after a library answer only if the focus was lost); two copies of a track looked the same
  (now told apart by the time, in their names too).
- Low: Cancel left an old error in the next confirmation; the card said "In your library"
  twice (tag removed) and its status text was there from the start (now filled after the card
  shows, so it is read); the placeholder read like a half-typed search (now "Artist and song,
  or a link"); "Remove it" said nothing out of context (now "Remove the unfinished run"); two
  scrollbars in the dialog (the list no longer scrolls on its own there).
- Left as is: the danger button's red text on the rose wash. It measures about 5.6:1, so it
  passes, but the tokens say text on a wash is ink; kept, because a delete button that looks
  like every other button is the bigger risk. Arthur may decide otherwise.

No fresh review was run after these fixes; the checks above ran on the fixed code.

**Not verified.** A screen reader on the new controls (names, alerts and status regions are
checked in the markup and the focus through the DevTools protocol only); a library of hundreds
of tracks (the scan reads every folder's `result.json` and sizes every folder each time the list
is shown); two copies of the app at once (one could delete a run the other has open); a file
whose modification time changes without its content (it would be separated again); forced
colours and 200 % zoom rendered; touch input; the NSIS installer installed; macOS.

## 26. Hearing a part next to the original (the A/B)

`IMPROVEMENT_LOOP.md` item 5 starts with "hear what is wrong next to the original". The engine
now keeps the decoded original as `mix.wav` (engine.md 15.1).

**Decision.** An "Original" toggle in the transport, also on the key O, switches between the
original track and the parts as mixed, at the same point, while it plays. The original is one
more source in the audio graph, decoded with the parts and started on the same clock tick at
the same offset (section 5), its gain at 0 until the toggle; the switch only moves gains, with
the same 15 ms smoothing as mute and solo, so it never clicks and never restarts anything.
Speed, transpose and the A-B loop apply to it like to the parts. In each part's Fix panel,
"Hear it alone" solos that part only (and leaves the original), so the musician goes from the
part alone to the original with one key. A run made before the original was kept has no
`mix.wav`: "Original" then plays every part at full volume, and both the transport and the
panel say so.

**Why.** Comparing means switching fast at one spot; any delay or restart makes the ear lose
the detail. Keeping the original in the same graph costs one more decoded buffer (the size of
one part) and nothing else.

**Alternatives.** A second player for the original (it drifts from the parts, and every seek,
loop and speed change would have to be done twice); a cross-fade slider between the two
(slower to use than a toggle when the question is "is it there or not").

**Evidence (measured).** `audioEngine.test.ts`: the original starts with the parts at the same
offset, the toggle gives it gain 1 and the parts 0 and back (the mixer's later changes wait
until the parts are heard again), and without a kept original every part plays at full volume.
In the running app (section 28) the audio graph's gains read back 1 for the original and 0 for
the six parts after O, and back after O again, while playing.

## 27. Fixing a part, or the whole track, without starting over

**Decision.** Each mixer row has a **Fix** button (`aria-expanded`) that opens a panel under the
row, one at a time. It offers, from quickest to slowest:

- **Compare**: "Hear it alone" and "Original" (section 26).
- **Bleed**: a slider from "Less bleed" to "More complete" in steps of 25 %, the setting in
  force shown in words ("As separated", "Less bleed, 50%"), and **Apply**. Not live: each
  setting is an engine run of a few seconds (engine.md 15.2), so it applies when asked.
- **Another model**: the models that can redo this part, and "Redo the bass". Offered: every
  usable model that outputs the part, except the one that made it (it would give the same
  part back); for `other`, only a model with exactly the run's parts, since a 4-part model's
  `other` also holds the guitar and piano a 6-part run already has; a specialist only for its
  own instrument. Test helpers never.
- **Look inside**: each specialist ("Find the guitar in Other"); what it finds becomes its own
  part, or is added to it. The panel says "There is no piano model yet" (engine.md 15.3).
- **Changes**: every change so far, in words; "Undo the last change"; "Back to the first
  separation…", which asks first (two buttons, the safe one focused), because it removes
  every change at once.

A change runs while the mixer keeps playing. Only the changed parts are read again; they are
decoded first and then swapped in at the playhead, with every part aligned and the loop
copies rebuilt; each remaining part keeps its volume, mute and solo, and a new part comes in
at 0 dB. One engine run at a time: while a change runs, its buttons are disabled, the focus
moves to Stop, and starting another track waits. Stop ends the engine; the engine writes the
new result only at the end, so a stopped change leaves the parts as they were. A finished
change is said in words ("Applied to the bass: less bleed, 50%."), and the description
(which part plays when) is updated.

**The whole track with another model.** "Try another model…" in the mixer's header opens a
dialog with the other whole-track models (no specialist), each with its parts, the time it
takes here and its first download. "Separate again" separates the kept original (nothing is
fetched again) into a new library track; the first separation stays in the library, so the
two can be compared and either deleted.

**When it fails, the next step.** A change that fails says what failed, what to do next, and
that the parts are as they were; the engine's own words are in a disclosure ("What the engine
said"), not in the sentence. A run that fails in the model or the graphics card (engine error
`model`, `separation` or `device`) gets a second button beside "Try again": "Try the lighter
model", which separates the same input with HT Demucs (6 stems, fast), with a line that says
what it costs (a little less clean). Screen readers hear a change start, end or fail from one
status region that is always there.

**How long it will take, said before it starts.** `estimate.ts`: seconds of separation per
second of music for each model and device, as the median of this machine's past runs (every
`result.json` keeps its timings, read through the library), else the speeds measured on this
laptop (engine.md 11.4); plus the rest of a run (decode, load, write, describe) from past runs,
else 8 s. Shown on a link's card before it starts ("Separating it takes about 40 s after the
download"), as the time left while a run goes (counted from the moment the engine says how
long the track is), next to each change in the panel, and next to each model in the dialog.
Rounded ("a few seconds", "about 45 s", "about 2.5 min") because it is an estimate. A file's
length is not known before the engine decodes it, so for a file the estimate appears one or
two seconds into the run.

**Letter keys can be turned off.** O joins M, S, L, [ and ] as single-key shortcuts. Settings
now has "Letter keys as mixer shortcuts" (on by default; kept in the webview's storage),
because speech input types letters and WCAG 2.1.4 asks for a way to turn such keys off. Space,
the arrows and Enter keep working.

**Alternatives.** A live bleed slider (each move an engine run: queued runs, or a stale result
while dragging); offering every model for every part (a 4-part model's `other` would remove the
guitar and piano parts' sound into one part); estimating from the measured speeds only (a
slower or faster machine would be wrong from the first run; the library learns).

## 28. How fixing parts was verified

**Tests.** Engine: 17 new (`tests/test_rework.py`, engine.md 15.4); 189 pass. Rust: 2 new
(`rework` arguments, and a rework of a mock run read back through the contract); 66 pass. App:
new `fixes.test.ts` (what is offered, the words), `estimate.test.ts`, `components/fixPanel.test.tsx`
(the panel, its states, the mixer's Fix buttons and Original toggle, the dialog's models, the
error panel's extra action), and new cases in `state.test.ts` (the A/B, hear alone, a change
running, done, failed, stopped), `audioEngine.test.ts` (section 26, and parts swapped in while
playing, added and removed), `shortcuts.test.ts` (O, letters off) and `settings.test.tsx`; 282
pass, `tsc` clean. The mock engine has a `rework` command and keeps a `mix.wav`.

**In the running app** (`scripts/fix-check.mjs`, debug desktop build, the real engine on CUDA,
real clicks and keys through the WebView2 DevTools protocol, 1440 by 900, final code): 39 of 39
checks on a generated 40 s WAV (final code), and 39 of 39 on the Creative Commons track "Rainy
Day" by Naan Moons (CC BY, SoundCloud, 2:21), run before the review fixes of 28.1, so without
their three focus checks. Measured:

| what | 40 s generated | 2:21 CC track |
|---|---|---|
| to the mixer (the link: download included) | 24.7 s | 57.0 s |
| O: original alone, then the parts again, while playing | gains 1 / 0, then 0 / as mixed | same |
| bleed -50 % on the bass (estimate shown) | 7.2 s ("a few seconds") | 11.0 s ("about 10 s") |
| redo the bass with `bs_roformer_4stems_ft` | 20.9 s ("about 15 s") | 48.2 s ("about 45 s") |
| guitar specialist inside Other | 13.8 s ("about 10 s") | 26.6 s ("about 25 s") |
| playback during a change | went on (3.6 s to 10.7 s during the bleed) | same |
| new files | only the changed parts (`*.e1.wav`) | same |
| a refused change (a model without the part) | what next, "The parts are as they were" | same |
| Stop during a redo | 0.56 s, `result.json` unchanged | 0.50 s |
| undo, then back to the first separation | only the first files remain | same |
| focus | Enter opens, Escape closes and returns to Fix; the reset confirmation focuses "Keep them"; after the reset, the panel's title | first two checked |
| 400 px wide, panel open | no sideways scrolling (0 px) | same |
| separate the whole track again (estimate shown) | 39.2 s ("about 20 s") | 98.5 s ("about 40 s") |

The two whole-track runs took twice the estimate or more, and the cause is not established.
Another session was working with the same app on this machine all along: during the first, one
of its runs appeared in the shared runs folder, so the graphics card was shared; during the
second, none appeared. The same model's redo of one part, which is the same model run on the
same mix, came within 7 to 40 % of its estimate. Not verified on an idle machine. Short tracks run longer than estimated
because loading a model is a fixed cost the estimate puts at 6 s.

`scripts/e2e-cdp.mjs` (the earlier end-to-end checks: playback, sync, speed, export, cancel) on
the real engine with the generated 40 s WAV: all checks pass, the export at unity within
1.39e-7 of the stems' sum, cancel in 540 ms.

**Release build.** `npm run tauri build` passes (NSIS installer 2.08 MiB). The engine installed
for the app (`%LOCALAPPDATA%\dev.musicencoder.app`) belonged to another session's work this
time, so it was neither replaced nor removed; the release program ran with
`MUSIC_ENCODER_ENGINE` set to this branch's engine instead. With clicks and keys only (a scratch
script, not committed): no test hook; the card for the CC link said "Separating it takes about
60 s after the download"; the time left showed while it ran; 53.3 s to the mixer; O switched to
the original; a bleed change on the bass took 9.1 s. 6 of 6 checks.

### 28.1 Interface review, and what it changed

A separate reviewer read the change and the screenshots against the `interface-review`,
`better-accessibility`, `better-writing`, `better-layout` and `better-motion` skills: 1 high,
3 medium, 4 low. Fixed:

- High: a refused change showed the engine's raw words ("melband_guitar has no drums part
  (stage: separate)") and no next step. Now: "Pick another model or another part, then try
  again. The parts are as they were.", and the engine's words in a disclosure.
- Medium: the focus fell to the page when the reset confirmation opened or closed, when a
  change started (its button disabled) and when it ended; now it goes to "Keep them", back to
  the button, to Stop, and to the panel's title. One part had two names ("Other" on the row,
  "the rest" in the panel; "hear the rest" also means "everything else" in the presets): now
  Other everywhere. Single-key shortcuts could not be turned off (WCAG 2.1.4): now a setting.
- Low: the bleed's middle said "Off" (now "As separated"); the lighter model had two names (now
  the engine's label); the link card's estimate was glued to another sentence (now its own);
  the model dialog's close button said only "Close" (now "Close model choice"). Also from the
  "not verified" list: pressed toggles now keep their wash in forced colours.

Found by the check itself: at 400 px the mixer's header did not wrap (110 px of sideways
scrolling once "Try another model…" was added); it wraps now. A specialist's label ("Guitar
only (guitar / everything else)") read badly inside a sentence; specialists are now "the
guitar model".

No fresh review was run after these fixes; the checks above ran on the fixed code.

**Not verified.** A screen reader (names, states and the status region are checked in the
markup and through the DevTools protocol only); the estimates on an idle machine for whole
runs, on CPU only and on another machine; forced colours, 200 % zoom and 320 px rendered;
a model's first download during a change (the estimate does not include it, and the dialog's
"Downloads about … the first time" note shows even when the weights are already there);
touch input; macOS.

Screenshots (git-ignored): `app/screenshots/fix-real/`, `app/screenshots/fix-link/`,
`app/screenshots/e2e-real/`, `app/screenshots/release-fix/`.
## 29. Play along: chords, a tab and the lyrics in step with the player (2026-12-05, branch `play-along`)

**What the musician gets.** Under the mixer of an open track, a "Play along" card with three
sections, each made on request by the engine (engine.md 15 to 17) and saved in the track's run
folder (`<run>/playalong/`), so a track opened again from the library shows them at once:

- **Chords**: the chord now (large) and the next one, a strip of chord boxes moving under a
  fixed playhead, and every chord as a list. Names follow the mixer's transpose and are spelled
  for the transposed key (A minor up 1 is Bb minor: F becomes Gb), and the key is named.
- **Tab** (guitar or bass): the strings as lines, fret numbers where notes start, a band of the
  part's colour for how long each rings, faint beat lines, the note sounding now outlined. A
  notice says first that it is **a draft to correct**. When the player is transposed, a second
  notice says what to do with a tab written in the recorded key (a capo on fret n; tune down n
  semitones). "Copy the tab as text" gives the usual six-line text tab, headed by the same
  warning; "Show the tab as text" shows it.
- **Lyrics**: the line being sung marked (a wash, an arrow and `aria-current`) and kept a third
  of the way down its own scrolling list, with the chords over the words they change on (the
  word sung nearest the change, as a chord sheet puts it). Where the words come from is said
  under the heading. Artist and title fields, prefilled from what the run knows, say that
  looking the song up sends them to lrclib.net; "Transcribe the singing" skips the lookup.

**One clock.** Everything is drawn from the player's time (`player.position`, updated every
frame) and nothing else: the strips are positioned from it, the current chord and line are
looked up in it. Speed, the A-B loop and seeking therefore need no code of their own, and
cannot drift from the audio. Clicking a strip, or choosing a line or a chord in a list, seeks
the player.

**Jobs.** One at a time (the Rust core refuses a second one, `busy`). The section of the running
job shows the progress bar and Stop; the other sections keep their button, disabled, with the
reason ("Finding the chords first: this can start once that is done"). A stop is not an error.
A failure shows the job's title, the engine's own sentence, what to check, and "Try again"
unless the track itself is the reason (no vocal part, no bass part). A job of the previous
track is stopped when another track opens.

**Motion and the keyboard.**
- The strips move by a `transform` set each frame, with no transition. With reduced motion they
  **turn pages** instead: the page stays still while the playhead crosses it, then the next
  page replaces it, keeping the last second of the old one. The lyrics scroll smoothly, or jump
  with reduced motion.
- Scrolling content needs a way to stop it (WCAG 2.2.2): pausing playback stops everything,
  and "Follow the music" (on by default) stops the lyrics from scrolling themselves. They never
  scroll while the keyboard is inside the list, and only the list scrolls, never the page.
- The lists of lines and chords are one tab stop each (roving tabindex on the current item);
  Up, Down, Home, End, Page Up and Page Down move inside them and are stopped there, so they do
  not also move the mixer's highlighted row (the window-level shortcuts of section 14). Enter
  or Space on an item plays from it.
- The strips are pictures for the eye (`aria-hidden`); their content is in the lists and in
  the text tab. "No chord" is read out as "none". The progress line and "ready" messages go
  through one polite status region rendered before it is filled.

**Kept apart for the merge.** The card is new files (`components/PlayAlong.tsx`,
`playalong/` with its own stylesheet); `App.tsx` gains one import and one element; the mixer is
untouched. The Rust side is a new module (`playalong.rs`); `runner.rs` only opens a few helpers
to the crate, and `lib.rs` registers three commands.

### 29.1 How it was verified

**Tests.** Engine: 28 new (`tests/test_playalong.py`); 200 pass. Rust: 7 new in `playalong.rs`
(the run folder must be inside the runs root, saved files of the wrong kind are ignored, the
mock's stream, failure and cancel, one job at a time); 71 pass. App: 32 new
(`playalong/timeline.test.ts` 12, `playalong/state.test.ts` 7, `components/playalong.test.tsx`
13); 279 pass, `tsc` clean.

**In the running app** (`scripts/playalong-check.mjs`, debug desktop build, WebView2 DevTools
protocol, real clicks and keys, 1440 by 900). On the mock engine: 24 of 24 checks (before the
two focus checks were added). On the real engine with Josh Woodward, "Too Many Valleys" (CC BY
4.0, from the artist's site, 3:10, separated with `bs_roformer_sw`): 24 of 24, then 26 of 26 on
the final code after the review fixes of 29.2. Measured on the final run:

| what | result |
|---|---|
| Stop while the chords are found | no error, the button back, nothing written |
| the focus | on Stop while the chords were found, then on the "Chords" heading |
| the chords | 8.3 s from the click (8.0 s on the first run); 78 segments in F# major |
| the guitar tab | 9.0 s (9.2 s); 1,475 notes |
| the lyrics (lrclib.net has no entry for this song) | 12.2 s (14.6 s), transcribed on the RTX 4050; 36 lines |
| at 1x, at 0.5x, in a 4 s A-B loop: the chord named "now", the tab's position and the lyric line marked current against the player's time | the same in every sampled frame (12, 8 and 10 frames); the tab moves 140.0 px per second of music at both speeds |
| the A-B loop | the time stayed inside the loop in 20 of 20 samples |
| Down in the lyrics, then Enter | focus on the next line, the mixer's highlighted row unchanged, playing from that line's time (33.62 s) |
| transpose +2 | C# shown as Eb, "Key: Ab major (transposed)", the capo on fret 2 |
| reduced motion (emulated) | one page position while the playhead moved |
| the track opened again from the library | tab, chords and lyrics shown 52 ms after the mixer (186 ms on the first run), no job run |
| 400 px wide | no sideways scrolling (0 px) |

**Release build.** `npm run tauri build` passes (NSIS installer 2.07 MiB). The engine of this
branch was installed with `install-for-app.ps1 -Target <scratch folder>` (the default folder
held another branch's install, left untouched) and passed through `MUSIC_ENCODER_ENGINE`. Driven
by a scratch script that only clicks (not committed): the track opened from the library showed
its saved tab and lyrics 63 ms after the card appeared, and "Find the chords" made the chords
with the installed engine in 25.5 s (the dev engine took 8.0 s; the first run of a fresh install
is slower, not investigated). The scratch install was deleted afterwards. That build was made
before the review fixes of 29.2; the build was run again on the final code and passed (installer
2.08 MiB; it was not driven again).

Screenshots (git-ignored): `app/screenshots/playalong-mock/`, `app/screenshots/playalong-real/`,
`app/screenshots/playalong-release/`.

### 29.2 Interface review, and what it changed

A separate reviewer read the change and the screenshots against the `interface-review`,
`better-accessibility`, `better-layout`, `better-writing` and `better-motion` skills: "request
changes", 1 high, 2 medium, 5 low. All eight were fixed, and checked by tests and the run above:

- High: the chosen Guitar/Bass radio was a mint dot on white, 1.24:1, so the two looked the same
  (WCAG 1.4.11). It is now an ink dot (9.1:1).
- Medium: the button that starts a job disappears, and the focus fell to the page (2.4.3). Now
  Stop takes it, and when the job ends it goes to "Try again" or the section's heading, unless
  the user had moved it elsewhere. A chord box too short for its name cut it ("A#m" read as
  "A"); it now shows "…", and the name is in the "now / next" line and the list.
- Low: fret numbers close together on one string overlapped ("13" and "3"); the later one now
  moves right just enough, its ringing band staying at its true time. "1 notes", and "Click the
  tab" under a tab with no notes. The reason "Transcribe the singing" is off was missing in the
  folded copies of the form. In the chord list, laid out in columns, Up and Down moved one item
  (now a row; Left and Right an item). A second copy was not announced again.

Not changed: the strips stay `aria-hidden` (their content is in the lists and the text tab),
and the chords inside a lyric line's name are read with its words.

**Not verified.** A screen reader on the card (names, `aria-current` and the status region are
checked in the markup only); forced colours and 200 % zoom rendered; touch; macOS and Apple
Silicon; a song with lyrics on lrclib.net through the app (the lookup was run for real on its
own, engine.md 17); the clipboard copy in the app (the text is unit-tested; the copy itself was
not run); a fresh interface review after the fixes of 29.2.

# Packaging (2026-12-05, branch `packaging`, from `loop-2`)

## 30. A small installer; the engine is set up on first launch

**Decision.** The installer carries the app and the engine's own code, not Python, PyTorch or
any model. `npm run tauri build` runs `engine/scripts/bundle_for_app.py`, which puts into the
installer (`engine-bundle/`, 95 kB in all): the engine as a wheel, `pyproject.toml` and `uv.lock`,
and a `manifest.json` with a fingerprint of the engine and, per platform and PyTorch build, how
many packages and bytes the setup will download (read from `uv.lock`). On first launch the
start screen shows **Set up the engine** (`components/EngineSetup.tsx`, `src-tauri/src/setup.rs`):

1. it offers the PyTorch build that fits: **NVIDIA graphics card** (CUDA 12.6) when
   `nvidia-smi` reports a card with a driver of at least 528.33, else **Processor only**; on a
   Mac one build (processor and Apple GPU). Each choice shows its download and disk size and the
   free space where it goes;
2. it downloads **uv 0.13.9** from its GitHub release with the system's own `curl` and checks its
   SHA-256 against the value fixed in the app; on Windows it does the same for an **LGPL FFmpeg
   9.1** (BtbN's build, 83 MB); the Mac app carries its own FFmpeg;
3. `uv sync --frozen --no-install-project --no-default-groups --group cuda|cpu --python 3.12`
   installs Python 3.12 and every library at the locked version, checked against the lock's
   hashes, into the app's data folder; uv's own settings, the user's Python, conda and any `UV_*`
   variable are kept out (`UV_NO_CONFIG`, `UV_PYTHON_PREFERENCE=only-managed`, its own cache and
   Python folders);
4. `uv pip install --no-deps` puts the engine's wheel in; 5. it runs `version --json` and
   `models --json` with the installed engine, writes `setup.json` (what was installed) and
   deletes uv's cache and the downloaded archives.

Progress is one bar weighted by what each step downloads, with the step list, the current
line from uv and the time so far. **Cancel the setup** stops uv and goes back to the choice;
what was downloaded is kept. Failures are sorted by cause, each with what to do next: no network
("check the connection, then Try again"), no space (how much is needed and free), a file that
cannot be written, a download whose checksum does not match, an unsupported system. **Use an
engine installed another way** opens Settings, where a command can still be given. After an app
update whose engine differs (the manifest's fingerprint is not the one in `setup.json`), the
start screen offers **Update the engine**, which can wait (**Later**). Settings has **Set up the
engine (again)**. The release workflow builds the same thing for macOS (section 27).

**Why.** A musician should not install Python or run a script. The CUDA PyTorch alone is
2.5 GB: an installer that carried it would be about 3 GB for everyone, including people without
an NVIDIA card, and a frozen PyTorch (PyInstaller) is fragile and has to be rebuilt per
platform and per CUDA version. Downloading at first launch keeps the installer at about 2.3 MB,
lets each machine get the build it can use (0.4 GB without an NVIDIA card instead of 2.9 GB),
and reuses what already guarantees exact versions: `uv.lock` with its hashes. uv is one
self-contained program with no installer of its own, which is what makes this possible.

**Alternatives considered.**
- *A frozen engine (PyInstaller or similar) inside the installer.* About 3 GB with CUDA, two
  installers per platform, and the LGPL libraries (`soxr`, `libsndfile`, `lameenc`) would then
  have to stay replaceable inside a frozen bundle. Rejected for now.
- *Our own pre-built environment archives, downloaded on first launch.* Needs hosting several
  gigabytes per platform and build, and would duplicate what PyPI and PyTorch's index already
  serve with hashes. Rejected.
- *FFmpeg through PyAV's wheels.* They are built with x264 and x265, so GPL. Rejected for the
  LGPL build; the user's own FFmpeg still works when set (`MUSIC_ENCODER_FFMPEG`).
- *Ask the user to install FFmpeg.* An extra step for every Windows user; the LGPL build is
  83 MB and pinned.

**Licences.** Every part the setup downloads, and the two FFmpeg builds, are in
`THIRD_PARTY_NOTICES.md` section 5. The FFmpeg build changed from GPL (the one on this laptop,
used for every measurement so far) to LGPL: the decoded audio was compared sample for sample on
WAV, MP3, M4A (AAC), Opus, FLAC and a mono file upmixed to stereo, and was identical (largest
difference 0.0), so separation quality is unchanged.

**Evidence (measured on this laptop, Windows 11, RTX 4050, 2026-12-05).**
- Installer: `Music Encoder_0.1.0_x64-setup.exe`, 2,346,149 bytes (2.24 MiB) for the run below,
  2,346,315 bytes after the review fixes; installed folder 5 MB.
- `engine/scripts/install-for-app.ps1`'s earlier install had been deleted after the last cycle:
  `%LOCALAPPDATA%\dev.musicencoder.app` held only WebView2's folder, so nothing needed
  uninstalling. `app/scripts/fresh-install-check.mjs` then installed the installer silently into
  a new folder, started the app with only Windows' own folders on `PATH` (no Python, uv, FFmpeg or
  Node), a new WebView2 profile and an empty folder for model weights, and drove it through the
  WebView2 DevTools protocol with clicks (the release build has no test hook):
  - the first launch showed **Set up the engine**, both choices with labels and sizes, the NVIDIA
    one picked; the focus moved to each new heading;
  - **Cancel the setup** during the libraries, 23 s in: back to the choice with "Setup
    cancelled", then **Download and set up** again;
  - the engine was ready 2.3 minutes after the first click, both tries included, on a fast
    connection (2.9 GB downloaded). `setup.json`: uv 0.13.9, Python 3.12.16, the LGPL FFmpeg,
    accelerator `cuda`. On disk: engine 4,715 MB, FFmpeg 202 MB, Python 66 MB, uv 33 MB, so
    5.0 GB; the cache and the downloads were deleted;
  - started again, the app opened on the start screen ("Engine ready").
  - **Choose a file…** with a generated 30-second song (synthesised drums, bass, chords and a
    lead; no recording): the Windows file dialog was answered with window messages, and the
    mixer opened 40.8 s later, separated by `bs_roformer_sw` on CUDA. That includes the model's
    first download (699 MB) into the empty weights folder; the engine used the setup's LGPL
    FFmpeg, as nothing else was on `PATH`;
  - **Open a track** with a Creative Commons link (Naan Moons, "Rainy Day", CC BY, on
    SoundCloud): looked up in 1.8 s, then the mixer 99.7 s after **Separate this track**. Slower
    than the 48 to 57 s measured in earlier cycles; two other copies of the app (other branches)
    were separating on the same GPU at the time, so this time is not a fair speed measurement.
  - The two run folders and the downloaded weights were deleted afterwards; the generated WAV
    stayed in a temporary folder outside the repository.
- The disk sizes shown before the setup now come from these measurements (setup.rs,
  `libraries_unpacked`): the CUDA libraries take 1.70 times their download, the CPU ones 3.41
  times (1,005 MB for 295 MB, measured with `uv sync --group cpu`). The free space asked for is
  that plus 10 %.
- Tests: `setup.rs` (13: pins, platforms, the NVIDIA recommendation and driver check, sizes,
  manifest checks, status and update offer, uv's progress lines, the FFmpeg given to the engine,
  failure messages), `setupState.test.ts` (12), `engineSetup.test.tsx` (10).
- **Processor only**, through the app: with the rebuilt release, Settings > **Set up the engine
  again** > **Processor only** > **Download and set up** replaced the CUDA engine in 27 s. Only
  the libraries were fetched (295 MB by the lock file, not measured on the wire): a second setup
  keeps uv, Python and FFmpeg, which make up the rest of the 416 MB the screen shows. `setup.json` records `cpu`; on disk: engine 1,025 MB, FFmpeg 202 MB,
  Python 66 MB, uv 33 MB, so 1.3 GB, as the screen says (the size model predicted 1,006 MB for
  the engine). The installed app then separated the same generated file (22.9 s to the mixer,
  including the model's first download, 55 MB) and the same link (2 min 21 s long: 54.1 s from
  **Separate this track** to the mixer), both by `htdemucs_6s` on the CPU. That agrees with the
  setup screen's "a 3-minute song took about a minute" (engine.md section 11.7: 50 s for a file of
  about 3 minutes on this CPU).
- **The first CPU try did not test a first download.** The driver counted 0 MB of weights in
  its empty folder: the Demucs models come through the Hugging Face cache
  (`~/.cache/huggingface/hub`), which the engine documents and `MUSIC_ENCODER_CACHE` does not
  move, and this laptop already had them. The driver now points `HF_HOME` into the same empty
  folder, and the run above is the one with the 55 MB download. A real user's models therefore
  sit in two folders under `~/.cache`; the README's uninstall note says so.
- **After the review fixes** (rebuilt release, the engine set up): Settings shows **Set up the
  engine again**; the setup screen opens with the focus on its heading, the installed version
  picked, "about 5.0 GB on disk" and "about 1.3 GB on disk", and an empty status region; at
  400 px wide the page is 385 px wide, so no sideways scrolling; **Back to the start screen**
  returns to the drop zone with the engine kept, the focus on **Choose a file…**.

**The check itself had to be fixed along the way.** The first try lost its window halfway (both
this app and another branch's development copy closed at the same moment, most likely stopped by
name from that branch), so the file and link steps were finished in later sessions of the same
installed app (`--reuse`), with the engine as the setup left it. Typed keys could not answer the
file dialog, most likely because the screen was locked (a capture of the screen came back blank);
window messages could. One wait used `a || b ?? c`,
which JavaScript rejects, so it never ended. None of this touched the app.

**Found and fixed by the run.** At 400 px wide, "Use an engine installed another way" did not
wrap and the page scrolled sideways (the labels of the setup's buttons now wrap on narrow
windows; checked again above). On first launch the heading took the focus and showed the focus ring before anyone
had done anything (the focus now moves only when the step changes).

**Interface review, and what it changed.** A separate reviewer read the change and the
screenshots against the `interface-review`, `better-accessibility` and `better-writing` skills:
"block", 1 high, 2 medium, 7 low. All fixed:
- High: **Set up the engine again** from Settings had no way back; it now has **Back to the
  start screen** (only when an engine works), on the failure screen too.
- Medium: the focus fell to the page when the setup screen closed (it now goes to "The engine is
  ready", or to **Choose a file…** after going back), and opened from Settings the screen now
  takes the focus to its heading. "Setup cancelled" and the end are now said by a status region
  that is there from the start, instead of regions that appeared with their text in them.
- Low: **Cancel the setup** shows "Cancelling…" and cannot be pressed twice; each choice's detail
  was read twice (once in its label, once as a description); "Later" is now "Update later"; the
  Settings text no longer promises a choice of versions on a Mac; the "engine not found" hint no
  longer names scripts an installed app does not have; the card takes the start screen's place
  and spacing, and "The engine is ready" sits with the drop zone; radii and the path's style use
  the design tokens, without `!important`.

**Not verified.**
- The **Processor only** setup from a first launch: it was run from Settings over an existing
  engine (above), so uv, Python and FFmpeg were already there; the same code path, but the
  first-launch download of those parts was only run with the NVIDIA choice. The failure screens
  in the running app (network, disk, checksum, permission: checked in the Rust and markup tests
  only); a slow connection.
- Another Windows account: the check ran as the same user with a sanitized environment, a new
  WebView2 profile and a new install folder, not a new account. Other Windows versions; a machine
  without WebView2.
- The uninstaller was not run. Tauri's NSIS uninstaller offers to delete the app's data
  folders, which hold the installed engine (5 GB) and also the library of separated tracks; it
  was left alone on this laptop, where other copies of the app share those folders.
- Anything on a Mac (section 27).

## 31. macOS (Apple Silicon): prepared, not built or run

**What is in place.** `tauri.macos.conf.json` builds an `.app` and a `.dmg` for arm64, signed ad
hoc (`signingIdentity: "-"`), for macOS 14 or later, with the
app's own FFmpeg as `Resources/ffmpeg`. `app/scripts/build-ffmpeg-macos.sh` builds that FFmpeg
from the FFmpeg 9.1 source (its PGP signature was checked against FFmpeg's release key; the
script pins the SHA-256), with no external library and no GPL part, keeps only PCM and FLAC
encoders, and stops if `ffmpeg -L` is not LGPL 2.1 or if anything outside macOS is linked. The
setup on a Mac downloads uv for `aarch64-apple-darwin` and PyPI's PyTorch (processor and Apple
GPU). The engine picks the Apple GPU (`mps`) and falls back to the processor
(engine.md section 15). Process handling on macOS: the engine runs in its own process group and
the whole group is stopped on cancel or exit; free space comes from `statvfs`; uv is made
executable after unpacking. An app started from the Finder does not see Homebrew's `PATH`, so
the app looks for FFmpeg in its own Resources, then `/opt/homebrew/bin` and `/usr/local/bin`.
`.github/workflows/release.yml` runs the tests on an Apple Silicon runner and builds the `.dmg`
on a version tag (written only; nothing was pushed or run).

**Checked here, without a Mac.** The macOS-only Rust code (process group, `statvfs`, the exec
bit, stopping the group) compiles for `aarch64-apple-darwin` (copied into a small crate and
checked with `cargo check --target aarch64-apple-darwin`: the whole app cannot be checked that
way here, as its Objective-C dependencies need a C compiler and Apple's SDK). The macOS branches
of the setup (platform, sizes, no FFmpeg download, Intel Macs refused, FFmpeg from Resources then
Homebrew) are unit-tested by passing the platform in. The engine's Apple GPU logic is tested
with a mocked PyTorch. The workflow file passes `actionlint`; the FFmpeg script passes `sh -n`.

**Not verified: the real Mac build and run.** Nobody has built the `.dmg`, run the FFmpeg script,
opened the app on a Mac, run the setup there or separated anything on an Apple GPU. That needs
Arthur's MacBook: `cd app && npm ci && npm run tauri build` (Xcode command line tools, Rust,
Node 24 and uv installed), then open `src-tauri/target/release/bundle/dmg/*.dmg`, approve the
app in System Settings > Privacy & Security, set up the engine, and separate a file and a link.

## 32. A better pitch corrector for slow practice (0.5x)

**Goal (improvement-loop item 4).** Slow down to 0.5x, or speed up to 1.5x, without changing the
pitch, with good quality at 0.5x. Section 6's granular shifter kept the pitch but not the
quality: at 0.5x it must move the whole mix up an octave with 60 ms grains, and it warbles.

**Decision.** `mixer/phaseVocoder.ts`, a phase-vocoder pitch shifter written here (about 640
lines with its FFT and comments, no dependency), replaces the granular shifter in the
pitch-corrector worklet and in the export. The architecture of section 6 does not change: one
corrector on the master bus after the stems are summed, so stem sync, the A-B loop, the A/B with
the original and the export work as before, and the count-in clicks still bypass it. 1.00x with
no transpose is still an exact pass-through (sample for sample, no delay).

**How it works,** for a pitch ratio r (`pitchRatio`: 2 at 0.5x with pitch kept):
1. *Resample first.* The input is read r samples per step with a 16-tap Kaiser-windowed sinc
   (low-passed when r > 1). At 0.5x this puts the music back at the song's own pitch, so the
   analysis sees a chord as it is in the song, not an octave down, where its notes sit twice as
   close together in hertz.
2. *Time-stretch back by r* with a phase vocoder and identity phase locking (Laroche and
   Dolson, "Improved phase vocoder time-scale modification of audio", IEEE Trans. Speech and
   Audio Processing 7(3), 1999): each spectral peak's phase advances by its measured frequency
   times the hop; every bin in the peak's region keeps its phase relative to the peak. The
   rotation is computed once on the sum of the channels and applied to every channel, so the
   phase between left and right, and with it the stereo image, is kept (tested: a left-only
   input gives a right channel below 1e-12, rounding only; identical channels stay identical).
3. *Low delay.* Resolution needs a long window; delay wants a short one. The analysis window is
   long (N = 4096 samples, 93 ms at 44.1 kHz) but asymmetric: a slow Hann rise, then a
   quarter-cosine fall over the last M samples. Only those last M = 1456 samples (33 ms; 1584
   at 48 kHz) of each inverse FFT are kept, with a synthesis window chosen so that analysis x
   synthesis is a Hann window of length M, overlap-added every M/4. Resolution comes from N,
   the delay from M: about M/2 x (1 + r) samples.
4. *Scheduling* is per sample (a frame every M/4 output samples, on the newest input), so the
   output does not depend on the 128-sample blocks (tested with blocks of 37, 128 and 1000).
   A ratio change between blocks only changes the resampler's step: no click (tested, below).
   Going between 1.00x and any other ratio crossfades over 20 ms (equal power), because the
   pass-through has no delay and the shifter has some.

**What was tried first, and why it was not kept** (measured with the same SNR metric as the
table below; the exploration scripts are not in the repository, but the shifter's `fftSize` and
`synthesisSize` options reproduce the asymmetric rows):

| variant | delay at 0.5x | CPU, ms per s of stereo | SNR at 0.5x, dB: chord / bass / tone |
|---|---|---|---|
| plain phase vocoder, stretch then resample, symmetric 2048 window | 35 ms | 31 | -3.3 / 4.0 / 42.7 |
| same, symmetric 4096 window | 70 ms | 34 | 2.2 / 8.8 / 62.1 |
| same, symmetric 8192 window | 139 ms | 32 | 38.4 / 42.8 / 82.9 |
| resample first, asymmetric N = 8192, M = 1024 | 35 ms | 124 | 19.0 / 28.6 / 48.8 |
| resample first, asymmetric N = 4096, M = 1024 | 35 ms | 61 | 20.1 / 21.3 / 48.2 |
| resample first, asymmetric N = 4096, M = 1536 | 53 ms | 53 | 28.2 / 28.3 / 51.2 |
| resample first, asymmetric N = 8192, M = 2048 | 70 ms | 64 | 32.3 / 38.0 / 58.8 |
| **kept: resample first, asymmetric N = 4096, M = 1456** | **50 ms** | **47** | **26.9 / 27.6 / 50.2** |

The 2048-window phase vocoder, the textbook choice, was worse than the granular shifter on the
chord: at 0.5x its notes are 21 Hz apart, one FFT bin. A symmetric window long enough to separate
them costs 139 to 186 ms of delay. The asymmetric pair keeps much of that resolution at 50 ms.
The quality is set mostly by M (the kept part) and much less by N; N = 4096 costs half the CPU of
8192 for about the same chord result. Three shapes of the window's fall were measured (a quarter
cosine over M/2, a Hann half over M/2, a quarter cosine over M); the last gave the cleanest
output (chord at 0.5x, N = 8192, M = 1024: 17.7, 13.8 and 19.0 dB). M = 1456 is the largest kept
part that holds the delay to 50 ms at 0.5x. The CPU of the symmetric rows was measured with a
first, slower FFT. WSOLA was not implemented or measured: it would probably do well on these
steady signals, but it repeats or drops whole segments, which on drums at 0.5x means doubled
hits, and the phase vocoder already beat the old shifter in every case. Rubber Band and
SoundTouch were excluded by their licences (GPL, LGPL).

**Evidence (measured, `src/mixer/pitchQuality.test.ts`, offline in Node).** The test follows the
real path: the original is read at the practice speed with linear interpolation (`addResampled`,
what `playbackRate` and the export do), then the shifter runs in 128-sample blocks at
`pitchRatio`, then its delay is removed. The ideal is the same partials at their original pitch
(times the transpose), as long as the slowed signal. Metrics, on 1.49 s of steady output: the
largest pitch error of the main partials (cents, from a 65536-point Blackman-Harris spectrum);
warble, the standard deviation over the mean of the RMS level in 10 ms frames; SNR, the power
within 3 Hz of the ideal partials against everything else from 20 Hz to 20 kHz. The table
prints with `npx vitest run src/mixer/pitchQuality.test.ts --silent=false`. Each cell is ideal /
old granular / new.

| signal | speed / transpose | pitch error, cents | warble, % | SNR, dB |
|---|---|---|---|---|
| sine A3 (220 Hz) | 0.50x | 0.01 / 51.67 / 0.01 | 2.44 / 15.46 / 2.43 | 101.2 / -95.0 / 66.9 |
| sine A3 | 0.75x | 0.01 / 4.35 / 0.01 | 2.44 / 2.50 / 2.45 | 101.2 / 32.2 / 66.9 |
| sine A3 | 1.25x | 0.01 / 13.08 / 0.01 | 2.44 / 12.05 / 2.44 | 101.2 / 13.9 / 65.0 |
| sine A3 | 1.50x | 0.01 / 8.75 / 0.01 | 2.44 / 2.96 / 2.44 | 101.2 / 25.5 / 65.6 |
| sine A3 | 1.00x +2 st | 0.00 / 11.42 / 0.00 | 0.44 / 33.65 / 0.44 | 108.9 / 28.4 / 70.7 |
| sine A3 | 1.00x -2 st | 0.02 / 12.89 / 0.02 | 0.71 / 32.94 / 0.72 | 89.7 / 30.8 / 66.7 |
| tone A3 (220 Hz, 6 harmonics) | 0.50x | 0.01 / 51.67 / 0.01 | 3.53 / 15.68 / 2.84 | 95.9 / -10.2 / 50.2 |
| tone A3 | 0.75x | 0.01 / 4.37 / 0.01 | 3.53 / 5.10 / 3.29 | 95.9 / 22.7 / 53.0 |
| tone A3 | 1.25x | 0.01 / 13.17 / 0.01 | 3.53 / 14.93 / 5.10 | 95.9 / 11.8 / 52.8 |
| tone A3 | 1.50x | 0.01 / 8.77 / 0.01 | 3.53 / 6.61 / 5.14 | 95.9 / 10.8 / 50.7 |
| tone A3 | 1.00x +2 st | 0.00 / 11.42 / 0.00 | 5.43 / 22.96 / 5.38 | 103.0 / 26.4 / 53.1 |
| tone A3 | 1.00x -2 st | 0.02 / 12.89 / 0.02 | 1.83 / 22.07 / 1.80 | 89.3 / 28.2 / 49.2 |
| A minor chord (A3 C4 E4, 4 harmonics each) | 0.50x | 0.01 / 52.55 / 0.01 | 15.61 / 14.24 / 14.71 | 91.5 / 2.5 / 26.9 |
| A minor chord | 0.75x | 0.01 / 24.49 / 0.01 | 15.61 / 19.52 / 15.71 | 91.5 / 6.1 / 30.1 |
| A minor chord | 1.25x | 0.01 / 13.08 / 0.01 | 15.61 / 22.90 / 14.88 | 91.5 / 11.3 / 37.9 |
| A minor chord | 1.50x | 0.01 / 16.74 / 0.02 | 15.61 / 18.93 / 15.17 | 91.5 / 7.9 / 40.7 |
| A minor chord | 1.00x +2 st | 0.01 / 11.42 / 0.01 | 13.56 / 17.25 / 14.90 | 91.0 / 25.7 / 32.2 |
| A minor chord | 1.00x -2 st | 0.02 / 12.89 / 0.02 | 16.71 / 19.71 / 16.49 | 88.3 / 27.8 / 30.4 |
| bass A1 (55 Hz, 8 harmonics) | 0.50x | 0.07 / 66.47 / 0.07 | 27.82 / 25.24 / 21.24 | 89.5 / -15.8 / 27.6 |
| bass A1 | 0.75x | 0.07 / 83.08 / 0.07 | 27.82 / 27.73 / 20.64 | 89.5 / 6.0 / 29.8 |
| bass A1 | 1.25x | 0.07 / 13.13 / 0.07 | 27.82 / 26.17 / 23.47 | 89.5 / 20.0 / 39.3 |
| bass A1 | 1.50x | 0.07 / 48.87 / 0.07 | 27.82 / 38.13 / 22.02 | 89.5 / -2.2 / 40.4 |
| bass A1 | 1.00x +2 st | 0.06 / 39.57 / 0.06 | 25.22 / 31.39 / 21.92 | 89.5 / 22.4 / 35.7 |
| bass A1 | 1.00x -2 st | 0.06 / 45.60 / 0.06 | 30.98 / 35.69 / 28.84 | 90.8 / 29.6 / 32.2 |

How to read it. The new pitch is exact to the precision of the measurement (the ideal's own
error is the same). On the sine and the tone the new warble is within 1.6 points of the ideal's
(the ideal is not 0 because 10 ms is not a whole number of periods); the old one is higher in all
12 cases, from 1.02 times (sine at 0.75x) to 76 times (sine at +2 semitones), and 5.5 to 6.4
times at 0.5x. Warble on the chord and the bass mostly measures the beating of their own partials
(the ideal shows 14 to 31 %), so it is printed but not used to compare. The SNR is better in all
24 cases, by 24 to 162 dB at 0.5x. It is not the ideal's: the sine keeps 65 to 71 dB, the tone
about 50 dB, the chord and the bass about 27 dB at 0.5x and 30 to 40 dB elsewhere. What is left is
the phase vocoder's spreading of nearby partials (A3's third harmonic and E4's second are 0.7 Hz
apart, which no window of this length separates) and the analysis window's leakage.

Drum-like bursts (decaying noise, 5 ms time constant, every 0.5 s); each cell is tape-slowed
reference / old / new. Pre-echo is the energy before the onset against the whole burst:

| speed | pre-echo from 50 to 2 ms before, dB | from 50 to 20 ms before, dB | 5 to 95 % of the energy within, ms | half the energy reached after the onset, ms |
|---|---|---|---|---|
| 0.50x | -120 / -5.5 / -9.3 | -120 / -34.5 / -44.9 | 14.7 / 31.2 / 25.9 | 3.4 / 6.0 / 5.9 |
| 0.75x | -120 / -5.0 / -13.7 | -120 / -27.2 / -57.0 | 9.8 / 22.9 / 16.5 | 2.2 / -0.7 / 3.4 |

Bursts still smear: a phase vocoder plays each attack once per overlapping frame, a little
further on each time, so at 0.5x about 12 % of a burst's energy comes between 2 and 20 ms early
(-9.3 dB). That is less than the old shifter, and nothing above -40 dB comes more than 20 ms
early; the test asserts that bound and a 5 to 95 % spread under 30 ms. No transient detection
was added.

**Delay and CPU (measured).** The delay is `latencyFrames`, checked against the measured delay
of a tone burst within 1 ms at six ratios. CPU is the best of three 10 s runs of stereo audio in
128-sample blocks, Node 24 on an AMD Ryzen 9 8945HS laptop.

| ratio (what gives it) | delay at 44.1 / 48 kHz, ms | old CPU, ms per s | new CPU, ms per s |
|---|---|---|---|
| 2 (0.50x) | 49.9 / 49.9 | 1.6 | 46.8 |
| 1.333 (0.75x) | 38.8 / 38.8 | 1.8 | 46.5 |
| 1.122 (+2 st) | 35.3 / 35.3 | 1.4 | 47.3 |
| 0.891 (-2 st) | 31.4 / 31.4 | 1.4 | 48.8 |
| 0.8 (1.25x) | 29.9 / 29.9 | 1.4 | 46.1 |
| 0.667 (1.50x) | 27.7 / 27.7 | 1.4 | 47.1 |
| 4 (0.50x and +12 st) | 83.4 / 83.3 | 1.4 | 42.8 |
| 0.333 (1.50x and -12 st) | 22.2 / 22.2 | 1.4 | 55.9 |

So the delay is 50 ms or less for every ratio from 0.25 to 2: every speed without transpose, and
every transpose at 1.00x (the test checks the speeds and +/-2 semitones at 44.1 and 48 kHz).
Above a ratio of 2 (0.5x combined with transposing up) it grows, to 83 ms at 0.5x and +12. The
old shifter's delay swept between 0 and 60 ms. CPU is about 30 times the old shifter's, about
5 % of one core here: on average about 0.4 ms of work per frame, one frame every 364 samples,
against the 2.9 ms each 128-sample block may take.

**Ratio changes and 1.00x (tested).** A 220 Hz sine through ratios 1, 1.5, 2, 1.12, 1, 0.8,
0.67, 1, each for 0.25 s: the largest step between two output samples stays under 1.5 times the
largest step of a clean 440 Hz sine; the old shifter exceeds 3 times on the same schedule (its
jump out of pass-through). At ratio 1 the output equals the input bit for bit, with blocks of 77,
128 and 4096, and again once the 20 ms fade back from 1.5 is over. The export test at 1.00x
(the sum of six stems within 1e-6 of a float64 reference) passes unchanged.

**Trade-offs.**
- When the speed leaves 1.00x, the vocoder first fills its overlap-add (25 ms), then a 20 ms
  crossfade mixes the undelayed signal with the shifted one, 30 to 50 ms behind it, so the
  switch may be heard as a short doubling. A change between two speeds other than 1.00x has
  neither.
- The playhead (and so the play-along display) runs ahead of what is heard by the shifter's
  delay, 50 ms at 0.5x (25 ms of the track), as it ran up to 60 ms ahead before. It is not
  compensated.
- Mute, solo and volume changes are heard after the same delay while the speed is not 1.00x.

**Not measured.**
- **Listening.** Nobody has listened to the new shifter; every quality statement above is a
  number on synthetic signals. Real music (voices, distorted guitars, cymbals, dense mixes) was
  not measured either.
- Glitches on the audio thread in WebView2 (nothing in the page can see an underrun), and the
  audio-thread load itself: the cost below was measured on the page's main thread.
- Whether the exported file is sample for sample what the worklet plays (section 9).
- The stereo image on real recordings, beyond the two tests above; 88.2 and 96 kHz.

**Checked in the running app after the merge into `loop-4`** (development build, real engine,
CUDA, the generated 40 s track):
- `e2e-cdp.mjs`: 61 checks pass, among them the pitch-corrector worklet loading, its ratio at
  0.5x (2), the bypass with Keep pitch off, and the export at 1.00x equal to the stems' sum within
  1.45e-7 (the 1.00x path is still a plain copy).
- `practice-check.mjs`: 33 checks pass. Its first run failed one: an export of the loudest part
  transposed +12 measured 0.00 semitones. The export was right (its peaks moved from 32.3 and
  43.1 Hz to 64.6 and 88.8 Hz, and the app's file matched `renderMix` in Node within 1.5e-5); the
  check compared spectra from 60 Hz, below which this generated bass sits, and the old granular
  shifter measured 0 on the same stem too. From 30 Hz with a 32768-point FFT the check measures
  12.00 semitones (11.25 with the old shifter).
- Cost inside WebView2 (Edge 158), the shifter imported into the page and run on a 10 s stereo
  signal in 128-sample blocks, best of three: 54.8 ms per second of audio at ratio 2 and 55.6 ms at
  +2 semitones (about 5.5 % of one core), the slowest block 1.2 to 1.3 ms of the 2.9 ms a block
  may take; the old shifter 2.1 to 2.2 ms per second. The same as measured in Node.
- The Keep pitch tooltip now says "(drum hits may smear slightly)" instead of "(some smearing)".

Cycle 5 measured it on real recordings and added attack splices for drum hits: section 40.

## 33. Time estimates: the 2x miss explained, and what they now count (2026-12-05, branch `loop-4`)

**The question (cycle 3).** Whole-track runs had taken about twice the time the app announced.

**What was measured.** `scripts/estimate-check.mjs` drives the development build, separates a file
and then the same track again with a second model, and times each piece from the click to the
mixer: the engine's start, the engine's own timings (`result.json`), and reading the parts into
the mixer. Generated tracks (no real music), RTX 4050 laptop, CUDA.

| run | what the app said | click to mixer | engine (separating) | engine end to mixer |
|---|---|---|---|---|
| 40 s, idle GPU, cycle-3 code | (not captured) | 20.86 s | 16.72 s (8.78) | 1.45 s |
| 40 s again, `bs_roformer_4stems_ft`, idle | about 15 s | 19.22 s | 15.40 s (9.19) | 0.98 s |
| 150 s, idle, cycle-3 code | about 40 s | 50.14 s | 42.78 s (34.40) | 4.53 s |
| 150 s again, idle | about 45 s | 45.87 s | 40.05 s (32.80) | 3.22 s |
| 40 s while another 150 s separation ran on the same GPU | about 15 s | 32.58 s | 28.40 s (20.03) | 1.37 s |
| the same, again with `bs_roformer_4stems_ft` | about 20 s | 30.18 s | 26.32 s (19.53) | 0.99 s |

**Explanation.** On an idle machine the estimates were 20 to 25 % short, not 2x: they left out
the engine's start (Python and PyTorch loading before its first line, 2.6 to 2.8 s) and reading
the parts into the mixer (0.021 to 0.036 s per second of track). The separation itself ran at the
measured speed (0.224 s per second of music against 0.229 in `MEASURED_SPEED`). With a second
separation on the same graphics card, the separation took 2.1 times as long (19.5 s against 9.2 s)
and the whole run took 1.5 to 2.2 times what was said. Cycle 3's runs were measured while other checks shared the GPU,
which fits its 2x.

**Decision.**
- `estimateRun` adds `ENGINE_START_S` (2.7 s) and `LOAD_S_PER_S` (0.03 s per second of track) to
  the learned speed and overhead.
- Once 15 % of the separation is done, the time left comes from the separation's own pace
  (`remainingFromPace`: the time it took so far for its share of the work, scaled to the rest, plus
  writing and loading). Whatever slows this run down (another program on the GPU, a hot laptop)
  then shows within a few seconds. The line's tooltip says which: "From the separation's pace so
  far", or "Estimated from this machine's earlier runs: …".
- A run or change that downloaded its model first (`first_download`, engine.md 20.2) is left out
  of what the estimates learn. Before a link's run, the card says "The separation model downloads
  first, once (699 MB)." when the engine says the default model is not on the machine.

**After (idle GPU, final code).**

| run | said | took | the raw estimate with this library |
|---|---|---|---|
| 40 s, `bs_roformer_sw` | about 15 s | 18.58 s | 19.4 s |
| 40 s again, `bs_roformer_4stems_ft` | about 15 s | 18.29 s | 19.2 s |
| 150 s, `bs_roformer_sw` | about 45 s | 49.05 s | 47.0 s |
| 150 s again, `bs_roformer_4stems_ft` | about 45 s | 44.81 s | 46.2 s |

The raw estimates (computed in the page afterwards with the library as it stood) are within 4 to
6 % of the measured times; the shown words round to 5 s, so a short track can read up to 2.5 s low
("about 15 s" for 17 s).

**Tests.** `estimate.test.ts` (the new terms, first downloads left out), `timeLeft.test.tsx` (the
pace taking over at 15 %, the two tooltips), `linkPanel.test.tsx` (the download line),
`models.test.ts` (the download note follows `downloaded`).

**Not verified.** The pace-based time left in the running app under contention (tests only); the
estimates on the processor and on a Mac; a slow connection's first download (only "699 MB" is
said, no time).

## 34. Each development checkout gets its own runs and settings

**Problem.** Every development build on the machine used the same runs folder and settings, so
one checkout's checks could open, change or delete another's runs (cycle 3, open item 6).

**Decision** (`config::data_dirs`).
- `MUSIC_ENCODER_DATA_DIR=D` puts everything in D: runs in `D/runs`, settings in
  `D/settings.json`, the engine and its tools in `D/local` (the fresh-install check uses it).
- Otherwise a debug build uses `dev-runs/<checkout>` and `dev-settings/<checkout>/settings.json`
  under the app's data folders, where `<checkout>` is the checkout folder's name (at most 40
  characters) and 8 hex digits of an FNV-1a hash of its path (lower-cased on Windows), for example
  `loop-4-78ab5de04c393cab-85a0b328`. The installed engine (`local`) stays shared: it is large and
  the same for every checkout.
- A release build is unchanged (`runs` and `settings.json` as before).
- The check scripts ask the running app for its runs folder (`__musicEncoderTest.runsDir()`)
  instead of guessing it.

**Evidence.** Rust tests for the three cases and the checkout name (unsafe characters replaced,
same path in another case gives the same id on Windows). This checkout's development build used
`…\dev.musicencoder.app\dev-runs\loop-4-78ab5de04c393cab-85a0b328` for every check of this cycle,
and the fresh installs used their own `MUSIC_ENCODER_DATA_DIR`.

## 35. One app: the first-launch setup installs play along too; sizes measured again

**Decision.** After the merge, the engine bundle's lock (the one the setup installs) has the play
along libraries: Basic Pitch's ONNX runtime, faster-whisper and CTranslate2, Deno, and no PyAV
(engine.md 20.1). The setup's size model was updated from two fresh installs of this branch's
installer (`libraries_unpacked`: the libraries take 1.72 times their download with CUDA, 3.33
times on the processor; before play along 1.70 and 3.41).

**Evidence (measured, `scripts/fresh-install-check.mjs`, each install in its own folders with
`MUSIC_ENCODER_DATA_DIR`, an empty model cache, a fresh WebView2 profile and a PATH without
Python or FFmpeg).** Generated 40 s file, then the CC BY SoundCloud link of section 22.

| | NVIDIA graphics card | Processor only |
|---|---|---|
| choice on the screen | Download 2.9 GB, about 5.1 GB on disk | Download 460 MB, about 1.4 GB on disk (said 1.5 GB before the new ratio) |
| setup, first click to done | 1.8 min | 0.9 min |
| on disk | engine 4,847 MB, FFmpeg 202, Python 66, uv 33: 5.15 GB | engine 1,131 MB, FFmpeg 202, Python 66, uv 33: 1.43 GB |
| downloads and cache left behind | none | none |
| file, dialog to mixer (with the model's first download) | 54 s (700 MB) | 43.9 s (55 MB) |
| link, Separate to mixer | 53.1 s | 57.3 s |
| chords, first time | 6.3 s in the app | 5.8 s (the installed engine's command line) |
| guitar tab, first time (Basic Pitch model) | 8.0 s in the app | 7.6 s; bass 6.8 s (command line) |
| lyrics, transcribed, first time (Whisper downloaded, 464 MB) | 18.2 s, then 4.9 s (command line) | 25.3 s, then 9.6 s (command line) |
| `av` (PyAV) installed | no | no |

The lyrics were transcribed through each install's own engine on generated speech, because the
CC track has no singing: the card says so and disables "Transcribe the singing". The check script
did not know that state; in the CUDA run it waited on a button that did nothing, and a first fix
(treating the card's "No singing was heard" note as an end) ended all three play-along steps
at once in the processor-only run, whose 0.2 s figures were therefore discarded. The script now
waits for the step before, and skips a button that stays disabled, with the card's reason. Cycle
3's play-along branch had seen the chords take 25.5 s on a fresh install; here they took 6.3 s and
5.8 s (not investigated further).

**Not verified.** A slow connection; the uninstaller (the two test installs were removed by
running it, see PROJECT_LOG); the Mac.

## 36. Find the piano and the guitar in Other (a 4-part run)

**Decision.** In the Fix panel of Other, under "Look inside", a run without a piano or a guitar
part gets "Find the piano and the guitar in Other" (`missingFinder`: offered for Other only, when
a whole-track model in the list finds one or both of the missing instruments; the engine's default
is preferred among the models that find the most). The hint under it names the model and says
each instrument becomes its own part and the other parts stay as they are. The specialists keep
their buttons ("Find the guitar in Other"), with their own hint. The old line "There is no piano
model yet" is gone. The engine side is engine.md 20.3.

When the change is done the line names what was found, from the parts the change added and their
share of the track: "Done: BS-RoFormer SW (6 stems, best quality) found the guitar (16% of the
track) and the piano (3%) in Other; each has its own part now." A part under 0.5 % of the track
is "next to nothing"; when both are, the line says so and that Undo removes them. (The first
version of this line said "the instruments it found have their own parts now" even when the new
parts were silent; found in the review below.)

**Evidence.** Tests: when the button is offered and when not (6-part run, another part, no model
that finds them), the hints, the done line in its three cases, the reducer keeping the added parts.
In the running app, the 56 s MUSDB mix separated with `htdemucs_ft`: the button and hints shown,
the change took 21.0 s from the click, the parts list then had guitar 16 % and piano 3 %, and the
line above was shown (screenshots `p1-fix-other-4part.png`, `p2-after-split.png`, scratch only).

## 37. Interface review of the merged app (cycle 4)

**Scope.** The app after merging play along, packaging, cycle 3 and this cycle's work, reviewed
with the interface-review, better-accessibility, better-layout, better-writing and better-motion
skills on the running development build (real engine, CUDA): home, progress with the time left,
mixer, Fix panel, Play along (chords, tab, lyrics, while running and done), 0.5x, export,
Settings, and 400 px wide. The fresh installs added the setup screens (CUDA and processor-only).

| severity | domain | what | fix |
|---|---|---|---|
| Medium | writing, truth | Settings and the model lists said "Downloads about 699 MB the first time it is used" for models already on the machine, and the link card never warned of a first download: the Rust `ModelInfo` dropped the engine's `downloaded` field | the field is passed on (with a Rust test); Settings now shows only the licence for a downloaded model |
| Medium | writing | After "Find the piano and the guitar in Other" the line did not name what was found, and said the same when both new parts were silent | the line names the instruments and their share, or says it found next to nothing (section 36) |
| Low | writing | "Getting the lyrics: Getting the lyrics" while the lyrics ran | the engine's words follow the job's only when they add something (`runningWords`) |
| Low | writing | Keep pitch: "(some smearing)" no longer describes the new corrector | "(drum hits may smear slightly)" |

At 400 px neither Settings nor the mixer page scrolls sideways; the setup screen passed the same
check in both fresh installs. Left as they were (low, from before this cycle): the progress line
shows the engine's own words ("Loading bs_roformer_sw on cuda"), Settings names the default model
by its id, the parts list cuts long section lists ("+1 m…") without a way to see them all, and the
playhead runs up to 50 ms ahead of the sound when the speed is not 1.00x (section 32).

**Not verified.** A screen reader (NVDA) and a keyboard-only walk of the new controls (the Fix
panel's new button is a native button in the existing group); forced colours; 200 % zoom.

## 38. What the Windows uninstaller removes (cycle 5, branch `loop-5-packaging`)

**Problem.** Cycle 4's test installs, removed with their own silent uninstallers, left the registry
key `HKCU\Software\musicencoder\Music Encoder` behind (pointing at the removed folder). Section 30
also left open what the uninstaller does with the gigabytes the app downloads after installing,
and with the user's separated tracks.

**What Tauri's uninstaller did (Tauri 2.13, read from the NSIS script it generates,
`src-tauri/target/release/nsis/x64/installer.nsi`).** The confirm page has one box, "Delete the
application data", unticked; `/DELETEAPPDATA` ticks it, also in a silent uninstall. Only when it is
ticked does the uninstaller remove the key above, and then it runs `RmDir /r` on both
`%APPDATA%\dev.musicencoder.app` and `%LOCALAPPDATA%\dev.musicencoder.app`. The first one holds the
user's library, so one unexplained box deleted the engine and every separated track together. It
never touches `~\.cache`, where the models are. Without the box, everything stays, including the key.

**Where the data is** (release build; `config::data_dirs`, `setup.rs`'s `Layout`, the engine's
`separation/weights.py`, `demucs_separator.py`, `playalong/lyrics.py`). Sizes measured on this
laptop on 2026-12-05 by listing the folders (read only), and in section 35:

| what | where | size |
|---|---|---|
| separated tracks (the library) | `%APPDATA%\dev.musicencoder.app\runs` | each run holds its parts as WAV files |
| settings | `%APPDATA%\dev.musicencoder.app\settings.json` | bytes |
| development builds' runs and settings (section 34) | `%APPDATA%\dev.musicencoder.app\dev-runs`, `dev-settings` | developers only |
| engine, Python, FFmpeg, uv, `setup.json` | `%LOCALAPPDATA%\dev.musicencoder.app` | 1.43 GB processor-only, 5.15 GB NVIDIA (section 35); 1,368 MiB here, with WebView2 |
| WebView2's data for the app's window | `%LOCALAPPDATA%\dev.musicencoder.app\EBWebView` | 101 MiB here |
| band-split models and Basic Pitch | `%USERPROFILE%\.cache\music-encoder\models` (or `$MUSIC_ENCODER_CACHE\models`) | 2,288 MiB here with all six |
| Demucs models | Hugging Face cache, `models--adefossez--HTDemucs-6s` and `-ft` | 52 and 321 MiB |
| Whisper (lyrics) | Hugging Face cache, `models--Systran--faster-whisper-small` | 464 MiB |

The Hugging Face cache is `%HF_HUB_CACHE%`, else `%HF_HOME%\hub`, else
`%USERPROFILE%\.cache\huggingface\hub`, and other programs use it too. `MUSIC_ENCODER_DATA_DIR`
moves the app's own folders for a check (section 34); the uninstaller does not follow it.

**Decision** (`app/src-tauri/windows/hooks.nsh`, `windows/English.nsh`, wired in `tauri.conf.json`
under `bundle > windows > nsis`).
- Every uninstall that is not an update removes `HKCU\Software\musicencoder\Music Encoder`, and
  `HKCU\Software\musicencoder` if it is then empty (`NSIS_HOOK_POSTUNINSTALL`). An update (`/UPDATE`,
  which a newer installer passes to the old uninstaller) still keeps it, as Tauri does.
- The box now reads **"Also delete the engine, the downloaded models (1.4 to 8.5 GB) and the
  settings"** (cycle 5 review: the settings were deleted but not named) and stays
  unticked. Ticked (or `/DELETEAPPDATA`), it deletes `%LOCALAPPDATA%\dev.musicencoder.app`,
  `settings.json`, `~\.cache\music-encoder\models` (then `~\.cache\music-encoder` if it is empty),
  and only the three Hugging Face repositories above. A `MUSIC_ENCODER_CACHE` folder is the user's
  own and is not touched. 1.4 GB is the processor-only engine without a model; 8.5 GB is the NVIDIA
  engine, its WebView2 data and every model (5.15 + 0.1 + 3.3 GB, rounded down).
- The separated tracks are deleted only after a question, asked in an interactive uninstall when
  `runs` holds at least one run: "Delete your separated tracks too?", with how many there are,
  their size, the folder, and what Yes and No do. The default button is **No**, and a silent
  answer is No. A silent (`/S`) or passive (`/P`) uninstall never asks and never deletes them,
  `/DELETEAPPDATA` or not.
- `dev-runs`, `dev-settings` and anything else left in `%APPDATA%\dev.musicencoder.app` stay; the
  folder is removed only if it ends up empty.
- So that Tauri's own block cannot delete the runs, `NSIS_HOOK_PREUNINSTALL` copies the box's state
  into its own variable and sets the template's to 0 before that block runs.

**Why.** The engine and the models are part of the program in all but name: the app put them
there, they come back with a download, and they are what makes an uninstall leave gigabytes
behind. The label now says what the box deletes and how much space it frees, so the user is told,
not left to guess, and the choice stays theirs (unticked, as in Tauri and in most Windows
uninstallers). Separated tracks are the user's work: a single box must not take them with the
engine, so they get their own question, with No as the safe default. A silent uninstall has nobody
to ask, so it keeps them even with `/DELETEAPPDATA` (a script that wants a clean slate can delete
the folder itself). The settings go with the engine because they mostly name the engine command
and the model. The Hugging Face cache is shared, so only the folders the engine itself downloaded
are deleted; another program using the same Whisper model downloads it again, nothing is lost.

**Alternatives considered.**
- *Tick the box by default.* Frees the space for people who do not read the page, but deletes a
  2.9 GB download for someone reinstalling to fix a problem. The hooks also have no place to run
  before the page is shown. Not done.
- *Change the label from the hooks file.* Tried with makensis 3.13: Tauri includes the hooks near
  the top of its script and its language file later, and when a `LangString` is defined twice the
  later one wins (warning 6030). Hence `customLanguageFiles`: a copy of Tauri's 28 English strings
  with one changed. A test (`scripts/nsisStrings.test.mjs`) reads the Tauri CLI installed in
  `node_modules` and fails if a Tauri upgrade adds a string the copy lacks, or renames a template
  name the hooks use.
- *A second box for the tracks on the same page,* or a custom page. Tauri's confirm-page functions
  cannot be hooked, and a custom template means owning Tauri's script (about 670 lines generated) across upgrades.
  NSIS's message box only has Yes and No buttons, so its text says what each one does.
- *Keep everything the app downloads in its own folder* (point `HF_HOME` and `MUSIC_ENCODER_CACHE`
  for the engine at `%LOCALAPPDATA%\dev.musicencoder.app`). The uninstaller could then delete one
  folder, but it changes the engine's behaviour and would download the models again for existing
  installs. Proposed for a later cycle, not done.

**Evidence (measured, 2026-12-05, Windows 11).**
- `npx tauri build`: builds; installer 2.36 MiB (2.33 before this branch). makensis on the generated
  script reports one warning, `LangString "choowHowToInstall" is not set`, which the stock script of
  cycle 4 (no hooks) reports too.
- Before testing, `reg query` found no `HKCU\Software\musicencoder` and no `Uninstall\Music Encoder`
  key, and no Start-menu or desktop shortcut. The real profile's app folders were listed (names,
  run counts) before and after every scenario; the lists were identical at the end.
- **A. The release installer, real profile.** Installed silently into a new scratch folder (1.8 s):
  the key, the Uninstall key and two shortcuts appear. `uninstall.exe /S`: all four removed, the
  install folder removed, `HKCU\Software\musicencoder` gone. This is the only run against the real
  profile: with `/S` the hooks delete nothing but registry keys.
- **B. The deletion paths, on a fake profile.** A copy of the same generated script with
  `!define ME_UNINSTALL_TEST_ROOT` added at its top (the release build never sets it), which points
  every folder the hooks delete into a scratch folder; for the test only, Tauri's own two `RmDir /r` lines
  were also pointed there, so a failed takeover could not delete real data and would show in the
  fake profile. The fake profile had three runs, settings, a dev run, an engine, WebView2 data,
  two band-split models, the three Hugging Face repositories, another repository, a token file and
  another program's cache folder.

| scenario | asked | deleted | kept |
|---|---|---|---|
| B1 `/S` | no | nothing | everything; registry keys and shortcuts removed |
| B2 `/S /DELETEAPPDATA` | no | engine folder, settings, both `music-encoder` models, the three repositories | runs, dev folders, other repository, token, other program's cache |
| B3 interactive, box ticked, answer No | yes: "3 separated tracks (4 MB) are in …"; No is the default button | as B2 | as B2 |
| B4 interactive, box not ticked, answer Yes | yes | the three runs | engine, models, settings, dev folders |
| B5 `/P /DELETEAPPDATA` (passive) | no | as B2 | as B2 |
| B6 `/S /UPDATE /DELETEAPPDATA` | no | nothing | everything, and the registry key (update) |
| B7 interactive, no runs, box not ticked | no question | nothing | everything |

  Each interactive run was driven with window messages and its pages captured (scratch only): the
  label fits on one line at this laptop's 200 % display scaling, the question's default button is No
  (`DLGC_DEFPUSHBUTTON` on No), each uninstaller ended with exit code 0. B6 left the key and the
  shortcuts, as an update should; they had been created by that test and were deleted by hand.
- The first interactive try failed in the test driver, not the uninstaller: the window title ends
  with a space, and clicks sent as `BM_CLICK` across processes were unreliable (one left the
  finished uninstaller showing its confirm page again, not explained). With `WM_COMMAND` clicks
  every run behaved as above.
- Tests: `scripts/nsisStrings.test.mjs` (5): the label, the guard on the runs' deletion, the copy's
  strings against the Tauri CLI's (28 of 28), the template names the hooks use, no byte order mark
  (Tauri adds one when it copies the file; two made makensis fail, found in the first build).

**Not verified.** A real deletion on a real profile (by design: other copies of the app use the
engine on this laptop); the branch that reads `HF_HOME` / `HF_HUB_CACHE` (the test variant skips
it); another Windows account; a per-machine install (the app installs per user); the "Uninstall
before installing" path of the reinstall page; how long the question takes to appear for a large
library (the fake one had 3 runs and 4 MB); a screen reader on the uninstaller; any language
other than English. macOS has no uninstaller: moving the app to the Bin leaves the engine, the
models and the library where they are; not addressed in this cycle.

## 39. A licence list of the Rust crates and npm packages, generated by the build

**Decision.** `app/scripts/licenses.mjs` (Node, no dependency) writes
`src-tauri/licenses/THIRD_PARTY_LICENSES.txt`, and the installer puts it in the app's `licenses`
folder next to the font's licence. It lists every Rust crate reached from the app through normal
dependencies for the build target (`cargo metadata --locked --filter-platform <target>`, with
`--features tauri/custom-protocol` as `tauri build` adds it; build-script and test dependencies are
left out, procedural macros are kept) and every package of `package-lock.json` not marked `dev`.
For each: name, version, declared licence, repository, and its licence, copying, notice and
copyright files from Cargo's registry or `node_modules`. Identical texts (after line endings and
trailing spaces) are printed once with every package that carries them. Packages that are not
plainly permissive, declare no licence, or carry no licence text are listed first.

It runs in the release build (`npm run licenses`, part of `beforeBuildCommand` on Windows and
macOS; the target comes from `TAURI_ENV_TARGET_TRIPLE`). With `--check` it fails when a flag is not
in `scripts/licenses-reviewed.json`, where each reviewed flag has a note, and texts missing from a
published package are added from `scripts/licenses-extra/` with the commit or package they were
copied from.

**Why generated, not committed.** It always matches the lock files of the build that ships it, a
dependency update cannot leave it stale, and a half-megabyte file does not churn in git with every
update. The cost: the release build needs Cargo's sources (it already does) and fails on a new
flag until someone reviews it, which is the point. Only `src-tauri/licenses/README.md` is
committed, so that `cargo build` finds the resource folder in a fresh checkout; it is installed
too and explains the folder.

**No way to open it from the app yet.** The file sits in the install folder next to the program,
where Windows users look for licences; a link in Settings would need a new command to open a file
and an interface review. Left for later.

**What it found (2026-12-05).** Windows (x86_64-pc-windows-msvc): 235 crates, 5 npm packages
(`@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `react`, `react-dom`, `scheduler`), 492 KiB,
9 flagged:
- **MPL-2.0** (weak copyleft): `cssparser`, `selectors`, `dtoa-short` (through `tauri-utils` and
  `dom_query`), `option-ext` (through `dirs`), and `cssparser-macros` (a procedural macro, compile
  time only). All unmodified. MPL-2.0 asks that whoever receives the program can find the source of
  those files: the list names each crate's version and repository, which is how that is met.
  `selectors` ships no licence file; the canonical text from mozilla.org is added.
- **No licence text in the package:** `alloc-stdlib` (BSD-3-Clause), `webview2-com`,
  `webview2-com-macros`, `webview2-com-sys` (MIT); the texts come from their repositories at a
  recorded commit. `webview2-com-sys` also carries Microsoft's WebView2 loader
  (`WebView2LoaderStatic.lib`, SDK 1.0.3650.58), which an MSVC build links into the program
  (`#[link(name = "WebView2LoaderStatic", kind = "static")]`): its licence is the SDK's
  BSD-3-Clause-style `LICENSE.txt`, added with the SDK's `NOTICE.txt`, both from the NuGet package.
- No GPL, LGPL or unknown licence.

macOS (aarch64-apple-darwin, generated here with `--target`, not built on a Mac): 233 crates,
518 KiB, 19 flagged: the MPL-2.0 crates and `alloc-stdlib` as above, and 13 crates of the `objc2`
family (MIT, or Zlib OR Apache-2.0 OR MIT) that ship no licence file. Their repository's
`LICENSE.md` also says the crates are derived from Apple's SDK headers and that it is unclear
whether Apple's Xcode licence allows distributing such derived works. Every Tauri app for macOS
links them; this is reported, not settled.

**Evidence.** `node scripts/licenses.mjs --check` passes for both targets; the release build ran it
and installed the file (503,396 bytes in the test install of section 38). Tests:
`scripts/licenses.test.mjs` (50: the SPDX classification with OR, AND, WITH, `/` and errors; licence
file names; normal-only walking with build, dev and target-specific edges; npm `dev` entries and
nested paths; flags; reviewed flags; one text per identical licence; the extra texts exist and name
a source). vitest now also runs `scripts/**/*.test.mjs`.

**Not verified.** Whether every listed crate ends up in the binary (the list follows the
dependency graph, so it may list more than the linker keeps, never less); the small helpers Vite
adds to the bundle (Vite is MIT; not listed); the build on a Mac; a lawyer's reading of the MPL-2.0
and Apple SDK points.

## 40. Practice at 0.5x on real recordings; drum hits kept sharp; the audio thread (cycle 5)

**Question (cycle 4 open item 1).** Section 32's pitch corrector was measured on synthetic
signals only. How does it do on real recordings at 0.5x, and does it need transient handling?
Does the audio thread keep up inside WebView2?

**Method.** `engine/eval/eval_stretch.py` with the 50 clips of the MUSDB18 7-second test sample,
each as vocals, drums, other and the full mix (200 clips, 27 minutes slowed). The app's contenders
are rendered through the practice path itself by `src/mixer/stretchEval.test.ts` (skipped unless
pointed at the clips): every clip slowed like a tape (`addResampled`, what `playbackRate` and the
export do), then corrected in 128-sample blocks at ratio 2, the delay removed. References, made
offline from the original clip: librosa's plain phase vocoder, and Rubber Band 4.0 (the R2 engine
offline and in its real-time mode, and the R3 engine), a widely used commercial-grade stretcher run
as a separate GPL program, as a yardstick only (THIRD_PARTY_NOTICES.md section 6). There is no
true "slowed recording", so each measure compares the output with the original at twice the time
and scores a perfect stretch like the original itself: a mel spectral distance (lower is
better; what smearing, warble and phasiness raise), drum hits (pre-echo in dB, 0 = no smear before
the hit; the 10 to 90 % rise of the attack as a multiple of the original's, 1 = as sharp, 2 = like a
tape at 0.5x), the voice's pitch (YIN error in cents on the frames pYIN finds voiced, its spread
over time, which shows warble, and the share off by more than 100 cents, mostly the tracker's own
octave slips), and the lag left after alignment. The first versions of two measures were wrong
and were replaced before any decision: a lag from onsets hid smearing (now the cross-correlation
of 20 ms energy envelopes), and pYIN's 10-cent grid hid small errors (now YIN on its voiced
frames).

**Results at 0.5x** (medians over clips, or over the 694 drum hits and 662 hits in mixes):

| method | spectral distance, dB: vocals / drums / other / mix | pre-echo, dB: drums / mix | attack, x original: drums / mix | voice pitch, cents: error / spread; % slips |
|---|---|---|---|---|
| tape, no correction (control) | 15.93 / 11.58 / 14.37 / 12.93 | 0.00 / 0.00 | 1.95 / 1.89 | an octave down |
| granular (before cycle 4) | 2.40 / 2.40 / 2.16 / 2.25 | 0.72 / 0.54 | 1.05 / 1.09 | 7.67 / 21.04; 14.6 |
| phase vocoder of cycle 4 | 2.32 / 2.29 / 1.60 / 1.82 | 0.41 / 0.43 | 2.00 / 1.34 | 4.68 / 17.05; 11.5 |
| **with attack splices (now)** | 2.42 / 2.30 / 1.62 / 1.83 | 1.28 / 0.53 | **1.02 / 1.25** | 4.71 / 17.72; 11.0 |
| librosa phase vocoder | 3.69 / 3.84 / 3.54 / 3.64 | -0.14 / 0.26 | 2.24 / 1.46 | 5.86 / 19.90; 13.8 |
| Rubber Band R2 | 4.78 / 4.79 / 3.95 / 4.20 | 1.57 / 0.43 | 1.29 / 1.20 | 6.24 / 19.38; 17.5 |
| Rubber Band R2 real-time | 4.26 / 4.35 / 3.72 / 3.92 | 1.40 / 0.75 | 1.25 / 1.15 | 5.84 / 19.22; 13.2 |
| Rubber Band R3 | 5.05 / 4.19 / 4.12 / 4.44 | 1.10 / 0.57 | 1.50 / 1.33 | 5.44 / 17.84; 12.1 |

Level by band, output against original (median over clips, mix): the app now -0.3 dB below
500 Hz, -0.4 dB from 0.5 to 4 kHz, -1.1 dB from 4 to 16 kHz; Rubber Band R3 -0.5, -2.1, -3.1 dB.

**What it means.**
- On real recordings the cycle 4 corrector held up: closest to the original's spectrum of all
  contenders, the most accurate and steadiest voice pitch. That Rubber Band, which is known to
  sound good, scores worse on spectral distance says the measure does not capture everything an
  ear does (Rubber Band trades exact spectra for smoothness, and it is darker above 4 kHz), so
  these numbers rank defects, they do not replace listening.
- Its one clear defect was drum hits: they rose over twice the original's time (2.00x), exactly
  as slowly as on a tape, since each overlapping frame plays the attack a little later. Two
  standard fixes were tried first and dropped: resetting the phases at a detected onset and holding
  the frame's phases through it both left the attack at 2.14 to 2.20x, and both broke the
  latency tests by treating a slow Gaussian swell as an attack.
- **Decision: attack splices** (`TransientMode "splice"`, the default). A detector runs on the
  resampled stream, which is already at the song's pitch and speed: an attack is a 64-sample
  block whose first-difference energy is 8x (9 dB) the mean of the previous 16 blocks (23 ms) and
  4x (6 dB) the block just before (a hit jumps within 1.5 ms, a swell does not), above -40 dB of
  the recent loudest and above -80 dBFS, at most one per 50 ms. Around it the output crossfades
  (equal power) to that stream itself: from 3 ms before the attack, 2 ms in, 20 ms held, 10 ms
  out, shortened when less of the stream is buffered. For that moment the listener hears the hit
  as recorded, at the right pitch, and the vocoder takes over for the ringing. Only when the stream
  is read at least 5 % faster than it plays (slowing down, or transposing up); at 1.00x, faster
  speeds and downward transposes nothing changes.
- With splices the drum attack is as sharp as the original's (1.02x, from 2.00x), and mixes
  improve (1.25x from 1.34x). The cost: pre-echo on isolated drums rises from 0.41 to 1.28 dB
  (still below Rubber Band R2's 1.57), the voice's pitch spread by 0.7 cents, the spectral distance
  by 0.1 dB on vocals. Splices happen 3.4 times per second of drums, 1.2 in mixes, 0.9 in vocals
  (consonants) and 0.7 in "other". The cost in time is the same (58 ms per second of audio in
  Node, both modes).

**Audio thread.** `scripts/audio-thread-check.mjs` plays a separated track in the running app at
1, 0.5, 0.75 and 1.5x for 15 s each and reads what WebView2 itself reports:
`AudioContext.playbackStats` (Chromium's playout statistics, present in Edge 158;
`renderCapacity` is not). Result, development build, generated 40 s track, 6 parts, splices on:
**0 underruns** at every speed, the audio clock 0.9993 to 1.0002 of the wall clock, average
output latency 69.9 ms. The corrector's delay is 49.9 / 38.8 / 27.7 ms at 0.5 / 0.75 / 1.5x.

**Tests.** `phaseVocoder.test.ts`: at ratios 2, 4/3 and 2 semitones, a tape-slowed click train
through the practice path is spliced exactly 4 times, each attack rises in under 2 ms (more than
twice as fast as without splices) and lands within 3 ms of its time, and the samples away from the
hits are identical to the plain vocoder's; no splice at ratios 1, 0.8, 1/1.5 or 1.02. The latency
tests run with splices off, since they measure the vocoder.

**Not verified.** A listening test: nobody has heard the splices, and pre-echo of 1.3 dB on
isolated drums may be audible as a soft flam on some hits; the splice may also be heard on sung
consonants (0.9 per second). Speeds other than 0.5x on real recordings. The audio thread on a
slower machine, a Mac, or with a Bluetooth output.

## 41. The playhead follows what is heard (cycle 5)

**Problem (cycle 4 review, low).** The playhead, the play-along lines and the A and B points read
the position of the audio sources. What reaches the ears is later by the output latency of the
system (WebView2 reports `outputLatency` 0.064 s on this laptop) and, away from 1.00x, by the
pitch corrector's own delay (49.9 ms at 0.5x, 38.8 ms at 0.75x, 27.7 ms at 1.5x, from
`shifterLatencyFrames`). At 0.5x the line on screen ran up to about 114 ms ahead of the sound,
enough to see a chord change before hearing it.

**Decision.** `AudioEngine.heardPosition` is the position at `currentTime - soundDelay()`, where
`soundDelay` is the reported `outputLatency` (used only when it is a number between 0 and 0.5 s,
since some runtimes report 0 or nonsense) plus the corrector's delay when it is in the path, and 0
while paused, so a paused playhead sits exactly where a seek put it. The player's animation frame
uses `heardPosition` while playing. Seeks, loops, the count-in and the end of the track keep the
sources' position, which is what they act on.

**Evidence.** `audioEngine.test.ts`: the corrector delay at 0.5x is 45 to 51 ms; a reported
`outputLatency` of 0.064 s is subtracted and a nonsense value is ignored. In the running app
(`audio-thread-check.mjs`) the snapshot reports the corrector delays above.

**Not verified.** That the Bluetooth or USB audio devices of other machines report a truthful
`outputLatency`; on this laptop the speakers' figure is the only one measured.

## 42. Plain words in the progress line, model names in Settings, every section of a part (cycle 5)

Cycle 4's review left three low findings, fixed here:
- **The engine's own words.** The progress line and the Fix panel's running line showed
  "Loading bs_roformer_sw on cuda" and "chunk 3/10". `progressWords` (in `fixes.ts`) rewrites the
  messages the engine sends: model ids become their labels ("BS-RoFormer SW"), devices become
  "the graphics card", "the processor" or "the Apple GPU", "chunk 3/10" becomes "3 of 10 pieces",
  "Wrote stems/bass.wav" becomes "saved the bass", and "Reading input with ffmpeg", which only
  repeated its stage, is dropped. Anything it does not recognise is shown as it came, so a new
  engine message is never hidden. The stage labels now use the same words: "Reading the audio",
  "Loading the model", "Saving the parts" (they said "Decoding audio", "Loading separator",
  "Writing stems"). The engine log keeps the engine's words.
- **Settings named the default model by its id.** The first option now reads "Engine default:
  BS-RoFormer SW (6 stems, best quality)" (the label from the engine's model list; "HT Demucs (6
  stems, fast)" on a machine without CUDA), and the model options no longer repeat
  the id after the label; their parts are capitalised like the parts list ("Drums, Bass, Other"),
  so "other" is never read as "a different part". About this track names the model the same way
  ("Model: BS-RoFormer SW ... on the graphics card"; it said "Separator: bs_roformer_sw on cuda").
- **Long section lists were cut off** with the rest only in a tooltip, which a keyboard or
  screen-reader user never sees. A part now shows its sections when there are at most two, else the first one and a
  "+N more" button (`aria-expanded`, `aria-controls`, a hidden " sections of the bass" in its
  name) that lists them all under the part; the timeline's spoken label lists every section. (The
  first version showed two and the button, which cut the second one off at the panel's usual
  width: section 45.)

Tests: `fixes.test.ts` (each message kind and an unknown one), `settings.test.tsx`,
`models.test.ts`, `design.test.tsx` (the parts list with five sections, the button's name and
state). `e2e-cdp.mjs` checks the Settings wording in the running app.

## 43. Keyboard and screen-reader pass (cycle 5)

**Goal (improvement-loop quality bar).** Every surface usable with the keyboard alone, and named
for a screen reader: the mixer page with Play along, a part's Fix panel, Settings, the start screen
and the engine setup screen.

**How it was checked.** NVDA is not installed on this machine and installing a screen reader
was out of scope, so `scripts/a11y-check.mjs` reads what a screen reader would be given:
Chromium's accessibility tree, through the DevTools protocol (`Accessibility.getFullAXTree`).
For each surface it checks that every control has a role and a name and no image is unnamed, then
walks the page with real Tab key presses (`Input.dispatchKeyEvent`): every stop named, visibly
focused (`:focus-visible` with an outline or a box shadow), on screen and not under the sticky
bar, the walk coming back round (no trap) and reaching every enabled control. Dialogs: Enter
opens, Escape closes, and the focus goes back to what opened them.

**Result, development build, real engine, the generated 40 s track:** all pass. Mixer page 64
named controls, 65 Tab stops; Fix panel 77 controls, 73 stops, Enter on its toggle closes it and
the toggle names the panel it opens (`aria-controls`); Settings 18 controls, 9 stops, the focus
moves in on open, Escape closes, the focus returns to the Settings button; start screen 7
controls, 6 stops. The first run failed "Fix panel: Tab reaches every enabled control" because the
model list arrives a moment after the panel opens; the check now waits for it, and the app was
not at fault. The setup screen is checked on the release build (section 45).

**Not verified.** A real screen reader (NVDA, Narrator, VoiceOver) reading the pages: what the
tree says is what they are given, but not how they phrase it or whether live regions are
announced at the right moments. Windows high contrast mode.

## 44. The bleed setting, scored on MUSDB (cycle 5)

**Question (cycle 4 open item).** Does "less bleed" take the other parts out of a part, and does
"more complete" give a part back what the others kept? Section 27 tested the arithmetic (the
parts still add up, nothing changes at 0) but not the effect on real separations.

**Method.** `engine/eval/eval_bleed.py`: the 50 clips of the MUSDB18 7-second test sample are
separated once, in process; then for each part and each amount (-1, -0.5, +0.5, +1; the app's
"less bleed 50%" is -0.5) `rework.compute_bleed` is applied and every part is scored against the
true stems. SDR as in section 23 (median over 1 s frames, median over clips). Because SDR mixes
two things the setting trades against each other, the edited part is also split per frame by
projecting it on the four true stems (one gain per stem and frame; museval fits 512-tap filters
instead): SIR is its share of its own true stem over its share of the others (higher = less
bleed), SAR is what it explains over what no stem explains (higher = fewer artefacts).

**Results** (change against 0; "better" is the clips whose SDR rose by more than 0.05 dB):

| model, part | less bleed 50%: SIR / SAR / SDR | less bleed 100%: SIR / SAR / SDR | more complete 50%: SIR / SAR / SDR | more complete 100%: SDR, better |
|---|---|---|---|---|
| BS-RoFormer SW (default), vocals | +1.88 / -0.72 / -0.61 | +3.95 / -2.24 / -1.90 | -3.16 / -0.56 / -0.96 | -2.34, 1/50 |
| BS-RoFormer SW, drums | +2.27 / -0.72 / -0.71 | +4.55 / -2.55 / -2.62 | -4.37 / -0.69 / -0.76 | -2.60, 0/50 |
| BS-RoFormer SW, bass | +1.90 / -1.11 / -0.94 | +2.11 / -3.78 / -2.91 | -2.96 / -0.45 / -0.79 | -2.34, 1/50 |
| BS-RoFormer SW, other | +0.09 / -0.26 / -0.04 | +0.18 / -0.66 / -0.43 | -0.50 / -0.01 / -0.01 | -0.38, 1/50 |
| HT Demucs 6s (CPU default), vocals | +1.88 / -0.24 / -0.07 | +5.47 / -0.96 / -0.44 | -1.15 / -0.16 / -0.36 | -1.00, 2/50 |
| HT Demucs 6s, drums | +2.30 / -0.44 / -0.30 | +5.28 / -1.27 / -1.20 | -2.98 / +0.03 / -0.25 | -1.37, 1/50 |
| HT Demucs 6s, bass | +1.94 / -0.64 / -0.43 | +2.91 / -2.65 / -2.11 | -2.38 / -0.00 / +0.09 | -0.79, 3/50 |
| HT Demucs 6s, other | +0.42 / -0.23 / -0.02 | +0.78 / -0.45 / -0.25 | -0.26 / -0.02 / +0.01 | -0.00, 2/50 |

**What it means.**
- *Less bleed works as named.* At 50% the edited part carries about 2 dB less of the other parts
  (SIR +1.9 to +2.3 dB) for vocals, drums and bass, with both models; at 100%, 2 to 5.5 dB less.
  The price is artefacts: SAR falls 0.2 to 1.1 dB at 50% and 1 to 3.8 dB at 100%, so the overall
  SDR falls. A musician hears that as a cleaner but thinner or more "watery" part. The trade is
  best at 50% and on the weaker model (HT Demucs 6s vocals: 1.9 dB less bleed for 0.24 dB of
  artefacts). On `other` it does little, since what `other` holds belongs to no single part.
- *More complete does not make a part more like its true stem* on these clips with either model:
  it takes back the part's own sound but also some of the other parts' (SIR falls 1 to 4.4 dB at
  50%), and the SDR improves on at most 3 clips in 50. It is kept because a weak separation that
  left a part thin (which MUSDB with these models rarely shows) is what it is for, and the change
  can always be undone; the hint now says what it costs.
- The SDR of the other parts barely moves at 50% (within 0.6 dB, mostly within 0.2 dB): the
  setting does not damage the parts the user did not touch.

**Change made.** The Fix panel's bleed hint said what the two ends do but not their cost. It now
reads: "Less bleed takes out sound that belongs to the other parts, and the part can sound
thinner: try 50% first. More complete takes back sound of this part they kept, along with some of
theirs. The parts always add up to the track."

**Not verified.** A listening test of the two ends; songs longer than 7 s (the setting works in
blocks, tested in section 27 to give the same result as one pass); the AAC round trip of the CLI
evaluation (here the clips go to the model as they are, so the absolute values differ slightly
from section 23's).

## 45. Interface review of cycle 5; the setup screen with the keyboard

**Review.** A fresh review (a separate agent that had not written the code, following the
interface-review, better-accessibility, better-layout, better-writing and better-motion skills,
reading the diff from `loop-4` and this cycle's screenshots) found no high finding, 2 medium and
3 low, all from this cycle's changes, all fixed:
- *Medium, writing: the plain-words pass was incomplete.* About this track still said "Separator
  bs_roformer_sw on cuda", and the stage labels said "stems" next to messages that say "parts"
  ("Writing stems - saved the bass part"). Fixed as in section 42.
- *Medium, layout: the "+N more" button cut the second section off* ("0:48-0:51, 0:53-0:..."),
  on most parts of a real song. Now one section and the button, or two sections without one.
- *Low, writing:* "the other part" for Other (now "saved Other", "sections of Other", and the
  model list keeps the parts' capitals); "try 50% first" on a slider without numbers (now "start
  halfway (less bleed, 50%)", the words shown beside the slider); the uninstaller's box deleted the
  settings without saying so (now "Also delete the engine, the downloaded models (1.4 to 8.5 GB)
  and the settings").
- Pre-existing, left: the Keep pitch explanation is only a tooltip; Tauri's own uninstaller strings
  ("Click OK to kill it").

Tests: `fixes.test.ts`, `design.test.tsx` (one section and the button, two without),
`describe.test.ts`, `models.test.ts`, `settings.test.tsx`, `nsisStrings.test.mjs`. After the
fixes, `e2e-cdp.mjs` (61) and `fix-check.mjs` on the CC BY link (40) passed, and the screenshot
of the Fix panel showed "0:48-0:51 +3 more" and the new hint.

**A second fresh review** (another new agent, same skills, the whole cycle's diff after those
fixes, and screenshots of the final code) found no high finding, 1 medium and 2 low, fixed:
- *Medium, writing:* the readable model name only appeared once Settings, "Try another model…" or
  a Fix panel had asked the engine for its model list, so the first run of a session still read
  "Model bs_roformer_sw" and "Loading the model - bs_roformer_sw, on the graphics card". The list
  is now asked for on the start screen once the engine is found (one engine call per engine
  command, while nothing runs) and when results show. `e2e-cdp.mjs` checks the About this track
  name without opening Settings: "Model BS-RoFormer SW (6 parts, best quality) on the graphics
  card".
- *Low, writing:* the engine's model labels said "stems" ("6 stems, fast", "4-stem fine-tune")
  where the app says "parts" everywhere; now "6 parts", "4-part" (engine, mock engine and tests).
  "Start halfway" read as the slider's middle, which is "As separated"; the hint now says: try
  "Less bleed, 50%" first, halfway from the middle mark towards Less bleed.
- Pre-existing, left: the progress line's live region announces every piece ("2 of 5 pieces")
  to a screen reader; the Keep pitch explanation is only a tooltip.

After these fixes on the final code: `e2e-cdp.mjs` 62 pass, `fix-check.mjs` on the CC BY link
40 pass, `a11y-check.mjs` 28 pass.

**The engine setup screen with the keyboard** (section 43's last surface). The release build,
started with new empty data, model-cache and WebView2 folders (so it shows the setup screen and
installs nothing): `a11y-check.mjs --setup-only` passes. 5 named controls, 4 Tab stops (Settings,
the selected choice of the radio group, "Download and set up", "Use an engine installed another
way"; the arrow keys move between the choices, as in any radio group), every stop visibly focused,
no trap, the choices a group with the legend "Which version to install".

## 46. Four small things left by earlier cycles (cycle 6)

- **The progress line announced every piece.** It was itself the live region, so a screen reader
  heard "Separating parts - 2 of 10 pieces", "3 of 10 pieces" and so on, many times a minute
  (section 45 left it). The visible line keeps its detail; a hidden status next to it carries the
  stage alone ("Separating parts"), so the announcement comes when the stage changes and the
  percentage stays in the progress bar's value. Test: `design.test.tsx` (one status in the panel,
  holding the stage only).
- **Keep pitch was explained only in a tooltip,** which a keyboard or touch user never sees. A
  short line under the box now says what it does in its current state, "same key at any speed" or
  "pitch follows the speed", and the box points to it with `aria-describedby` (when the corrector
  cannot start, the box points to the reason instead, as before). Test: `mixer.test.tsx`.
- **The playhead jumped forward on pause.** While playing it follows what is heard (section 41);
  on pause it took the sources' position, 64 ms ahead at 1.00x on this laptop and up to 130 ms at
  0.5x, so it moved forward by that much the moment the sound stopped, and play then resumed after
  sound the user had never heard. `AudioEngine.pause` now stops at `heardPosition`: the playhead
  stays where it was and play starts again from the last thing heard (the 64 to 130 ms that were
  still on their way are played again). Test: `audioEngine.test.ts` (paused at the heard
  position with a 64 ms output latency). Not measured by ear or on screen.
- **Tauri's own installer and uninstaller strings** ("{{product_name}} is running! Click OK to
  kill it", "Select the operation you want to perform", "Downloading WebView2 bootstrapper") are
  now in plain words in `windows/English.nsh`, whose keys are unchanged: for example "Music
  Encoder is open. Click OK to close it (a separation in progress stops), or Cancel to leave it
  open.", "Choose what to do, then click Next.", "Remove the installed version first". The
  OK/Cancel meaning was read from Tauri's template (`MessageBox MB_OKCANCEL ... IDOK kill IDCANCEL
  cancel`). `nsisStrings.test.mjs` checks every line is one whole string (a real line break would
  cut one) and that no "kill" is left. Not verified: the dialogs on screen (the installer is
  built, section 49, but these dialogs need the app open or an older version installed).

`playalong-check.mjs` assumed every track has a guitar and singing; on the generated track (the
guitar silent, no vocals) the card rightly starts on the bass and says there is no singing to
transcribe. The script now follows the part the card picks and skips the lyrics when no voice was
heard.

## 47. "More complete" dropped from the bleed setting (cycle 6)

**Question (cycle 5, section 44).** On MUSDB "more complete" never made a part closer to its true
stem, with either model. It was kept on the theory that it helps a weak separation that left a
part thin. Does it?

**Method.** `engine/eval/eval_bleed.py` now also keeps every clip's scores (`per_clip` in
`bleed.json`) and scores three groups per part: all 50 clips, the bottom quartile of that part's
SDR as separated, and the **thin** clips, where the separated part has less than 0.7 of its true
stem's energy over the clip (-1.5 dB, more than a just-noticeable change of level; the same
conclusion at 0.5 and 0.85). Both runs reproduced section 44's numbers exactly. Run by a separate
agent; the MUSDB sample and the separated parts were deleted afterwards.

**Results** (thin parts: median SDR change of the edited part, and clips gaining more than 0.5 dB):

| model, part | thin clips | less bleed 50% | more complete 50% | more complete 100% |
|---|---|---|---|---|
| BS-RoFormer SW, vocals | 4 | -0.22 (0) | +0.00 (0) | +0.00 (0) |
| BS-RoFormer SW, drums | 1 | -0.14 (0) | -0.09 (0) | -0.58 (0) |
| BS-RoFormer SW, bass | 7 | -0.00 (0) | +0.00 (0) | -0.00 (0) |
| BS-RoFormer SW, other | 10 | -0.06 (0) | -0.00 (0) | -0.00 (0) |
| HT Demucs 6s, vocals | 7 | -0.14 (0) | -0.04 (0) | -0.23 (0) |
| HT Demucs 6s, drums | 5 | -0.31 (0) | -0.03 (0) | -0.28 (0) |
| HT Demucs 6s, bass | 11 | -0.22 (0) | -0.00 (1) | -0.01 (2) |
| HT Demucs 6s, other | 26 | -0.02 (0) | +0.00 (0) | +0.00 (0) |

Over the 71 thin parts, "more complete" at 50% gains more than 0.5 dB on 1; on the 104 bottom-
quartile parts, on 1; over all 400 part-clips, on 4 (none with the default model, three of them
full parts). 100% is worse than 50% in every group. It cannot do better by design: in each
time-frequency cell it takes sound back only where the part already holds most of it
(`rework.bleed_deltas`), and a thin part is thin because its sound went to cells the other parts
hold. Where the model left a part empty (the default model's bass on 4 clips, its vocals on 1,
each 7 to 12 dB below the mix and clearly audible), it changes nothing at all.

**What does help a thin part: another model.** A redo makes the part the other model's part, so
its score can be read from the two runs: on the 35 thin vocals, drums and bass parts, the other
model gains more than 0.5 dB on 22 and loses more than 0.5 dB on 11 (the redo's effect on the
other parts was not scored). "Less bleed" keeps doing what its name says on thin parts (HT Demucs
6s: 1.1 to 2.1 dB less bleed).

**Decision.** The slider now runs one way, from "As separated" to "Less bleed" (0 to 100 %, the
mark at 50 %), and the hint says where to go for a thin part: "Takes out sound that belongs to the
other parts. The more you take, the thinner the part can sound: try 50%, the mark, first. If the
part sounds thin or has gaps, redo it with another model below." This also answers the cycle 6
review's finding that the old hint was a paragraph to decode. The engine still accepts positive
amounts (its tests and the arithmetic of section 27 are unchanged), so a change made with one in
an earlier version still applies, undoes and is named in the list of changes. This narrows item 5
of `IMPROVEMENT_LOOP.md` ("a less bleed / more complete setting") on evidence; it is reported to
Arthur in the cycle log.

**Not verified.** A listening test of either end; songs longer than 7 s; the AAC round trip.

## 48. Third interface review and an accessibility review (cycle 6)

Two fresh agents that had not written the code reviewed the whole app read-only: one with the
interface-review skill (layout, writing, interaction, motion, from the cycle 6 screenshots and the
code), one with the better-accessibility skill (WCAG 2.2 AA, from the code, the screenshots and a
headless Edge probe of the app's real CSS and markup, with forced colours emulated). Neither had a
running app or a screen reader.

**Interface review: 1 high, 8 medium, 8 low.** All fixed but one low:

| # | finding | fix |
|---|---|---|
| H | Silent parts got full-size waveforms: each part was scaled to its own loudest moment, so 3 % noise looked like a full part | every part is scaled against one shared maximum (`peaks.ts normalizeTogether`), also after a change to the parts |
| M | The butter "selection" wash sat on the keyboard row, not on the ticked parts | the wash goes to `.channel-selected`; the keyboard row gets a pencil outline |
| M | The start screen showed the engine's path and "engine default" | "Ready: separating with BS-RoFormer SW (6 parts, best quality). Change"; the path stays in Settings |
| M | Key confidence showed a raw number ("confidence 0.16") | a word from the engine's own thresholds, and the next best key, without the number |
| M | Settings showed the engine command fields to everyone | folded into "Engine command (advanced)", open only when they are needed (no engine found, an environment override, a saved command); the mock-engine example only in development builds |
| M | The bleed hint was a paragraph to decode | three short sentences, with section 47's decision |
| M | Speed and loop were a screen away from Play along | Slower, Faster, the speed and a Loop toggle in the Play along card, on the mixer's own state |
| M | The library started below the fold for a returning user | the start card drops its drawing and lead line when the library has tracks |
| M | Export ticked silent parts | parts marked not present are left out of the default selection |
| L | Search hint explained the plumbing; "Engine log (1 lines)"; "Playing the parts" while paused; a bare loop "Clear" that looked enabled; "MUSDB only" in a model name; a whole temp path in an error; dialogs bouncing in from 0.96 | reworded or fixed (the missing-file error names the file and keeps the path under Details) |
| L | Saved exports cannot be opened from the app | **open**: needs the opener plugin and a capability, cycle 7 |

**Accessibility review: 1 high, 5 medium, 6 low.** All fixed:

- **H1. Lyric lines read as one string** ("0:12WhenIfind", chord names mixed into the words). The
  words now have spaces between them, the chords above them are hidden from the accessibility tree,
  and each line button is named "0:12, When I find; chords A, Em". Writing that test found a bug:
  a chord that changes in the last half second of a line, after its last word, was drawn over that
  word instead of on the next line (`timeline.ts chordsOverLine`). Test: `playalong.test.tsx`,
  `timeline.test.ts`. (2026-12-25: a word held one chord, so of two changes over one word the
  later replaced the earlier: with words at 0 and 3 s and chords at 0, 1 and 2 s, one was lost.
  Now a word carries the change nearest its start, and every other change gets its own place in
  the line, in order of time, with no text under it. It is paler until its time comes, like the
  words, and the line's spoken name lists every chord. A change belongs to one line only.
  *Alternative:* two chords stacked over one word, which hides when the second one comes. A
  change more than 1 s after a line's last word is still not drawn in the lyrics; the chord
  strip shows it. Checked on 200 generated songs in `timeline.test.ts`, and in the browser
  preview with that example.)

  **2026-12-26.** Placement and emphasis use two times. The word keeps its sung start,
  and the chord above it changes colour at the segment's start, including edits. Using
  the word's start for both could show the chord half a second early. A chord that ends
  before the first word has its own space, so later changes cannot appear to its left.
  A supplied pickup starts the row for seeking, following and placement. Its published
  line time still determines the section heading, so a chorus pickup cannot become an
  intro. The last of simultaneous rows owns a change at their exact start.
  The one-second allowance includes its endpoint, even on the final line. A chord still
  in force at the next line can be shown again there as context.

  From `app/`, `npm test -- --maxWorkers=2 timeline.test.ts playalong.test.tsx` includes
  500 generated timelines with late entries, repeated words, changes at line starts and
  both sides of the cutoff. Against integer milliseconds, `efff4ac` missed 503 of 24,147
  eligible changes and used a different cue time for 4,496 shown changes. Now each is
  present once at its own time. This measures the placement data. In the isolated browser
  preview a saved edit lit at 5.300 s and its word at 5.400 s when seeking. During playback
  both follow the player's existing 60 ms lead and depend on when the next frame paints.
- **M1. Focus dropped to the page, silently, at every stage of a separation.** One status region,
  always on the page (`runAnnounce.ts`), says "Separating x.", "Ready: 6 parts in the mixer.",
  "Stopped." or the error's title and message, and the new screen's heading takes the focus when
  the focus was lost (never when the user put it somewhere). The error panel is no longer one big
  alert. Cancel stays focusable while cancelling (`aria-disabled`). Checked in the running app:
  after a separation of the generated file the region said "Ready: 6 parts in the mixer." and the
  focus was on the mixer's heading; for a missing file, the error's words and the error heading.
- **M2. Other buttons that were disabled or removed lost the focus.** While the work runs, Search,
  the Settings model list and buttons, Delete track, the Fix panel's Stop and Cancel use
  `aria-disabled` and stay focusable; the export moves the focus to Cancel export or its status;
  Clear returns to the search field, "Back to the album" to the album's title, Dismiss to the Fix
  panel's title.
- **M3. In high contrast the focus ring shrank to a 1 px line** (a more specific forced-colours
  rule beat `:focus-visible`). A 3 px `Highlight` ring is restated last in that block.
- **M4. The export announced every percent.** Only the step is in the live region; the percent is
  shown and is in the progress bar.
- **M5. Short windows** (zoomed in, a phone on its side): under 500 px of height the top bar
  scrolls away, the scroll padding follows, and dialogs keep at least 60 % of the height and scroll
  as a whole.
- **Lows:** one always-present status for the search ("12 songs found for “x”", "Nothing found for
  “x”"); Keep pitch's line moved out of its label (it was read twice and changed the box's name);
  "Set it up" and "Change" have names that start with the visible words; the arrows, Enter and
  Escape act on the mixer only when the focus is in it or on the page; the current chord and the
  current line of the lists keep a frame in high contrast; pressed toggles (presets, Loop,
  Original, M, S) are also underlined in pencil, since the pastel wash alone is under 3:1.

Tests: `runAnnounce.test.ts`, `shortcuts.test.ts`, `linkPanel.test.tsx`, `settings.test.tsx`,
`playalong.test.tsx`, `timeline.test.ts`, `peaks.test.ts`, `describe.test.ts`,
`exportFlow.test.ts`, `fixPanel.test.tsx`, and a Rust test for the missing-file message.

**Not verified:** a real screen reader (NVDA, Narrator) and when it reads the regions; a real
Windows contrast theme (only Chromium's emulation was used by the review); real zoom at 400 %.

**Confirming reviews, round 2** (two new agents, same skills, read-only, after the fixes above).
Interface: 0 high, 2 medium, 7 low; 15 of the 17 earlier findings confirmed fixed, #7 half fixed,
#16 open. Accessibility: 0 high, 1 medium, 6 low; every earlier finding confirmed fixed, M2 only
"mostly". Fixed after it:

- **The Play along header broke at 400 px** (the new speed and loop buttons squeezed the heading
  to "Pl / ay"): the header now wraps, the transport going under the heading.
- **The Loop button in Play along could not be used** until A and B were set in the mixer, and the
  reason was only in a tooltip on a disabled button: Set A and Set B are now in the card too, and
  while no loop is set a line in view says "Set A, then B, to loop a passage."; the Loop buttons
  (card and mixer) stay focusable and point to that line, or to the two loop times.
- **Buttons that disable or remove themselves still dropped the focus**: the export now returns
  the focus to the button that started it when it ends (cancelled, closed without saving, done or
  failed); Clear loop, transpose at plus or minus 12, Slower and Faster at their ends and the
  setup screen's Cancel use `aria-disabled`; Select none gives the focus to the mixer's title.
- Lows: `aria-disabled` buttons no longer lift on hover and press; the Play along speed is a plain
  span (an `<output>` also spoke at every step of the mixer's slider), its buttons say the new
  speed once; when the error's or the progress panel's heading takes the focus, the status region
  does not repeat it; the loading panel no longer reads every decoded part; the scrolling lyric
  and chord lists leave room for the focus ring.
- Left for cycle 7 (low): "Show in folder" after an export (#16); the single-instrument searches
  offered on every part; the export's "In the mix" listing parts that were not detected, and its
  format option cut off; the key line's words ("likely" and "probably" hard to rank); the library
  as a scroll box inside the page; run warnings that are status regions mounted with their text;
  the export status focused while the parts are saved (it is the live region too).

**Round 3** (two more new agents, same skills, read-only). Interface: **0 high, 0 medium**, 5 low;
both round-2 mediums confirmed fixed. Accessibility: **0 high, 1 medium**, 6 low; every round-2
fix confirmed, no aria-disabled control still acts, no region read twice; the medium was two
places round 2 missed. Fixed after it:

- **Clear solo** went away with the focus on it, and so did **Stop and Dismiss** when they show in
  the mixer (Fix panel closed): the focus now goes to the mixer's title, and the mixer gives it
  its title whenever a change ends or takes away the part whose panel was open and the focus fell
  to the page.
- Lows: Play along's Stop stays focusable while it stops; a ghost button that cannot be pressed
  keeps its dashed outline with `aria-disabled` too, and such buttons are GrayText in high
  contrast; a lookup that fails after a song was picked from a list gives the focus back to the
  search field; a card that ends its lookup takes the focus only if the user has not moved on;
  an export error is not an alert inside the live status (read once); the Play along card shows
  where A and B are ("A 0:02.0 · B not set") in a status line; the search field lets its button
  go under it at narrow widths; the app's own file errors say "A file could not be read or
  written" with what to check, instead of "Something went wrong"; the error hints that send to the
  extra engine options say they are under Engine command.
- Left (low): the Play along header is not sticky, so the speed buttons are a screen above the
  lyrics (Space, `[`, `]` and `L` work from anywhere); the waveforms right after an undo were seen
  blank in one screenshot, probably mid-swap (not reproduced).

**Round 4** (accessibility only, a new agent: interface had no medium left after round 3).
**0 high, 1 medium**, 2 low; round 3's medium confirmed fixed, including under React's
StrictMode. The medium was new, a width no round had tried: **at 320 CSS px** (a 1280 px window at
400 % zoom) **the M button covered each part's name** in the mixer, because the volume's value and
Fix share the name's columns. Fixed, and checked in the running app at 320 and 400 px
(`screenshots/cycle6/r4`): under 420 px the name has a line of its own, then M, S and the volume
slider, then its value and Fix, then the waveform. Looking at it there also found the top bar's
buttons and the open Fix panel's long buttons ("Find the guitar in the drums") pushing the page
sideways at 320 px: the bar's padding narrows and its buttons wrap, the panel's button labels and
bleed scale wrap; no sideways scroll is left on the mixer with the Fix panel open.
Lows fixed: the mixer gives its title the focus only when the control the user was on there went
away (a click on the Play along strips also leaves the focus on the page, and the page must not
scroll back to the mixer); a change the user stops says "Stopped.", as a stopped separation does.

**Round 5** (one new agent, interface and accessibility together). Round 4's medium confirmed
fixed. **1 high, 1 medium**, 2 low, all at 320 px in places round 4 had not reached: a found
link's card put its picture beside the words, which had 0 to 41 px (in the "Open a track"
dialog the title was clipped and the button read "Separate this tra"), and search results printed
the length over the artist; long button labels did not wrap ("Save 5 parts to a folder…" pushed
the Export dialog sideways). Fixed: under 480 px a card's picture goes above its words and a
result drops its cover and puts its length under its words; under 420 px every button label
wraps, the page's and the cards' margins narrow, the open track's name takes its own line instead
of "My…", a part's times wrap; dialogs are sized as a share of the window without its scrollbar.
`scripts/narrow-check.mjs` now checks, in the running app at 320 px, the start screen, a found
link's card, search results, the mixer page and the Export dialog: no sideways scroll, nothing
past the edge, no clipped text in a card or dialog (all pass; `screenshots/cycle6/r5-narrow`).
The reviewer also noted that the browser preview (`?preview=`, development only) crashes: its
stand-in lacks the library, search, link and Play along commands (left for cycle 7).

**Round 6** (one new agent, interface and accessibility; its first run failed on an API error
before reporting and was started again). Round 5's findings confirmed fixed, and every surface not
yet tried at 320 px fits (engine setup, progress and error panels, an export in progress, album
lists, the library, Settings and the confirm dialogs, Play along while working and failed).
**1 high, 0 medium**, 4 low. The high: "Choose another upload" in a found track's card kept each
upload's radio, picture and words side by side, leaving the words about 60 px; a channel name with
no spaces widened the page, or was cut off in the "Open a track" dialog, which opens that list by
itself when the match is weak. Fixed under 480 px: the uploads drop their picture and long names
break. Lows fixed: the drawn paper behind a tall card, turned a little, no longer scrolls the page
sideways (clipped under 420 px); lyric lines put their time above the words under 420 px and long
words break. Left (low): Settings' model choice cut off at 320 px, like the export's format
option; on a failed engine setup the steps come after the buttons. `narrow-check.mjs` now also
picks a search result and opens its other uploads, on the start screen and in the dialog, and
checks nothing reaches past the dialog's edge (all 7 pass; `screenshots/cycle6/r6-narrow`; the
real uploads had spaced names, so the no-space case is covered by the CSS rule, not by the run).

**Round 7** (one new agent, interface and accessibility). Round 6's high confirmed fixed. **0 high,
1 medium**, 3 low. The medium was round 6's own lyric fix: its narrow rule had the same weight as
the plain `.lyric-words` rule that comes later in the file, so it never applied, and at 320 px a
line's time was drawn over its first chord or word. Fixed (the narrow rules name `.lyric-list`
too), and `narrow-check.mjs` now places the app's markup for a line with chords and one without on
the page at 320 px and checks the time clears the words and the lines' words start at the same
place; with the old rule put back in the page, that check fails (words at 184 and 224 px). Low
fixed: a 760 px rule for the Fix panel's groups that a later rule always overrode, removed. Left
(low): the "Choose another upload" words have about 115 px inside the dialog at 320 px (they wrap,
nothing is cut); the Settings model list saves on every arrow key in a closed list.

**Round 8** (one new agent, interface and accessibility, at 719dca7). Round 7's medium confirmed
fixed. **0 high, 0 medium**, 3 low. It repeated round 7's method over both stylesheets in build
order (every narrow media rule against the later rules that set the same property): two more
narrow rules were silently overridden, the Fix row's indent under 520 px and the Fix panel's
padding under 420 px (the panel lost about 44 px of its 180 at 320 px). Fixed after the review
(more specific selectors; measured in the running app at 320 px: indent 8 px, panel padding 16 and
12 px, no sideways scroll; `screenshots/cycle6/r8-fix-panel-320.png`). Left (low): "Now" and
"Next" can wrap apart from their chords at 320 px.

**Stop condition.** Round 8 is a fresh review, by an agent that had not written the code, of the
whole app for both interface and accessibility, and it found no high and no medium issue. The two
low fixes made after it are CSS under 520 px and were checked in the running app.

## 49. Release build (cycle 6)

`npx tauri build` on the final commit (it regenerates the licence list first): builds; the NSIS
installer is 2.37 MiB (2,482,081 bytes), with the reworded strings of section 46 compiled in
(`windows/English.nsh`, checked by `nsisStrings.test.mjs`). Not run this cycle: installing it and
walking the installer and uninstaller dialogs on screen (the reworded ones need the app open or
an older version installed), and the release exe itself (the dev build ran every check).

## 50. Toolshed v0.2: fast, and the same look (2026-12-06, branch `v0.2`)

Arthur used v0.1.1 on his Apple Silicon Mac: he liked the look, the onboarding and song finding,
but playback sounded grainy and a little slow (the original recording too), the app grew slow
and laggy, the tab view lagged, and a button near the bottom of the window "broke everything".
A diagnosis (T3 thread `9c5cc85c`) gave 15 items, which he approved with two changes: keep the
look exactly, and show "About this track" as pills. This section is what was done, how it was
measured, and what only a Mac can confirm.

### 50.1 The 15 items

1. **Audio at the device's own rate.** v0.1 forced a 44.1 kHz AudioContext; on a device at
   48 kHz the browser then resampled the whole output with linear interpolation, and the pitch
   corrector sat in the chain even at 1.00x. Now the context runs at the device's rate, the
   stems arrive already converted to it, and at 1.00x with no transpose only gains stand between
   the stems and the speakers; the corrector crossfades in (20 ms) when a speed or a transpose
   needs it, and out again. The offline check (50.3) found and fixed two more faults: sources
   started at a fractional frame (0.025 s = frame 1102.5), so Chromium interpolated every part
   linearly all the way through, and gains set while stopped were smoothed into the first notes.
2. **The processor started early, the app's own WAV reader.** The pitch corrector's worklet is
   loaded and built with the engine, not at the first speed change. A new Rust crate,
   `toolshed-pcm` (no dependencies, MIT, built at opt-level 3), reads each stem WAV, resamples it
   to the device's rate with a polyphase Kaiser windowed-sinc filter (64 taps, over 85 dB SNR)
   and computes the waveform peaks, one thread per channel; `read_stem_pcm` hands the ready block
   to the webview. 20 s of one channel, 44.1 to 48 kHz, takes 12.9 ms in release. The browser
   preview uses a TypeScript port of the same filter; both are pinned to the same golden samples
   (`resample.golden.json`, within 2e-6).
3. **Only moving parts redraw.** The mixer, the player bar and Play along are memoised and no
   longer re-render on every frame. The playhead lives outside React state (`playhead.ts`); the
   waveforms' played shade, the seek line, the chord strip and the tab follow it directly, and the
   time re-renders once a second. DOM changes while playing: 3,908 per second to 52 (50.2).
4. **No live SVG filters; the bottom-of-window bug.** Every card, button loop and icon was drawn
   straight and bent by an SVG filter (feTurbulence + feDisplacementMap) on each repaint, and
   WebKit runs those on the CPU over the whole outlined area. Now the same noise moves the
   outline's own points once (`turbulence.ts` ports the specification's feTurbulence: every pixel
   within 2/255 of Chromium's filter, pinned in a test; `wobble.ts`, `sketcher.ts`,
   `wobbleSvg.tsx`), and the two paper textures are drawn once into bitmaps. Side by side in Edge
   and WebKit the look is the same (`app/screenshots/v0.2/cmp-buttons.png`, `wk-cmp.png`). The
   "breaks near the bottom" bug was **not reproduced** on Windows or in Playwright's WebKit. The
   likely causes, all removed: the live filter over the play-along card, which grows to
   thousands of pixels tall once the tab and lyrics are open, so any change inside it re-filtered
   megapixels; "Get the lyrics" silently starting a 486 MB model download when lrclib.net had
   nothing (item 5); and the whole app re-rendering on every frame (item 3). Only Arthur's Mac
   can confirm it is gone.
5. **Bottom-of-window traps.** Before the first transcription the app asks, with the size ("a
   one-time download of about 486 MB"), instead of downloading (`speech_model_ready` looks for
   the pinned faster-whisper snapshot where huggingface_hub would). "Copy the tab as text" falls
   back to a hidden textarea when the clipboard API is missing or refused, as on some WKWebView
   builds, and gives the focus back. A click on a lyric line or a chord no longer takes the focus,
   so Space stays play/pause.
6. **The tab on a canvas** (`tabCanvas.ts`), drawn in one pass with the same sizes, colours and
   overlap rule as v0.1's DOM tab, which re-rendered thousands of elements a second.
7. **A docked player bar** (`PlayerBar.tsx`), sticky at the bottom of the window once a track is
   open: back to start, play/pause, -10/+10 s, the time, the seek line with the loop on it,
   slower/speed/faster, A, B, Loop and Clear, Original. It replaces the two transports (mixer and
   play along) that scrolled away. Shortcuts: Space, ← and → (10 s), - and +, [ ] and L for the
   loop, O for the original, M, S, ↑ and ↓ for the rows.
8. **Chord diagrams and smooth lyrics.** One shape for each of the 24 major and minor chords the
   engine names (`chordShapes.ts`: open where there is one, else the E- or A-shape barre),
   written for this project; a test plays each shape and checks it gives exactly the chord's
   notes, root in the bass, inside four frets (THIRD_PARTY_NOTICES.md records how they were
   made). The lyrics show the chords over the words, scroll smoothly line to line, and keep
   following after a click; the wheel or a finger turns following off. Sections in a guitarist's
   order: chords, lyrics, tab.
9. **Backing chips that apply at once.** The presets and one chip per part (ticked and in the
   part's colour when heard, struck out when not) replace the row checkboxes and "Only these".
10. **About this track as pills**: the key ("probably" when the engine is unsure), tempo and
    length, then one pill per part with its share, and "No piano" for a part not heard. The
    sentence, loudness, peak, sample rate, model and timelines are behind Details. A key or tempo
    not found says so, never a guess.
11. **"You hear the parts" removed**, with the selection it described. When Original plays, a
    note above the chips says what is heard (50.4).
12. **Toolshed everywhere**: window, top bar, `index.html`, `productName`, the installer
    (`Toolshed_0.2.0_x64-setup.exe`), the macOS bundle (`Toolshed.app`, `.dmg`), the READMEs and
    the release notes. The identifier stays `dev.musicencoder.app`, so every data folder (tracks,
    settings, the engine) carries over. On Windows the installer first uninstalls an install
    under the old name, silently and in place (`NSIS_HOOK_PREINSTALL`; a silent uninstall never
    deletes app data); `scripts/migrate-check.mjs` runs the hook for real against a fake old
    install (all pass). Version 0.2.0 in `tauri.conf.json`, `package.json`, `package-lock.json`,
    `Cargo.toml` and `Cargo.lock` (`identity.test.ts`); the engine keeps 0.1.0, as it did not
    change.
13. **The logo**: a wrench crossed with a music note, drawn the Pastel Hand-Drawn way (pencil
    lines, peach and lavender washes laid off them, the wobble, a band of paper where the note
    crosses the wrench). One drawing (`Logo.tsx`) is the top-bar mark and, on a paper tile, the
    icon source (`src-tauri/icons/icon-source.svg`, kept equal to the drawing by a test), from
    which `npx tauri icon` made the PNG, ICO and ICNS files.
14. **A lighter start**: the start screen lists the engine's models five seconds after launch, not
    at once (listing them starts Python, which competed with the window's first seconds); the
    original mix is read only when listened to; button washes snap instead of bouncing.
15. **A gentle limiter** on the master (a WaveShaper: identity below -0.45 dBFS, peaks above it
    rounded off) and **instant loop changes**: a seek, a loop change, a changed part or a switch
    to the original hands over from the old sources to the new ones at one scheduled instant.

**The guitarist pass** (open a track, build a backing track, loop a hard passage at 0.7x, play
along): the mixer's speed slider duplicated the bar's steps, so it went (Keep pitch stays, with
transpose); the play-along intro, the empty sections and the tab's draft warning say the same in
about half the words.

### 50.2 Measured before and after

Same script (`scripts/perf-check.mjs`), same mock track (180 s, six parts), the release build
with test hooks (`VITE_TEST_HOOKS=1 npx tauri build --no-bundle`), on this Windows machine
(WebView2, display scale 2, 5 s of playback with the mixer in view). "4x" is Chrome DevTools' CPU
throttle. Before is v0.1.1 with only the test-hooks switch (`testHooks.ts`) added, built the
same way.

| desktop app (WebView2) | v0.1.1 | v0.2 |
|---|---|---|
| open a track (1x) | 5,698 / 5,432 ms | 3,466-3,749 ms |
| open a track (4x) | 7,721 ms | 4,018-4,143 ms |
| main thread while playing (1x) | 203-210 ms/s | 35-37 ms/s |
| layouts while playing (1x) | 50.7 /s | 2 /s |
| DOM changes while playing | 3,908 /s | 52 /s |
| frames, longest gap (4x) | 44.8 fps, 297 ms | 103.6 fps, 11 ms |
| click to painted frame, median (1x) | 13 / 15 ms | 14 / 17 / 15 ms |
| click to painted frame, median (4x) | 100 ms | 77 / 78 ms |
| play/pause to frame (4x) | 70 ms | 18-19 ms |
| window shell painted (1x) | 70 / 40 ms | 90 / 66 / 367 ms |

In the browser preview (headless Edge, the TypeScript resampler; taken before the click fix of
50.4): mixer 53.9 to 103.3 fps at 1x and 31.9 to 103.3 at 4x; main thread 367 to 162 ms/s;
script 138 to 52 ms/s; layouts 50.3 to 2 per second; DOM changes 4,155 to 116 per second; clicks
23 to 16 ms (1x). The tab and tab-text views moved the same way. The preview's track open is
slower (2.8 to 10.2 s) only because v0.1 forced a 44.1 kHz context and the TypeScript resampler
now converts to 48 kHz; the desktop app does that in Rust (above).

**Startup.** The launch no longer calls `engine_models` (in v0.1 it started Python in the first
second). The window's own first paint is not faster on this machine: the shell paints in
66-90 ms (one run 367 ms) against 40-70 ms, inside the run-to-run noise but probably 20 ms more,
the cost of drawing the outlines once at launch (item 4). Track open, where the waiting was, is
1.5-2 s faster.

**Bundle** (gzip as `gzip -c` counts it): JS 445.4 kB (134.4 kB) to 466.0 kB (143.0 kB); CSS
58.5 kB (11.7 kB) to 59.2 kB (11.9 kB); the pitch corrector worklet 12.6 to 10.9 kB. The +20 kB
of JS are the outline drawing (turbulence, wobble, sketcher), the canvas tab, the chord shapes
and the player bar. The installer is 2.40 MiB (2.37 MiB in section 49).

### 50.3 Audio correctness

`scripts/audio-check.mjs` renders the real mixer graph (limiter in, corrector out at 1.00x) in an
OfflineAudioContext, 12 s of six float stems, and `audio-compare.py` compares it with the stems:

| context | v0.2 |
|---|---|
| 44.1 kHz, from the start, gain 0.4 | max error 3.4e-7, SNR 121.0 dB (sample-exact to float rounding) |
| 44.1 kHz, after a seek to 7.123457 s | 3.1e-7, 120.7 dB |
| 48 kHz, against scipy `resample_poly` (256 taps a phase) | 101.0 dB up to 20 kHz |
| 48 kHz, after a seek | 106.9 dB up to 20 kHz |
| 44.1 kHz, full gain (sum peaks at 1.97) | output peak 1.0000; below the limiter's threshold, error 3.3e-7 |

Before the fix (the fractional start of item 1): 18 dB. At 48 kHz the full-band figure is lower
(41.9 dB) because the mock stems carry energy at 20-22.05 kHz, which the converter removes by
design. The mix export equals the sum of the stems to 1.4e-7 in the end-to-end run below.
Separation itself did not change: the engine is untouched apart from its README and package
description, and its 237 tests pass.

### 50.4 Clicks, the export, and the interface review

**Clicks.** The first desktop measure of v0.2 had clicks at 20-23 ms against 13-15 in v0.1.1.
Hiding the canvases changed nothing; a trace showed a frame held back after each click. The cause
was the button wash's animated transform on hover and press, which repainted the textured wash
for a frame: it now snaps (only its colour fades), as the stylesheet already said it did. Two
forced layouts went too: the seek line read its width on every frame (now a ResizeObserver keeps
it) and the outline sketcher read and wrote one element at a time (now every read, then every
write; `sketcher.test.ts`). Result: 14-17 ms, and 77 ms at 4x against 100.

**Export.** On a device at another rate than the files, "Save mix" reads the parts again at their
own rate; for that second the dialog showed nothing and the button could be pressed again. It now
says "Reading the parts…" at once, and a cancel during the read stops it. Found by the desktop
end-to-end run.

**Interface review** (one fresh agent, the `interface-review` skill, at 301ba5e): no high, three
medium, five low. Fixed: the speed is said in a live region however it changes (v0.1's play-along
speed did, the bar did not); "Transcribe the singing" moves focus to the download question, "Not
now" returns it to the Lyrics heading, and answering no longer folds "Other lyrics"; with Original
on, the note says what plays (the original, or every part at full volume when an older run kept
none) and sits above the chips. Lows fixed: -10 s, +10 s, A and B have names that start with
their text; the chord diagram's fret number is 12 px. One medium older than this branch, fixed
too: with the seek line focused, an arrow key moved 10 ms (its pointer step); it now moves 10 s
like the arrows anywhere else (checked in the preview: 0, 10, 20, 10 s; End to the end). Each fix
was checked live in the preview. Left (low): "A" and "B" are short visible labels and the "Set A,
then B" hint is hidden under 900 px; the speed value is a button styled as text; the bar stays
sticky in windows under 500 px tall; with focus on the page body ↑ and ↓ move the mixer row
rather than scroll (older); `.seek-list` hover is not limited to hover devices (older).

### 50.5 Verification

- `uv run pytest` (engine): 237 passed (run with `--basetemp` in a scratch folder: pytest could
  not open `%TEMP%\pytest-of-Main`, as on 2026-12-04).
- `npx vitest run` (app): 531 passed, 1 skipped; `tsc --noEmit` clean. New tests cover each
  change: the resampler (golden samples), limiter, start offsets, playhead, canvas tab, chord
  shapes, player bar, chips, pills, the outline drawing and sketcher, the logo and icon source,
  the name and version, the speech-model question, the copy fallback, the seek keys.
- `cargo test` (workspace): 100 passed; `cargo clippy --workspace --all-targets -D warnings`
  clean; `toolshed-pcm` checks for `aarch64-apple-darwin`.
- `scripts/nsisStrings.test.mjs` (7 passed) and `scripts/migrate-check.mjs` (all pass).
- `npx tauri build`: builds `Toolshed_0.2.0_x64-setup.exe` (2.40 MiB); the test hooks are not in
  its bundle.
- End to end, the release app with test hooks, real engine:
  - a generated file (`synth.band_mix`, 60 s, MP4): `e2e-cdp.mjs` 60 checks pass (separation
    33 s on the processor; the mix export equals the stems' sum; 16-bit, 0.5x and 0.8x exports).
    Two fail by design in a release build: "development-only models are labelled" and the `/src`
    import of the resampling comparison, both development-only. `playalong-check.mjs` all pass
    (30 chord segments, key C major, 149 bass notes; at 1x, 0.5x and in an A-B loop the chord,
    tab and lyric line match the player's time; reduced motion keeps the tab page still);
  - a Creative Commons track from a link (SoundCloud, "Rainy Day", marked Creative Commons
    attribution by its uploader): `practice-check.mjs`
    all pass (link to mixer 59 s, 141 s track, chips by click and keyboard against the audio
    graph's gains, the loop, 0.5x and a transpose, an export transposed +12). The download and its run were
    deleted after.
- Screenshots: `app/screenshots/v0.2/` (not in git).

### 50.6 What only a Mac can confirm

- That playback is no longer grainy or slow on Arthur's Mac: WKWebView's AudioContext at the
  device's own rate, with the stems converted to it (`AudioContext.sampleRate` is read, never
  assumed, but WKWebView was not run).
- That the "breaks near the bottom" bug is gone (it was never reproduced here).
- How fast WebKit draws the app: Playwright's WebKit on Windows (software compositing) went from
  2.7 to 7.1 fps and clicks from 494 to 154 ms with the outlines precomputed, and removing them
  altogether measured the same, so the filters were the cost there; a Mac's GPU compositing is
  not represented.
- The copy fallback on a WKWebView that refuses the clipboard API.
- `Toolshed.app`, the `.icns` icon and the `.dmg`. On a Mac nothing uninstalls `Music
  Encoder.app`: the data carries over (same identifier), but the old app has to be put in the Bin
  by hand, and the README says so, with the `xattr` line for `/Applications/Toolshed.app`.

## 51. Toolshed v0.3: quality of life (2026-12-07, branch `v0.3`)

Arthur used v0.2 on his Mac: the sound "perfect", no freezes, "super smooth", the look kept; "actually
super useful". His list for this round (`next-round.md`, 2026-12-07) is quality of life: three bugs
from testing, five features, polish and cuts, no engine speed or footprint work. Dark mode is
deferred to v0.4. This section is what was done, what was left out and why, how it was measured,
and what only a Mac can confirm. The engine side (key, chords, word times, sections) is in
`engine.md` section 22.

### 51.1 The items

**Bugs from testing**

1. **"Up to 5 min" on a Mac.** The estimate knew only "cuda" and "cpu", so an Apple GPU ("mps")
   fell back to the processor's pace and said about 20 min for a 4:45 song. It now knows "mps"
   (from Settings, the latest run or the engine's accelerator). BS-RoFormer SW there says "up to
   5 min" (longer for a song over 5 min) until the Mac has runs of its own, then its own time; HT
   Demucs 6, never timed on a Mac, says no time rather than a made-up one (`estimate.test.ts`).
2. **The key from the pitched parts; "Key unclear".** The key was read from the whole mix, which on
   dense distorted songs is too flat for any key ("Key not found (no pitched notes)"). It is now
   read from every part but the drums and the vocals, summed, and from the mix only when there are
   none or they are flat too; when that still finds nothing, the chords find the key whose chords
   cover most of the chord line. About this track says "Key unclear" when neither finds one, and
   "from the chords" when only the chords did. A generated dense distorted band in E minor gives no
   key from the mix and E minor from the parts (`engine.md` 22.1).
3. **Chords over the right words.** LRC lyrics time lines only; the app spread a line's words
   evenly, so a chord could sit a word or two off. The engine now times the words of synced lines
   from the vocal part (voiced spans shared by syllables, snapped to onsets): on generated singing
   the median word-start error falls from 0.955 s to 0.009 s clean, 0.012 s with 15 % bleed, 0.122 s
   with 30 % (`eval/eval_wordtimes.py`). Without word times the app spreads words by syllables, and
   a change in the gap after a line no longer lands on its last word (`engine.md` 22.3, which has
   the rule and numbers that replaced these on 2026-12-25).

**Features**

4. **Metronome** in the Practice card. A short 880 Hz tick on each of the run's beat times (the
   beats the tempo was measured from, or the chords'), scheduled 200 ms ahead on the audio clock.
   It follows the speed, the A-B loop (every time round), the pitch corrector's delay, and forgets
   what it scheduled on any seek, pause or change; the switch is kept across tracks. Unit tests
   place the ticks on the beat times (`practice.test.ts`, `audioEngine.test.ts`);
   `practice-check.mjs` checks in the running app that the box turns it on and that clicks are
   scheduled while it plays.
5. **Two-model picker with gauges** (Settings, and "Separate the whole track with…"): BS-RoFormer SW
   ("Slower but better.", Speed 1/5, Quality 5/5, 42 s for a 3-min song on an RTX 4050, "up to
   5 min on a Mac") and HT Demucs 6 ("Quick backing tracks; weak on single instruments.", 5/5 and
   2/5, 6.5 s), as radio cards; this computer's own time once it has runs. A saved model the picker
   no longer offers is named, with none checked, until another is picked; picking the engine's
   default saves no choice.
6. **Smarter chords**, with no cap on how fast they change: a slightly stronger key prior (0.06),
   the key from the chord line when the parts gave none, and power chords (a run of 2+ beats whose
   third is nearly absent becomes "5", drawn and named E5; 12 new shapes written for the project).
   On the generated eval (10 songs a set): no-key triads 0.967 to 0.975, power chords named 0.00 to
   0.25 (roots 0.98 as before), 1- and 2-beat changes unchanged, sevenths 0.961 to 0.947 and 15 %
   bleed 0.980 to 0.971, the cost of the power-chord rule (`engine.md` 22.2). Tighter alignment with
   the lyrics is item 3.
7. **Sections: verse, chorus and the rest.** No structure model (allin1's weights are CC BY-NC-SA):
   synced lyrics give the chorus (the lines that come back, in blocks cut at stanza gaps); the
   vocal part gives the intro, instrumentals and the outro (8 dB under the sung level, since a
   separated vocal part still hears the band); the chords tell a bridge from a verse; edges sit on
   bar lines. Without timed lyrics or a chorus that comes back, nothing is shown. In Play along a
   row of sections sits above the chords: the name plays from there, the loop button sets the A-B
   loop to it (again: off), named with its times so the choruses are told apart; lyric lines that
   open a section carry its name.
   Tested on 9 generated songs (`eval/eval_sections.py`, `eval/results/sections-2026-12-07.json`):

   | | shown | accuracy, median (min) | section starts within a beat |
   |---|---|---|---|
   | synced lyrics, clean | 9/9 | 0.989 (0.850) | 0.875 median, 0.892 mean |
   | synced lyrics, 15 % bleed | 9/9 | 0.989 (0.850) | 0.875, 0.892 |
   | no lyrics | 0/9 (by design) | | |
   | instrumental | 0/9 (by design) | | |

   Instrumental breaks found 3 of 3; bridges named 1 of 3 clean, 2 of 3 with bleed (the generator
   draws every section's chords from the same six, so its bridges share the verse's chords; real
   bridges usually do not, but that is untested). A sound-only path (no lyrics) said something on
   4 of 9 with 0.286 of starts found and 0.771 accuracy, and was left out: "stay quiet rather than
   guess wrong". **Not tested on real songs**: there is no labelled set of real songs with synced
   lyrics in the project, and none can be committed.
8. **One Fix menu in the top bar**: less bleed in a part, redo a part with the other 6-part model,
   pull guitar or piano out of Other, compare with the original (also on O), the changes made, and
   separating the whole track with the other model. Each repair opens a dialog with a part picker;
   its start, end or failure is announced inside the dialog, the focus goes to Stop while it runs,
   to the dialog's title when it ends, and back to Fix when it closes. The per-row Fix buttons,
   "Try another model…" and the Fix panel are gone.

**Polish**

9. **Library | New track**: one drawn pill split by a pencil line. Library (shelf icon) opens the
   tracks already separated, with a find field of its own; New track (plus) opens the search and
   link field, focused, with the file button.
10. **Play along cleanup**: Chords first, Tab marked Beta; lyrics looked up on lrclib.net by
    themselves for a track with an artist and a title (artist, title and length sent, as before;
    never a transcription, never moving the focus), with Artist and Title behind "Wrong lyrics?"
    (in view for an unnamed dropped file); the header blurb gone; the standard-tuning note behind
    an (i) by the key. Diagrams, the active highlight, Now/Next and the chord line kept.
11. **Left column**: About this track (key, tempo, length and the model as pills, then the parts
    present, loudest first, no percentages, no "No piano"), then a compact Practice card (Keep
    pitch, Transpose, Count-in, Metronome; the shortcuts behind "?"). Speed and A-B stay in the
    player bar.
12. **Bigger mixer waveforms**: rows 84 px tall, the waveform taking the whole width left by M, S
    and Fix; the volume sliders unchanged.
13. **Whole-song overview waveform: tried, not shipped.** A canvas under the mixer with the six
    parts' peaks overlapped in their colours, clickable to seek. On one shared scale the drums
    covered the full height and every other part became a thin stripe nested inside them; scaling
    each part to its own height would have looked tidier but drawn quiet parts as loud as the
    drums. Judged on the browser preview's mock track; not crisp, so left out as the plan said.
    Screenshots: `app/screenshots/v0.3/overview-experiment/` (not in git).
14. **Carried over from v0.2**: "Set A" and "Set B" instead of "A" and "B"; the speed is plain text
    (with a small "1x" button beside it off 1.00x); the player bar is not sticky in windows under
    500 px tall; ↑ and ↓ on the page scroll it (they move the mixer row only from inside the
    mixer); `.seek-list` hover only where a pointer hovers; the first paint (51.2): the paper
    textures are encoded after the first frame instead of possibly before it.

**Cuts**: the 4-part and single-stem models from the picker (the engine keeps them; tracks made with
them open as before); Original from the player bar (compare is in the Fix menu and on O); "Every
chord, in order" (the chord line became a keyboard stop instead, 51.4); M and S on the mixer rows (a
row greys out when its chip is off, a double-click on a chip hears that part alone; the M and S keys
still work); the Details drawer in About.

### 51.2 Measured before and after

Same script and track as 50.2 (`scripts/perf-check.mjs`, the mock 180 s track, six parts), the
release builds with test hooks (`VITE_TEST_HOOKS=1 npx tauri build --no-bundle`), WebView2 at
display scale 2, 5 s of playback per view; v0.2.0 and v0.3 built the same way and run in turn.
Five runs each at 1x, two each at 4x (DevTools' CPU throttle). Ranges are across runs, each the
run's median where the script gives one.

| desktop app (WebView2) | v0.2 | v0.3 |
|---|---|---|
| open a track (1x) | 3,322-3,961 ms | 3,160-3,925 ms |
| open a track (4x) | 3,968-4,001 ms | 4,001-4,162 ms |
| DOM nodes with the track open | 425 | 360 |
| playing, mixer in view (1x): frames, longest gap | 99-103 fps, 11-143 ms | 102-104 fps, 11-12 ms |
| playing, mixer in view (4x): frames, longest gap | 94-100 fps, 86-134 ms | 104 fps, 11-12 ms |
| main thread while playing, mixer (1x / 4x) | 29-48 / 28-35 ms/s | 32-43 / 32-38 ms/s |
| main thread while playing, tab (1x) | 26-50 ms/s | 27-40 ms/s |
| main thread while playing, Play along on Chords (1x) | (not measured: v0.2 opened on Tab) | 31-38 ms/s, 102-104 fps |
| DOM changes while playing | 49-52 /s | 106 /s |
| style recalculations while playing | 2.6-2.8 /s | 5.8 /s |
| click to painted frame, median (p90), 1x | 15-26 (19-43) ms | 11-15 (15-19) ms |
| click to painted frame, median (p90), 4x | 68-79 (91-106) ms | 68-71 (97-103) ms |
| play/pause to frame, 1x / 4x | 10-16 / 18-23 ms | 10 / 18-19 ms |

The clicks are not the same clicks: v0.2's were the Mute buttons, v0.3's are the part chips that
replaced them (the script clicks what each version has). The DOM changes doubled because each
part's waveform is now about twice as wide: a waveform moves its playhead and hatching only when
they move by a pixel or more, and twice the width is twice the pixels a second. That is still 1/37 of v0.1's 3,908 per second, and frames and main thread did
not move.

**First paint.** `paint.mjs` (scratch): 12 reloads of the start screen in the release app, three
rounds, v0.1.1, v0.2 and v0.3 in turn; "shell" is the time to the drop zone in the DOM:

| median of 12 reloads | v0.1.1 | v0.2 | v0.3 |
|---|---|---|---|
| shell, three rounds | 49 / 44 / 43 ms | 58 / 56 / 80 ms | 54 / 58 / 54 ms |
| first contentful paint | 28 / 28 / 36 ms | 28 / 28 / 40 ms | 32 / 32 / 28 ms |

A CPU profile of the start screen found the paper textures' PNG encoding (`toBlob`, about
12 ms of main thread a load) started by a timeout of 0, which can run before the first frame; it
now waits for a drawn frame and an idle moment (`afterFirstPaint.ts`). With that, v0.3 is at or
a little under v0.2 (an earlier set of three rounds: v0.2 58-135 ms, v0.3 52-58 ms). It is still about
10 ms behind v0.1.1 on the shell. First contentful paint is the same for all three; the rest is
style, layout and paint of a bigger page and its larger bundle (the outlines drawn at launch
since v0.2; 32 kB more JS and 3 kB more CSS than v0.1.1), with no one script function standing out. So the "~20 ms" carried over from v0.2 is narrowed,
not closed.

**Bundle** (gzip as `gzip -c` counts it): JS 466.0 kB (143.0 kB) to 477.8 kB (147.1 kB); CSS
59.2 kB (11.9 kB) to 61.7 kB (12.3 kB); the pitch corrector worklet unchanged (10.9 kB). The
+12 kB of JS are the Fix menu and its dialogs, the metronome, the sections, the picker's gauges
and the split pill. The installer is 2.42 MiB (2.40 MiB for v0.2).

### 51.3 Guitarist pass

A scripted pass as a guitarist practising a song (`guitarist.mjs`, browser preview, real clicks):
take the guitar out, loop the chorus, slow it down, turn the metronome on. Taking the guitar out is
one click on its chip ("No guitar" also one); looping the chorus is one click on its section's loop
button (it seeks to 0:20 and loops 0:20-0:36); the metronome is one click. Going to 0.70x is six
clicks on "−" (or six presses of −): left as is, since a preset row would crowd the player bar,
but noted as open. The pass found two section loop buttons with the same name ("Loop Chorus"); they
now carry their times.

### 51.4 Interface review

One fresh agent with the `interface-review` skill on the branch: five high, four medium, one low.
All fixed and each checked live in the preview at 1360, 600 and 320 px:

- Cutting "Every chord, in order" had left no keyboard way to the chords: the chord line is now one
  keyboard stop, a slider over the chords (← → the chord before or after, Home and End), heard as
  "F, 0:02, chord 2 of 90".
- A repair's progress was announced in the mixer's region, hidden behind the modal dialog: it is
  announced inside the dialog, with the focus on Stop while it runs and on the title when it ends.
- The Fix menu ran off screen when the top bar wrapped: it opens from its button's start edge, and
  the top bar's actions wrap at 320 px.
- Section start times were 3.8:1 on the section washes (now 5.1-6.2:1); a looped Chorus's button did
  not show on its butter wash (now white).
- The shortcuts "?" stayed open when the focus moved on and closed on Escape only from inside; the
  tuning note pushed the page down instead of floating.
- The Fix menu, its dialogs and the start screen named the models differently from Settings and
  About; one name each now ("HT Demucs 6", "BS-RoFormer SW"). The menu's tick sits after its words.

The updated check scripts then found two more, fixed: a repair dialog opened from a menu item kept
the page body as its opener, so closing it left the focus nowhere (it now returns to Fix); and
between 400 and 560 px the top bar's actions ran up to 92 px past the window's edge (they wrap;
no sideways scroll from 300 to 1000 px).

### 51.5 Verification

- `pytest` (engine, `--basetemp` in a scratch folder as since 2026-12-04): 255 passed.
- `npx vitest run` (app): 565 passed, 1 skipped (`nsisStrings.test.mjs`'s 7 among them);
  `tsc --noEmit` clean. New tests for each change: the estimate on "mps", the picker and its
  gauges, the metronome's times, the Practice and About cards, the Fix menu and its dialogs
  (announcement, focus), the split pill, Play along's views, sections and the chord line's keys,
  `afterFirstPaint`, the model names.
- `cargo test` (workspace): 101 passed (93 + 8), one of them new: the beats and the key's source
  reach the app. `cargo clippy --workspace --all-targets -D warnings` clean.
- `scripts/migrate-check.mjs`: all pass.
- `npx tauri build`: `Toolshed_0.3.0_x64-setup.exe`, 2.42 MiB; the test hooks are not in its
  bundle.
- In the browser preview (headless Edge): `e2e-cdp.mjs` 66 of 66, `a11y-check.mjs` and
  `playalong-check.mjs` all pass (400 px wide: no sideways scroll), `practice-check.mjs` pass.
- End to end, the release app with test hooks, the real engine 0.3.0 on CUDA, a scratch data
  folder:
  - a generated file (`synth.band_mix`, 60 s WAV): `e2e-cdp.mjs` 62 checks pass, one fails by
    design in a release build ("development-only models are offered"); the `/src` import of the
    resampling comparison is development-only too, as in v0.2. BS-RoFormer SW separated it in
    13.5 s (22.0 s in all); key C major from the pitched parts; 120 BPM, 119 beats; the picker
    offers the two models with gauges; the mix export equals the stems' sum (1.37e-7), 16-bit
    within one step, 0.5x and 0.8x exports, parts byte-identical to the stems; the metronome
    ready at once. `playalong-check.mjs` all 22 pass (39 chord segments in C major, 213 bass
    notes; at 1x, 0.5x and in a loop the chord, tab and line follow the player; transposed +2, G
    is shown as A). No sections: the file has no voice and no lyrics, so nothing is shown, as
    designed. The sections were not seen in the release app with real lyrics.
  - a Creative Commons track from a link (SoundCloud, "Rainy Day" by Naan Moons, CC BY):
    `practice-check.mjs` all 29 pass (link to mixer 52 s; chips by click and keyboard against
    the audio graph's gains; presets; transpose and 0.5x ratios; the A-B loop; the count-in; the
    metronome's clicks scheduled from the first beat; an export transposed +12 an octave up).
  - The first of these runs found a real bug: the Rust shell dropped the engine's beat times
    and key source (it reads result.json into typed fields), so the metronome stayed off on a
    new track until Play along had found the chords. Fixed (3d4316c) and run again: pass. It
    also found two faults in the check scripts, fixed (5e48178).
  - The downloads, runs and exports were deleted after; the real data folders were not touched.
- Screenshots (not in git): `app/screenshots/v0.3/`: `design/` (the preview, 1440x900),
  `release-real/` (the release app with the real engine), `review/` (the interface review and the
  guitarist pass), `overview-experiment/`.

### 51.6 What only a Mac can confirm

- The "up to 5 min" estimate against a real BS-RoFormer SW run on Arthur's Mac, and that "mps" is
  what the engine reports there (it is read from Settings, the latest run or the engine's
  accelerator; none of those ran on a Mac).
- The metronome's timing in WKWebView (scheduled on the audio clock 200 ms ahead, as the parts are;
  checked only in WebView2 and Edge).
- The deferred texture work in WebKit: without `requestIdleCallback` it waits for a frame and
  100 ms instead; the first paint was measured only in WebView2.
- The shortcuts popover closing on blur and on Escape, and the Fix dialogs' focus return, in WebKit.
- WebKit's drawing speed with the wider waveforms (DOM changes doubled while playing, 51.2).
- `Toolshed.app` and the `.dmg` for 0.3.0 (built by the release workflow on a Mac runner, not here).

## 52. Toolshed v0.3.2 (2026-12-08, branch `v0.3.2`)

Arthur's list for this round has eleven items: small cuts and labels, Appearance, an activity log
in place of the engine's raw output, the Fix menu down to two items, the time signature, and a
drum sheet. After them: use the app as a demanding guitarist and drummer, and a quick interface
review. The engine side (the meter, the drum sheet's method and accuracy) is in `engine.md`
section 23. Everything below was checked in both schemes, light and night paper.

### 52.1 The items

1. **Metronome, Beta.** A Beta pill after "Metronome", the same as the Tab tab's (the style moved
   from `playalong.css` to `styles.css`, shared).
2. **Appearance.** Settings has Light, Dark and System (the default), saved in settings.json
   (`appearance`, absent = System). The main window is no longer made from `tauri.conf.json`
   (`"create": false`) but in `setup`, with the saved theme, so the title bar, the window's paper
   and the page's `prefers-color-scheme` are set before the page loads (no flash was seen; the
   first frame was not captured), and `night.css` and the drawings made in code need no change. A change applies at once (the
   window's theme and paper). On Windows the theme reaches WebView2's preferred colour scheme; on
   macOS it is the app's NSAppearance, which the title bar and the web view follow.
3. **No library banner.** "Opened from your library, separated <date>. Separate it again" is gone
   from above the mixer. Each library row says "Separated 7 Dec 2026 with HT Demucs 6" (with the
   time when two rows share a title). Opening a library track puts the focus on the mixer's title;
   the status region says "Opened from your library: 6 parts in the mixer." Separating again is in
   the Fix menu.
4. **A part not found is scribbled out.** A part with `present: false` (the engine's activity
   threshold, unchanged) looked like a muted part. Now its name is scribbled over in pencil, in a
   short row at the end of the list, "Not detected in this track", with nothing to set (no volume,
   no waveform, not focusable); its chip in Parts heard is not a button, scribbled the same, with
   ", not detected" for screen readers; it cannot be soloed or taken out, and the presets about it
   are not offered. A muted part keeps its look (struck through once, dashed waveform).
5. **No engine log on the progress screen; an activity log instead.** The shell keeps the engine's
   stderr, the stage changes and how each run ended (separation, change of parts, play-along) in
   `activity.log` next to the settings, rotated at 512 KB, plus app events from the page (audio
   that would not load, a failed export). Settings, "Save the activity log…", writes a plain-text
   copy where the user picks, with the home folder as `~` and the user name as `<user>`. Nothing
   is sent anywhere. The engine's torch `sdp_kernel` FutureWarning (harmless, printed on every
   run with the home path) is filtered; every other warning still reaches stderr.
6. **The title bar follows Appearance** (2): on Windows checked in the desktop app, switched live
   and in the release exe; the macOS path (NSAppearance) is written but only a Mac can confirm
   it (52.6).
7. **A drum sheet (Beta)** beside the guitar and bass tabs in Play along's Tab: kick, snare and
   hi-hat in bars, on sixteenth notes, scrolling with the music at 140 px per second like the tab,
   following speed, seeks and the A-B loop; a click plays from there. Crosses for the hi-hat, dots
   for drums, smaller ones for ghost notes (velocity under 0.45). A draft notice says what it
   leaves out ("Toms and other cymbals are left out; expect missed and extra hits"); the legend
   counts the hits and says the meter ("In 4/4", or "In 4/4 (a guess)" when it was assumed).
   "Copy the drum sheet as text" and "Show the drum sheet as text" give a drum tab (HH/SD/BD, x, o
   and g). No model, nothing to download: signal processing on the separated drum part, a few
   seconds (`engine.md` 23.2, `THIRD_PARTY_NOTICES.md`).
8. **The shortcuts' ?** moves from the Practice card's corner to the window's top right, a small
   round pill, shown while a track is in the mixer.
9. **The Fix menu has two items.** "Sound not great? Separate again with the heavier model"
   (BS-RoFormer SW on the whole track from the kept original, in a small dialog with its time;
   when the parts already come from it, the item says so and cannot be picked) and "One part isn't
   separated well…": pick the part, then at most one question ("What's wrong with the bass?":
   other instruments in it / thin, watery or with gaps / on Other, a guitar or piano still mixed
   in), each answer leading to its repair (less bleed, a redo with the other 6-part model, a
   split). The changes made, with undo and back to the first separation, are at the bottom of that
   dialog. Comparing with the original left the menu: it is the O key, and the mixer's note while
   the original plays has "Back to the parts".
10. **Time signature and "Instruments detected".** About this track has "Time 4/4" after the tempo
    ("Time unclear" when the engine looked and could not tell; nothing for older runs). The part
    pills get a small "Instruments detected" label, which also names the list.
11. **No count-in.** The box, the preference, the audio scheduling and their tests are gone; play
    starts the music at once.

### 52.2 Found while using it (guitarist and drummer pass, review)

- **The tab as text overflowed** at 900 px (the `<pre>` set the page's width) and its font's
  ligatures merged runs of dashes, so the columns no longer lined up: the box now scrolls inside
  itself (`width: 0; min-width: 100%`) and ligatures are off.
- **The Fix menu wrapped** its two long items into four lines: it is now 30rem wide, capped at
  the window less its margins (at 390 px the page is still 375 px wide, no sideways scroll).
- **Bar lines in the drum sheet** had the playhead's colour and read as playheads: they are soft
  ink now; beats stay fainter.
- **"bars of 4"** in the drum legend became "In 4/4", with "(a guess)" when no meter was found.
- **The focus after a Play along job** could fall to the page: it went back on the next animation
  frame, which can come before the render that removes Stop. It now goes back in an effect after
  that render (`refocusTarget`). Found by `playalong-check.mjs` on the desktop app (the focus on
  the page after the chords, on the first run); older than v0.3.2.
- **"Keep them"** (the confirmation before going back to the first separation) left the focus on
  the page behind the dialog: it now goes back to "Back to the first separation…". Older than
  v0.3.2; found by `fix-check.mjs`.
- **Every dialog slid away when the page behind it scrolled.** `.sketch` gives each pencil box
  `position: relative`, which on a modal dialog overrode the browser's `position: fixed` (in the
  top layer it became absolute): the mouse wheel over the dimmed page, or a focus that brought
  something into view, moved the dialog, and a Fix dialog was found with its title above the
  window. `.dialog` is fixed again (the page scrolled 400 px, the dialog stayed at 128 px).
  Older than v0.3.2.
- **The model choice and the link's candidates** were the browser's own radio, which night paper
  drew as a flat grey disc beside Appearance's pencil rings in the same dialog: pencil rings too.
- **The activity log's Rust** used `Option::is_none_or` (Rust 1.82) under the crate's MSRV of
  1.80 (clippy): `map_or` now.
- **The Library dialog** had an empty band and a pencil rule above its heading (a style meant for
  New track, where the library sits under the link field): gone. The track in the mixer said
  "Open now", where the other rows have an Open button, and read like one: it says "In the mixer".
- Checked and fine: HT Demucs 6 marked the generated band's bass "not detected"; its bass file
  is really empty (-68.5 dBFS, no active second: the model put the sine bass elsewhere), so the
  scribble was right.
- Test scripts that no longer matched the interface: `e2e-cdp.mjs` expected a waveform for a part
  not detected (item 4); `fix-check.mjs` expected the original's gain at exactly 0 before it is
  ever loaded and while it fades (stale since v0.2's "original on demand"); `theme-shots.mjs`
  compared a screen across a light/dark pair while the mock run moved on.

### 52.3 Measured before and after

Measured in the browser preview this time, not in the release desktop app as in 51.2: headless
Edge 158 at scale 2, the development servers of v0.3.1 (`main` at the tag) and v0.3.2 side by
side on the same mock track (six parts, 180 s), `scripts/perf-check.mjs`, runs alternating.
Ranges are across runs.

| browser preview, 1x | v0.3.1 | v0.3.2 |
|---|---|---|
| open a track | 1,492-1,542 ms | 1,407-1,472 ms |
| playing, mixer in view: frames, longest gap | 102.7-103.0 fps, 11-12 ms | 102.6-103.3 fps, 11-12 ms |
| main thread while playing: mixer / Chords / tab / tab as text | 149-153 / 144-149 / 164-165 / 164-176 ms/s | 143-147 / 155-157 / 155-160 / 166-169 ms/s |
| main thread while playing, drum sheet in view | (none) | 121-123 ms/s, 103 fps, longest gap 18-20 ms |
| DOM changes while playing | 1,037-1,045 /s | 913-917 /s |
| click to painted frame, median (p90) | 39-43 (46-51) ms | 41-42 (47-59) ms |
| play/pause to frame, median | 24-26 ms | 25-27 ms |

An earlier round of the same comparison, before the last fixes, gave the same picture (mixer
101-103 fps both; main thread 151-232 against 155-167 ms/s; clicks 46-50 against 43-45 ms). First
paint over 20 reloads, alternating: median 132 ms for both, p90 588 against 164 ms (v0.3.1's
p90 is its slowest loads; not traced). With the drum sheet in view the main thread was the lowest
of all the views measured.

**Bundle** (production build, `vite build`): JS 486.6 kB (151.5 kB gzip) to 496.6 kB (154.5 kB);
CSS 67.9 kB (13.1 kB) to 69.7 kB (13.5 kB). The +10 kB of JS come with the drum sheet, Appearance,
the activity log's page events and the Fix menu's part dialog (not measured one by one). The
installer is 2.44 MiB (2.42 MiB for 0.3.0).

**Engine:** the meter costs 0.70-0.76 s on a 3:00 mix; the drum sheet 0.6-0.9 s per 20 s of
generated drums, 6.1-6.2 s for the whole `drums` job on a 60 s track in the desktop app
(`engine.md` 23).

### 52.4 Verification

- Engine: `pytest` 291 passed (255 at v0.3.1). `scripts/e2e.py --seconds 180 --device cuda`
  (BS-RoFormer SW): exit 0, no contract problem, 54.4 s to the result, the separation 41.7 s,
  1.77 GB of GPU memory at the peak, Time 4/4 (confidence 0.98).
- App: `npx vitest run` 625 passed, 1 skipped (619 earlier in this round; 594 at v0.3.1); `tsc`
  clean; `cargo test --workspace` 103 + 8 passed; clippy clean; `npx tauri build` makes
  `Toolshed_0.3.2_x64-setup.exe` (2.44 MiB). The release exe, started on an empty data folder
  with Dark saved, was in Dark when looked at (dark title bar, night paper; the first frame itself
  was not captured) on the engine setup screen.
- Browser preview: `theme-shots.mjs` 71 checks on 16 screens, light and dark, all pass;
  `a11y-check.mjs` 31 pass.
- Desktop app (development build, the real engine on CUDA, a separate data folder, a generated
  60 s band: drums, bass, guitar, piano, voice, 127 BPM):
  - `e2e-cdp.mjs` 64 of 64 (29.3 s to the mixer; three parts scribbled, no waveform for them;
    exports byte-identical to the stems);
  - `playalong-check.mjs` 29 of 29 on two fresh tracks (the drum sheet in 6.1 s, in step with
    the player at 1x, 0.5x, in the A-B loop and after a seek; the focus on the Chords heading);
  - `fix-check.mjs` 43 of 43, starting from HT Demucs 6 so every path runs: the two-item menu
    from the keyboard, the part dialog's question and each repair (less bleed 7.2 s, the bass redone
    with BS-RoFormer SW 25.9 s against "about 25 s", the guitar found in Other 16.4 s against
    "about 15 s"), undo, back to the first separation, "Keep them" giving the focus back, a
    refused change, Stop (0.32 s), 400 px wide, and the heavier model on the whole track (27.8 s, "about 30 s" shown; the first separation stays in
    the library);
  - Appearance switched live from Settings: Dark, Light, System, each at once (title bar
    32,32,32 in Dark and light in Light, measured on the window itself); System removes the
    setting from settings.json.
- Everything the runs made was deleted after, or lives in the scratch data folder; the real
  data folders were not touched.

### 52.5 Screenshots

Not in git: `app/screenshots/v0.3.2/` (git-ignored). `preview/`: the browser preview, light and
dark (`mixer-missing`, `about-practice`, `header`, `fix-menu` and `fix-menu-390`,
`fix-part-1-which` to `fix-part-3-repair`, `settings-full`, `drum-sheet`, `drum-sheet-text`).
`theme/`: the 16 theme-shots screens, light and dark. `desktop/`: the desktop app with the real
engine (`e2e/`, `playalong-b/` with the drum sheet, `fix2/`, `library/` light and dark with
dates, `settings-radios-*`, `appearance-*` with the title bar).

### 52.6 What only a Mac can confirm

- The title bar and the window's paper following Light and Dark chosen in Settings (NSAppearance
  set on the app), and System following a live switch of the Mac's setting.
- The first frame in the saved theme in WKWebView (no flash), and the scribble, the drum sheet and
  the dialogs drawn in WebKit.
- The drum sheet's sync in WKWebView at 1x, 0.5x and in a loop (checked in WebView2 and Edge).
- `Toolshed.app` and the `.dmg` for 0.3.2 (built by the release workflow on a Mac runner).

## 53. Toolshed v0.4.1 (2026-12-08, branch `v0.4.1`)

Arthur's list for this round has eleven items, then two that came during it: the app felt less
instant than v0.3.2, and Play along ran a little behind the music on his Mac. The measurements
and the full list are in `PROJECT_LOG.md` (2026-12-08, v0.4.1). This section says why each
choice was made.

### 53.1 Clicks: why the suspend went and the fade got shorter

v0.4.0 suspended the audio context 1.5 s after a pause to save 8 to 12 % of a core. Every play
after a pause, and the first play after a track opened, then had to wait for `resume()`. In
WebView2 that cost a median of 43 ms more than v0.3.2 (76 against 33 ms, click to sound) and up
to 189 ms. WebKit may take longer to wake a context, and the saving is small next to a play that
does not answer, so the suspend is removed rather than tuned. A paused track costs that small
share of a core again.

A mute, a solo, a preset or the original ramps each gain with `setTargetAtTime`. Its time
constant was 15 ms since v0.1: about 0.1 s to -60 dB, which reads as lag on a mute. At 2 ms the
gain is at -60 dB in about 14 ms. That is still a ramp, not a step, so there is no click; a step
of a full-level part can click. Measured, click to -40 dB: 86 to 92 ms before, 17 to 22 ms now.

### 53.2 Play along: why a cue 60 ms ahead

The engine's chord and tab times were compared first, on the same generated songs in both
source trees: identical, chord changes 33.6 ms after the truth, notes 4 ms before. So the cause
was not `beats.json` or the chords made inside `process`. What changed was the clock: the
playhead reads the audio context's time, and a resumed context moved it, so the highlight came
up to 16 ms after the sound in WebView2. Without the suspend it is 3 ms late to 6 ms early.

A player needs to see the change slightly before hearing it, so Play along now reads a cue
60 ms ahead of the playhead while playing (`PLAY_ALONG_LEAD_S`, `src/playhead.ts`). 60 ms is in
the 50 to 80 ms Arthur asked for and under a sixteenth note at 200 BPM (75 ms), so the
highlight never jumps a whole note early on fast parts. Paused, the cue is the playhead, so a
seek or a click on a chord shows exactly where the song is. It is not a setting: the lead is
the same on every machine, and the late highlight it answers was a bug, not a device's latency.
The mixer's waveforms and the time readout keep the true playhead.

### 53.3 The other model, named by size

An A/B switch between the two models' versions was built first, then removed after Arthur saw
it: he wanted to try the other model, not compare two versions side by side. The Fix menu's
first item is now "Try the bigger model (…)" or "Try the smaller model (…)". It separates the
whole track again with that model, from the decoded original kept in the run folder, opens the
result, and leaves the first version in the library. Nothing holds two versions in memory.

Which model is bigger comes from the engine's model list, not from a pair written in the app:
each model's weights (`download_mb`) size it. The candidates are the models a user can pick
that give exactly the run's parts, so a 4-part model never stands in for a 6-part one, and a
model of unknown size is left out rather than guessed. With more than one candidate each way,
the nearest in size is offered, the smallest step up or down. Today that is BS-RoFormer SW
(699 MB) and HT Demucs 6 (55 MB). The weights are a fair proxy for how heavy a model is to run,
and they are the one number every model in the list carries. The missing-part dialog offers
the same item with the same words, limited to models that can bring that part back.

### 53.4 A missing part

The scribble said "Not detected" loudly for something that is not an error, and a struck-out
row looked like a part you could use. A missing part now has no row and no chip; one grey line
names it and links to the Fix menu. The dialog offers what can actually bring it back, best
first: the other model (the two models hear differently, and the engine decides again whether
the part is there), the instrument's own model on Other for a guitar or a piano (where they
usually end up), and showing what was found anyway. The last works because every part's file is
always written: "present" only decides what is shown. Lowering the engine's threshold would do
the same and no more, so there is no threshold setting.

### 53.5 Smaller items

- The facts and tips while a track separated were removed after the screenshots, at Arthur's
  request: the separating screen is the one from v0.4.0.
- Interface size uses the webview's own zoom (Tauri `set_zoom`), so canvases and clicks stay in
  step, which a CSS scale would not guarantee.
- The capo changes only what is drawn: the shapes for a capo on fret N are the chords N
  semitones lower, after the mixer's transpose, spelled for the shapes' key.

### 53.6 Fewer lines of text

Arthur found the screens crowded with small grey sentences under headings and controls, most
added one round at a time since v0.1. Each of the 91 caption elements in `app/src` was looked
at again. A line stays only if it is a label, a value, a status, an error or an empty state;
a line that explains is removed, or, when it carries something a user truly needs (what
"Get the lyrics" sends to lrclib.net, where the downloads come from), moves into the small (i)
note beside the control. Where a control pointed at its line with `aria-describedby` (Keep
pitch, the metronome, Appearance, Interface size), the line stays for screen readers as
visually hidden text, so nothing is lost to them. No new copy replaces what went. The (i) note
is now placed against the window, so a dialog's scroller or a card cannot cut it off.

### 53.7 What only a Mac can confirm

- Play after a pause answering at once in WKWebView, and the highlight no longer late.
- The 60 ms lead feeling right by ear, on a real song.
- "Try the bigger model" with a real separation, and the (i) notes' placement in WKWebView.
- Interface size and Ctrl/Cmd with -, + and 0 in WKWebView.
- `Toolshed.app` and the `.dmg` for 0.4.1.

## 54. Build up speed (2026-12-25)

A loop played as a speed ladder: four passes at 0.70x, four at 0.75x, up to 1.00x, each after a
count-in, taken up again another day where it stopped. Pure rules in `app/src/mixer/drill.ts`,
the file's in `app/src/drills.ts`, the sound in `audioEngine.ts`, the screen in
`DrillPanel.tsx`. The app only counts passes heard from A to B. It never says one was played well.

### 54.1 The sound

- **Each pass is its own set of sources**, all started at one time, with 2 ms in and 10 ms out.
  They read the parts where they are, so a pass costs no copy. Changing `playbackRate` on the
  running loop was rejected: there would be no room for a count-in, and the corrector's delay
  would let the old pass be heard at the new speed.
- **One pass ahead.** The next pass and its clicks are given to the audio clock when the current
  one starts. A 50 ms timer keeps it so, never the animation frame, which allocates nothing.
  Whether a pass is over is read from the audio clock, less the output latency.
- **The speed changes in silence.** The pitch corrector still rings when its delay is over: at
  that moment tones of 82, 440 and 3000 Hz are 12 dB (0.5x) to 37 dB (0.95x) down, and take 20
  to 127 ms to fall under -60 dB. Waiting for it would lengthen every gap, so its output is
  faded out over the pass's last 10 ms. The new ratio and an emptied corrector come after that.
- **Count-in at speed changes only** plays the passes at one speed as the seamless loop copy that
  loops already used. Without beats it does the same, with half a second of silence between speeds.
- **Clicks turned off** (volume Off) would leave a silent count-in: it keeps the usual level, and
  the screen says so.
- **The sound lost** (device gone, computer asleep): the context is not running, or its clock has
  stood still for a second. The drill pauses at A and that pass is not counted.

Measured in the app's own WebView2, offline at 48 kHz, 100 passes from 0.50x to 1.49x
(`node scripts/drill-check.mjs <app.exe> <empty folder> --render-only`):

| | Worst |
|---|---|
| Music from the plan, keep pitch off | 0.0002 ms |
| Four parts from each other | 0.012 of a sample |
| 400 clicks from the plan | 0.079 ms |
| Music from the plan, keep pitch on | 1.83 ms |
| Level while the speed changes (82, 440, 3000 Hz) | -180 dBFS, the measure's floor |
| Pitch at the end of a pass | 0.016 % off |

The 1.83 ms is the corrector's own: given the same tone burst with no drill, it puts its centre
between 1.8 ms early and 0.7 ms late from 0.50x to 0.95x, and within 0.02 ms above 1.00x.
Every speed below 1.00x has always had this. Nothing here changes the corrector's sound.

### 54.2 The file

`drills.json`, beside `practice.json` and not in it: the apps already installed rebuild
`practice.json` from the fields they know, and would drop the ladders. It holds at most 12, in
64 KB, checked in TypeScript and again in Rust. A file that is newer or does not read is never
written over, even by a direct save, and the app says that progress is not saved. A loop is
kept first, and its ladder is found by its times (0.1 s). With 12 loops kept, the ladder runs
unsaved and says so. Removing a loop removes its ladder, with one Undo for both, for ten seconds.

`PracticeSaver`'s one writer, retry and flush now serve both files. The practice file waits for
changes to stop. Passes of a short loop can come faster than that wait, so the ladder is written
half a second after the *first* change waiting. A crash loses at most the last pass.

### 54.3 The controls

- The player bar has the way in, then `0.75x · pass 2 of 4` and the way out. The settings are
  under the kept loop. **D** starts and stops, with the other letter keys' setting.
- A speed set by hand makes the ladder wait rather than fight it: "Continue from" or "Back to".
- The left arrow goes back to A only while a ladder is climbed. Elsewhere it is still 10 seconds.
- A screen reader hears each new speed and the end, not each pass.
- The phone does not show it: it plays in Rust, without this scheduling. Its two commands exist.

Listening on real songs, macOS (WKWebView) and a real sleep or unplugged device are *unmeasured*.
