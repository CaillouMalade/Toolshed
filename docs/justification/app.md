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

**Why.** The separator is PyTorch (Demucs now, the group's own SCNet model later). Running Python in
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
Tauri's shell plugin. The webview gets no permission to start processes at all: it can only call
five app commands (`src-tauri/src/lib.rs`). Tauri's *sidecar* bundling (a binary named with a
target-triple suffix, <https://v2.tauri.app/develop/sidecar/>) is how milestone 3 can ship a frozen
engine. Until then the command is configurable (section 3).

## 3. Engine command, output folders, cancel

- **Command:** env `MUSIC_ENCODER_ENGINE` first, then `engine_command` in `settings.json` (editable
  in the app's Settings), then `music-encoder-engine` on `PATH`. The value is a command line, so
  `node ...\mock-engine.mjs` and `...\.venv\Scripts\music-encoder-engine.exe` both work: switching
  to the real engine is a one-line change. Options the engine only accepts after `process`
  (`--device cpu`, `--model hpss-baseline`) come from `MUSIC_ENCODER_ENGINE_ARGS` or the settings
  field "Extra engine options", and are appended after `--json`.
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
  error details, for debugging.
- **Cancel:** kills the whole process tree (`taskkill /T /F` on Windows, a process-group kill on
  Unix). The reason: a Python console-script `.exe` on Windows is a launcher that starts
  `python.exe` as a child. Killing only the launcher could leave the separator running on the GPU
  (unmeasured for the real engine; process-tree kill is the safe default). Measured with the mock
  engine: cancel returned to the start screen in 211 ms (browser preview) and in the Rust test
  `cancels_quickly`, which bounds it at 4 s.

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
`contract::tests::*` (8 tests, including the contract's own `result.json` example).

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
  acceptable for songs, not for hour-long recordings.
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
function that vitest can check without a browser, Tauri or audio device (9 tests). Examples: late
events after a cancel are ignored, progress never goes backwards, speed is clamped, and the speed
preference survives a new track.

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
  calls.
