// Practice tools: transpose, the A-B loop and the metronome's clicks. Pure functions only; the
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

// ---------- Prototype (flag PROTO_COUNTIN, off by default): beat-snapped loop points, count-in ----------
// docs/ideas/COUNTIN_PROTOTYPE.md. Snaps to beats, never to bar lines: the engine's bar starts are
// right on only about 40 % of songs, its beats on far more.

/** A loop point within this fraction of a beat of a beat moves onto it. */
export const SNAP_BEAT_FRACTION = 0.2;

/** Index of the first beat at or after `t` (beats.length when there is none). */
function firstBeatAtOrAfter(beats: readonly number[], t: number): number {
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * `t` moved onto the nearest beat when it is within SNAP_BEAT_FRACTION of a beat of it, else `t`
 * unchanged. "A beat" is the gap between the two beats around `t` (the nearest gap outside the
 * grid), so the window follows the song's own tempo where it speeds up or slows down. Needs at
 * least two sorted beats.
 */
export function snapToBeat(t: number, beats: readonly number[], fraction = SNAP_BEAT_FRACTION): number {
  if (!Number.isFinite(t) || beats.length < 2) return t;
  const i = firstBeatAtOrAfter(beats, t);
  const after = Math.min(i, beats.length - 1);
  const before = Math.max(0, i - 1);
  const nearest = Math.abs(beats[after] - t) <= Math.abs(t - beats[before]) ? after : before;
  // The gap t sits in; outside the grid, the gap at that end.
  const lo = Math.min(Math.max(i - 1, 0), beats.length - 2);
  const gap = beats[lo + 1] - beats[lo];
  if (!(gap > 0)) return t;
  return Math.abs(beats[nearest] - t) <= fraction * gap ? beats[nearest] : t;
}

/** The beat length around beat `i`: the median of up to four gaps from it on (fewer near the end). */
function localBeat(beats: readonly number[], i: number): number {
  const from = Math.max(0, Math.min(i, beats.length - 2));
  const gaps: number[] = [];
  for (let k = from; k < Math.min(beats.length - 1, from + 4); k++) gaps.push(beats[k + 1] - beats[k]);
  if (gaps.length < 4) for (let k = from - 1; k >= 0 && gaps.length < 4; k--) gaps.push(beats[k + 1] - beats[k]);
  gaps.sort((x, y) => x - y);
  const m = gaps.length >> 1;
  return gaps.length % 2 ? gaps[m] : (gaps[m - 1] + gaps[m]) / 2;
}

/** A start at most this far past a beat counts as on it (whole-sample rounding of the start). */
const ON_BEAT_S = 0.001;

export interface CountIn {
  /** Context seconds from the first click to the moment the music starts. */
  lead: number;
  /** Click times in context seconds from the music's start (all negative, ascending). */
  clicks: number[];
  /** Context seconds from the music's start to the first beat the music plays (0 when it starts on one, a hair below 0 just past one). */
  firstBeat: number;
}

/**
 * A count-in before playing from `offset` (track seconds) at speed `rate`: `count` clicks a beat
 * apart, the last of them one beat before the first beat of the music. They continue the track's
 * own beat grid backwards, so a start between two beats still lands: the last click falls on the
 * track's beat before the start, the music comes in part-way through that beat, and its first beat
 * falls where the next click would have. The beat length is the track's own gap before that first
 * beat (or, where the engine missed beats or there is none before it, the median beat around it).
 * It counts beats, and does not claim where bar one is.
 * Null when it cannot count in (fewer than two beats, no count, a stopped clock).
 */
export function countInClicks(beats: readonly number[], offset: number, rate: number, count: number): CountIn | null {
  if (beats.length < 2 || !(count >= 1) || !(rate > 0) || !Number.isFinite(offset)) return null;
  const n = Math.round(count);
  let i = firstBeatAtOrAfter(beats, offset - ON_BEAT_S);
  let first: number;
  let beat: number;
  if (i < beats.length) {
    first = beats[i];
    beat = localBeat(beats, i);
    // The track's own gap into its first beat, unless a beat is missing there (a gap well over the median).
    const gap = i > 0 ? beats[i] - beats[i - 1] : 0;
    if (gap > 0.75 * beat && gap < 1.5 * beat) beat = gap;
  } else {
    // Past the last beat found: the grid carried on at the last beats' tempo.
    i = beats.length - 1;
    beat = localBeat(beats, i - 1);
    first = beats[i] + Math.ceil((offset - ON_BEAT_S - beats[i]) / beat) * beat;
  }
  if (!(beat > 0)) return null;
  // Where the engine missed beats (a gap of two or more), the grid's own beat stands in for them,
  // so no click ever falls after the music has started.
  // A start just past a beat (ON_BEAT_S) counts from that beat: toFirst is then a hair below 0.
  let toFirst = first - offset;
  if (toFirst > beat) toFirst -= (Math.ceil(toFirst / beat) - 1) * beat;
  const clicks: number[] = [];
  for (let k = n; k >= 1; k--) clicks.push((toFirst - k * beat) / rate);
  return { lead: -clicks[0], clicks, firstBeat: toFirst / rate };
}
