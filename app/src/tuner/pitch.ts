// The tuner's pitch detection (v0.4.2): pure functions on a block of microphone samples, no
// Web Audio here (useTuner.ts feeds it), so the tests and scripts/tuner-measure.mjs run it in
// Node on generated tones. Imports carry their .ts extension so Node can load the file directly.

import { FFT } from "../mixer/phaseVocoder.ts";
//
// Two detectors were measured on the same tones (PROJECT_LOG.md, 2026-12-08): YIN (de Cheveigné
// and Kawahara 2002) and McLeod's MPM (2005). The tuner uses `yin`; `mpm` stays for the
// comparison script.

/**
 * The lowest note the tuner looks for: a little under a bass's low E1 (41.2 Hz). For
 * chromatic and the guitar tunings.
 */
export const MIN_HZ = 38;
/**
 * In the Bass tuning: a little under a 5-string's low B0 (30.9 Hz; 50 cents flat is 30.0).
 * Not for every tuning: with the floor this low, a guitar's E2 and A2 ringing together
 * (common root A0, 27.5 Hz) read as D1 for a second at 44.1 kHz (2026-12-09).
 */
export const BASS_MIN_HZ = 29;
/** The highest: past the top fret of a guitar's high E string (E6 is 1318.5 Hz). */
export const MAX_HZ = 1400;
/** Standard concert pitch. */
export const A4_HZ = 440;

/** About how long a block the detector reads (two periods of E1 need 49 ms, of B0 65 ms). */
export const BLOCK_SECONDS = 0.08;
/** How often the tuner reads a block. */
export const HOP_SECONDS = 1 / 30;

/** The block (a power of two, 4096 at 44.1 or 48 kHz) and the recent sound kept for the filter (twice that). */
export function analysisSizes(sampleRate: number): { block: number; buffer: number } {
  let block = 256;
  while (block < sampleRate * BLOCK_SECONDS) block <<= 1;
  return { block, buffer: block * 2 };
}

export interface PitchEstimate {
  /** Fundamental frequency in Hz. */
  hz: number;
  /** 0..1, how periodic the block is at that frequency (1 is a perfect repetition). */
  clarity: number;
}

