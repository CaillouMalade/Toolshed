import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The worklet is a Vite worker URL import; the fake context below refuses to load it anyway.
vi.mock("./pitchCorrector.worklet.ts?worker&url", () => ({ default: "pitch-corrector.js" }));

import { AudioEngine, IDLE_SUSPEND_MS, START_DELAY_S } from "./audioEngine";
import { buildLoopChannels } from "./practice";

interface FakeSource {
  buffer: { length: number } | null;
  loop: boolean;
  startedWith: { when: number; offset: number } | null;
  stoppedAt: number | null;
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
    copyToChannel: (src: Float32Array, ch: number, at = 0) => data[ch].set(src, at),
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
        /** How the value was last changed: "smoothed" or "at once". */
        lastChange: null as string | null,
        setTargetAtTime(v: number) {
          this.value = v;
          this.lastChange = "smoothed";
        },
        setValueAtTime(v: number) {
          this.value = v;
          this.lastChange = "at once";
        },
        cancelScheduledValues() {},
        linearRampToValueAtTime(v: number) {
          this.value = v;
        },
        exponentialRampToValueAtTime() {},
      },
    };
  }
  createBufferSource() {
    const source: FakeSource & Record<string, unknown> = {
      buffer: null,
      loop: false,
      startedWith: null,
      stoppedAt: null,
      playbackRate: { value: 1, setValueAtTime() {} },
      connect() {},
      disconnect() {},
      start: (when: number, offset: number) => {
        this.started++;
        source.startedWith = { when, offset };
      },
      stop: (at = 0) => {
        source.stoppedAt = at;
      },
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

/** 10 s of stereo at 44.1 kHz, every sample equal to its index (a ramp). */
function ramp(length = 441000) {
  const data = Float32Array.from({ length }, (_, i) => i);
  return { channels: [data, data], sampleRate: 44100 };
}

async function engineWithTwoStems() {
  const engine = await AudioEngine.create();
  engine.addStem("drums", ramp());
  engine.addStem("bass", ramp());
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

describe("AudioEngine loop and metronome", () => {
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

  it("changing the loop while playing restarts the stems once, and clicks nothing on play (no count-in since v0.3.2)", async () => {
    const { engine, ctx } = await running();
    await engine.play();
    expect(ctx.clicks).toHaveLength(0);
    const before = ctx.started;
    engine.setLoop({ start: 1, end: 2 });
    await Promise.resolve();
    expect(ctx.started - before).toBe(2);
    engine.setLoop({ start: 1, end: 2 }); // the same loop again: nothing restarts
    expect(ctx.started - before).toBe(2);
    expect("setCountIn" in engine).toBe(false);
  });

  it("clicks the metronome on the beats while playing, and stops clicking on pause", async () => {
    const { engine, ctx } = await running();
    engine.setBeats([0, 0.5, 1, 1.5, 2]);
    engine.setMetronome(true);
    expect(ctx.clicks).toHaveLength(0); // not before play
    await engine.play();
    const start = ctx.sources[0].startedWith!.when;
    for (let t = 0; t <= 1.6; t += 0.05) {
      ctx.currentTime = start + t;
      engine.pumpMetronome();
    }
    expect(ctx.clicks.map((c) => c.at - start).map((t) => Math.round(t * 1000) / 1000)).toEqual([0, 0.5, 1, 1.5]);
    expect(ctx.clicks.every((c) => c.frequency === 880)).toBe(true);
    expect(engine.debugSnapshot()).toMatchObject({ metronome: true });
    engine.pause();
    const n = ctx.clicks.length;
    ctx.currentTime += 1;
    engine.pumpMetronome();
    expect(ctx.clicks).toHaveLength(n);
    engine.setMetronome(false);
    await engine.play();
    ctx.currentTime += 1;
    engine.pumpMetronome();
    expect(ctx.clicks).toHaveLength(n);
    expect(engine.metronomeOn).toBe(false);
    engine.dispose();
  });

  it("has no metronome without beat times", async () => {
    const { engine } = await running();
    engine.setMetronome(true);
    expect(engine.metronomeOn).toBe(false);
    engine.dispose();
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
    engine.setOriginal(ramp());
    expect(engine.hasOriginal).toBe(true);
    engine.setGains({ drums: 0.5, bass: 0 });
    expect(gains(engine)).toEqual({ drums: 0.5, bass: 0, original: 0 });
    ctx.state = "running";
    await engine.play();
    expect(ctx.started).toBe(2); // the original plays only while it is heard
    ctx.currentTime = 1;
    engine.setListenOriginal(true);
    expect(ctx.started).toBe(3);
    const original = ctx.sources[2];
    const first = ctx.sources[0].startedWith!.when;
    const when = Math.ceil((1 + START_DELAY_S) * 44100) / 44100;
    // Started at the point the parts will have reached then, on the same clock.
    expect(original.startedWith!.when).toBeCloseTo(when, 9);
    expect(original.startedWith!.offset).toBeCloseTo(when - first, 9);
    expect(gains(engine)).toEqual({ drums: 0, bass: 0, original: 1 });
    engine.setGains({ drums: 1, bass: 1 }); // the mixer moves meanwhile: still the original
    expect(gains(engine)).toEqual({ drums: 0, bass: 0, original: 1 });
    engine.setListenOriginal(false);
    expect(gains(engine)).toEqual({ drums: 1, bass: 1, original: 0 });
    expect(original.stoppedAt).toBeGreaterThan(when); // after its fade
  });

  it("loads the original late: asked for while playing, it comes in at once, in step", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    await engine.play();
    engine.setListenOriginal(true); // not loaded yet: the parts stand in, at full volume
    expect(gains(engine)).toEqual({ drums: 1, bass: 1, original: null });
    ctx.currentTime = 2;
    engine.setOriginal(ramp());
    expect(ctx.started).toBe(3);
    expect(gains(engine)).toEqual({ drums: 0, bass: 0, original: 1 });
  });

  it("sets the mix at once while stopped, and smoothly while playing", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const change = () => (engine as unknown as { tracks: Map<string, { gain: { gain: { lastChange: string } } }> }).tracks.get("bass")!.gain.gain.lastChange;
    engine.setGains({ drums: 1, bass: 0 });
    expect(change()).toBe("at once");
    ctx.state = "running";
    await engine.play();
    engine.setGains({ drums: 1, bass: 1 });
    expect(change()).toBe("smoothed");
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
    const decoded = engine.swapStems([{ name: "bass", pcm: ramp() }, { name: "guitar", pcm: ramp() }], ["drums"]);
    expect(Object.keys(decoded)).toEqual(["bass", "guitar"]);
    expect(engine.playing).toBe(true);
    const restarted = ctx.sources.slice(-2);
    // From the point the old sources reach when the new ones start, which is when the old ones stop.
    const reached = restarted[0].startedWith!.when - ctx.sources[0].startedWith!.when;
    expect(restarted.map((s) => s.startedWith?.offset)).toEqual([reached, reached]);
    expect(reached).toBeCloseTo(2, 3);
    expect(ctx.sources[0].stoppedAt).toBe(restarted[0].startedWith!.when);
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
    port = { messages: [] as unknown[], postMessage(m: unknown) { this.messages.push(m); } };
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

describe("AudioEngine: nothing between the parts and the speakers at 1.00x", () => {
  class ContextWithWorklet extends FakeContext {
    audioWorklet = { addModule: () => Promise.resolve() };
    /** Connections into the corrector, counted on the mix bus. */
    links = 0;
    createGain() {
      const g = super.createGain() as unknown as { connect: (n: unknown) => void; disconnect: (n?: unknown) => void };
      g.connect = (n: unknown) => {
        if (n instanceof FakeWorkletNode) this.links++;
      };
      g.disconnect = (n?: unknown) => {
        if (n instanceof FakeWorkletNode) this.links--;
      };
      return g as unknown as ReturnType<FakeContext["createGain"]>;
    }
  }
  class FakeWorkletNode {
    parameters = new Map([["ratio", { value: 1, setValueAtTime(v: number) { this.value = v; } }]]);
    port = { messages: [] as unknown[], postMessage(m: unknown) { this.messages.push(m); } };
    connect() {}
    disconnect() {}
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", ContextWithWorklet);
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("brings the pitch corrector in for a speed or a transpose, and takes it out again", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const c = ctx as unknown as ContextWithWorklet;
    expect(engine.pitchCorrectionAvailable).toBe(true);
    expect(engine.correctorInPath).toBe(false);
    expect(c.links).toBe(0);
    engine.setRate(0.7);
    expect(engine.correctorInPath).toBe(true);
    expect(c.links).toBe(1);
    engine.setKeepPitch(false); // a tape: speed alone needs no corrector
    expect(engine.correctorInPath).toBe(false);
    vi.advanceTimersByTime(200);
    expect(c.links).toBe(0);
    engine.setSemitones(-2);
    expect(engine.correctorInPath).toBe(true);
    engine.setSemitones(0);
    engine.setSemitones(1); // back before it was unplugged: it simply stays
    expect(c.links).toBe(1);
    engine.setSemitones(0);
    vi.advanceTimersByTime(200);
    expect(c.links).toBe(0);
    expect(engine.debugSnapshot().correctorInPath).toBe(false);
  });
});

describe("AudioEngine: changes while playing hand over without a gap", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a seek: the old sources stop exactly when the new ones start", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    await engine.play();
    ctx.currentTime = 3;
    await engine.seek(7);
    const [oldA, oldB, newA, newB] = ctx.sources;
    // 3.025 s is between two samples at 44.1 kHz: the start moves to the next one.
    const when = Math.ceil((3 + START_DELAY_S) * 44100) / 44100;
    expect(newA.startedWith).toEqual({ when, offset: 7 });
    expect(newB.startedWith).toEqual(newA.startedWith);
    expect([oldA.stoppedAt, oldB.stoppedAt]).toEqual([when, when]);
  });

  it("starts every source on a whole sample, from a whole sample of its part", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    const whole = (seconds: number) => Math.abs(seconds * 44100 - Math.round(seconds * 44100)) < 1e-6;
    ctx.currentTime = 0.0123;
    await engine.play();
    ctx.currentTime = 1.98765;
    await engine.seek(7.123457);
    ctx.currentTime = 2.5001;
    engine.setLoop({ start: 6.00001, end: 8.33333 });
    for (const source of ctx.sources) {
      expect(whole(source.startedWith!.when)).toBe(true);
      expect(whole(source.startedWith!.offset)).toBe(true);
    }
    expect(ctx.sources[2].startedWith!.offset).toBeCloseTo(7.123457, 4);
  });

  it("a loop set while playing continues from the same point, inside the new loop", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    ctx.state = "running";
    await engine.play();
    ctx.currentTime = 4;
    engine.setLoop({ start: 2, end: 6 });
    const fresh = ctx.sources.slice(2);
    expect(fresh.every((s) => s.loop)).toBe(true);
    // 4 + the handover delay, less the start delay of the first play: 4 s into the track.
    expect(fresh[0].startedWith!.offset).toBeCloseTo(4 - 2, 9);
    expect(ctx.sources[0].stoppedAt).toBe(fresh[0].startedWith!.when);
  });

  it("the loop copy made with one memory copy equals the reference copy, seam included", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    engine.setLoop({ start: 1.5, end: 2.25 });
    ctx.state = "running";
    await engine.play();
    const played = ctx.sources[0].buffer as unknown as { getChannelData: (ch: number) => Float32Array };
    const ref = buildLoopChannels([ramp().channels[0]], 44100, { start: 1.5, end: 2.25 })[0];
    expect(Array.from(played.getChannelData(0))).toEqual(Array.from(ref));
  });
});

