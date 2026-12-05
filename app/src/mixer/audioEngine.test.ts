import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The worklet is a Vite worker URL import; the fake context below refuses to load it anyway.
vi.mock("./pitchCorrector.worklet.ts?worker&url", () => ({ default: "pitch-corrector.js" }));

import { AudioEngine } from "./audioEngine";

interface FakeSource {
  buffer: { length: number } | null;
  loop: boolean;
  startedWith: { when: number; offset: number } | null;
}

/** A decoded buffer: 10 s of stereo at 44.1 kHz, every sample equal to its index (a ramp). */
function fakeBuffer(length = 441000, channels = 2, sampleRate = 44100) {
  const data = Array.from({ length: channels }, () => Float32Array.from({ length }, (_, i) => i));
  return {
    length,
    sampleRate,
    numberOfChannels: channels,
    duration: length / sampleRate,
    getChannelData: (ch: number) => data[ch],
    copyToChannel: (src: Float32Array, ch: number) => data[ch].set(src),
  };
}

/** Just enough of the Web Audio API for the transport: it counts the sources that were started. */
class FakeContext {
  state: "suspended" | "running" = "suspended";
  currentTime = 0;
  sampleRate = 44100;
  destination = {};
  started = 0;
  sources: FakeSource[] = [];
  clicks: { frequency: number; at: number }[] = [];
  /** Resolve functions of the resume() calls still waiting. */
  resumes: (() => void)[] = [];
  audioWorklet: { addModule: () => Promise<unknown> } = { addModule: () => Promise.reject(new Error("no worklet in this test")) };

