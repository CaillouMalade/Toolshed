import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineSlot, keepsEngine, playedStems, releaseReason, restoreAt, SILENT_PART_SHARE, silentPart } from "./usePlayer";
import { AudioEngine } from "./mixer/audioEngine";
import { initialState, reducer, type Action, type AppState } from "./state";
import { sampleResult } from "./test/fixtures";
import { FakeContext, ramp } from "./test/fakeAudio";
import type { LibraryEntry } from "./contract";

describe("parts not read for playback", () => {
  it("skips only a part the engine did not find that holds next to no energy", () => {
    expect(silentPart({ present: false, energy_share: 0 })).toBe(true);
    expect(silentPart({ present: false, energy_share: SILENT_PART_SHARE / 2 })).toBe(true);
    // Not found but audible (quiet bleed of 1 % of the energy): still played.
    expect(silentPart({ present: false, energy_share: 0.01 })).toBe(false);
    expect(silentPart({ present: true, energy_share: 0 })).toBe(false);
    // An older result without the share: read.
    expect(silentPart({ present: false } as never)).toBe(false);
  });

  it("reads a silent part once it is shown anyway (present: true), and every part when all are silent", () => {
    const drums = { name: "drums", present: true, energy_share: 0.6 };
    const piano = { name: "piano", present: false, energy_share: 0 };
    expect(playedStems([drums, piano])).toEqual([drums]);
    expect(playedStems([drums, { ...piano, present: true }]).map((s) => s.name)).toEqual(["drums", "piano"]);
    expect(playedStems([piano])).toEqual([piano]);
  });
});

// ---- leaving a track always stops and releases its audio (v0.4.1) ----

vi.mock("./mixer/pitchCorrector.worklet.ts?worker&url", () => ({ default: "pitch-corrector.js" }));

async function playingEngine() {
  const engine = await AudioEngine.create();
  engine.addStem("drums", ramp());
  engine.addStem("bass", ramp());
  const ctx = engine.ctx as unknown as FakeContext;
  const play = engine.play();
  ctx.wake();
  await play;
  return { engine, ctx };
}

describe("the mixer's audio engine slot", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opening another track while one plays stops the first and closes its context", async () => {
    const released: [string, boolean][] = [];
    const slot = new EngineSlot((why, wasPlaying) => released.push([why, wasPlaying]));
    const first = await playingEngine();
    slot.install(first.engine);
    expect(first.ctx.sounding).toBe(2);

    // The Library dialog opens a second track: its engine goes in the slot.
    const second = await AudioEngine.create();
    second.addStem("drums", ramp());
    slot.install(second);
    await Promise.resolve();

    expect(slot.current).toBe(second);
    expect(first.engine.released).toBe(true);
    expect(first.engine.playing).toBe(false);
    expect(first.ctx.state).toBe("closed");
    expect(first.ctx.sources.every((s) => s.stoppedAt !== null)).toBe(true);
    expect(first.ctx.sounding).toBe(0);
    expect(released).toEqual([["another track opened", true]]);
    expect(second.released).toBe(false);
  });

  it("release stops the engine once; a released engine cannot play again", async () => {
    const slot = new EngineSlot();
    const { engine, ctx } = await playingEngine();
    slot.install(engine);
    expect(slot.release("back to the start screen")).toBe(true);
    expect(slot.release("back to the start screen")).toBe(false);
    expect(slot.current).toBe(null);
    await Promise.resolve();
    expect(ctx.state).toBe("closed");
    const started = ctx.started;
    await engine.play();
    expect(engine.playing).toBe(false);
    expect(ctx.started).toBe(started);
  });

  it("the metronome's clicks and timer stop with the engine", async () => {
    vi.useFakeTimers();
    try {
      const slot = new EngineSlot();
      const { engine, ctx } = await playingEngine();
      engine.setBeats([0, 0.5, 1, 1.5, 2]);
      engine.setMetronome(true);
      slot.install(engine);
      const clicks = ctx.clicks.length;
      expect(clicks).toBeGreaterThan(0);
      slot.release("another track opened");
      ctx.currentTime = 1;
      vi.advanceTimersByTime(2000);
      expect(ctx.clicks.length).toBe(clicks);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("installing the same engine twice keeps it", async () => {
    const slot = new EngineSlot();
    const { engine } = await playingEngine();
    slot.install(engine);
    slot.install(engine);
    expect(engine.released).toBe(false);
  });
});

describe("every way out of a track leaves the mixer's phase", () => {
  const entry = { id: "run-b", is_link: false, model: "htdemucs_6s" } as LibraryEntry;
  const ready = (): AppState =>
    ([
      { type: "run_requested", inputPath: "a.wav" },
      { type: "run_succeeded", outcome: { run_dir: "run-a", result: sampleResult() } },
      { type: "audio_loaded" },
    ] as Action[]).reduce(reducer, initialState);

  // usePlayer keeps its engine only in "ready": each of these must leave it, so the engine is
  // released (the v0.4.0 bug: Library -> another track went to "loading_audio" and was skipped).
  const ways: [string, Action][] = [
    ["another track from the library", { type: "library_opened", outcome: { run_dir: "run-b", result: sampleResult() }, entry, inputPath: "b.wav", label: null }],
    ["a new separation (file, link, Fix menu)", { type: "run_requested", inputPath: "b.wav" }],
    ["back to the start screen", { type: "reset" }],
  ];
  for (const [what, action] of ways) {
    it(what, () => {
      const next = reducer(ready(), action);
      expect(next.phase).not.toBe("ready");
      expect(releaseReason(next.phase)).not.toBe("the track closed");
    });
  }

  it("only the mixer itself keeps the engine: a track still loading does not", () => {
    expect(keepsEngine("ready")).toBe(true);
    for (const phase of ["idle", "running", "loading_audio", "error"] as const) expect(keepsEngine(phase)).toBe(false);
  });

  it("names each reason in the activity log's words", () => {
    expect(releaseReason("loading_audio")).toBe("another track opened");
    expect(releaseReason("running")).toBe("a new separation started");
    expect(releaseReason("idle")).toBe("back to the start screen");
    expect(releaseReason("error")).toBe("an error replaced the track");
  });
});

describe("a track reopened where it was left (practice memory, a prototype)", () => {
  const engine = (playing = false) => {
    const calls: string[] = [];
    return { calls, playing, duration: 183.42, seek: (s: number) => calls.push(`seek ${s}`), play: () => calls.push("play") };
  };

  it("applies the restored position, and nothing plays", () => {
    const e = engine();
    expect(restoreAt(e, 72.4)).toBe(72.4);
    expect(e.calls).toEqual(["seek 72.4"]);
    expect(e.playing).toBe(false);
  });

  it("stays inside the track; does nothing at 0, without an engine, or once it plays", () => {
    const e = engine();
    expect(restoreAt(e, 999)).toBeCloseTo(183.37);
    expect(restoreAt(engine(), 0)).toBeNull();
    expect(restoreAt(null, 10)).toBeNull();
    const playing = engine(true);
    expect(restoreAt(playing, 10)).toBeNull();
    expect(playing.calls).toEqual([]);
  });

  it("works on the real engine: paused, at the position, no source started", async () => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const e = await AudioEngine.create();
      e.addStem("drums", ramp());
      expect(restoreAt(e, 4.5)).toBe(4.5);
      await Promise.resolve();
      expect(e.playing).toBe(false);
      expect(e.position).toBeCloseTo(4.5);
      await e.dispose();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
