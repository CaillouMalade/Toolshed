import { describe, expect, it } from "vitest";
import { initialState, reducer, type Action, type AppState } from "./state";
import { sampleResult } from "./test/fixtures";
import { isAudible } from "./mixer/gains";
import { libraryEntry } from "./test/linkFixtures";
import type { PracticeFile } from "./practiceMemory";
import { newDrill } from "./drills";
import { completePass } from "./mixer/drill";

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
      transpose: 0,
      loop: { a: null, b: null, on: false },
      metronome: false,
      metronomeDb: 0,
      listen: "parts",
    });
  });

  it("keeps the metronome's volume for the next track, within its slider", () => {
    let s = apply([{ type: "set_metronome_volume", db: 4.4 }], ready);
    expect(s.mixer.metronomeDb).toBe(4);
    s = reducer(s, { type: "run_requested", inputPath: "y" });
    expect(s.mixer.metronomeDb).toBe(4);
    expect(reducer(s, { type: "reset" }).mixer.metronomeDb).toBe(4);
    expect(reducer(s, { type: "set_metronome_volume", db: 50 }).mixer.metronomeDb).toBe(12);
    expect(reducer(s, { type: "set_metronome_volume", db: -99 }).mixer.metronomeDb).toBe(-30);
    expect(reducer(s, { type: "set_metronome_volume", db: Number.NaN }).mixer.metronomeDb).toBe(0);
  });

  it("keeps the metronome on for the next track", () => {
    let s = apply([{ type: "set_metronome", on: true }], ready);
    expect(s.mixer.metronome).toBe(true);
    s = reducer(s, { type: "run_requested", inputPath: "y" });
    expect(s.mixer.metronome).toBe(true);
    expect(reducer(s, { type: "set_metronome", on: false }).mixer.metronome).toBe(false);
  });

  it("keeps the metronome preference but not the track's transpose and loop", () => {
    let s = apply(
      [
        { type: "set_metronome", on: true },
        { type: "set_transpose", semitones: 3 },
        { type: "set_loop_point", which: "a", time: 10, duration: 183 },
        { type: "set_loop_point", which: "b", time: 20, duration: 183 },
      ],
      ready,
    );
    expect(s.mixer).toMatchObject({ metronome: true, transpose: 3, loop: { a: 10, b: 20, on: true } });
    s = reducer(s, { type: "run_requested", inputPath: "y" });
    expect(s.mixer).toMatchObject({ metronome: true, transpose: 0, loop: { a: null, b: null, on: false } });
    expect(reducer(s, { type: "reset" }).mixer.metronome).toBe(true);
    expect("countIn" in s.mixer).toBe(false);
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

  it("a part chip applies at once: that part in or out, the rest as heard, volumes kept, solo folded in", () => {
    let s = apply([{ type: "set_volume", name: "bass", db: -6 }, { type: "toggle_heard", name: "drums" }], ready());
    expect(muted(s)).toEqual(["drums"]);
    s = reducer(s, { type: "toggle_heard", name: "drums" });
    expect(muted(s)).toEqual([]);
    s = apply([{ type: "toggle_solo", name: "piano" }, { type: "toggle_heard", name: "bass" }], s);
    expect(muted(s)).toEqual(["drums"]);
    expect(s.mixer.channels.some((c) => c.solo)).toBe(false);
    expect(s.mixer.channels.find((c) => c.name === "bass")?.volumeDb).toBe(-6);
  });

  it("steps the speed by 0.05 within its limits", () => {
    let s = reducer(ready(), { type: "step_speed", delta: -1 });
    expect(s.mixer.speed).toBe(0.95);
    s = apply(Array.from({ length: 20 }, () => ({ type: "step_speed", delta: -1 }) as const), s);
    expect(s.mixer.speed).toBe(0.5);
    expect(reducer(s, { type: "step_speed", delta: -1 })).toBe(s);
    s = apply([{ type: "set_speed", speed: 0.72 }, { type: "step_speed", delta: 1 }], s);
    expect(s.mixer.speed).toBe(0.75); // back on the 0.05 grid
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
    // The piano was not detected (no row in the mixer): the highlight never lands on it.
    expect(s.mixer.focused).toBe("bass");
    expect(reducer(s, { type: "focus_channel", name: "piano" })).toBe(s);
    s = reducer(s, { type: "focus_channel", name: "bass" });
    expect(s.mixer.focused).toBe("bass");
    expect(reducer(s, { type: "focus_channel", name: "no-such-stem" })).toBe(s);
  });

  it("M takes the highlighted part out and back like its chip; S hears it alone, then everything", () => {
    let s = apply([{ type: "focus_channel", name: "bass" }, { type: "toggle_focused", what: "mute" }], ready());
    const heard = (st: AppState) => st.mixer.channels.filter((c) => isAudible(c, st.mixer.channels.some((x) => x.solo))).map((c) => c.name);
    expect(heard(s)).toEqual(["drums", "piano"]);
    s = reducer(s, { type: "toggle_focused", what: "mute" });
    expect(heard(s)).toEqual(["drums", "bass", "piano"]);
    s = reducer(s, { type: "toggle_focused", what: "solo" });
    expect(heard(s)).toEqual(["bass"]);
    expect(s.mixer.listen).toBe("parts");
    s = reducer(s, { type: "toggle_focused", what: "solo" });
    expect(heard(s)).toEqual(["drums", "bass", "piano"]);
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
    let s = reducer(readyState(), { type: "set_volume", name: "bass", db: -6 });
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

describe("looping a section", () => {
  const ready = () =>
    apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
      { type: "audio_loaded" },
    ]);
  it("sets A and B to the section and turns the loop on; the same section again turns it off", () => {
    let s = reducer(ready(), { type: "loop_region", start: 10, end: 20, duration: 183.42 });
    expect(s.mixer.loop).toEqual({ a: 10, b: 20, on: true });
    s = reducer(s, { type: "loop_region", start: 10, end: 20, duration: 183.42 });
    expect(s.mixer.loop).toEqual({ a: 10, b: 20, on: false });
    s = reducer(s, { type: "loop_region", start: 30, end: 40, duration: 183.42 });
    expect(s.mixer.loop).toEqual({ a: 30, b: 40, on: true });
  });
});

describe("practice memory (prototype)", () => {
  const D = 183.42;
  const ready = (run = "d") =>
    apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: run, result: sampleResult() } },
      { type: "audio_loaded" },
    ]);
  const practice = (over: Partial<PracticeFile> = {}): PracticeFile => ({
    schema_version: 1,
    kind: "practice",
    speed: 0.7,
    keep_pitch: true,
    transpose: -2,
    channels: [{ name: "bass", volume_db: -6, muted: true, solo: false }],
    loop: { a: 72.4, b: 84.1 },
    position_s: 72.4,
    loops: [{ start: 72.4, end: 84.1, speed: 0.7 }],
    ...over,
  });
  const loopAB = (a: number, b: number): Action[] => [
    { type: "set_loop_point", which: "a", time: a, duration: D },
    { type: "set_loop_point", which: "b", time: b, duration: D },
  ];

  it("a track's file restores its mixer: its own speed, A and B with the loop off, its kept loops", () => {
    const s = reducer(ready(), { type: "practice_restored", practice: practice(), duration: D });
    expect(s.mixer.speed).toBe(0.7);
    expect(s.mixer.transpose).toBe(-2);
    expect(s.mixer.loop).toEqual({ a: 72.4, b: 84.1, on: false });
    expect(s.mixer.channels.find((c) => c.name === "bass")).toEqual({ name: "bass", volumeDb: -6, muted: true, solo: false });
    expect(s.mixer.channels.find((c) => c.name === "drums")).toEqual({ name: "drums", volumeDb: 0, muted: false, solo: false });
    expect(s.mixer.keptLoops).toEqual([{ start: 72.4, end: 84.1, speed: 0.7 }]);
    // Only over the mixer: not while a track is still loading.
    const loading = apply([{ type: "run_requested", inputPath: "x" }, { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } }]);
    expect(reducer(loading, { type: "practice_restored", practice: practice(), duration: D })).toBe(loading);
  });

  it("keeps the loop at the speed now, and removes it", () => {
    let s = apply([...loopAB(10, 20), { type: "set_speed", speed: 0.8 }, { type: "keep_loop" }], ready());
    expect(s.mixer.keptLoops).toEqual([{ start: 10, end: 20, speed: 0.8 }]);
    s = apply([...loopAB(5, 8), { type: "keep_loop" }], s);
    expect(s.mixer.keptLoops?.map((l) => l.start)).toEqual([5, 10]);
    s = reducer(s, { type: "remove_kept_loop", index: 0 });
    expect(s.mixer.keptLoops).toEqual([{ start: 10, end: 20, speed: 0.8 }]);
    expect(reducer(s, { type: "remove_kept_loop", index: 5 })).toBe(s);
    // Nothing to keep without A and B.
    const none = ready();
    expect(reducer(none, { type: "keep_loop" })).toBe(none);
  });

  it("a speed change while a kept loop runs is written to it; not when another loop runs", () => {
    let s = apply([...loopAB(10, 20), { type: "keep_loop" }], ready());
    expect(s.mixer.loop.on).toBe(true);
    s = apply([{ type: "step_speed", delta: -1 }, { type: "step_speed", delta: -1 }], s);
    expect(s.mixer.keptLoops).toEqual([{ start: 10, end: 20, speed: 0.9 }]);
    s = reducer(s, { type: "set_speed", speed: 0.6 });
    expect(s.mixer.keptLoops?.[0].speed).toBe(0.6);
    // Loop off: the kept loop keeps its speed.
    s = apply([{ type: "toggle_loop" }, { type: "set_speed", speed: 1 }], s);
    expect(s.mixer.keptLoops?.[0].speed).toBe(0.6);
    // Another loop running: the same.
    s = apply([...loopAB(40, 50), { type: "set_speed", speed: 0.5 }], s);
    expect(s.mixer.keptLoops?.[0].speed).toBe(0.6);
  });

  it("a new track starts with no kept loops", () => {
    const s = apply([...loopAB(10, 20), { type: "keep_loop" }], ready());
    expect(reducer(s, { type: "run_requested", inputPath: "y" }).mixer.keptLoops).toBeUndefined();
    expect(reducer(s, { type: "reset" }).mixer.keptLoops).toBeUndefined();
    expect(reducer(s, { type: "library_opened", outcome: { run_dir: "e", result: sampleResult() }, entry: libraryEntry(), inputPath: "z", label: null }).mixer.keptLoops).toBeUndefined();
  });
});