  createGain() {
    return {
      connect() {},
      disconnect() {},
      // A smoothed change lands on its target here: the tests read where each gain is going.
      gain: {
        value: 1,
        setTargetAtTime(v: number) {
          this.value = v;
        },
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
    };
  }
  createBufferSource() {
    const source: FakeSource & Record<string, unknown> = {
      buffer: null,
      loop: false,
      startedWith: null,
      playbackRate: { value: 1, setValueAtTime() {} },
      connect() {},
      disconnect() {},
      start: (when: number, offset: number) => {
        this.started++;
        source.startedWith = { when, offset };
      },
      stop() {},
      onended: null,
    };
    this.sources.push(source);
    return source;
  }
  createOscillator() {
    const osc = {
      frequency: { value: 0 },
      connect() {},
      start: (at: number) => this.clicks.push({ frequency: osc.frequency.value, at }),
      stop() {},
      onended: null,
    };
    return osc;
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    const b = fakeBuffer(length, channels, sampleRate);
    for (let ch = 0; ch < channels; ch++) b.getChannelData(ch).fill(0);
    return b;
  }
  decodeAudioData() {
    return Promise.resolve(fakeBuffer());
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

describe("AudioEngine loop and count-in", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function running() {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    return { engine, ctx };
  }

  it("plays every stem from the same-length loop copy, looping, inside the loop", async () => {
    const { engine, ctx } = await running();
    await engine.seek(4.5);
    engine.setLoop({ start: 4, end: 6 });
    await engine.play();
    const started = ctx.sources.filter((s) => s.startedWith);
    expect(started).toHaveLength(2);
    expect(started.every((s) => s.loop && s.buffer?.length === 88200)).toBe(true);
    expect(started.map((s) => s.startedWith!.offset)).toEqual([0.5, 0.5]); // 4.5 s is 0.5 s into the loop
    expect(new Set(started.map((s) => s.startedWith!.when)).size).toBe(1);
    expect(engine.loopRegion).toEqual({ start: 4, end: 6 });
  });

  it("a loop set while paused outside it moves the playhead to its start; clearing it plays the whole track again", async () => {
    const { engine, ctx } = await running();
    await engine.seek(8);
    engine.setLoop({ start: 2, end: 3 });
    expect(engine.position).toBe(2);
    engine.setLoop(null);
    await engine.play();
    const last = ctx.sources[ctx.sources.length - 1];
    expect(last.loop).toBe(false);
    expect(last.buffer?.length).toBe(441000);
  });

  it("changing the loop while playing restarts the stems once, without a count-in", async () => {
    const { engine, ctx } = await running();
    engine.setCountIn(0.5);
    await engine.play({ countIn: true });
    expect(ctx.clicks).toHaveLength(4);
    const before = ctx.started;
    engine.setLoop({ start: 1, end: 2 });
    await Promise.resolve();
    expect(ctx.started - before).toBe(2);
    expect(ctx.clicks).toHaveLength(4);
    engine.setLoop({ start: 1, end: 2 }); // the same loop again: nothing restarts
    expect(ctx.started - before).toBe(2);
  });

  it("counts in one bar at the speed in force, accent first, then starts the music on the next beat", async () => {
    const { engine, ctx } = await running();
    engine.setRate(0.5);
    engine.setCountIn(0.5); // 120 BPM at 1.00x -> 1 s per click at 0.50x
    await engine.play({ countIn: true });
    ctx.clicks.forEach((c, i) => expect(c.at - ctx.clicks[0].at).toBeCloseTo(i, 9));
    expect(ctx.clicks[0].frequency).toBeGreaterThan(ctx.clicks[1].frequency);
    const musicAt = ctx.sources[0].startedWith!.when;
    expect(musicAt - ctx.clicks[0].at).toBeCloseTo(4, 9);
    expect(engine.countingIn).toBe(true);
    expect(engine.position).toBe(0); // the playhead waits for the music
  });

  it("does not count in without a tempo, nor on a restart after a seek", async () => {
    const { engine, ctx } = await running();
    engine.setCountIn(null);
    await engine.play({ countIn: true });
    expect(ctx.clicks).toHaveLength(0);
    engine.setCountIn(0.5);
    await engine.seek(3);
    expect(ctx.clicks).toHaveLength(0);
  });

  it("never stops at the end of the track while looping", async () => {
    const { engine, ctx } = await running();
    engine.setLoop({ start: 9, end: 10 });
    await engine.play();
    ctx.currentTime = 500;
    expect(engine.tick()).toBe(false);
    expect(engine.playing).toBe(true);
    expect(engine.position).toBeGreaterThanOrEqual(9);
    expect(engine.position).toBeLessThan(10);
  });
});

describe("AudioEngine: the original next to the parts, and changed parts", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const gains = (engine: AudioEngine) => {
    const snap = engine.debugSnapshot() as unknown as { tracks: Record<string, { gain: number }>; original: { gain: number } | null };
    return { ...Object.fromEntries(Object.entries(snap.tracks).map(([k, v]) => [k, v.gain])), original: snap.original?.gain ?? null };
  };

  it("plays the original alone in sync with the parts, and the mix again on the way back", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    await engine.setOriginal(new ArrayBuffer(8));
    expect(engine.hasOriginal).toBe(true);
    engine.setGains({ drums: 0.5, bass: 0 });
    expect(gains(engine)).toEqual({ drums: 0.5, bass: 0, original: 0 });
    ctx.state = "running";
    await engine.play();
    expect(ctx.started).toBe(3); // the original starts with the parts, so a switch is instant
    expect(new Set(ctx.sources.map((s) => s.startedWith?.offset))).toEqual(new Set([0]));
    engine.setListenOriginal(true);
    expect(gains(engine)).toEqual({ drums: 0, bass: 0, original: 1 });
    engine.setGains({ drums: 1, bass: 1 }); // the mixer moves meanwhile: still the original
    expect(gains(engine)).toEqual({ drums: 0, bass: 0, original: 1 });
    engine.setListenOriginal(false);
    expect(gains(engine)).toEqual({ drums: 1, bass: 1, original: 0 });
  });

  it("without a kept original, plays every part at full volume as the original", async () => {
    const { engine } = await engineWithTwoStems();
    engine.setGains({ drums: 0, bass: 0.2 });
    engine.setListenOriginal(true);
    expect(gains(engine)).toEqual({ drums: 1, bass: 1, original: null });
  });

  it("swaps changed parts in while playing, from the same point, adding and removing parts", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    engine.setGains({ drums: 1, bass: 0.5 });
    ctx.state = "running";
    await engine.play();
    ctx.currentTime = 2;
    const at = engine.position;
    const decoded = await engine.swapStems([{ name: "bass", bytes: new ArrayBuffer(8) }, { name: "guitar", bytes: new ArrayBuffer(8) }], ["drums"]);
    expect(Object.keys(decoded)).toEqual(["bass", "guitar"]);
    expect(engine.playing).toBe(true);
    const restarted = ctx.sources.slice(-2);
    expect(restarted.map((s) => s.startedWith?.offset)).toEqual([at, at]);
    // The bass keeps its volume; a new part plays at full volume until the mixer says otherwise.
    expect(gains(engine)).toEqual({ bass: 0.5, guitar: 1, original: null });
  });
});

