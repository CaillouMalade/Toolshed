import { describe, expect, it } from "vitest";
import { initialState, reducer, STDERR_TAIL_LINES, type Action, type AppState } from "./state";
import { sampleResult } from "./test/fixtures";
import { libraryEntry } from "./test/linkFixtures";

const apply = (actions: Action[], from: AppState = initialState) => actions.reduce(reducer, from);
const ev = (stage: string, percent: number, message = "") => ({ type: "engine_event" as const, event: { event: "progress" as const, stage, percent, message } });

describe("run lifecycle", () => {
  it("goes idle -> running -> loading_audio -> ready", () => {
    let s = apply([{ type: "run_requested", inputPath: String.raw`C:\a.mp4` }]);
    expect(s.phase).toBe("running");
    s = apply([{ type: "run_started", runDir: String.raw`C:\runs\1` }, ev("decode", 3, "Decoding")], s);
    expect(s.progress).toMatchObject({ stage: "decode", percent: 3, message: "Decoding", stages: ["decode"] });
    s = reducer(s, { type: "run_succeeded", outcome: { run_dir: String.raw`C:\runs\1`, result: sampleResult() } });
    expect(s.phase).toBe("loading_audio");
    expect(s.mixer.channels.map((c) => c.name)).toEqual(["drums", "bass", "piano"]);
    expect(s.warnings).toEqual([]);
    s = reducer(s, { type: "audio_loaded" });
    expect(s.phase).toBe("ready");
  });

  it("opens a finished run from the library straight into loading the audio", () => {
    const entry = libraryEntry();
    const ready = apply([
      { type: "run_requested", inputPath: "old.wav" },
      { type: "run_succeeded", outcome: { run_dir: "d0", result: sampleResult() } },
      { type: "audio_loaded" },
      { type: "set_speed", speed: 0.75 },
      { type: "set_transpose", semitones: 3 },
    ]);
    const s = reducer(ready, {
      type: "library_opened",
      outcome: { run_dir: entry.run_dir, result: sampleResult() },
      entry,
      inputPath: entry.input,
      label: "Paper Lanterns - Sea Glass",
    });
    expect(s).toMatchObject({ phase: "loading_audio", inputPath: entry.input, inputLabel: "Paper Lanterns - Sea Glass", inputIsLink: true, runDir: entry.run_dir });
    expect(s.fromLibrary?.id).toBe(entry.id);
    expect(s.mixer.channels.map((c) => c.name)).toEqual(["drums", "bass", "piano"]);
    // The listener's speed stays; the old track's transpose does not.
    expect([s.mixer.speed, s.mixer.transpose]).toEqual([0.75, 0]);
    expect(reducer(s, { type: "audio_loaded" }).phase).toBe("ready");
    // A run started afterwards is not "from the library".
    expect(reducer(s, { type: "run_requested", inputPath: "x" }).fromLibrary).toBeNull();
  });

  it("never opens a library track over a run in progress", () => {
    const running = apply([{ type: "run_requested", inputPath: "x" }]);
    const entry = libraryEntry();
    const action: Action = { type: "library_opened", outcome: { run_dir: "d", result: sampleResult() }, entry, inputPath: "y", label: null };
    expect(reducer(running, action)).toBe(running);
  });

  it("never lets progress go backwards and clamps to 100", () => {
    const s = apply([{ type: "run_requested", inputPath: "x" }, ev("separate", 50), ev("separate", 40), ev("write", 140)]);
    expect(s.progress.percent).toBe(100);
    expect(s.progress.stages).toEqual(["separate", "write"]);
  });

  it("ignores engine events when no run is active (late events after cancel)", () => {
    expect(reducer(initialState, ev("decode", 3))).toBe(initialState);
  });

  it("returns to idle on cancel but shows other failures", () => {
    const running = apply([{ type: "run_requested", inputPath: "x" }]);
    expect(reducer(running, { type: "run_failed", error: { kind: "cancelled", message: "" } }).phase).toBe("idle");
    const failed = reducer(running, { type: "run_failed", error: { kind: "engine_failed", message: "boom", engine_error_type: "decode" } });
    expect(failed.phase).toBe("error");
    expect(failed.error?.engine_error_type).toBe("decode");
  });

  it("keeps a bounded stderr tail", () => {
    let s = apply([{ type: "run_requested", inputPath: "x" }]);
    for (let i = 0; i < STDERR_TAIL_LINES + 10; i++) s = reducer(s, { type: "stderr", line: `l${i}` });
    expect(s.stderrTail).toHaveLength(STDERR_TAIL_LINES);
    expect(s.stderrTail.at(-1)).toBe(`l${STDERR_TAIL_LINES + 9}`);
  });

  it("warns about an unknown schema version but still loads", () => {
    const result = { ...sampleResult(), schema_version: 2 };
    const s = apply([{ type: "run_requested", inputPath: "x" }, { type: "run_succeeded", outcome: { run_dir: "d", result } }]);
    expect(s.phase).toBe("loading_audio");
    expect(s.warnings[0]).toMatch(/schema version 2/);
  });

  it("reports audio decode failures", () => {
    const s = apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
      { type: "audio_failed", error: { kind: "io", message: "decode failed" } },
    ]);
    expect(s.phase).toBe("error");
  });
});

