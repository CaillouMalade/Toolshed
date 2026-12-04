// Web Audio playback for the stems.
//
// Sync strategy: every stem is fully decoded into an AudioBuffer, and every
// play/seek creates one AudioBufferSourceNode per stem, all started with the
// same `start(when, offset)` on the same AudioContext clock. The audio thread
// then renders them sample-aligned; nothing on the main thread can make them
// drift. Speed changes are scheduled at one shared context time for all
// sources, so they stay aligned through rate changes too.
//
// Graph: source -> stem gain -> mix bus -> pitch corrector (worklet) -> master -> speakers

import { ClockAnchor, positionAt, stoppedAt, withRate, clamp } from "./clock";
import type { StemAudio } from "./exportMix";
import workletUrl from "./pitchCorrector.worklet.ts?worker&url";

/** Scheduling headroom so all sources get the same start time even if the main thread is busy. */
const START_DELAY_S = 0.05;
const GAIN_SMOOTHING_S = 0.015;

interface Track {
  buffer: AudioBuffer;
  gain: GainNode;
  source: AudioBufferSourceNode | null;
  /** What the current source was scheduled with (for diagnostics). */
  scheduled: { when: number; offset: number } | null;
}

export class AudioEngine {
  readonly ctx: AudioContext;
  private readonly mixBus: GainNode;
  private readonly master: GainNode;
  private corrector: AudioWorkletNode | null = null;
  private readonly tracks = new Map<string, Track>();
  private anchor: ClockAnchor = stoppedAt(0);
  private keepPitch = true;
  private disposed = false;
  /** Counts play/pause/seek requests, so a play() that was waiting knows it is out of date. */
  private transport = 0;
  duration = 0;

