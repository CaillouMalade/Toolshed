// A stand-in for the Web Audio API in unit tests (no browser): enough of an AudioContext for the
// transport, which counts the sources started and stopped and whether the context was closed.

export interface FakeSource {
  buffer: { length: number } | null;
  loop: boolean;
  startedWith: { when: number; offset: number } | null;
  stoppedAt: number | null;
  playbackRate: { value: number; setValueAtTime(): void };
  /** Its fades, in the order they were scheduled (the gain it was connected to first). */
  envelope?: GainEvent[];
}

export interface GainEvent {
  kind: "set" | "ramp" | "smooth" | "cancel";
  value: number;
  at: number;
}

/** A click, with when it stops: its own end, or 0 when it was taken back. */
export interface FakeClick {
  at: number;
  stoppedAt: number;
  /** The loudest its envelope gets. */
  level: number;
}

/** A decoded buffer: 10 s of stereo at 44.1 kHz, every sample equal to its index (a ramp). */
export function fakeBuffer(length = 441000, channels = 2, sampleRate = 44100) {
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
export class FakeContext {
  state: "suspended" | "running" | "closed" = "suspended";
  currentTime = 0;
  sampleRate = 44100;
  destination = {};
  started = 0;
  sources: FakeSource[] = [];
  clicks: { frequency: number; at: number }[] = [];
  oscillators: FakeClick[] = [];
  /** Resolve functions of the resume() calls still waiting. */
  resumes: (() => void)[] = [];
  audioWorklet: { addModule: () => Promise<unknown> } = { addModule: () => Promise.reject(new Error("no worklet in this test")) };

  createGain() {
    const events: GainEvent[] = [];
    return {
      events,
      connect() {},
      disconnect() {},
      // A smoothed change lands on its target here: the tests read where each gain is going.
      gain: {
        value: 1,
        /** How the value was last changed: "smoothed" or "at once". */
        lastChange: null as string | null,
        setTargetAtTime(v: number, at = 0) {
          events.push({ kind: "smooth", value: v, at });
          this.value = v;
          this.lastChange = "smoothed";
        },
        setValueAtTime(v: number, at = 0) {
          events.push({ kind: "set", value: v, at });
          this.value = v;
          this.lastChange = "at once";
        },
        cancelScheduledValues(at = 0) {
          events.push({ kind: "cancel", value: 0, at });
        },
        linearRampToValueAtTime(v: number, at = 0) {
          events.push({ kind: "ramp", value: v, at });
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
      connect(to?: { events?: GainEvent[] }) {
        source.envelope ??= to?.events;
      },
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
    const click: FakeClick = { at: 0, stoppedAt: Infinity, level: 0 };
    let envelope: GainEvent[] = [];
    const osc = {
      frequency: { value: 0 },
      connect: (to?: { events?: GainEvent[] }) => {
        envelope = to?.events ?? [];
      },
      start: (at: number) => {
        this.clicks.push({ frequency: osc.frequency.value, at });
        click.at = at;
        click.level = Math.max(0, ...envelope.filter((e) => e.kind === "ramp").map((e) => e.value));
        this.oscillators.push(click);
      },
      stop: (at = 0) => {
        click.stoppedAt = at;
      },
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
    this.state = "closed";
    return Promise.resolve();
  }
  /** Sources started and not stopped since: what a real context would still be playing. */
  get sounding(): number {
    if (this.state === "closed") return 0;
    return this.sources.filter((s) => s.startedWith !== null && s.stoppedAt === null).length;
  }
}

/** 10 s of stereo at 44.1 kHz, every sample equal to its index (a ramp). */
export function ramp(length = 441000) {
  const data = Float32Array.from({ length }, (_, i) => i);
  return { channels: [data, data], sampleRate: 44100 };
}