describe("AudioEngine rests the audio device while paused", () => {
  class SuspendingContext extends FakeContext {
    suspends = 0;
    suspend() {
      this.suspends++;
      this.state = "suspended";
      return Promise.resolve();
    }
  }
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", SuspendingContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("suspends the context once paused for a while, and play wakes it again", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const c = ctx as unknown as SuspendingContext;
    c.state = "running";
    await engine.play();
    vi.advanceTimersByTime(IDLE_SUSPEND_MS * 3);
    expect(c.suspends).toBe(0); // never while playing
    engine.pause();
    vi.advanceTimersByTime(IDLE_SUSPEND_MS - 100);
    expect(c.suspends).toBe(0); // a short pause keeps it awake
    vi.advanceTimersByTime(200);
    expect(c.suspends).toBe(1);
    expect(engine.idle).toBe(true);
    const playing = engine.play();
    c.wake();
    await playing;
    expect(engine.playing).toBe(true);
    expect(c.started).toBe(4);
  });

  it("a play pressed within the delay cancels the suspend", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const c = ctx as unknown as SuspendingContext;
    c.state = "running";
    await engine.play();
    engine.pause();
    vi.advanceTimersByTime(IDLE_SUSPEND_MS / 2);
    await engine.play();
    vi.advanceTimersByTime(IDLE_SUSPEND_MS * 2);
    expect(c.suspends).toBe(0);
    expect(engine.playing).toBe(true);
  });

  it("an engine that never played rests too, and a disposed one is left alone", async () => {
    const { engine, ctx } = await engineWithTwoStems();
    const c = ctx as unknown as SuspendingContext;
    c.state = "running";
    vi.advanceTimersByTime(IDLE_SUSPEND_MS + 1);
    expect(c.suspends).toBe(1);
    c.state = "running";
    engine.pause();
    await engine.dispose();
    vi.advanceTimersByTime(IDLE_SUSPEND_MS * 2);
    expect(c.suspends).toBe(1);
  });

  it("adds a part from a buffer made beforehand, without copying it again", async () => {
    const engine = await AudioEngine.create();
    const buffer = engine.bufferFrom(ramp());
    expect(engine.addStem("drums", buffer)).toBe(buffer);
    expect(engine.duration).toBeCloseTo(10, 9);
  });
});