  private constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.mixBus = ctx.createGain();
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
  }

  /**
   * Create an engine. `sampleRate` should be the stems' rate so decoding does
   * not resample. If the pitch-corrector worklet cannot load, playback still
   * works but speed changes also change pitch (`pitchCorrectionAvailable` = false).
   */
  static async create(sampleRate?: number): Promise<AudioEngine> {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate, latencyHint: "playback" });
    } catch {
      ctx = new AudioContext({ latencyHint: "playback" });
    }
    const engine = new AudioEngine(ctx);
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      engine.corrector = new AudioWorkletNode(ctx, "pitch-corrector", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
      });
      engine.mixBus.connect(engine.corrector);
      engine.corrector.connect(engine.master);
    } catch (err) {
      console.warn("Pitch corrector unavailable, speed will change pitch:", err);
      engine.corrector = null;
      engine.mixBus.connect(engine.master);
    }
    return engine;
  }

  get pitchCorrectionAvailable(): boolean {
    return this.corrector !== null;
  }

  get playing(): boolean {
    return this.anchor.playing;
  }

  get rate(): number {
    return this.anchor.rate;
  }

  /** Decode one stem file and add it to the mix. Returns the decoded buffer. */
  async addStem(name: string, bytes: ArrayBuffer): Promise<AudioBuffer> {
    const buffer = await this.ctx.decodeAudioData(bytes);
    const gain = this.ctx.createGain();
    gain.connect(this.mixBus);
    this.tracks.set(name, { buffer, gain, source: null, scheduled: null });
    this.duration = Math.max(this.duration, buffer.duration);
    return buffer;
  }

  /** The decoded samples of every stem, in load order, for the offline export (no copy is made). */
  stemAudio(): StemAudio[] {
    return Array.from(this.tracks, ([name, track]) => ({
      name,
      channels: Array.from({ length: track.buffer.numberOfChannels }, (_, ch) => track.buffer.getChannelData(ch)),
    }));
  }

  /** Sample rate of the decoded stems (the context was created at the stems' rate). */
  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /** Current playhead in seconds. */
  get position(): number {
    return positionAt(this.anchor, this.ctx.currentTime, this.duration);
  }

  async play(): Promise<void> {
    if (this.anchor.playing || this.disposed || this.tracks.size === 0) return;
    const request = ++this.transport;
    if (this.ctx.state !== "running") {
      await this.ctx.resume();
      // While the context was waking up, another play(), a pause() or a seek may have run.
      // Starting anyway would play every stem twice, or play after the user pressed pause.
      if (request !== this.transport || this.anchor.playing || this.disposed) return;
    }
    let offset = this.anchor.offset;
    if (offset >= this.duration - 0.01) offset = 0;
    const rate = this.anchor.rate;
    const when = this.ctx.currentTime + START_DELAY_S;
    for (const track of this.tracks.values()) {
      const source = this.ctx.createBufferSource();
      source.buffer = track.buffer;
      source.playbackRate.value = rate;
      source.connect(track.gain);
      // Same `when` and `offset` for every stem: the audio thread aligns them to the sample.
      const trackOffset = Math.min(offset, track.buffer.duration);
      source.start(when, trackOffset);
      track.source = source;
      track.scheduled = { when, offset: trackOffset };
    }
    this.anchor = { ctxTime: when, offset, rate, playing: true };
  }

  pause(): void {
    this.transport++;
    if (!this.anchor.playing) return;
    const pos = this.position;
    this.stopSources();
    this.anchor = stoppedAt(pos, this.anchor.rate);
  }

  async seek(seconds: number): Promise<void> {
    const target = clamp(seconds, 0, this.duration);
    const wasPlaying = this.anchor.playing;
    this.transport++;
    this.stopSources();
    this.anchor = stoppedAt(target, this.anchor.rate);
    if (wasPlaying) await this.play();
  }

  /** Change speed for all stems at one shared context time. */
  setRate(rate: number): void {
    const now = this.ctx.currentTime;
    for (const track of this.tracks.values()) {
      track.source?.playbackRate.setValueAtTime(rate, now);
    }
    this.anchor = withRate(this.anchor, now, rate, this.duration);
    this.updateCorrector();
  }

  setKeepPitch(keep: boolean): void {
    this.keepPitch = keep;
    this.updateCorrector();
  }

  /** Linear gains by stem name (see gains.ts for the mute/solo rules). */
  setGains(gains: Record<string, number>): void {
    const now = this.ctx.currentTime;
    for (const [name, track] of this.tracks) {
      const g = gains[name] ?? 1;
      track.gain.gain.setTargetAtTime(g, now, GAIN_SMOOTHING_S);
    }
  }

  /**
   * Call once per animation frame. Stops at the end of the track and returns
   * true when it just reached the end.
   */
  tick(): boolean {
    if (this.anchor.playing && this.position >= this.duration - 1e-3) {
      this.stopSources();
      this.anchor = stoppedAt(this.duration, this.anchor.rate);
      return true;
    }
    return false;
  }

  /** Current graph values, for automated checks and debugging. */
  debugSnapshot() {
    const tracks: Record<string, unknown> = {};
    for (const [name, t] of this.tracks) {
      tracks[name] = {
        gain: t.gain.gain.value,
        rate: t.source?.playbackRate.value ?? null,
        scheduled: t.scheduled,
        length: t.buffer.length,
        sampleRate: t.buffer.sampleRate,
        channels: t.buffer.numberOfChannels,
      };
    }
    return {
      state: this.ctx.state,
      sampleRate: this.ctx.sampleRate,
      currentTime: this.ctx.currentTime,
      position: this.position,
      duration: this.duration,
      playing: this.playing,
      rate: this.rate,
      keepPitch: this.keepPitch,
      correctorRatio: this.corrector?.parameters.get("ratio")?.value ?? null,
      tracks,
    };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.stopSources();
    await this.ctx.close().catch(() => undefined);
  }

  private updateCorrector(): void {
    if (!this.corrector) return;
    const ratio = this.keepPitch ? 1 / this.anchor.rate : 1;
    this.corrector.parameters.get("ratio")?.setValueAtTime(ratio, this.ctx.currentTime);
  }

  private stopSources(): void {
    for (const track of this.tracks.values()) {
      if (track.source) {
        try {
          track.source.stop();
        } catch {
          // already stopped
        }
        track.source.disconnect();
        track.source = null;
        track.scheduled = null;
      }
    }
  }
}
