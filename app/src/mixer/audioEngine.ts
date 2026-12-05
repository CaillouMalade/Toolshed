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
//        count-in clicks -> master (never pitch-shifted)
//
// The original track (mix.wav) is one more source, started with the stems at the same sample:
// the A/B only moves gains (15 ms smoothing), so switching never jumps or clicks. Without a kept
// original, "the original" is every part at full volume, which is the track as separated.
//
// A-B loop: each stem gets a copy of the loop with a crossfaded seam (practice.ts), played
// by a looping source. All copies have the same length, so the stems wrap together, on the
// audio thread, at the same sample.

import { ClockAnchor, positionAt, stoppedAt, withRate, clamp } from "./clock";
import type { StemAudio } from "./exportMix";
import { shifterLatencyFrames } from "./phaseVocoder";
import { buildLoopChannels, countInSchedule, pitchRatio, sameRegion, startInLoop, type LoopRegion } from "./practice";
import workletUrl from "./pitchCorrector.worklet.ts?worker&url";

/** Scheduling headroom so all sources get the same start time even if the main thread is busy. */
const START_DELAY_S = 0.05;
const GAIN_SMOOTHING_S = 0.015;
/** Count-in click: the first beat higher, like a metronome's bar accent. */
const CLICK_HZ_ACCENT = 1568; // G6
const CLICK_HZ = 1047; // C6
const CLICK_SECONDS = 0.05;
const CLICK_LEVEL = 0.3;

