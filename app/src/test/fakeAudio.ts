// A stand-in for the Web Audio API in unit tests (no browser): enough of an AudioContext for the
// transport, which counts the sources started and stopped and whether the context was closed.

export interface FakeSource {
  buffer: { length: number } | null;
  loop: boolean;
  startedWith: { when: number; offset: number } | null;
  stoppedAt: number | null;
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