describe("build up speed", () => {
  const D = 183.42;
  const ready = () =>
    apply([
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
      { type: "audio_loaded" },
      { type: "drills_restored", drills: [] },
    ]);
  const loopAB = (a: number, b: number): Action[] => [
    { type: "set_loop_point", which: "a", time: a, duration: D },
    { type: "set_loop_point", which: "b", time: b, duration: D },
  ];
  const start = (from = apply(loopAB(10, 20), ready())): AppState => reducer(from, { type: "drill_start", drill: newDrill(10, 20, 1) });
  const pass = (s: AppState, n = 1): AppState =>
    Array.from({ length: n }).reduce<AppState>((x) => reducer(x, { type: "drill_pass_done", run: x.mixer.drill!.run, drill: completePass(x.mixer.drill!.drill) }), s);

  it("keeps the loop first, turns it on and sets the ladder's speed", () => {
    const s = start(reducer(apply(loopAB(10, 20), ready()), { type: "toggle_loop" }));
    expect(s.mixer).toMatchObject({ loop: { a: 10, b: 20, on: true }, speed: 0.7, keptLoops: [{ start: 10, end: 20, speed: 0.7 }] });
    expect(s.mixer.drill).toMatchObject({ run: 1, saved: true, override: false });
    expect(s.mixer.drills).toHaveLength(1);
  });

  it("twelve loops kept already: it runs, and is not saved", () => {
    let s = ready();
    for (let i = 0; i < 12; i++) s = apply([...loopAB(40 + i * 10, 45 + i * 10), { type: "keep_loop" }], s);
    s = pass(start(apply(loopAB(10, 20), s)));
    expect(s.mixer.drill).toMatchObject({ saved: false, drill: { passes_at_speed: 1 } });
    expect(s.mixer.keptLoops).toHaveLength(12);
    expect(s.mixer.drills).toEqual([]);
  });

  it("each pass is kept, the speed and the kept loop's follow, and stopping keeps the progress", () => {
    let s = pass(start(), 5);
    expect(s.mixer.speed).toBe(0.75);
    expect(s.mixer.keptLoops?.[0].speed).toBe(0.75);
    expect(s.mixer.drills?.[0]).toMatchObject({ current_speed: 0.75, passes_at_speed: 1, best_speed: 0.7 });
    s = reducer(s, { type: "drill_stop" });
    expect(s.mixer.drill).toBeNull();
    expect(s.mixer.drills?.[0]).toMatchObject({ current_speed: 0.75, passes_at_speed: 1 });
    expect(s.mixer.loop.on).toBe(true);
  });

  it("a pass from a run that is over changes nothing", () => {
    const first = start();
    const late: Action = { type: "drill_pass_done", run: 1, drill: completePass(first.mixer.drill!.drill) };
    const again = reducer(first, { type: "drill_start", drill: newDrill(10, 20, 1) });
    expect(reducer(again, late)).toBe(again);
    const stopped = reducer(first, { type: "drill_stop" });
    expect(reducer(stopped, late)).toBe(stopped);
  });

  it("a speed set by hand makes the ladder wait, where it stood", () => {
    for (const by of [{ type: "set_speed", speed: 0.8 }, { type: "step_speed", delta: 1 }] as Action[]) {
      const s = reducer(pass(start(), 5), by);
      expect(s.mixer.speed).toBe(0.8);
      expect(s.mixer.drill).toMatchObject({ override: true, drill: { current_speed: 0.75, passes_at_speed: 1 } });
      expect(s.mixer.drills?.[0].current_speed).toBe(0.75);
      expect(reducer(s, { type: "drill_pass_done", run: s.mixer.drill!.run, drill: s.mixer.drill!.drill })).toBe(s);
      const back = reducer(s, { type: "drill_start", drill: s.mixer.drill!.drill });
      expect(back.mixer).toMatchObject({ speed: 0.75, drill: { run: 2, override: false } });
    }
  });

  it("the loop off, cleared or moved ends it, progress kept; nudged by a tenth, it starts again from A", () => {
    const ends: Action[][] = [[{ type: "toggle_loop" }], [{ type: "loop_off" }], [{ type: "clear_loop" }], [{ type: "set_loop_point", which: "a", time: 10.2, duration: D }]];
    for (const end of ends) {
      const s = apply(end, pass(start(), 2));
      expect(s.mixer.drill).toBeNull();
      expect(s.mixer.drills?.[0].passes_at_speed).toBe(2);
    }
    const s = reducer(pass(start(), 2), { type: "set_loop_point", which: "a", time: 10.05, duration: D });
    expect(s.mixer.drill).toMatchObject({ run: 2, drill: { start: 10.05, passes_at_speed: 2 } });
    expect(s.mixer.drills).toHaveLength(1);
  });

  it("removing the loop removes its ladder, and one Undo brings both back", () => {
    let s = pass(start(), 2);
    const kept = s.mixer.keptLoops![0];
    s = reducer(s, { type: "remove_kept_loop", index: 0 });
    expect(s.mixer).toMatchObject({ keptLoops: [], drills: [], drill: null });
    const undone = reducer(s, { type: "undo_remove_loop" });
    expect(undone.mixer.keptLoops).toEqual([kept]);
    expect(undone.mixer.drills?.[0].passes_at_speed).toBe(2);
    expect(undone.mixer.removedLoop).toBeNull();
    const later = reducer(s, { type: "forget_removed_loop" });
    expect(reducer(later, { type: "undo_remove_loop" })).toBe(later);
  });

  it("another track starts with none", () => {
    const s = reducer(start(), { type: "library_opened", outcome: { run_dir: "e", result: sampleResult() }, entry: libraryEntry(), inputPath: "z", label: null });
    expect(s.mixer.drill ?? null).toBeNull();
    expect(s.mixer.drills).toBeUndefined();
  });
});