interface Track {
  buffer: AudioBuffer;
  /** The loop's copy with a smooth seam, while an A-B loop is set. */
  loopBuffer: AudioBuffer | null;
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
  /** The original track, when the run kept one; not a part (never exported, never mixed by gains). */
  private original: Track | null = null;
  /** Hear the original instead of the parts. */
  private listenOriginal = false;
  /** The parts' gains as last set by the mixer. */
  private stemGains: Record<string, number> = {};
  private anchor: ClockAnchor = stoppedAt(0);
  private keepPitch = true;
  private semitones = 0;
  /** The A-B loop as played: `end` is exactly start + the loop copies' length. */
  private loop: LoopRegion | null = null;
  /** The region last asked for (before rounding to whole samples), to ignore repeats. */
  private requestedLoop: LoopRegion | null = null;
  /** Seconds per count-in beat at 1.00x; null = no count-in. */
  private countInBeat: number | null = null;
  private clicks: OscillatorNode[] = [];
  /** Context time the music comes in after a count-in (0 = no count-in under way). */
  private countInUntil = 0;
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
    this.tracks.set(name, { buffer, loopBuffer: null, gain, source: null, scheduled: null });
    this.duration = Math.max(this.duration, buffer.duration);
    return buffer;
  }

  /** Decode the original track and add it, silent until `setListenOriginal(true)`. */
  async setOriginal(bytes: ArrayBuffer): Promise<void> {
    const buffer = await this.ctx.decodeAudioData(bytes);
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    gain.connect(this.mixBus);
    this.original = { buffer, loopBuffer: null, gain, source: null, scheduled: null };
    this.duration = Math.max(this.duration, buffer.duration);
  }

  /** Whether the run kept its original (else "the original" is the parts at full volume). */
  get hasOriginal(): boolean {
    return this.original !== null;
  }

  /** Hear the original track instead of the parts (true), or the parts as mixed (false). */
  setListenOriginal(on: boolean): void {
    this.listenOriginal = on;
    this.applyGains();
  }

  /**
   * Put changed parts in place of the old ones, add new parts and drop removed ones, without
   * stopping: playback goes on from the same point with every part aligned. Returns the
   * decoded buffers by name, for the waveforms.
   */
  async swapStems(changed: { name: string; bytes: ArrayBuffer }[], removed: string[]): Promise<Record<string, AudioBuffer>> {
    // Decode everything first: the swap itself is then instant.
    const decoded: Record<string, AudioBuffer> = {};
    for (const c of changed) decoded[c.name] = await this.ctx.decodeAudioData(c.bytes);
    const wasPlaying = this.anchor.playing;
    const pos = this.position;
    this.transport++;
    this.stopSources();
    for (const name of removed) {
      this.tracks.get(name)?.gain.disconnect();
      this.tracks.delete(name);
    }
    for (const [name, buffer] of Object.entries(decoded)) {
      const track = this.tracks.get(name);
      if (track) {
        track.buffer = buffer;
      } else {
        const gain = this.ctx.createGain();
        gain.gain.value = this.listenOriginal ? 0 : (this.stemGains[name] ?? 1);
        gain.connect(this.mixBus);
        this.tracks.set(name, { buffer, loopBuffer: null, gain, source: null, scheduled: null });
      }
    }
    // The loop copies are made from the new samples.
    const loop = this.requestedLoop;
    if (loop) {
      this.requestedLoop = null;
      this.loop = null;
      this.anchor = stoppedAt(pos, this.anchor.rate);
      this.setLoop(loop);
    }
    this.anchor = stoppedAt(pos, this.anchor.rate);
    this.applyGains();
    if (wasPlaying) await this.play();
    return decoded;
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

  /** Current playhead in seconds: where the sources are (seeks, loops and the end use it). */
  get position(): number {
    return positionAt(this.anchor, this.ctx.currentTime, this.duration);
  }

  /**
   * The position being heard: `position` less the time the sound takes to reach the speakers,
   * which is the output's latency (as the browser reports it: 64 ms in WebView2 on the test
   * laptop) plus the pitch corrector's delay (0 at 1.00x with no transpose, up to 50 ms at other
   * speeds, 83 ms at 0.5x and +12). The playhead, the play-along lines and the A and B points
   * follow this one, so they match the sound.
   */
  get heardPosition(): number {
    return positionAt(this.anchor, this.ctx.currentTime - this.soundDelay(), this.duration);
  }

  /** Seconds between the sources and the speakers: the output's latency and the corrector's delay. */
  soundDelay(): number {
    if (!this.anchor.playing) return 0;
    const out = this.ctx.outputLatency;
    return (Number.isFinite(out) && out > 0 && out < 0.5 ? out : 0) + this.correctorDelay();
  }

  /** Seconds the pitch corrector delays the sound at the current speed and transpose. */
  correctorDelay(): number {
    if (!this.corrector || !this.anchor.playing) return 0;
    const ratio = pitchRatio(this.anchor.rate, this.keepPitch, this.semitones);
    return shifterLatencyFrames(this.ctx.sampleRate, ratio) / this.ctx.sampleRate;
  }

  /**
   * Start playing. `countIn` (the user pressed play) clicks the count-in first, when one is
   * set; a restart after a seek or a loop change never counts in again.
   */
  async play(opts: { countIn?: boolean } = {}): Promise<void> {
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
    const loop = this.loop;
    if (loop) offset = startInLoop(offset, loop);
    const rate = this.anchor.rate;
    let when = this.ctx.currentTime + START_DELAY_S;
    this.countInUntil = 0;
    if (opts.countIn && this.countInBeat !== null) {
      when = this.scheduleCountIn(when, this.countInBeat / rate);
      this.countInUntil = when;
    }
    this.startSources(when, offset, rate);
    this.anchor = { ctxTime: when, offset, rate, playing: true, loop };
  }

  /** One source per stem, all with the same `when` and `offset`: the audio thread aligns them to the sample. */
  private startSources(when: number, offset: number, rate: number): void {
    const loop = this.loop;
    for (const track of this.allTracks()) {
      const source = this.ctx.createBufferSource();
      let trackOffset: number;
      if (loop && track.loopBuffer) {
        source.buffer = track.loopBuffer;
        source.loop = true;
        trackOffset = Math.max(0, offset - loop.start);
      } else {
        source.buffer = track.buffer;
        trackOffset = Math.min(offset, track.buffer.duration);
      }
      source.playbackRate.value = rate;
      source.connect(track.gain);
      source.start(when, trackOffset);
      track.source = source;
      track.scheduled = { when, offset: trackOffset };
    }
  }

  /** Schedule the count-in clicks from `when`; returns when the music comes in. */
  private scheduleCountIn(when: number, beatSeconds: number): number {
    const { clicks, musicAt } = countInSchedule(beatSeconds);
    clicks.forEach((t, i) => {
      const at = when + t;
      const osc = this.ctx.createOscillator();
      osc.frequency.value = i === 0 ? CLICK_HZ_ACCENT : CLICK_HZ;
      const env = this.ctx.createGain();
      // A short ping: 2 ms attack (no click of its own), then an exponential fall.
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(CLICK_LEVEL, at + 0.002);
      env.gain.exponentialRampToValueAtTime(0.0005, at + CLICK_SECONDS);
      osc.connect(env);
      env.connect(this.master);
      osc.start(at);
      osc.stop(at + CLICK_SECONDS + 0.01);
      osc.onended = () => env.disconnect();
      this.clicks.push(osc);
    });
    return when + musicAt;
  }

  /**
   * Stop where the sound was when pause was pressed (`heardPosition`), not where the sources
   * were (up to 130 ms ahead at 0.5x): the playhead does not jump forward on pause, and play
   * starts again from the last thing heard instead of skipping what was still on its way.
   */
  pause(): void {
    this.transport++;
    if (!this.anchor.playing) return;
    const pos = this.heardPosition;
    this.stopSources();
    this.anchor = stoppedAt(pos, this.anchor.rate);
  }

  /** The count-in is still clicking: play was pressed but the music has not come in yet. */
  get countingIn(): boolean {
    return this.anchor.playing && this.ctx.currentTime < this.countInUntil;
  }

  /** Count in before playing: `beatSeconds` at 1.00x (null = no count-in). Takes effect at the next play. */
  setCountIn(beatSeconds: number | null): void {
    this.countInBeat = beatSeconds !== null && beatSeconds > 0 ? beatSeconds : null;
  }

  /**
   * Loop `region` (null = no loop). While playing, the sources restart at once: at the same
   * position when it is inside the new loop, else at the loop's start.
   */
  setLoop(region: LoopRegion | null): void {
    const clamped = region ? { start: clamp(region.start, 0, this.duration), end: clamp(region.end, 0, this.duration) } : null;
    const next = clamped && clamped.end > clamped.start ? clamped : null;
    if (sameRegion(this.requestedLoop, next)) return;
    this.requestedLoop = next;
    let played: LoopRegion | null = null;
    for (const track of this.allTracks()) {
      if (!next) {
        track.loopBuffer = null;
        continue;
      }
      const sr = track.buffer.sampleRate;
      const channels = Array.from({ length: track.buffer.numberOfChannels }, (_, ch) => track.buffer.getChannelData(ch));
      const copy = buildLoopChannels(channels, sr, next);
      const buffer = this.ctx.createBuffer(copy.length, copy[0].length, sr);
      copy.forEach((data, ch) => buffer.copyToChannel(data, ch));
      track.loopBuffer = buffer;
      played ??= { start: next.start, end: next.start + buffer.length / sr };
    }
    const wasPlaying = this.anchor.playing;
    // Inside the new loop the playhead stays; outside it, it moves to the loop's start.
    const pos = played ? startInLoop(this.position, played) : this.position;
    this.transport++;
    this.stopSources();
    this.loop = played;
    this.anchor = stoppedAt(pos, this.anchor.rate);
    if (wasPlaying) void this.play();
  }

  /** The loop region being played, or null. */
  get loopRegion(): LoopRegion | null {
    return this.loop;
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
    for (const track of this.allTracks()) {
      track.source?.playbackRate.setValueAtTime(rate, now);
    }
    this.anchor = withRate(this.anchor, now, rate, this.duration);
    this.updateCorrector();
  }

  setKeepPitch(keep: boolean): void {
    this.keepPitch = keep;
    this.updateCorrector();
  }

  /** Transpose everything by whole semitones (through the same master-bus shifter). */
  setSemitones(semitones: number): void {
    this.semitones = semitones;
    this.updateCorrector();
  }

  /** Linear gains by stem name (see gains.ts for the mute/solo rules). */
  setGains(gains: Record<string, number>): void {
    this.stemGains = { ...gains };
    this.applyGains();
  }

  /** The parts as mixed, or the original alone (A/B); smoothed, so a switch never clicks. */
  private applyGains(): void {
    const now = this.ctx.currentTime;
    const original = this.listenOriginal && this.original !== null;
    for (const [name, track] of this.tracks) {
      // Without a kept original, "the original" is every part at full volume.
      const g = this.listenOriginal ? (original ? 0 : 1) : (this.stemGains[name] ?? 1);
      track.gain.gain.setTargetAtTime(g, now, GAIN_SMOOTHING_S);
    }
    this.original?.gain.gain.setTargetAtTime(original ? 1 : 0, now, GAIN_SMOOTHING_S);
  }

  private *allTracks(): IterableIterator<Track> {
    yield* this.tracks.values();
    if (this.original) yield this.original;
  }

  /**
   * Call once per animation frame. Stops at the end of the track and returns
   * true when it just reached the end.
   */
  tick(): boolean {
    if (this.anchor.playing && !this.anchor.loop && this.position >= this.duration - 1e-3) {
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
        loopLength: t.loopBuffer?.length ?? null,
        looping: t.source?.loop ?? null,
      };
    }
    return {
      state: this.ctx.state,
      sampleRate: this.ctx.sampleRate,
      currentTime: this.ctx.currentTime,
      position: this.position,
      heardPosition: this.heardPosition,
      correctorDelay: this.correctorDelay(),
      soundDelay: this.soundDelay(),
      duration: this.duration,
      playing: this.playing,
      rate: this.rate,
      keepPitch: this.keepPitch,
      semitones: this.semitones,
      loop: this.loop,
      countInBeat: this.countInBeat,
      listenOriginal: this.listenOriginal,
      original: this.original
        ? { gain: this.original.gain.gain.value, scheduled: this.original.scheduled, length: this.original.buffer.length, loopLength: this.original.loopBuffer?.length ?? null }
        : null,
      countingIn: this.countingIn,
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
    const ratio = pitchRatio(this.anchor.rate, this.keepPitch, this.semitones);
    this.corrector.parameters.get("ratio")?.setValueAtTime(ratio, this.ctx.currentTime);
  }

  private stopSources(): void {
    for (const osc of this.clicks.splice(0)) {
      try {
        osc.stop();
      } catch {
        // already stopped
      }
    }
    for (const track of this.allTracks()) {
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
