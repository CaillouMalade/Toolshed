import { describe, expect, it } from "vitest";
import { initialState, reducer, STDERR_TAIL_LINES, type Action, type AppState } from "./state";
import { sampleResult } from "./test/fixtures";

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
    expect(s.mixer).toEqual({ channels: [], speed: 1.5, keepPitch: false });
  });
});