describe("mixer actions", () => {
  const ready = apply([
    { type: "run_requested", inputPath: "x" },
    { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
    { type: "audio_loaded" },
  ]);

  it("sets volume (clamped), mute and solo per channel", () => {
    const s = apply(
      [
        { type: "set_volume", name: "bass", db: -100 },
        { type: "toggle_mute", name: "drums" },
        { type: "toggle_solo", name: "piano" },
      ],
      ready,
    );
    expect(s.mixer.channels).toEqual([
      { name: "drums", volumeDb: 0, muted: true, solo: false },
      { name: "bass", volumeDb: -40, muted: false, solo: false },
      { name: "piano", volumeDb: 0, muted: false, solo: true },
    ]);
    expect(reducer(s, { type: "clear_solo" }).mixer.channels.some((c) => c.solo)).toBe(false);
  });

  it("clamps speed and keeps speed and pitch preference for the next track", () => {
    let s = apply([{ type: "set_speed", speed: 3 }, { type: "set_keep_pitch", keepPitch: false }], ready);
    expect(s.mixer.speed).toBe(1.5);
    s = reducer(s, { type: "run_requested", inputPath: "y" });
    expect(s.mixer).toEqual({
      channels: [],
      speed: 1.5,
      keepPitch: false,
      focused: null,
      selection: { selected: [], anchor: null },
      transpose: 0,
      loop: { a: null, b: null, on: false },
      countIn: false,
      listen: "parts",
    });
  });

  it("keeps the count-in preference but not the track's transpose, loop and selection", () => {
    let s = apply(
      [
        { type: "set_count_in", on: true },
        { type: "set_transpose", semitones: 3 },
        { type: "set_loop_point", which: "a", time: 10, duration: 183 },
        { type: "set_loop_point", which: "b", time: 20, duration: 183 },
        { type: "select", name: "bass", mode: "only" },
      ],
      ready,
    );
    expect(s.mixer).toMatchObject({ countIn: true, transpose: 3, loop: { a: 10, b: 20, on: true }, selection: { selected: ["bass"] } });
    s = reducer(s, { type: "run_requested", inputPath: "y" });
    expect(s.mixer).toMatchObject({ countIn: true, transpose: 0, loop: { a: null, b: null, on: false }, selection: { selected: [] } });
    expect(reducer(s, { type: "reset" }).mixer.countIn).toBe(true);
  });

  it("clamps transpose to whole semitones within an octave", () => {
    expect(reducer(ready, { type: "set_transpose", semitones: 30 }).mixer.transpose).toBe(12);
    expect(reducer(ready, { type: "set_transpose", semitones: -2.4 }).mixer.transpose).toBe(-2);
  });

  it("turns the loop off on a seek outside it and keeps its points", () => {
    let s = apply(
      [
        { type: "set_loop_point", which: "a", time: 10, duration: 183 },
        { type: "set_loop_point", which: "b", time: 20, duration: 183 },
        { type: "loop_off" },
      ],
      ready,
    );
    expect(s.mixer.loop).toEqual({ a: 10, b: 20, on: false });
    expect(reducer(s, { type: "loop_off" })).toBe(s);
    s = reducer(s, { type: "toggle_loop" });
    expect(s.mixer.loop.on).toBe(true);
    expect(reducer(s, { type: "clear_loop" }).mixer.loop).toEqual({ a: null, b: null, on: false });
  });
});

describe("backing track", () => {
  const ready = () =>
    apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
      { type: "audio_loaded" },
    ]);
  const muted = (s: AppState) => s.mixer.channels.filter((c) => c.muted).map((c) => c.name);

  it("selects by click, Ctrl-click and Shift-click, and moves the highlight with it", () => {
    let s = reducer(ready(), { type: "select", name: "bass", mode: "only" });
    expect(s.mixer.selection).toEqual({ selected: ["bass"], anchor: "bass" });
    expect(s.mixer.focused).toBe("bass");
    s = reducer(s, { type: "select", name: "drums", mode: "toggle" });
    expect(s.mixer.selection.selected).toEqual(["drums", "bass"]);
    s = reducer(s, { type: "select", name: "piano", mode: "range" });
    expect(s.mixer.selection.selected).toEqual(["drums", "bass", "piano"]); // from the anchor (drums)
    s = reducer(s, { type: "select", name: "bass", mode: "toggle" });
    expect(s.mixer.selection.selected).toEqual(["drums", "piano"]);
  });

  it("selects with the keyboard: Enter, Shift+arrows, select all and none", () => {
    let s = reducer(ready(), { type: "select_focused" }); // the highlight starts on drums
    expect(s.mixer.selection.selected).toEqual(["drums"]);
    s = apply([{ type: "focus_step", delta: 1, extend: true }, { type: "focus_step", delta: 1, extend: true }], s);
    expect(s.mixer.selection.selected).toEqual(["drums", "bass", "piano"]);
    s = reducer(s, { type: "focus_step", delta: -1, extend: true });
    expect(s.mixer.selection.selected).toEqual(["drums", "bass"]);
    expect(s.mixer.focused).toBe("bass");
    s = reducer(s, { type: "select_none" });
    expect(s.mixer.selection.selected).toEqual([]);
    expect(reducer(s, { type: "select_none" })).toBe(s);
    expect(reducer(s, { type: "select_all" }).mixer.selection.selected).toEqual(["drums", "bass", "piano"]);
    // Without a selection anchor, Shift+arrow starts from the highlighted row.
    s = apply([{ type: "focus_channel", name: "piano" }, { type: "focus_step", delta: -1, extend: true }], ready());
    expect(s.mixer.selection.selected).toEqual(["bass", "piano"]);
  });

  it("plays only the selection, or everything except it, keeping volumes and clearing solo", () => {
    let s = apply(
      [
        { type: "set_volume", name: "bass", db: -6 },
        { type: "toggle_solo", name: "piano" },
        { type: "select", name: "bass", mode: "only" },
        { type: "play_selection", mode: "only" },
      ],
      ready(),
    );
    expect(muted(s)).toEqual(["drums", "piano"]);
    expect(s.mixer.channels.some((c) => c.solo)).toBe(false);
    expect(s.mixer.channels.find((c) => c.name === "bass")?.volumeDb).toBe(-6);
    s = reducer(s, { type: "play_selection", mode: "except" });
    expect(muted(s)).toEqual(["bass"]);
    expect(reducer(reducer(s, { type: "select_none" }), { type: "play_selection", mode: "only" }).mixer.channels).toEqual(s.mixer.channels);
  });

  it("applies presets by name", () => {
    const s = reducer(ready(), { type: "apply_preset", id: "rhythm" });
    expect(muted(s)).toEqual(["piano"]);
    expect(muted(reducer(s, { type: "apply_preset", id: "no_drums" }))).toEqual(["drums"]);
    expect(muted(reducer(s, { type: "apply_preset", id: "all" }))).toEqual([]);
  });
});

