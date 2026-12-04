import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The worklet is a Vite worker URL import; the fake context below refuses to load it anyway.
vi.mock("./pitchCorrector.worklet.ts?worker&url", () => ({ default: "pitch-corrector.js" }));

import { AudioEngine } from "./audioEngine";

/** Just enough of the Web Audio API for the transport: it counts the sources that were started. */
class FakeContext {
  state: "suspended" | "running" = "suspended";
  currentTime = 0;
  sampleRate = 44100;
  destination = {};
  started = 0;
  /** Resolve functions of the resume() calls still waiting. */
  resumes: (() => void)[] = [];
  audioWorklet = { addModule: () => Promise.reject(new Error("no worklet in this test")) };

  createGain() {
    return { connect() {}, disconnect() {}, gain: { value: 1, setTargetAtTime() {}, setValueAtTime() {} } };
  }
  createBufferSource() {
    return {
      buffer: null,
      playbackRate: { value: 1, setValueAtTime() {} },
      connect() {},
      disconnect() {},
      start: () => void this.started++,
      stop() {},
      onended: null,
    };
  }
  decodeAudioData() {
    return Promise.resolve({ duration: 10, numberOfChannels: 2, getChannelData: () => new Float32Array(4) });
  }
  resume() {
    return new Promise<void>((done) => this.resumes.push(done));
  }
  /** The browser finishes waking the context up. */
  wake() {
    this.state = "running";
    for (const done of this.resumes.splice(0)) done();
  }
  close() {
    return Promise.resolve();
  }
}

async function engineWithTwoStems() {
  const engine = await AudioEngine.create(44100);
  await engine.addStem("drums", new ArrayBuffer(8));
  await engine.addStem("bass", new ArrayBuffer(8));
  return { engine, ctx: engine.ctx as unknown as FakeContext };
}

describe("AudioEngine.play while the audio context is waking up", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("starts each stem once when play is pressed twice", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const first = engine.play();
    const second = engine.play();
    ctx.wake();
    await Promise.all([first, second]);
    expect(engine.playing).toBe(true);
    expect(ctx.started).toBe(2);
  });

  it("stays paused when pause is pressed before the context is ready", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const pending = engine.play();
    engine.pause();
    ctx.wake();
    await pending;
    expect(engine.playing).toBe(false);
    expect(ctx.started).toBe(0);
  });

  it("plays normally once the context runs", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    await engine.play();
    expect(ctx.started).toBe(2);
    engine.pause();
    await engine.play();
    expect(ctx.started).toBe(4);
  });
});
