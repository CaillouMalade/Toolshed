// The ladder in the audio engine, on a stand-in for Web Audio: what is scheduled, when, and what
// is left when it stops. The sound itself is rendered in the app's web view (dev/drillCheck.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./pitchCorrector.worklet.ts?worker&url", () => ({ default: "pitch-corrector.js" }));

import { newDrill } from "../drills";
import { FakeContext, ramp, type FakeSource } from "../test/fakeAudio";
import { AudioEngine, PASS_FADE_IN_S, PASS_FADE_OUT_S, type DrillNews } from "./audioEngine";
import { METRONOME_LEVEL } from "./click";
import type { Drill } from "./drill";
import { shifterLatencyFrames } from "./phaseVocoder";

const RATE = 44100;
const A = 2;
const B = 3;
const BEATS = Array.from({ length: 20 }, (_, i) => i * 0.5);

class ContextWithWorklet extends FakeContext {
  audioWorklet = { addModule: () => Promise.resolve() };
}
class FakeWorkletNode {
  ratios: { value: number; at: number }[] = [];
  parameters = new Map([
    [
      "ratio",
      {
        value: 1,
        setValueAtTime: (value: number, at: number) => void this.ratios.push({ value, at }),
        cancelScheduledValues: (at: number) => void (this.ratios = this.ratios.filter((r) => r.at < at)),
      },
    ],
  ]);
  port = { messages: [] as unknown[], postMessage(m: unknown) { this.messages.push(m); } };
  constructor() {
    worklets.push(this);
  }
  connect() {}
  disconnect() {}
}
let worklets: FakeWorkletNode[] = [];