describe("keyboard focus on mixer rows", () => {
  const ready = () =>
    apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
      { type: "audio_loaded" },
    ]);

  it("starts on the first row and moves without wrapping", () => {
    let s = ready();
    expect(s.mixer.focused).toBe("drums");
    s = reducer(s, { type: "focus_step", delta: -1 });
    expect(s.mixer.focused).toBe("drums");
    s = apply([{ type: "focus_step", delta: 1 }, { type: "focus_step", delta: 1 }, { type: "focus_step", delta: 1 }], s);
    expect(s.mixer.focused).toBe("piano");
    s = reducer(s, { type: "focus_channel", name: "bass" });
    expect(s.mixer.focused).toBe("bass");
    expect(reducer(s, { type: "focus_channel", name: "no-such-stem" })).toBe(s);
  });

  it("mutes and solos the focused row only", () => {
    let s = apply([{ type: "focus_channel", name: "bass" }, { type: "toggle_focused", what: "mute" }, { type: "toggle_focused", what: "solo" }], ready());
    expect(s.mixer.channels.find((c) => c.name === "bass")).toMatchObject({ muted: true, solo: true });
    expect(s.mixer.channels.filter((c) => c.name !== "bass").every((c) => !c.muted && !c.solo)).toBe(true);
    s = reducer(s, { type: "toggle_focused", what: "mute" });
    expect(s.mixer.channels.find((c) => c.name === "bass")?.muted).toBe(false);
  });

  it("does nothing before a track is ready", () => {
    expect(reducer(initialState, { type: "toggle_focused", what: "mute" })).toBe(initialState);
    expect(reducer(initialState, { type: "focus_step", delta: 1 })).toBe(initialState);
    const loading = apply([{ type: "run_requested", inputPath: "x" }, { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } }]);
    expect(reducer(loading, { type: "toggle_focused", what: "solo" })).toBe(loading);
  });

  it("forgets the focus when a new track starts", () => {
    const s = reducer(ready(), { type: "run_requested", inputPath: "y" });
    expect(s.mixer.focused).toBeNull();
  });

  it("keeps a link run's name and marks it as a link", () => {
    const s = reducer(initialState, { type: "run_requested", inputPath: "https://www.youtube.com/watch?v=mockTopic01", label: "Paper Lanterns - Sea Glass", isLink: true });
    expect(s).toMatchObject({ phase: "running", inputLabel: "Paper Lanterns - Sea Glass", inputIsLink: true });
    const file = reducer(s, { type: "run_requested", inputPath: "C:/a.mp4" });
    expect(file).toMatchObject({ inputLabel: null, inputIsLink: false });
  });
});