describe("AudioEngine.heardPosition: the playhead follows what is heard", () => {
  /** A context whose worklet loads, so the engine has a pitch corrector. */
  class ContextWithWorklet extends FakeContext {
    audioWorklet = { addModule: () => Promise.resolve() };
  }
  class FakeWorkletNode {
    parameters = new Map([["ratio", { value: 1, setValueAtTime(v: number) { this.value = v; } }]]);
    connect() {}
    disconnect() {}
  }
  beforeEach(() => {
    vi.stubGlobal("AudioContext", ContextWithWorklet);
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is the sources' position at 1.00x, and behind it by the corrector's delay at other speeds", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    expect(engine.pitchCorrectionAvailable).toBe(true);
    await engine.play();
    ctx.currentTime = 1;
    expect(engine.correctorDelay()).toBe(0);
    expect(engine.heardPosition).toBe(engine.position);

    engine.setRate(0.5); // pitch kept: the corrector moves the mix up an octave, 50 ms later
    ctx.currentTime = 2;
    const delay = engine.correctorDelay();
    expect(delay).toBeGreaterThan(0.045);
    expect(delay).toBeLessThan(0.051);
    expect(engine.position - engine.heardPosition).toBeCloseTo(delay * 0.5, 6);

    engine.setKeepPitch(false); // a tape: the corrector passes the sound through
    expect(engine.correctorDelay()).toBe(0);
    engine.setSemitones(2); // at 1.00x a transpose alone delays it too
    engine.setRate(1);
    expect(engine.correctorDelay()).toBeGreaterThan(0.03);
    engine.pause();
    expect(engine.correctorDelay()).toBe(0);
    expect(engine.heardPosition).toBe(engine.position);
  });

  it("also subtracts the output's latency, when the browser reports a sensible one", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    await engine.play();
    ctx.currentTime = 3;
    const at = engine.position;
    (ctx as unknown as { outputLatency: number }).outputLatency = 0.064;
    expect(engine.soundDelay()).toBeCloseTo(0.064, 9);
    expect(at - engine.heardPosition).toBeCloseTo(0.064, 6);
    // Pause stops where the sound was, so the playhead does not jump forward by the delay.
    const heard = engine.heardPosition;
    engine.pause();
    expect(engine.position).toBeCloseTo(heard, 9);
    expect(engine.heardPosition).toBeCloseTo(heard, 9);
    await engine.play();
    ctx.currentTime = 4;
    (ctx as unknown as { outputLatency: number }).outputLatency = 3; // nonsense: ignored
    expect(engine.soundDelay()).toBe(0);
    (ctx as unknown as { outputLatency: number }).outputLatency = Number.NaN;
    expect(engine.soundDelay()).toBe(0);
  });
});
