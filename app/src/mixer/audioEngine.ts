// Web Audio playback for the stems.
//
// Sync strategy: every stem is fully decoded into an AudioBuffer, and every
// play/seek creates one AudioBufferSourceNode per stem, all started with the
// same `start(when, offset)` on the same AudioContext clock. The audio thread
// then renders them sample-aligned; nothing on the main thread can make them
// drift. Speed changes are scheduled at one shared context time for all
// sources, so they stay aligned through rate changes too.
//
// Graph (docs/justification/app.md, section 50):
//
//   source -> stem gain -> mix bus -> dry ---------------------------> limiter -> speakers
//                                  \-> pitch corrector -> wet -------/
//   metronome clicks ------------------------------------------------/
//
// - The context runs at the device's own rate (no `sampleRate` option): the stems arrive
//   already converted to it (read_stem_pcm), so no part of the browser resamples anything.
// - At 1.00x with no transpose, nothing but gains stands between the stems and the speakers:
//   the pitch corrector is disconnected. It is created with the engine (its buffers allocated
//   then, not in the middle of playback) and crossfaded in (20 ms) when a speed or a transpose
//   needs it, out again when they go back.
// - The limiter (limiter.ts) leaves everything below -0.45 dBFS as it is and rounds off peaks
//   above it, so a part turned up never clips hard.
//
// The original track (mix.wav) is one more source, played only while it is listened to: it is
// started on the same clock at the same point as the parts, and the gains cross over (15 ms), so
// switching never jumps or clicks. Without a kept original, "the original" is every part at full
// volume, which is the track as separated.
//
// A-B loop: each stem gets a copy of the loop with a crossfaded seam (practice.ts), played by a
// looping source. All copies have the same length, so the stems wrap together, on the audio
// thread, at the same sample. A loop change, a seek, a changed part or a switch to the original
// while playing hands over from the old sources to the new ones at one scheduled instant: the
// old ones stop exactly where the new ones start, so nothing drops out.

import { ClockAnchor, positionAt, stoppedAt, withRate, clamp } from "./clock";
import type { StemAudio } from "./exportMix";
import { limiterCurve, LIMITER_HEADROOM } from "./limiter";
import { isUnityRatio, shifterLatencyFrames } from "./phaseVocoder";
import { countInClicks, loopFrames, loopSeam, METRONOME_LOOKAHEAD_S, metronomeTimes, pitchRatio, sameRegion, startInLoop, type LoopRegion } from "./practice";
import workletUrl from "./pitchCorrector.worklet.ts?worker&url";
import { TEST_HOOKS } from "../testHooks";

/** Scheduling headroom so all sources get the same start time even if the main thread is busy. */
export const START_DELAY_S = 0.025;
/**
 * Time constant of a mix change while playing (mute, solo, a volume, the original): 2 ms, so the
 * change is complete (-60 dB) in about 14 ms, heard as instant but without the click of a jump.
 * It was 15 ms up to v0.4.0, a fade of about 0.1 s that could be heard on a loud part.
 */
export const GAIN_SMOOTHING_S = 0.002;
/** The crossfade between the plain sound and the pitch corrector's. */
export const CORRECTOR_FADE_S = 0.02;
/** Metronome click: a short tick, under the music rather than over it. */
const METRONOME_HZ = 880; // A5
const METRONOME_SECONDS = 0.035;
const METRONOME_LEVEL = 0.22;
/** The metronome's volume slider, in dB from METRONOME_LEVEL: its bottom is off. */
export const METRONOME_MIN_DB = -30;
export const METRONOME_MAX_DB = 12;
/** How often the metronome's scheduler looks ahead (the clicks themselves are on the audio clock). */
const METRONOME_PUMP_MS = 50;