/** Root mean square level of a block. */
export function rms(x: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

const ffts = new Map<number, FFT>();

/**
 * r[tau] = sum_{j < w} x[j] x[j + tau] for tau = 0..tauMax, through one FFT correlation (exact:
 * tau + w never passes the end of x, so nothing wraps). About 0.3 ms for 4096 samples, against
 * 4 ms for the direct sums.
 */
function lagProducts(x: ArrayLike<number>, w: number, tauMax: number): Float64Array {
  let size = 4;
  while (size < x.length) size <<= 1;
  let fft = ffts.get(size);
  if (!fft) ffts.set(size, (fft = new FFT(size)));
  const aRe = new Float64Array(size);
  const aIm = new Float64Array(size);
  const bRe = new Float64Array(size);
  const bIm = new Float64Array(size);
  for (let j = 0; j < x.length; j++) {
    bRe[j] = x[j];
    if (j < w) aRe[j] = x[j];
  }
  fft.transform(aRe, aIm);
  fft.transform(bRe, bIm);
  // conj(A) B, then back.
  for (let k = 0; k < size; k++) {
    const re = aRe[k] * bRe[k] + aIm[k] * bIm[k];
    const im = aRe[k] * bIm[k] - aIm[k] * bRe[k];
    aRe[k] = re;
    aIm[k] = im;
  }
  fft.transform(aRe, aIm, true);
  const r = new Float64Array(tauMax + 1);
  for (let tau = 0; tau <= tauMax; tau++) r[tau] = aRe[tau] / size;
  return r;
}

/** Where the parabola through (i-1, a), (i, b), (i+1, c) peaks or dips, as an offset from i. */
function parabolic(a: number, b: number, c: number): number {
  const den = a - 2 * b + c;
  if (den === 0) return 0;
  const off = (0.5 * (a - c)) / den;
  return Math.max(-1, Math.min(1, off));
}

/** With no dip under the threshold, a dip at a half or a third of the deepest one's period wins when it is at most this much shallower. */
export const FALLBACK_RATIO = 1.3;

/** YIN's dip threshold (0.1 to 0.15 in the paper; see detectPitch for why it is higher here). */
export const YIN_THRESHOLD = 0.15;

/**
 * YIN: the cumulative mean normalised difference function, the first dip under `threshold`
 * (the smallest period, so no octave-down mistake), walked to its bottom and refined with a
 * parabola. Null when the block is too short for the lowest note or has no dip at all.
 */
export function yin(x: ArrayLike<number>, sampleRate: number, threshold = YIN_THRESHOLD, minHz = MIN_HZ): PitchEstimate | null {
  const tauMax = Math.min(Math.floor(sampleRate / minHz), Math.floor(x.length / 2));
  const tauMin = Math.max(2, Math.floor(sampleRate / MAX_HZ));
  if (tauMax <= tauMin + 2) return null;
  const w = x.length - tauMax;
  const r = lagProducts(x, w, tauMax);
  // The difference function, d(tau) = sum over the window of (x[j] - x[j + tau])^2, from the
  // running energies and the lag products: sum x[j]^2 + sum x[j+tau]^2 - 2 sum x[j] x[j+tau].
  const d = new Float64Array(tauMax + 1);
  let e0 = 0;
  for (let j = 0; j < w; j++) e0 += x[j] * x[j];
  let eTau = e0;
  for (let tau = 1; tau <= tauMax; tau++) {
    eTau += x[tau + w - 1] * x[tau + w - 1] - x[tau - 1] * x[tau - 1];
    d[tau] = Math.max(0, e0 + eTau - 2 * r[tau]);
  }
  // Cumulative mean normalisation: d'(tau) = d(tau) * tau / sum_{k<=tau} d(k).
  const dn = new Float64Array(tauMax + 1);
  dn[0] = 1;
  let sum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    sum += d[tau];
    dn[tau] = sum > 0 ? (d[tau] * tau) / sum : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (dn[t] < threshold) {
      while (t + 1 <= tauMax && dn[t + 1] < dn[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    // No dip under the threshold: the deepest one, reported with its (low) clarity. But noise
    // heavy in the bass (pink, a room's rumble) deepens the longer periods, so the deepest dip
    // can be at twice or three times the note's period: a dip at a half or a third of it, nearly
    // as deep, is the note (E2 was read as E1 in pink noise at 6 dB, 2026-12-09).
    let best = tauMin;
    for (let t = tauMin + 1; t <= tauMax; t++) if (dn[t] < dn[best]) best = t;
    tau = best;
    for (const k of [3, 2]) {
      const lo = Math.max(tauMin, Math.floor((best / k) * 0.97));
      const hi = Math.min(tauMax - 1, Math.ceil((best / k) * 1.03));
      if (hi <= lo) continue;
      let tk = lo;
      for (let t = lo + 1; t <= hi; t++) if (dn[t] < dn[tk]) tk = t;
      if (tk > lo && tk < hi && dn[tk] <= dn[best] * FALLBACK_RATIO) {
        tau = tk;
        break;
      }
    }
  } else if (dn[tau] > 0.05 && 2 * tau + 2 <= tauMax) {
    // The octave check: a string with a weak fundamental (a Karplus-Strong string whose pick
    // noise missed it) is nearly periodic at half its period, so the first dip under the
    // threshold is an octave up. If the dip at twice that period is much deeper, it is the note.
    const lo = Math.floor(2 * tau * 0.97);
    const hi = Math.min(tauMax - 1, Math.ceil(2 * tau * 1.03));
    let t2 = lo;
    for (let t = lo + 1; t <= hi; t++) if (dn[t] < dn[t2]) t2 = t;
    if (dn[t2] < 0.5 * dn[tau]) tau = t2;
  }
  if (tau <= 1 || tau >= tauMax) return null;
  const clarity = Math.max(0, Math.min(1, 1 - dn[tau]));
  // The exact period from the difference over the two windows' energy, not from d': d' leans
  // by its own tau / sum factor, and with noise filling the dip that lean moves the bottom by
  // tens of cents (E1 read 27 cents sharp at 20 dB of white noise, 2026-12-09). Over the energy
  // it does not lean with noise, nor with a decaying note.
  const m = (t: number) => d[t] / Math.max(1e-30, e[t]);
  const e = new Float64Array(tauMax + 1);
  eTau = e0;
  for (let t = 1; t <= tauMax; t++) {
    eTau += x[t + w - 1] * x[t + w - 1] - x[t - 1] * x[t - 1];
    e[t] = e0 + eTau;
  }
  let best = tau;
  const span = Math.max(2, Math.round(tau * 0.03));
  for (let t = Math.max(tauMin, tau - span); t <= Math.min(tauMax - 1, tau + span); t++) if (m(t) < m(best)) best = t;
  if (best <= 1 || best >= tauMax) best = tau;
  const off = parabolic(m(best - 1), m(best), m(best + 1));
  return { hz: sampleRate / (best + off), clarity };
}

/** A second-order low-pass (RBJ cookbook), run in place over `x` from rest. */
function lowpass(x: Float64Array, sampleRate: number, cutoff: number, q: number): void {
  const w0 = (2 * Math.PI * cutoff) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0;
  const b1 = (1 - cos) / a0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

// ---------- Mains hum ----------

/**
 * Narrow notches on the mains (50 or 60 Hz) and its next three harmonics, put in front of the
 * analyser (BiquadFilterNode "notch", same Q) once HumWatch has heard hum on its own. At Q 30 a
 * notch is 1.7 Hz wide at 50 Hz: G1 (49 Hz) keeps 77 % of its level, A1 (55 Hz) 97 %. Not
 * always on: each notch rings for about 0.2 s after a pluck, which slowed every bass reading
 * by about 150 ms when they were (2026-12-09).
 */
export function mainsNotches(mains: 50 | 60): { hz: number; q: number }[] {
  return [1, 2, 3, 4].map((k) => ({ hz: mains * k, q: 30 }));
}

/** The RBJ notch, run in place from rest over `x` (the harness's stand-in for BiquadFilterNode). */
export function notch(x: Float32Array | Float64Array, sampleRate: number, hz: number, q: number): void {
  const w0 = (2 * Math.PI * hz) / sampleRate;
  const alpha = Math.sin(w0) / (2 * q);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = 1 / a0;
  const b1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i] + b1 * x1 + b0 * x2 - b1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}

/** The notches for `mains` over a whole signal, in place. */
export function removeMains(x: Float32Array | Float64Array, sampleRate: number, mains: 50 | 60): void {
  for (const n of mainsNotches(mains)) notch(x, sampleRate, n.hz, n.q);
}

/**
 * Within this many cents of 50 or 60 Hz an estimate is taken for hum, not a note: what the
 * tuner showed in a quiet room with a hum (G1 at +31, A♯1 at +49), before and after every note.
 * No string of the tunings here is near (A1 is 165 cents from 50 Hz, 151 from 60).
 */
export const MAINS_CENTS = 15;

/** 50 or 60 when `hz` is at the mains frequency, else null. */
export function mainsOf(hz: number): 50 | 60 | null {
  if (Math.abs(1200 * Math.log2(hz / 50)) < MAINS_CENTS) return 50;
  if (Math.abs(1200 * Math.log2(hz / 60)) < MAINS_CENTS) return 60;
  return null;
}

/** Blocks in a row of clear hum (and nothing else) before HumWatch names it: a third of a second. */
export const HUM_BLOCKS = 10;

/**
 * Listens for mains hum on its own (between notes, before the first): clear, loud enough to
 * count, at 50 or 60 Hz, HUM_BLOCKS blocks in a row. Then names it, once, for the session.
 */
export class HumWatch {
  private run = 0;
  private last: 50 | 60 | null = null;
  heard: 50 | 60 | null = null;

  /** One block; returns the mains the moment it is first named, else null. */
  push(estimate: PitchEstimate | null, level: number): 50 | 60 | null {
    if (this.heard) return null;
    const mains = estimate && level >= TRACKER_DEFAULTS.minRms && estimate.clarity >= 0.9 ? mainsOf(estimate.hz) : null;
    this.run = mains !== null && mains === this.last ? this.run + 1 : mains !== null ? 1 : 0;
    this.last = mains;
    if (this.run < HUM_BLOCKS) return null;
    this.heard = mains;
    return mains;
  }
}

/**
 * How far the second pass may move the first, in semitones. A quarter until 2026-12-09; a bass
 * picked hard by the bridge (strong, stretched upper partials) pulls the first pass 27 cents
 * sharp, so the right answer was being thrown away.
 */
export const REFINE_SEMITONES = 0.45;

/** How far above the first estimate the second pass cuts, as a multiple of it. */
export const REFINE_CUTOFF = 2.5;

/**
 * What the tuner runs on each block. `x` is the recent sound, longer than `blockSize` (the
 * extra lets the filter settle). First YIN on the last `blockSize` samples; then, because a
 * stiff string's upper partials sit sharp of its fundamental (a bass's low E by about 6 cents
 * just after the pluck, drifting to 3 as they die away), YIN again on the same samples
 * low-passed just above that first estimate, kept when it is as clear and within REFINE_SEMITONES; then
 * the clearer of the two clarities counts (a bright bass string is clearer once low-passed).
 */
export function detectPitch(x: Float32Array, sampleRate: number, blockSize: number, cutoff = REFINE_CUTOFF, threshold = YIN_THRESHOLD, minHz = MIN_HZ): PitchEstimate | null {
  const block = x.subarray(Math.max(0, x.length - blockSize));
  let first = yin(block, sampleRate, threshold, minHz);
  if (!first) return null;
  // The whole recent sound for this check: twice the block gives twice the frequency resolution,
  // so a partial of the other string 20 Hz from a harmonic does not leak into it.
  const factor = first.hz * 2 <= MAX_HZ ? harmonicFactor(x, sampleRate, first.hz) : 1;
  if (factor > 1) {
    const hz = first.hz * factor;
    if (hz > MAX_HZ) return null;
    first = { hz, clarity: first.clarity };
  }
  if (cutoff <= 0) return first;
  const filtered = Float64Array.from(x);
  // Fourth-order Butterworth: two sections.
  const fc = Math.min(first.hz * cutoff, sampleRate * 0.45);
  lowpass(filtered, sampleRate, fc, 0.5412);
  lowpass(filtered, sampleRate, fc, 1.3066);
  const second = yin(filtered.subarray(Math.max(0, filtered.length - blockSize)), sampleRate, threshold, minHz);
  // With another string still ringing the filtered block is less clear, and the other note's
  // low partials pull the estimate: keep the first one then.
  if (!second || second.clarity < first.clarity - 0.02 || Math.abs(hzToMidi(second.hz) - hzToMidi(first.hz)) > REFINE_SEMITONES) return first;
  return { hz: second.hz, clarity: Math.max(first.clarity, second.clarity) };
}

// ---------- Two strings at once ----------

/** Harmonics of the common period that count as present: this share of the strongest one's energy. */
const PRESENT = 0.02;

/**
 * Energy near each harmonic k * hz (k = 1..count) of the block, from a Hann-windowed spectrum
 * zero-padded to twice its length: the largest bin within 1.5 % of the harmonic.
 */
function harmonicEnergies(block: ArrayLike<number>, sampleRate: number, hz: number, count: number): number[] {
  let size = 4;
  while (size < block.length * 2) size <<= 1;
  let fft = ffts.get(size);
  if (!fft) ffts.set(size, (fft = new FFT(size)));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const n = block.length;
  for (let i = 0; i < n; i++) re[i] = block[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  fft.transform(re, im);
  const binHz = sampleRate / size;
  const out: number[] = [];
  for (let k = 1; k <= count; k++) {
    const f = k * hz;
    const lo = Math.max(1, Math.floor((f * 0.985) / binHz));
    const hi = Math.min(size / 2 - 1, Math.ceil((f * 1.015) / binHz));
    let e = 0;
    for (let b = lo; b <= hi; b++) e = Math.max(e, re[b] * re[b] + im[b] * im[b]);
    out.push(e);
  }
  return out;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The harmonics (1-based) at least PRESENT of the strongest one. */
function presentOf(e: number[]): number[] {
  const top = Math.max(...e);
  const present: number[] = [];
  if (top > 0) e.forEach((v, i) => v >= PRESENT * top && present.push(i + 1));
  return present;
}

/**
 * Two numbers m1 < m2, neither a multiple of the other, whose multiples are all the present
 * harmonics: two notes, at m1 and m2 times the base. Each accounts for two or more of them, which
 * a single note late in its decay with only its 2nd, 3rd and 4th harmonics left does not give
 * (3 has only itself). Each is present itself, except from 3 up: bass strings through a small
 * microphone have weak fundamentals, but an absent 2 would turn D3 and G3 (3 and 4 over G1) into
 * G2. The louder one's m, or 1 when there is no such pair.
 */
function louderOfPair(present: number[], e: number[]): number {
  const last = present[present.length - 1] ?? 0;
  const covers = (m: number) => present.filter((k) => k % m === 0).length;
  const usable = (m: number) => covers(m) >= 2 && (m >= 3 || present.includes(m));
  let best = 1;
  let bestEnergy = -1;
  for (let m1 = 2; m1 < last; m1++) {
    if (!usable(m1)) continue;
    for (let m2 = m1 + 1; m2 <= last; m2++) {
      if (m2 % m1 === 0 || !usable(m2)) continue;
      if (!present.every((k) => k % m1 === 0 || k % m2 === 0)) continue;
      for (const m of [m1, m2]) {
        let energy = 0;
        for (let k = m; k <= e.length; k += m) energy += e[k - 1];
        if (energy > bestEnergy) {
          bestEnergy = energy;
          best = m;
        }
      }
    }
  }
  return best;
}

/**
 * Two strings ringing together (the last one tuned and the next one) repeat at a common period
 * below both: D3 and G3 together repeat at G1, and YIN rightly finds that. A single note has
 * energy on nearly every multiple of its fundamental, even with a weak fundamental (a bass
 * through a small microphone still has the 3rd, 5th and 7th); two notes in a 3:4 ratio leave
 * out the 1st, 2nd, 5th and 7th. So: list the harmonics of the estimate that are present; if
 * they are all multiples of one g >= 2, the note is g times higher; if of two numbers (see
 * louderOfPair), two notes are sounding and the louder one is returned.
 *
 * When the common period is below the range, YIN reports the octave above it: D2 and G2 repeat
 * at G0, YIN finds G1, and D2 sits at 1.5 times that, between its harmonics. So when nothing is
 * found, the same pair test on half the estimate (only when those harmonics share no divisor:
 * a single note there gives 2). The factor found, against the estimate; 1 when nothing changes.
 */
export function harmonicFactor(block: ArrayLike<number>, sampleRate: number, hz: number): number {
  const count = Math.min(12, Math.floor(Math.min(3000, sampleRate * 0.4) / hz));
  if (count < 4) return 1;
  const e = harmonicEnergies(block, sampleRate, hz, count);
  const present = presentOf(e);
  const g = present.reduce(gcd, 0);
  if (g === 0) return 1;
  if (g >= 2) return g;
  const m = louderOfPair(present, e);
  if (m > 1) return m;
  const half = harmonicEnergies(block, sampleRate, hz / 2, 2 * count);
  const below = presentOf(half);
  if (below.reduce(gcd, 0) !== 1) return 1;
  return Math.max(1, louderOfPair(below, half) / 2);
}

/**
 * MPM (McLeod and Wyvill 2005): the normalised square difference function, its key maxima
 * between zero crossings, and the first one at least `k` times the highest.
 */
export function mpm(x: ArrayLike<number>, sampleRate: number, k = 0.9): PitchEstimate | null {
  const n = x.length;
  // Past the lowest note's period, so the region around it can close.
  const tauMax = Math.min(Math.floor((1.5 * sampleRate) / MIN_HZ), n - 2);
  const tauMin = Math.max(2, Math.floor(sampleRate / MAX_HZ));
  const nsdf = new Float64Array(tauMax + 2);
  let m = 0;
  for (let j = 0; j < n; j++) m += 2 * x[j] * x[j];
  for (let tau = 0; tau <= tauMax + 1; tau++) {
    let r = 0;
    for (let j = 0; j < n - tau; j++) r += x[j] * x[j + tau];
    nsdf[tau] = m > 0 ? (2 * r) / m : 0;
    // m(tau + 1) drops the first and the last terms of the shrinking window.
    m -= x[tau] * x[tau] + x[n - 1 - tau] * x[n - 1 - tau];
  }
  const peaks: number[] = [];
  let t = 1;
  while (t <= tauMax && nsdf[t] > 0) t++; // past the zero-lag lobe
  while (t <= tauMax) {
    while (t <= tauMax && nsdf[t] <= 0) t++;
    let best = -1;
    while (t <= tauMax && nsdf[t] > 0) {
      if (best < 0 || nsdf[t] > nsdf[best]) best = t;
      t++;
    }
    if (best > 0 && t <= tauMax) peaks.push(best);
  }
  const usable = peaks.filter((p) => p >= tauMin);
  if (usable.length === 0) return null;
  const top = Math.max(...usable.map((p) => nsdf[p]));
  const pick = usable.find((p) => nsdf[p] >= k * top)!;
  const off = parabolic(nsdf[pick - 1], nsdf[pick], nsdf[pick + 1]);
  return { hz: sampleRate / (pick + off), clarity: Math.max(0, Math.min(1, nsdf[pick])) };
}

export const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"] as const;

/** A frequency as a fractional MIDI note number (A4 = 69). */
export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / A4_HZ);
}

export function midiToHz(midi: number): number {
  return A4_HZ * 2 ** ((midi - 69) / 12);
}

/** "E" and 1 for MIDI note 28. */
export function noteName(midi: number): { name: string; octave: number } {
  const n = Math.round(midi);
  return { name: NOTE_NAMES[((n % 12) + 12) % 12], octave: Math.floor(n / 12) - 1 };
}

// ---------- Steadiness: from one estimate per block to what the tuner shows ----------

export interface TunerReading {
  /** The nearest note, as a MIDI number. */
  midi: number;
  name: string;
  octave: number;
  /** How far from that note in whole cents, -50..+50, smoothed; positive is sharp. */
  cents: number;
  /** Within the in-tune band (with a little hysteresis, so it does not flicker at the edge). */
  inTune: boolean;
  /** No fresh pitch for a moment: the last reading, held. */
  held: boolean;
  /** The pitch heard, in Hz: the note and its smoothed cents (before they are rounded). */
  hz: number;
}

export interface TrackerOptions {
  /** Under this clarity a block is ignored. */
  minClarity: number;
  /** A note is first shown, or replaced by another, only from blocks at least this clear. */
  minSwitchClarity: number;
  /** Under this level (RMS, full scale 1) a block is ignored. */
  minRms: number;
  /** How many blocks of the same note the cents median looks at. */
  medianOf: number;
  /** A note must be named this many clear blocks in a row before it is shown. */
  switchAfter: number;
  /** Cents smoothing, 0..1 (1 shows every block as it is). */
  smoothing: number;
  /** In tune when within this many cents; out again only past `inTuneCents + 2`. */
  inTuneCents: number;
  /** How long the last reading stays (held) after the sound stops, in seconds. */
  holdSeconds: number;
  /** Ignore estimates at the mains frequencies (mainsOf). */
  mainsGate: boolean;
}

export const TRACKER_DEFAULTS: TrackerOptions = {
  minClarity: 0.7,
  minSwitchClarity: 0.85,
  minRms: 0.002,
  medianOf: 3,
  switchAfter: 2,
  smoothing: 0.35,
  inTuneCents: 5,
  holdSeconds: 1.5,
  mainsGate: true,
};

/**
 * Turns one pitch estimate per block into a steady reading: quiet or unclear blocks are
 * skipped, a note is shown (or replaced) only when clear blocks name it `switchAfter` times in a
 * row, and within a note the cents go through a short median and smoothing, then whole cents
 * with a little hysteresis.
 */
export class PitchTracker {
  private readonly o: TrackerOptions;
  private recent: number[] = [];
  private note: number | null = null;
  private candidate: number | null = null;
  private candidateRun = 0;
  private cents = 0;
  private shown = 0;
  private inTune = false;
  private lastHeard = -Infinity;

  constructor(options: Partial<TrackerOptions> = {}) {
    this.o = { ...TRACKER_DEFAULTS, ...options };
  }

  reset(): void {
    this.recent = [];
    this.note = null;
    this.candidate = null;
    this.candidateRun = 0;
    this.inTune = false;
    this.lastHeard = -Infinity;
  }

  /** One block: its estimate (or null), its level, and the time in seconds. */
  push(estimate: PitchEstimate | null, level: number, now: number): TunerReading | null {
    const o = this.o;
    const heard = estimate !== null && level >= o.minRms && estimate.clarity >= o.minClarity && estimate.hz >= BASS_MIN_HZ && estimate.hz <= MAX_HZ && !(o.mainsGate && mainsOf(estimate.hz) !== null);
    if (!heard) {
      if (this.note === null || now - this.lastHeard > o.holdSeconds) {
        this.reset();
        return null;
      }
      // Silence or noise for a moment: keep the reading, and start the median afresh so the
      // next pluck is not mixed with the end of this one.
      this.recent = [];
      return this.reading(true);
    }
    this.lastHeard = now;
    const midi = hzToMidi(estimate.hz);
    const nearest = Math.round(midi);
    if (this.note === null || (nearest !== this.note && Math.abs(midi - this.note) > 0.55)) {
      // A first note, or another one: shown once this block's own estimate has named it,
      // clearly, `switchAfter` blocks in a row (so a stray block, or a mix of two strings that
      // reads as a third note for a moment, changes nothing).
      if (estimate.clarity < o.minSwitchClarity) {
        this.candidate = null;
        this.candidateRun = 0;
        return this.note === null ? null : this.reading(false);
      }
      this.candidateRun = this.candidate === nearest ? this.candidateRun + 1 : 1;
      this.candidate = nearest;
      if (this.candidateRun < o.switchAfter) return this.note === null ? null : this.reading(false);
      this.note = nearest;
      this.recent = [midi];
      this.cents = (midi - nearest) * 100;
      this.shown = Math.round(this.cents);
      this.candidate = null;
      this.candidateRun = 0;
      this.inTune = false;
    } else {
      // The same note: a short median of its estimates, then smoothing.
      this.candidate = null;
      this.candidateRun = 0;
      this.recent.push(midi);
      if (this.recent.length > o.medianOf) this.recent.shift();
      this.cents += o.smoothing * ((median(this.recent) - this.note) * 100 - this.cents);
    }
    // Whole cents, changed only when the value moves 0.75 away, so it does not flicker at a half.
    if (Math.abs(this.cents - this.shown) >= 0.75) this.shown = Math.round(this.cents);
    const off = Math.abs(this.shown);
    this.inTune = this.inTune ? off <= o.inTuneCents + 2 : off <= o.inTuneCents;
    return this.reading(false);
  }

  private reading(held: boolean): TunerReading {
    const note = this.note!;
    const { name, octave } = noteName(note);
    const cents = Math.max(-50, Math.min(50, this.shown));
    return { midi: note, name, octave, cents, inTune: this.inTune, held, hz: midiToHz(note + this.cents / 100) };
  }
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
