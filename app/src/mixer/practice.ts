// Practice tools: transpose, the A-B loop and the count-in. Pure functions only; the
// audio graph that uses them is in audioEngine.ts, the reasons in
// docs/justification/app.md section 20.

// ---------- Transpose ----------

export const MIN_SEMITONES = -12;
export const MAX_SEMITONES = 12;

export function clampSemitones(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(MAX_SEMITONES, Math.max(MIN_SEMITONES, Math.round(n)));
}

/**
 * The pitch factor the master-bus shifter applies. Speed reads the stems faster or slower
 * (pitch moves with it, like a tape); "keep pitch" undoes that with 1 / speed; transpose
 * then moves everything by equal-tempered semitones. Playback and export both use this.
 */
export function pitchRatio(speed: number, keepPitch: boolean, semitones: number): number {
  const undoSpeed = keepPitch && speed > 0 ? 1 / speed : 1;
  return undoSpeed * Math.pow(2, clampSemitones(semitones) / 12);
}

/** "+2", "-3", "0": ASCII, for file names. */
export function formatSemitones(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/** "+2", "−3", "0": the value shown next to the transpose buttons, with a true minus sign. */
export function displaySemitones(n: number): string {
  return n < 0 ? `\u2212${-n}` : formatSemitones(n);
}

/** "1 semitone", "3 semitones" (English plural rules). */
export function semitoneWords(n: number): string {
  return new Intl.PluralRules("en").select(Math.abs(n)) === "one" ? `${Math.abs(n)} semitone` : `${Math.abs(n)} semitones`;
}

// ---------- A-B loop ----------

/** Shorter loops than this are refused: a stuck note, not a section. */
export const MIN_LOOP_S = 0.25;

export interface LoopState {
  /** Start of the loop in seconds, or null when not set. */
  a: number | null;
  /** End of the loop in seconds, or null when not set. */
  b: number | null;
  /** Looping is on (only possible with both points set). */
  on: boolean;
}

export const NO_LOOP: LoopState = { a: null, b: null, on: false };

export interface LoopRegion {
  start: number;
  end: number;
}

function clampTime(t: number, duration: number): number {
  if (!Number.isFinite(t)) return 0;
  return Math.min(Math.max(0, duration), Math.max(0, t));
}

/**
 * Set point A or B at `t` seconds.
 * - Setting B turns the loop on: it is the moment the user marks the end of the section.
 * - B before A swaps them, so the two buttons never have to be pressed in order.
 * - B without A loops from the start of the track.
 * - A moved past B (or too close to it) clears B and stops looping.
 */
export function setLoopPoint(loop: LoopState, which: "a" | "b", t: number, duration: number): LoopState {
  const time = clampTime(t, duration);
  if (which === "a") {
    if (loop.b !== null && loop.b - time >= MIN_LOOP_S) return { ...loop, a: time };
    return { a: time, b: null, on: false };
  }
  const a = loop.a ?? 0;
  const start = Math.min(a, time);
  const end = Math.max(a, time);
  if (end - start < MIN_LOOP_S) return loop;
  return { a: start, b: end, on: true };
}

export function toggleLoop(loop: LoopState): LoopState {
  if (loop.a === null || loop.b === null) return loop;
  return { ...loop, on: !loop.on };
}

/** The region being looped, or null when the loop is off or incomplete. */
export function loopRegion(loop: LoopState): LoopRegion | null {
  if (!loop.on || loop.a === null || loop.b === null || loop.b - loop.a < MIN_LOOP_S) return null;
  return { start: loop.a, end: loop.b };
}

/** "0:32.4": loop points need tenths, two points in the same second must not look alike. */
export function formatLoopTime(seconds: number): string {
  const t = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const tenths = Math.floor(t * 10 + 1e-6);
  const m = Math.floor(tenths / 600);
  const s = Math.floor((tenths % 600) / 10);
  return `${m}:${String(s).padStart(2, "0")}.${tenths % 10}`;
}

export function sameRegion(x: LoopRegion | null, y: LoopRegion | null): boolean {
  return x === y || (x !== null && y !== null && x.start === y.start && x.end === y.end);
}

/** Where to start playing with this loop on: the position if it is inside, else the loop's start. */
export function startInLoop(position: number, region: LoopRegion): number {
  return position >= region.start && position < region.end ? position : region.start;
}

/** Length of the seam's crossfade. Long enough to hide the jump, short enough not to blur a beat. */
export const LOOP_FADE_SECONDS = 0.02;

/**
 * One stem's audio for looping `start`..`end` without a click at the loop point.
 *
 * A jump from B back to A joins two unrelated samples, which is heard as a click. Here the
 * last `fade` frames of the copy are crossfaded (equal power) from the audio just before B
 * to the audio just before A, so the copy ends on the sample that precedes A and its first
 * frame (A) follows on smoothly. The first pass through the loop is untouched until the
 * seam. When there is no audio before A (a loop from the very start), the first `fade`
 * frames are crossfaded from the audio just after B instead, which makes the seam smooth
 * from the other side. The copy has exactly `round((end - start) * rate)` frames, so every
 * stem loops with the same length and they stay sample-aligned.
 */
export function buildLoopChannels(
  channels: readonly Float32Array[],
  sampleRate: number,
  region: LoopRegion,
  fadeSeconds = LOOP_FADE_SECONDS,
): Float32Array<ArrayBuffer>[] {
  const { start, length } = loopFrames(sampleRate, region);
  return channels.map((src) => {
    const out = new Float32Array(length);
    // The plain copy (zeros past the end of the track), then the seam over it.
    const from = Math.max(0, start);
    const until = Math.min(src.length, start + length);
    if (until > from) out.set(src.subarray(from, until), from - start);
    const seam = loopSeam(src, sampleRate, region, fadeSeconds);
    out.set(seam.samples, seam.at);
    return out;
  });
}

/** Where a loop's copy starts in the track (frames) and how long it is. */
export function loopFrames(sampleRate: number, region: LoopRegion): { start: number; length: number } {
  return { start: Math.round(region.start * sampleRate), length: Math.max(1, Math.round((region.end - region.start) * sampleRate)) };
}

/**
 * The part of a loop's copy that differs from the track: the crossfaded seam (see
 * buildLoopChannels). `at` is its index in the copy. The mixer copies the loop with one memory
 * copy and writes this over it, so a loop point changes at once even for a long loop.
 */
export function loopSeam(src: Float32Array, sampleRate: number, region: LoopRegion, fadeSeconds = LOOP_FADE_SECONDS): { at: number; samples: Float32Array<ArrayBuffer> } {
  const { start: a, length } = loopFrames(sampleRate, region);
  const b = a + length;
  const wanted = Math.min(Math.round(fadeSeconds * sampleRate), Math.floor(length / 2));
  const read = (i: number) => (i >= 0 && i < src.length ? src[i] : 0);
  const samples = new Float32Array(Math.max(0, wanted));
  if (wanted <= 0) return { at: 0, samples };
  if (a >= wanted) {
    // Tail: fade from "just before B" to "just before A".
    for (let j = 0; j < wanted; j++) {
      const theta = ((j + 0.5) / wanted) * (Math.PI / 2);
      samples[j] = read(b - wanted + j) * Math.cos(theta) + read(a - wanted + j) * Math.sin(theta);
    }
    return { at: length - wanted, samples };
  }
  // Head: fade from "just after B" to "from A on".
  for (let j = 0; j < wanted; j++) {
    const theta = ((j + 0.5) / wanted) * (Math.PI / 2);
    samples[j] = read(b + j) * Math.cos(theta) + read(a + j) * Math.sin(theta);
  }
  return { at: 0, samples };
}

// ---------- Count-in ----------

/** One bar of four: the description has a tempo but no time signature, and 4/4 is the common case. */
export const COUNT_IN_BEATS = 4;

/** Seconds per count-in click at this playback speed, or null when the tempo is unknown. */
export function countInBeatSeconds(tempoBpm: number | null | undefined, speed: number): number | null {
  if (tempoBpm == null || !Number.isFinite(tempoBpm) || tempoBpm <= 0) return null;
  if (!Number.isFinite(speed) || speed <= 0) return null;
  return 60 / (tempoBpm * speed);
}

/** Times of the clicks relative to the first one, and when the music comes in. */
export function countInSchedule(beatSeconds: number, beats = COUNT_IN_BEATS): { clicks: number[]; musicAt: number } {
  const clicks = Array.from({ length: beats }, (_, i) => i * beatSeconds);
  return { clicks, musicAt: beats * beatSeconds };
}

/** How far ahead the metronome's clicks are scheduled: enough for a busy main thread, little enough to follow a change at once. */
export const METRONOME_LOOKAHEAD_S = 0.2;

/**
 * Context times, in [`from`, `to`), at which the track reaches one of its `beats` (track
 * seconds, sorted) as the clock `anchor` plays it, plus `delay` (the pitch corrector's, which
 * the music goes through and the click does not). Follows the speed and an A-B loop: a beat
 * inside the loop clicks every time round.
 */
export function metronomeTimes(
  anchor: { ctxTime: number; offset: number; rate: number; playing: boolean; loop?: { start: number; end: number } | null },
  beats: readonly number[],
  from: number,
  to: number,
  delay = 0,
): number[] {
  if (!anchor.playing || !(anchor.rate > 0) || beats.length === 0 || !(to > from)) return [];
  // Unwrapped track position: where the music would be without the loop.
  const pos = (t: number) => anchor.offset + (t - delay - anchor.ctxTime) * anchor.rate;
  const at = (u: number) => anchor.ctxTime + (u - anchor.offset) / anchor.rate + delay;
  const ua = Math.max(pos(from), anchor.offset);
  const ub = pos(to);
  if (!(ub > ua)) return [];
  const out: number[] = [];
  const loop = anchor.loop && anchor.loop.end > anchor.loop.start ? anchor.loop : null;
  if (!loop) {
    for (const b of beats) if (b >= ua && b < ub) out.push(at(b));
    return out;
  }
  // The sources play straight on up to the loop's end (even from before its start), then
  // wrap: pass k >= 1 hears the loop's beats again, k loop lengths later.
  for (const b of beats) if (b >= ua && b < ub && b < loop.end) out.push(at(b));
  const len = loop.end - loop.start;
  const inLoop = beats.filter((b) => b >= loop.start && b < loop.end);
  for (let k = Math.max(1, Math.floor((ua - loop.start) / len)); k <= Math.floor((ub - loop.start) / len); k++) {
    for (const b of inLoop) {
      const u = b + k * len;
      if (u >= ua && u < ub) out.push(at(u));
    }
  }
  return out;
}