/** Decoded samples of one file, at `sampleRate`. */
export interface PcmAudio {
  channels: readonly Float32Array[];
  sampleRate: number;
}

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
  readonly ctx: BaseAudioContext;
  private readonly mixBus: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  /** Where everything meets before the speakers: the limiter's input. */
  private readonly out: AudioNode;
  private readonly limited: boolean;
  private corrector: AudioWorkletNode | null = null;
  /** The corrector is in the sound (connected, crossfaded in). */
  private wetOn = false;
  private unplugTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly tracks = new Map<string, Track>();
  /** The original track, when the run kept one and it was loaded; never exported, never mixed by gains. */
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
  /** The metronome: the track's beat times (track seconds), whether it clicks, what is scheduled. */
  private beats: number[] = [];
  private metronome = false;
  /** The click's peak level (METRONOME_LEVEL at 0 dB on the slider). */
  private metronomeLevel = METRONOME_LEVEL;
  private metronomeClicks: { osc: OscillatorNode; at: number }[] = [];
  private metronomeUntil = 0;
  private metronomeTimer: ReturnType<typeof setInterval> | null = null;
  /** Prototype PROTO_COUNTIN: clicks before the music when play is pressed (0 = no count-in), and those scheduled. */
  private countInBeats = 0;
  private countInScheduled: { osc: OscillatorNode; at: number }[] = [];
  private disposed = false;
  /** Counts play/pause/seek requests, so a play() that was waiting knows it is out of date. */
  private transport = 0;
  duration = 0;

  private constructor(ctx: BaseAudioContext) {
    this.ctx = ctx;
    this.mixBus = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    // The limiter: scale down, shape, scale back up (limiter.ts). A context without a wave
    // shaper (the unit tests' stand-in) plays without it.
    if (typeof ctx.createWaveShaper === "function") {
      const pre = ctx.createGain();
      pre.gain.value = 1 / LIMITER_HEADROOM;
      const shaper = ctx.createWaveShaper();
      shaper.curve = limiterCurve();
      shaper.oversample = "none";
      const post = ctx.createGain();
      post.gain.value = LIMITER_HEADROOM;
      pre.connect(shaper);
      shaper.connect(post);
      post.connect(ctx.destination);
      this.out = pre;
      this.limited = true;
    } else {
      this.out = ctx.createGain();
      this.out.connect(ctx.destination);
      this.limited = false;
    }
    this.mixBus.connect(this.dry);
    this.dry.connect(this.out);
    this.wet.connect(this.out);
  }

  /**
   * Create an engine on an AudioContext at the device's own rate, or on `context` (an
   * OfflineAudioContext, to render the mix in a test). The pitch corrector is loaded and built
   * now, so its first use costs nothing; if it cannot load, playback still works but speed
   * changes also change the pitch (`pitchCorrectionAvailable` = false).
   */
  static async create(opts: { context?: BaseAudioContext } = {}): Promise<AudioEngine> {
    const ctx = opts.context ?? new AudioContext({ latencyHint: "playback" });
    // Checks read every context the app made, to see that the ones left behind are closed.
    if (TEST_HOOKS && typeof window !== "undefined") {
      const w = window as unknown as { __musicEncoderContexts?: BaseAudioContext[] };
      (w.__musicEncoderContexts ??= []).push(ctx);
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
      engine.corrector.connect(engine.wet);
    } catch (err) {
      console.warn("Pitch corrector unavailable, speed will change pitch:", err);
      engine.corrector = null;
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

  /** Sample rate of the context: the device's, which the parts are converted to. */
  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /**
   * The samples of `pcm` as an AudioBuffer of this context (one copy). Done as soon as a part
   * is read, so the block it came in can be freed before the next part arrives.
   */
  bufferFrom(pcm: PcmAudio): AudioBuffer {
    const frames = pcm.channels[0]?.length ?? 0;
    const buffer = this.ctx.createBuffer(Math.max(1, pcm.channels.length), Math.max(1, frames), pcm.sampleRate);
    pcm.channels.forEach((data, ch) => buffer.copyToChannel(data as Float32Array<ArrayBuffer>, ch));
    return buffer;
  }

  private newTrack(buffer: AudioBuffer, gain: number): Track {
    const node = this.ctx.createGain();
    node.gain.value = gain;
    node.connect(this.mixBus);
    return { buffer, loopBuffer: null, gain: node, source: null, scheduled: null };
  }

  /** Add one part to the mix (its samples, or a buffer made by `bufferFrom`). Returns its buffer. */
  addStem(name: string, pcm: PcmAudio | AudioBuffer): AudioBuffer {
    const buffer = isAudioBuffer(pcm) ? pcm : this.bufferFrom(pcm);
    this.tracks.set(name, this.newTrack(buffer, this.listenOriginal ? 0 : (this.stemGains[name] ?? 1)));
    this.duration = Math.max(this.duration, buffer.duration);
    return buffer;
  }

  /**
   * Add the original track, loaded when it is first asked for. If it is being listened to
   * already (the parts were standing in), it comes in at once, in step.
   */
  setOriginal(pcm: PcmAudio): void {
    if (this.original) return;
    this.original = this.newTrack(this.bufferFrom(pcm), 0);
    this.duration = Math.max(this.duration, this.original.buffer.duration);
    if (this.requestedLoop) this.makeLoopCopy(this.original, this.requestedLoop);
    if (this.listenOriginal) this.setListenOriginal(true, true);
  }

  /** Whether the original is loaded (else "the original" is the parts at full volume). */
  get hasOriginal(): boolean {
    return this.original !== null;
  }

  /** Hear the original track instead of the parts (true), or the parts as mixed (false). */
  setListenOriginal(on: boolean, force = false): void {
    if (this.listenOriginal === on && !force) return;
    this.listenOriginal = on;
    const original = this.original;
    if (!original || !this.anchor.playing) {
      this.applyGains();
      return;
    }
    const when = this.startTime();
    if (on && !original.source) this.startTrack(original, when, this.offsetAt(when), this.anchor.rate);
    this.applyGains(when);
    if (!on && original.source) {
      // Let its fade finish, then stop it: it only plays while it is heard.
      this.stopTrack(original, when + 8 * GAIN_SMOOTHING_S);
    }
  }

  /**
   * Put changed parts in place of the old ones, add new parts and drop removed ones, without
   * stopping: playback goes on from the same point with every part aligned. Returns the
   * new buffers by name.
   */
  swapStems(changed: { name: string; pcm: PcmAudio }[], removed: string[]): Record<string, AudioBuffer> {
    const buffers: Record<string, AudioBuffer> = {};
    for (const c of changed) buffers[c.name] = this.bufferFrom(c.pcm);
    const wasPlaying = this.anchor.playing;
    const when = this.startTime();
    const at = wasPlaying ? this.offsetAt(when) : this.anchor.offset;
    this.transport++;
    this.stopSources(wasPlaying ? when : undefined);
    for (const name of removed) {
      this.tracks.get(name)?.gain.disconnect();
      this.tracks.delete(name);
    }
    for (const [name, buffer] of Object.entries(buffers)) {
      const track = this.tracks.get(name);
      if (track) track.buffer = buffer;
      else this.tracks.set(name, this.newTrack(buffer, this.listenOriginal && this.original ? 0 : (this.stemGains[name] ?? 1)));
      this.duration = Math.max(this.duration, buffer.duration);
    }
    // The loop copies are made from the new samples.
    const loop = this.requestedLoop;
    if (loop) {
      for (const name of Object.keys(buffers)) this.makeLoopCopy(this.tracks.get(name)!, loop);
    }
    this.applyGains();
    if (wasPlaying) this.startAll(when, at, this.anchor.rate);
    else this.anchor = stoppedAt(at, this.anchor.rate);
    return buffers;
  }

  /** The decoded samples of every stem, in load order, at the context's rate (no copy is made). */
  stemAudio(): StemAudio[] {
    return Array.from(this.tracks, ([name, track]) => ({
      name,
      channels: Array.from({ length: track.buffer.numberOfChannels }, (_, ch) => track.buffer.getChannelData(ch)),
    }));
  }

  /** Current playhead in seconds: where the sources are (seeks, loops and the end use it). */
  get position(): number {
    return positionAt(this.anchor, this.ctx.currentTime, this.duration);
  }

  /** Where the sources will be at context time `when` (looping included). */
  private offsetAt(when: number): number {
    return positionAt(this.anchor, when, this.duration);
  }

  /**
   * The position being heard: `position` less the time the sound takes to reach the speakers,
   * which is the output's latency (as the browser reports it: 64 ms in WebView2 on the test
   * laptop) plus the pitch corrector's delay when it is in the sound (0 at 1.00x with no
   * transpose, up to 50 ms at other speeds, 83 ms at 0.5x and +12). The playhead, the
   * play-along lines and the A and B points follow this one, so they match the sound.
   */
  get heardPosition(): number {
    return positionAt(this.anchor, this.ctx.currentTime - this.soundDelay(), this.duration);
  }

  /** Seconds between the sources and the speakers: the output's latency and the corrector's delay. */
  soundDelay(): number {
    if (!this.anchor.playing) return 0;
    const out = (this.ctx as AudioContext).outputLatency;
    return (Number.isFinite(out) && out > 0 && out < 0.5 ? out : 0) + this.correctorDelay();
  }

  /** Seconds the pitch corrector delays the sound at the current speed and transpose (0 when it is out). */
  correctorDelay(): number {
    if (!this.corrector || !this.anchor.playing || !this.wetOn) return 0;
    return shifterLatencyFrames(this.ctx.sampleRate, this.ratio()) / this.ctx.sampleRate;
  }

  private ratio(): number {
    return pitchRatio(this.anchor.rate, this.keepPitch, this.semitones);
  }

  /** The corrector is in the sound path (for checks: at 1.00x and no transpose it must not be). */
  get correctorInPath(): boolean {
    return this.wetOn;
  }

  /** Start playing from where the playhead is. */
  async play(): Promise<void> {
    if (this.anchor.playing || this.disposed || this.tracks.size === 0) return;
    const request = ++this.transport;
    if (this.ctx.state !== "running" && !isOffline(this.ctx)) {
      await (this.ctx as AudioContext).resume();
      // While the context was waking up, another play(), a pause() or a seek may have run.
      // Starting anyway would play every stem twice, or play after the user pressed pause.
      if (request !== this.transport || this.anchor.playing || this.disposed) return;
    }
    let offset = this.anchor.offset;
    if (offset >= this.duration - 0.01) offset = 0;
    const rate = this.anchor.rate;
    const when = this.startTime();
    // Prototype PROTO_COUNTIN: a bar's worth of clicks on the track's beat grid, then the music.
    // Only here, when play is pressed: a seek, a loop change or the loop going round never counts in.
    const start = this.wholeFrames(this.loop ? startInLoop(offset, this.loop) : offset);
    const count = this.countInBeats > 0 && this.metronomeLevel > 0 ? countInClicks(this.beats, start, rate, this.countInBeats) : null;
    if (!count) {
      this.startAll(when, offset, rate);
      return;
    }
    const musicAt = this.onFrame(when + count.lead);
    this.startAll(musicAt, start, rate);
    // The music goes through the pitch corrector when it is in, the clicks do not: they wait for it.
    const delay = this.wetOn ? this.correctorDelay() : 0;
    for (const c of count.clicks) {
      const at = musicAt + c + delay;
      this.countInScheduled.push({ osc: this.ping(at, METRONOME_HZ, this.metronomeLevel, METRONOME_SECONDS), at });
    }
  }

  /** Prototype PROTO_COUNTIN: count in this many beats when play is pressed (0 or less: never). */
  setCountIn(beats: number): void {
    this.countInBeats = Number.isFinite(beats) && beats > 0 ? Math.round(beats) : 0;
  }

  /** Silence the count-in clicks still to come (pause, seek, a loop change, the end). */
  private cancelCountIn(): void {
    for (const { osc } of this.countInScheduled) {
      try {
        osc.stop();
      } catch {
        // already stopped
      }
    }
    this.countInScheduled = [];
  }

  /**
   * The first whole sample at or after `seconds` of context time. Sources start on whole
   * samples and from whole samples of their parts: a source started between two samples, or from
   * between two samples, is read with linear interpolation all the way through (Chromium does
   * this even at 1.00x), which dulls the top end and is no longer the parts as they are.
   */
  private onFrame(seconds: number): number {
    const sr = this.ctx.sampleRate;
    return Math.ceil(seconds * sr - 1e-6) / sr;
  }

  /** Where the next start is scheduled: a little ahead, so every source gets the same time. */
  private startTime(): number {
    return this.onFrame(this.ctx.currentTime + START_DELAY_S);
  }

  /** `seconds` of a part, rounded to its nearest whole sample. */
  private wholeFrames(seconds: number): number {
    const sr = this.ctx.sampleRate;
    return Math.round(seconds * sr) / sr;
  }

  /** Every source from `offset` at `when` (inside the loop, when there is one), and the clock with them. */
  private startAll(when: number, offset: number, rate: number): void {
    this.cancelCountIn();
    const loop = this.loop;
    if (loop) offset = startInLoop(offset, loop);
    offset = this.wholeFrames(offset);
    for (const track of this.tracks.values()) this.startTrack(track, when, offset, rate);
    if (this.original && this.listenOriginal) this.startTrack(this.original, when, offset, rate);
    this.anchor = { ctxTime: when, offset, rate, playing: true, loop };
    this.restartMetronome();
  }

  /** One source for one track; all tracks get the same `when` and `offset`, so they play aligned to the sample. */
  private startTrack(track: Track, when: number, offset: number, rate: number): void {
    const loop = this.loop;
    const source = this.ctx.createBufferSource();
    let trackOffset: number;
    if (loop && track.loopBuffer) {
      source.buffer = track.loopBuffer;
      source.loop = true;
      trackOffset = this.wholeFrames(Math.max(0, offset - loop.start));
    } else {
      source.buffer = track.buffer;
      trackOffset = this.wholeFrames(Math.min(offset, track.buffer.duration));
    }
    source.playbackRate.value = rate;
    source.connect(track.gain);
    source.start(when, trackOffset);
    track.source = source;
    track.scheduled = { when, offset: trackOffset };
  }

  /** One short ping at context time `at`, straight to the output (never pitch-shifted). */
  private ping(at: number, hz: number, level: number, seconds: number): OscillatorNode {
    const osc = this.ctx.createOscillator();
    osc.frequency.value = hz;
    const env = this.ctx.createGain();
    // 2 ms attack (no click of its own), then an exponential fall.
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(level, at + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0005, at + seconds);
    osc.connect(env);
    env.connect(this.out);
    osc.start(at);
    osc.stop(at + seconds + 0.01);
    osc.onended = () => env.disconnect();
    return osc;
  }

  /** The track's beat times (track seconds), for the metronome. */
  setBeats(beats: readonly number[]): void {
    this.beats = [...beats].filter((b) => Number.isFinite(b) && b >= 0).sort((a, b) => a - b);
    this.restartMetronome();
  }

  /** A click on every beat of the track while it plays, following the speed and the loop. */
  setMetronome(on: boolean): void {
    this.metronome = on;
    this.restartMetronome();
  }

  /** The click's volume, in dB from its usual level (METRONOME_MIN_DB and below: silent). */
  setMetronomeVolume(db: number): void {
    const level = !Number.isFinite(db) || db <= METRONOME_MIN_DB ? 0 : METRONOME_LEVEL * Math.pow(10, Math.min(db, METRONOME_MAX_DB) / 20);
    if (level === this.metronomeLevel) return;
    this.metronomeLevel = level;
    // The clicks already scheduled (0.2 s ahead) are made again at the new level.
    this.restartMetronome();
  }

  get metronomeOn(): boolean {
    return this.metronome && this.beats.length > 0;
  }

  /**
   * Forget the clicks scheduled from now on and schedule again from the clock as it is: after a
   * start, a seek, a loop or speed change, the old ones would click on the old beats.
   */
  private restartMetronome(): void {
    const now = this.ctx.currentTime;
    this.metronomeClicks = this.metronomeClicks.filter(({ osc, at }) => {
      if (at < now) return false;
      try {
        osc.stop();
      } catch {
        // not started yet or already stopped
      }
      return false;
    });
    this.metronomeUntil = now;
    const wanted = this.metronomeOn && this.anchor.playing && !this.disposed;
    if (wanted && this.metronomeTimer === null && !isOffline(this.ctx)) {
      this.metronomeTimer = setInterval(() => this.pumpMetronome(), METRONOME_PUMP_MS);
    } else if (!wanted && this.metronomeTimer !== null) {
      clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
    this.pumpMetronome();
  }

  /** Schedule the clicks of the next METRONOME_LOOKAHEAD_S. Called by a timer while playing. */
  pumpMetronome(): void {
    if (!this.metronomeOn || !this.anchor.playing) return;
    const now = this.ctx.currentTime;
    const to = now + METRONOME_LOOKAHEAD_S;
    const from = Math.max(this.metronomeUntil, now);
    const delay = this.wetOn ? this.correctorDelay() : 0;
    for (const at of metronomeTimes(this.anchor, this.beats, from, to, delay)) {
      if (this.metronomeLevel <= 0) break;
      this.metronomeClicks.push({ osc: this.ping(at, METRONOME_HZ, this.metronomeLevel, METRONOME_SECONDS), at });
    }
    this.metronomeClicks = this.metronomeClicks.filter((c) => c.at >= now - 1);
    this.metronomeUntil = to;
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
    this.restartMetronome();
  }

  /** The loop's copy of one track: one memory copy, then the seam written over its end. */
  private makeLoopCopy(track: Track, region: LoopRegion): number {
    const src = track.buffer;
    const sr = src.sampleRate;
    const { start, length } = loopFrames(sr, region);
    const copy = this.ctx.createBuffer(src.numberOfChannels, length, sr);
    for (let ch = 0; ch < src.numberOfChannels; ch++) {
      const data = src.getChannelData(ch);
      const from = Math.max(0, start);
      const until = Math.min(data.length, start + length);
      if (until > from) copy.copyToChannel(data.subarray(from, until), ch, from - start);
      const seam = loopSeam(data, sr, region);
      if (seam.samples.length > 0) copy.copyToChannel(seam.samples, ch, seam.at);
    }
    track.loopBuffer = copy;
    return length / sr;
  }

  /**
   * Loop `region` (null = no loop). While playing, the sources hand over at once: at the same
   * position when it is inside the new loop, else at the loop's start.
   */
  setLoop(region: LoopRegion | null): void {
    const clamped = region ? { start: clamp(region.start, 0, this.duration), end: clamp(region.end, 0, this.duration) } : null;
    const next = clamped && clamped.end > clamped.start ? clamped : null;
    if (sameRegion(this.requestedLoop, next)) return;
    this.requestedLoop = next;
    let played: LoopRegion | null = null;
    const tracks = [...this.tracks.values(), ...(this.original ? [this.original] : [])];
    for (const track of tracks) {
      if (!next) {
        track.loopBuffer = null;
        continue;
      }
      const seconds = this.makeLoopCopy(track, next);
      played ??= { start: next.start, end: next.start + seconds };
    }
    const wasPlaying = this.anchor.playing;
    this.transport++;
    if (wasPlaying) {
      const when = this.startTime();
      const pos = this.offsetAt(when);
      this.stopSources(when);
      this.loop = played;
      this.startAll(when, played ? startInLoop(pos, played) : pos, this.anchor.rate);
    } else {
      // Inside the new loop the playhead stays; outside it, it moves to the loop's start.
      const pos = played ? startInLoop(this.position, played) : this.position;
      this.loop = played;
      this.anchor = stoppedAt(pos, this.anchor.rate);
    }
  }

  /** The loop region being played, or null. */
  get loopRegion(): LoopRegion | null {
    return this.loop;
  }

  /** Go to `seconds`. While playing, the old sources play on until the new ones start (no gap). */
  async seek(seconds: number): Promise<void> {
    const target = clamp(seconds, 0, this.duration);
    this.transport++;
    if (this.anchor.playing) {
      const when = this.startTime();
      this.stopSources(when);
      this.startAll(when, target, this.anchor.rate);
    } else {
      this.anchor = stoppedAt(target, this.anchor.rate);
    }
  }

  /** Change speed for all stems at one shared context time. */
  setRate(rate: number): void {
    const now = this.ctx.currentTime;
    for (const track of this.liveTracks()) track.source?.playbackRate.setValueAtTime(rate, now);
    this.anchor = withRate(this.anchor, now, rate, this.duration);
    this.updateCorrector();
    this.restartMetronome();
  }

  setKeepPitch(keep: boolean): void {
    this.keepPitch = keep;
    this.updateCorrector();
    this.restartMetronome();
  }

  /** Transpose everything by whole semitones (through the same master-bus shifter). */
  setSemitones(semitones: number): void {
    this.semitones = semitones;
    this.updateCorrector();
    this.restartMetronome();
  }

  /** Linear gains by stem name (see gains.ts for the mute/solo rules). */
  setGains(gains: Record<string, number>): void {
    this.stemGains = { ...gains };
    this.applyGains();
  }

  /**
   * The parts as mixed, or the original alone (A/B). While playing, smoothed, so a switch never
   * clicks; while stopped, at once, so play starts with the mix as set (a part muted while
   * paused does not fade out over the first notes).
   */
  private applyGains(at = this.ctx.currentTime): void {
    const original = this.listenOriginal && this.original !== null;
    const set = (param: AudioParam, value: number) => {
      if (this.anchor.playing) {
        param.setTargetAtTime(value, at, GAIN_SMOOTHING_S);
      } else {
        param.cancelScheduledValues(at);
        param.setValueAtTime(value, at);
      }
    };
    for (const [name, track] of this.tracks) {
      // Without a kept original, "the original" is every part at full volume.
      set(track.gain.gain, this.listenOriginal ? (original ? 0 : 1) : (this.stemGains[name] ?? 1));
    }
    if (this.original) set(this.original.gain.gain, original ? 1 : 0);
  }

  /** Tracks whose sources may be running. */
  private *liveTracks(): IterableIterator<Track> {
    yield* this.tracks.values();
    if (this.original?.source) yield this.original;
  }

  /**
   * Call once per animation frame. Stops at the end of the track and returns
   * true when it just reached the end.
   */
  tick(): boolean {
    if (this.anchor.playing && !this.anchor.loop && this.position >= this.duration - 1e-3) {
      this.stopSources();
      this.anchor = stoppedAt(this.duration, this.anchor.rate);
      this.restartMetronome();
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
      correctorInPath: this.wetOn,
      limiter: this.limited,
      soundDelay: this.soundDelay(),
      duration: this.duration,
      playing: this.playing,
      rate: this.rate,
      keepPitch: this.keepPitch,
      semitones: this.semitones,
      loop: this.loop,
      metronome: this.metronomeOn,
      metronomeLevel: this.metronomeLevel,
      metronomeScheduled: this.metronomeClicks.map((c) => c.at),
      listenOriginal: this.listenOriginal,
      original: this.original
        ? {
            gain: this.original.gain.gain.value,
            scheduled: this.original.scheduled,
            playing: this.original.source !== null,
            length: this.original.buffer.length,
            loopLength: this.original.loopBuffer?.length ?? null,
          }
        : null,
      correctorRatio: this.corrector?.parameters.get("ratio")?.value ?? null,
      tracks,
    };
  }

  /** The engine was released: it plays nothing and never will again. */
  get released(): boolean {
    return this.disposed;
  }

  /**
   * Stop everything and free the audio device: every source, the metronome's clicks and its
   * timer, the idle and unplug timers, the pitch corrector, then the context itself (a closed
   * context renders nothing). Safe to call twice. After it, play() does nothing.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.transport++;
    this.stopSources();
    this.anchor = stoppedAt(this.anchor.offset, this.anchor.rate);
    this.restartMetronome();
    if (this.metronomeTimer !== null) clearInterval(this.metronomeTimer);
    this.metronomeTimer = null;
    if (this.unplugTimer) clearTimeout(this.unplugTimer);
    this.unplugTimer = null;
    try {
      this.corrector?.disconnect();
      this.corrector?.port.close();
    } catch {
      // already gone
    }
    if (!isOffline(this.ctx)) await (this.ctx as AudioContext).close().catch(() => undefined);
  }

  /**
   * Put the corrector in the sound when the speed or the transpose needs it, take it out when
   * they do not: a 20 ms crossfade between the plain path and the corrector's, then the
   * corrector is disconnected so it costs nothing and changes nothing.
   */
  private updateCorrector(): void {
    const corrector = this.corrector;
    if (!corrector) return;
    const ratio = this.ratio();
    const now = this.ctx.currentTime;
    const param = corrector.parameters.get("ratio");
    const fade = (node: GainNode, to: number) => {
      const g = node.gain;
      g.cancelScheduledValues(now);
      if (!this.anchor.playing) {
        // Nothing is heard while paused, and a suspended context's clock is stopped: a ramp
        // would only run over the first notes after play.
        g.setValueAtTime(to, now);
        return;
      }
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(to, now + CORRECTOR_FADE_S);
    };
    if (!isUnityRatio(ratio)) {
      param?.setValueAtTime(ratio, now);
      if (this.wetOn) return;
      if (this.unplugTimer) {
        clearTimeout(this.unplugTimer);
        this.unplugTimer = null;
      } else {
        // Coming back after a while: forget what it held, then let it hear the mix.
        corrector.port.postMessage("reset");
        this.mixBus.connect(corrector);
      }
      this.wetOn = true;
      fade(this.wet, 1);
      fade(this.dry, 0);
      return;
    }
    if (!this.wetOn) return;
    this.wetOn = false;
    fade(this.wet, 0);
    fade(this.dry, 1);
    // Unplug once the fade is over (a timer: the main thread cannot wait on the audio clock).
    this.unplugTimer = setTimeout(() => {
      this.unplugTimer = null;
      if (this.wetOn) return;
      try {
        this.mixBus.disconnect(corrector);
      } catch {
        // already disconnected
      }
      param?.setValueAtTime(1, this.ctx.currentTime);
      corrector.port.postMessage("reset");
    }, (CORRECTOR_FADE_S + 0.05) * 1000);
  }

  /** Stop every running source, now or at context time `at` (a handover to new sources). */
  private stopSources(at?: number): void {
    this.cancelCountIn();
    for (const track of this.liveTracks()) this.stopTrack(track, at);
  }

  private stopTrack(track: Track, at?: number): void {
    const source = track.source;
    if (!source) return;
    track.source = null;
    track.scheduled = null;
    try {
      source.stop(at ?? 0);
    } catch {
      // already stopped
    }
    if (at === undefined) source.disconnect();
    else source.onended = () => source.disconnect();
  }
}

function isAudioBuffer(x: PcmAudio | AudioBuffer): x is AudioBuffer {
  return typeof (x as AudioBuffer).getChannelData === "function";
}

function isOffline(ctx: BaseAudioContext): boolean {
  return typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
}