beforeEach(() => {
  worklets = [];
  vi.useFakeTimers();
  vi.stubGlobal("AudioContext", FakeContext);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const drill = (over: Partial<Drill> = {}): Drill => ({ ...newDrill(A, B, 1), ...over });

async function start(over: Partial<Drill> = {}, opts: { beats?: number[]; parts?: string[] } = {}) {
  const engine = await AudioEngine.create();
  const ctx = engine.ctx as unknown as FakeContext;
  for (const name of opts.parts ?? ["drums", "bass"]) engine.addStem(name, ramp());
  ctx.state = "running";
  engine.setBeats(opts.beats ?? BEATS);
  engine.setLoop({ start: A, end: B });
  const news: DrillNews[] = [];
  engine.setDrill(drill(over), { beatsPerBar: 4, onNews: (n) => news.push(n) });
  await engine.play();
  return { engine, ctx, news, passes: () => news.filter((n) => n.type === "pass").length };
}

/** Both clocks on by `seconds`, the timers running as they would. */
function run(ctx: FakeContext, seconds: number, step = 0.05) {
  for (let left = seconds; left > 1e-9; left -= step) {
    const dt = Math.min(step, left);
    ctx.currentTime += dt;
    vi.advanceTimersByTime(dt * 1000);
  }
}
/** The audio plays on while the page does nothing at all, then its timers run. */
function stall(ctx: FakeContext, seconds: number) {
  ctx.currentTime += seconds;
  vi.setSystemTime(Date.now() + seconds * 1000);
  vi.advanceTimersByTime(50);
  ctx.currentTime += 0.05;
}

type Plan = { token: number; pass: number; speed: number; clicksAt: number[]; musicAt: number; endsAt: number; passes: number; delay: number; looping: boolean };
const plans = (engine: AudioEngine) => (engine.debugSnapshot() as unknown as { drill: { passes: Plan[] } }).drill.passes;
const onFrame = (t: number) => Math.abs(t * RATE - Math.round(t * RATE)) < 1e-4;

/** Nothing left to sound: every source stopped by now, every click still to come taken back. */
function silentFrom(ctx: FakeContext) {
  for (const s of ctx.sources) expect(s.stoppedAt).toBeLessThanOrEqual(ctx.currentTime);
  for (const c of ctx.oscillators) if (c.at > ctx.currentTime) expect(c.stoppedAt).toBe(0);
}

describe("a drill's passes in the audio engine", () => {
  it("100 passes from 0.50x to 1.50x: every part of a pass starts and stops on one sample, as planned", async () => {
    const { engine, ctx, passes } = await start({ from_speed: 0.5, current_speed: 0.5, to_speed: 1.5, step: 0.01, passes_per_step: 1 }, { parts: ["a", "b", "c", "d"] });
    const seen = new Map<number, Plan>();
    while (passes() < 100) {
      for (const p of plans(engine)) seen.set(p.token, p);
      expect(plans(engine)).toHaveLength(2);
      run(ctx, 0.05);
    }
    const byStart = new Map<number, FakeSource[]>();
    for (const s of ctx.sources) byStart.set(s.startedWith!.when, [...(byStart.get(s.startedWith!.when) ?? []), s]);
    let before = 0;
    for (const p of [...seen.values()].slice(0, 100)) {
      const sources = byStart.get(p.musicAt)!;
      expect(sources).toHaveLength(4);
      expect(onFrame(p.musicAt)).toBe(true);
      for (const s of sources) {
        expect(s.loop).toBe(false);
        expect(s.startedWith!.offset).toBeCloseTo(A, 9);
        expect(s.stoppedAt).toBe(p.endsAt);
        expect(s.playbackRate.value).toBe(p.speed);
      }
      expect(p.endsAt - p.musicAt).toBeCloseTo((B - A) / p.speed, 9);
      // Four clicks a beat apart at this speed, up to the music, within a sample of the formula.
      const lead = (4 * 0.5) / p.speed;
      if (before) expect(p.musicAt - before - lead).toBeLessThanOrEqual(1 / RATE + 1e-9);
      p.clicksAt.forEach((at, i) => expect(at).toBeCloseTo(p.musicAt - ((4 - i) * 0.5) / p.speed, 9));
      for (const at of p.clicksAt) expect(ctx.oscillators.some((c) => c.at === at)).toBe(true);
      before = p.endsAt;
    }
    expect([...seen.values()][99].speed).toBe(1.49);
    await engine.dispose();
  });

  it("the usual ladder is exactly 28 passes, then the loop goes on uncounted", async () => {
    const { engine, ctx, news, passes } = await start();
    for (let i = 0; i < 4000 && engine.drillPhase !== "done"; i++) run(ctx, 0.05);
    expect(passes()).toBe(28);
    const last = news[27];
    expect(last.type === "pass" && last.run.drill).toMatchObject({ current_speed: 1, best_speed: 1 });
    const started = ctx.started;
    run(ctx, 12);
    expect(passes()).toBe(28);
    expect(ctx.started).toBeGreaterThan(started);
    expect(engine.playing).toBe(true);
    await engine.dispose();
  });

  it("each pass fades in over 2 ms and out over 10", async () => {
    const { engine, ctx } = await start();
    const [p] = plans(engine);
    expect(ctx.sources[0].envelope).toEqual([
      { kind: "set", value: 0, at: p.musicAt },
      { kind: "ramp", value: 1, at: p.musicAt + PASS_FADE_IN_S },
      { kind: "set", value: 1, at: p.endsAt - PASS_FADE_OUT_S },
      { kind: "ramp", value: 0, at: p.endsAt },
    ]);
    await engine.dispose();
  });

  it("a page stalled for 80 % of a pass does not delay the next one", async () => {
    const { engine, ctx, passes } = await start();
    for (let n = 0; n < 12; n++) {
      const [now, next] = plans(engine);
      // Up to the music, then nothing runs for most of the pass, up to just past its end.
      run(ctx, now.musicAt + 0.2 * (now.endsAt - now.musicAt) - ctx.currentTime);
      // Its sources and clicks are with the audio thread already.
      expect(ctx.sources.filter((s) => s.startedWith!.when === next.musicAt)).toHaveLength(2);
      stall(ctx, 0.8 * (now.endsAt - now.musicAt));
      expect(passes()).toBe(n + 1);
      expect(plans(engine)[0]).toMatchObject({ token: next.token, musicAt: next.musicAt });
    }
    await engine.dispose();
  });

  it("paused at any point of a pass: no source or click is left, and play counts in again", async () => {
    const probe = await start();
    const [p] = plans(probe.engine);
    await probe.engine.dispose();
    const e = 0.001;
    const points = [0, p.clicksAt[0], p.clicksAt[3], p.musicAt, p.musicAt + 0.5, p.endsAt - 0.005, p.endsAt].flatMap((t) => [t - e, t, t + e]).filter((t) => t >= 0);
    for (const t of [...points, p.endsAt + 0.3, p.endsAt + 1]) {
      const { engine, ctx, passes } = await start();
      run(ctx, t, 0.05);
      engine.pause();
      expect(engine.playing).toBe(false);
      expect(engine.drillPhase).toBe("paused");
      silentFrom(ctx);
      const counted = passes();
      expect(counted, `paused at ${t}`).toBe(t >= p.endsAt - 1e-9 ? 1 : 0);
      const [sources, clicks, at] = [ctx.started, ctx.oscillators.length, engine.position];
      run(ctx, 10);
      expect([ctx.started, ctx.oscillators.length, passes()]).toEqual([sources, clicks, counted]);
      if (t <= p.musicAt || t >= p.endsAt) expect(at).toBeCloseTo(A, 4);
      // It goes on from there, with a count-in, and the pass still counts at B.
      await engine.play();
      const [again] = plans(engine);
      expect(again.clicksAt).toHaveLength(4);
      run(ctx, again.endsAt - ctx.currentTime + 0.05);
      expect(passes()).toBe(counted + 1);
      await engine.dispose();
    }
  });

  it("the playhead waits at A during the count-in, and follows the pass", async () => {
    const { engine, ctx } = await start();
    const [p, next] = plans(engine);
    run(ctx, p.musicAt / 2);
    expect(engine.heardPosition).toBeCloseTo(A, 6);
    expect(engine.drillPhase).toBe("counting");
    run(ctx, p.musicAt + 0.5 - ctx.currentTime);
    expect(engine.heardPosition).toBeCloseTo(A + 0.5 * 0.7, 6);
    expect(engine.drillPhase).toBe("playing");
    run(ctx, next.musicAt - 0.5 - ctx.currentTime);
    expect(engine.heardPosition).toBeCloseTo(A, 6);
    await engine.dispose();
  });

  it("back to A starts the pass over; a jump inside the loop is not a pass; one outside ends the drill", async () => {
    const { engine, ctx, passes } = await start();
    const [p] = plans(engine);
    run(ctx, p.musicAt + 0.5);
    await engine.seek(A);
    run(ctx, p.endsAt - ctx.currentTime + 0.1);
    expect(passes()).toBe(0);
    run(ctx, plans(engine)[0].endsAt - ctx.currentTime + 0.05);
    expect(passes()).toBe(1);

    run(ctx, plans(engine)[0].musicAt - ctx.currentTime + 0.2);
    await engine.seek(A + 0.5);
    expect(plans(engine)[0].clicksAt).toHaveLength(0);
    run(ctx, plans(engine)[0].endsAt - ctx.currentTime + 0.05);
    expect(passes()).toBe(1);
    run(ctx, plans(engine)[0].endsAt - ctx.currentTime + 0.05);
    expect(passes()).toBe(2);

    engine.setLoop(null);
    await engine.seek(7);
    expect(engine.drillPhase).toBe("idle");
    expect(engine.position).toBeCloseTo(7, 6);
    run(ctx, 1);
    expect(passes()).toBe(2);
    await engine.dispose();
  });

  it("changed parts: the pass starts over from A with them", async () => {
    const { engine, ctx, passes } = await start();
    const [p] = plans(engine);
    run(ctx, p.musicAt + 0.6);
    const before = ctx.sources.length;
    engine.swapStems([{ name: "bass", pcm: ramp() }], []);
    const [again] = plans(engine);
    expect(ctx.sources.slice(before, before + 2).every((s) => s.startedWith!.when === again.musicAt && Math.abs(s.startedWith!.offset - A) < 1e-9)).toBe(true);
    expect(ctx.sources.slice(0, before).every((s) => s.stoppedAt! <= ctx.currentTime + 0.03)).toBe(true);
    run(ctx, again.endsAt - ctx.currentTime - 0.1);
    expect(passes()).toBe(0);
    run(ctx, 0.2);
    expect(passes()).toBe(1);
    await engine.dispose();
  });

  it("loop change, another speed, stop and the track's end each drop everything scheduled", async () => {
    const stops: ((e: AudioEngine) => unknown)[] = [(e) => e.setLoop({ start: 5, end: 6 }), (e) => e.setRate(0.9), (e) => e.setDrill(null), (e) => e.dispose()];
    for (const stop of stops) {
      const { engine, ctx, passes } = await start();
      run(ctx, 1);
      const [sources, clicks] = [[...ctx.sources], [...ctx.oscillators]];
      await stop(engine);
      expect(engine.drillPhase).toBe("idle");
      for (const s of sources) expect(s.stoppedAt).toBeLessThanOrEqual(ctx.currentTime + 0.03);
      for (const c of clicks) if (c.at > ctx.currentTime) expect(c.stoppedAt).toBe(0);
      run(ctx, 5);
      expect(passes()).toBe(0);
      expect(ctx.oscillators).toHaveLength(clicks.length);
      await engine.dispose();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("the device stops, or the computer slept: paused at A, nothing counted", async () => {
    for (const lose of [(ctx: FakeContext) => void (ctx.state = "suspended"), () => {}]) {
      const { engine, ctx, news } = await start();
      run(ctx, plans(engine)[0].musicAt + 0.5);
      lose(ctx);
      // The computer's clock goes on, the audio's does not.
      vi.advanceTimersByTime(3000);
      expect(engine.playing).toBe(false);
      expect(news).toEqual([{ type: "interrupted" }]);
      expect(engine.position).toBeCloseTo(A, 4);
      silentFrom(ctx);
      await engine.dispose();
    }
  });

  it("the count-in is heard with the clicks turned off, at their usual level", async () => {
    const { engine, ctx } = await start();
    engine.setMetronomeVolume(-30);
    engine.setDrill(drill(), {});
    const plan = plans(engine)[0];
    expect(ctx.oscillators.filter((c) => plan.clicksAt.includes(c.at) && c.stoppedAt > 0).map((c) => c.level)).toEqual([1, 1, 1, 1].map(() => METRONOME_LEVEL));
    await engine.dispose();
  });
});

describe("passes that run on", () => {
  it("count-in at a speed change only: one looping source for the passes at a speed", async () => {
    const { engine, ctx, passes } = await start({ count_in: "on_step" });
    const [first, second] = plans(engine);
    expect(first).toMatchObject({ passes: 4, looping: true, speed: 0.7 });
    expect(first.endsAt - first.musicAt).toBeCloseTo((4 * (B - A)) / 0.7, 9);
    expect(second).toMatchObject({ speed: 0.75, passes: 4 });
    expect(second.clicksAt).toHaveLength(4);
    expect(second.musicAt - first.endsAt).toBeCloseTo(2 / 0.75, 4);
    run(ctx, first.musicAt + 2.5 / 0.7);
    expect(passes()).toBe(2);
    for (let i = 0; i < 4000 && engine.drillPhase !== "done"; i++) run(ctx, 0.05);
    expect(passes()).toBe(28);
    // Seven speeds, two parts, each one source: at the last speed it goes on as a loop.
    expect(ctx.started).toBe(14);
    expect(plans(engine)).toHaveLength(1);
    run(ctx, 20);
    expect(ctx.started).toBe(14);
    await engine.dispose();
  });

  it("without beats: no click, half a second of silence at a speed change and none before the first", async () => {
    const { engine, ctx, passes } = await start({}, { beats: [] });
    const [first, second] = plans(engine);
    expect(first.musicAt).toBeLessThan(0.03);
    expect(second.musicAt - first.endsAt).toBeCloseTo(0.5, 4);
    for (let i = 0; i < 4000 && engine.drillPhase !== "done"; i++) run(ctx, 0.05);
    expect(passes()).toBe(28);
    expect(ctx.oscillators).toHaveLength(0);
    await engine.dispose();
  });
});

describe("the pitch corrector between two speeds", () => {
  it("changes ratio and forgets what it held only once the pass before is heard to its end", async () => {
    vi.stubGlobal("AudioContext", ContextWithWorklet);
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    const { engine } = await start({ passes_per_step: 1 });
    const [node] = worklets;
    const [first, second] = plans(engine);
    expect(first.delay).toBeCloseTo(shifterLatencyFrames(RATE, 1 / 0.7) / RATE, 9);
    const gapStart = first.endsAt + first.delay;
    expect(node.ratios.at(-1)).toEqual({ value: expect.closeTo(1 / 0.75, 6), at: gapStart });
    expect(node.port.messages.at(-1)).toEqual({ resetAt: gapStart });
    expect(second.musicAt).toBeGreaterThan(gapStart);
    // The clicks are not delayed by it: they are placed later to meet the music.
    expect(second.clicksAt[3]).toBeCloseTo(second.musicAt + second.delay - 0.5 / 0.75, 9);
    // Stopping forgets the change still to come.
    engine.pause();
    expect(node.ratios.some((r) => r.at === gapStart)).toBe(false);
    expect(node.port.messages.at(-1)).toBe("cancel");
    await engine.dispose();
  });
});