describe("fixing parts (rework) and the A/B", () => {
  const readyState = () =>
    apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
      { type: "audio_loaded" },
    ]);

  it("switches between the original and the parts, and starts each track on the parts", () => {
    let s = reducer(readyState(), { type: "set_listen", listen: "original" });
    expect(s.mixer.listen).toBe("original");
    expect(reducer(s, { type: "set_listen", listen: "original" })).toBe(s);
    s = reducer(s, { type: "run_requested", inputPath: "y" });
    expect(s.mixer.listen).toBe("parts");
  });

  it("hears one part alone: solo it only, unmute it, back to the parts", () => {
    let s = apply([{ type: "toggle_mute", name: "bass" }, { type: "toggle_solo", name: "drums" }, { type: "set_listen", listen: "original" }], readyState());
    s = reducer(s, { type: "hear_alone", name: "bass" });
    expect(s.mixer.channels.map((c) => [c.name, c.solo, c.muted])).toEqual([
      ["drums", false, false],
      ["bass", true, false],
      ["piano", false, false],
    ]);
    expect(s.mixer.listen).toBe("parts");
    expect(s.mixer.focused).toBe("bass");
    expect(reducer(s, { type: "hear_alone", name: "kazoo" })).toBe(s);
  });

  it("runs a change while the mixer stays, keeping volumes and adding a new part at 0 dB", () => {
    let s = apply([{ type: "set_volume", name: "bass", db: -6 }, { type: "select", name: "piano", mode: "only" }], readyState());
    const change = { action: "split" as const, part: "piano", model: "melband_guitar" };
    s = reducer(s, { type: "rework_started", change });
    expect(s.rework).toMatchObject({ status: "running", percent: 0 });
    expect(reducer(s, { type: "rework_started", change })).toBe(s);
    s = reducer(s, { type: "rework_event", event: { event: "progress", stage: "separate", percent: 40, message: "chunk 2/5" } });
    s = reducer(s, { type: "rework_event", event: { event: "progress", stage: "write", percent: 30, message: "" } });
    expect(s.rework).toMatchObject({ percent: 40 });
    const result = sampleResult();
    result.stems = [result.stems[0], result.stems[1], { ...result.stems[0], name: "guitar", path: "C:\\runs\\1\\stems\\guitar.e1.wav" }];
    result.edits = [{ id: 1, action: "split", part: "piano", model: "melband_guitar", label: "", changed: ["guitar"] }];
    s = reducer(s, { type: "rework_succeeded", outcome: { run_dir: "d", result } });
    expect(s.rework).toEqual({ status: "idle", done: change, added: [{ name: "guitar", share: 0.412 }] });
    expect(s.result?.edits).toHaveLength(1);
    expect(s.mixer.channels).toEqual([
      { name: "drums", volumeDb: 0, muted: false, solo: false },
      { name: "bass", volumeDb: -6, muted: false, solo: false },
      { name: "guitar", volumeDb: 0, muted: false, solo: false },
    ]);
    expect(s.mixer.selection.selected).toEqual([]);
    expect(s.phase).toBe("ready");
  });

  it("says a failure until dismissed, and a stop says it stopped", () => {
    const running = reducer(readyState(), { type: "rework_started", change: { action: "undo" } });
    const failed = reducer(running, { type: "rework_failed", error: { kind: "engine_failed", message: "boom", engine_error_type: "model" } });
    expect(failed.rework).toMatchObject({ status: "error", change: { action: "undo" } });
    expect(reducer(failed, { type: "rework_dismissed" }).rework).toEqual({ status: "idle" });
    const stopped = reducer(reducer(running, { type: "rework_cancelling" }), { type: "rework_failed", error: { kind: "cancelled", message: "" } });
    expect(stopped.rework).toEqual({ status: "idle", stopped: true });
  });

  it("never starts a change outside the mixer", () => {
    const s = apply([{ type: "run_requested", inputPath: "x" }]);
    expect(reducer(s, { type: "rework_started", change: { action: "undo" } })).toBe(s);
  });

  it("keeps the track's length once the engine says it", () => {
    let s = apply([{ type: "run_requested", inputPath: "x" }]);
    expect(s.progress.durationS).toBeNull();
    s = reducer(s, { type: "engine_event", event: { event: "progress", stage: "decode", percent: 3, message: "", duration_s: 183.4 } });
    s = reducer(s, ev("separate", 10));
    expect(s.progress.durationS).toBe(183.4);
  });
});
