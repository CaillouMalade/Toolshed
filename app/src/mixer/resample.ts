// Sample-rate conversion for playback: the stems are written at the engine's rate (44.1 kHz)
// and the audio device often runs at another (48 kHz on a Mac). The browser would convert them
// itself, but an AudioBufferSourceNode does it by linear interpolation, which mirrors the top
// octave back down into the audible band (a 10 kHz cymbal leaves a -23 dB ghost at 13.9 kHz).
// Here each part is converted once, when the track opens, with a windowed-sinc filter that keeps
// those ghosts below -85 dB, so the device plays the samples as they are (docs/justification/app.md,
// section 50).
//
// Polyphase form: the output sample n sits at input time n * from / to. With from/to reduced to
// M/L (44100/48000 = 147/160), that time is base + phase / L for whole numbers base and phase,
// so the L possible filters are computed once into a table and each output sample is one dot
// product of `taps` input samples with one row of it.

/** Highest frequency kept untouched (Hz), when the rates allow it. */
const PASSBAND_HZ = 20000;
/** Attenuation of what the conversion must remove: images and aliases (dB). */
const STOPBAND_DB = 90;
const MIN_TAPS = 16;
const MAX_TAPS = 128;

export interface Resampler {
  from: number;
  to: number;
  /** Output samples per `M` input samples. */
  L: number;
  M: number;
  /** Input samples each output sample is made from. */
  taps: number;
  /** L rows of `taps` coefficients, each row summing to 1. */
  table: Float32Array;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Modified Bessel function of the first kind, order 0 (series; plenty for a Kaiser window). */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 64; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

/**
 * The filter for `from` -> `to` Hz: flat up to 20 kHz (or 45 % of the lower rate), and from the
 * lower rate minus that on, 90 dB down, which removes every image of the old rate and every alias
 * of the new one. The cut-off is half the lower rate.
 */
export function designResampler(from: number, to: number): Resampler {
  if (!(from > 0 && to > 0) || !Number.isInteger(from) || !Number.isInteger(to)) throw new Error(`Bad sample rates: ${from} -> ${to}`);
  const g = gcd(from, to);
  const L = to / g;
  const M = from / g;
  const lower = Math.min(from, to);
  const passband = Math.min(PASSBAND_HZ, 0.4535 * lower);
  const stopband = lower - passband;
  const transition = Math.max(1e-6, (stopband - passband) / from);
  // Kaiser's estimate of the length for this attenuation and transition width.
  let taps = Math.ceil((STOPBAND_DB - 7.95) / (14.36 * transition)) + 1;
  taps = Math.min(MAX_TAPS, Math.max(MIN_TAPS, taps + (taps % 2)));
  const beta = 0.1102 * (STOPBAND_DB - 8.7);
  const half = taps / 2;
  const fc = lower / 2 / from; // cut-off in cycles per input sample
  const i0beta = besselI0(beta);
  const table = new Float32Array(L * taps);
  const row = new Float64Array(taps);
  for (let phase = 0; phase < L; phase++) {
    const frac = phase / L;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const tau = frac + half - 1 - k; // distance from the output time to input sample base-half+1+k
      const x = 2 * fc * tau;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const r = tau / half;
      const w = Math.abs(r) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / i0beta;
      row[k] = 2 * fc * sinc * w;
      sum += row[k];
    }
    // Each row passes a constant unchanged, so no phase is louder than another.
    for (let k = 0; k < taps; k++) table[phase * taps + k] = row[k] / sum;
  }
  return { from, to, L, M, taps, table };
}

/** How many samples `frames` input samples become. */
export function resampledLength(frames: number, from: number, to: number): number {
  return Math.round((frames * to) / from);
}

/** Convert one channel. Silence is assumed before the first and after the last sample. */
export function resampleChannel(input: Float32Array, r: Resampler): Float32Array<ArrayBuffer> {
  const { L, M, taps, table } = r;
  const half = taps / 2;
  const outLength = resampledLength(input.length, r.from, r.to);
  const out = new Float32Array(outLength);
  // Padded copy: input sample j sits at j + half, so the dot product never needs a bounds check.
  const x = new Float32Array(input.length + taps + 2);
  x.set(input, half);
  let base = 0;
  let phase = 0;
  for (let n = 0; n < outLength; n++) {
    const row = phase * taps;
    const start = base + 1; // = (base - half + 1) + half
    let acc = 0;
    for (let k = 0; k < taps; k++) acc += x[start + k] * table[row + k];
    out[n] = acc;
    phase += M;
    if (phase >= L) {
      base += Math.floor(phase / L);
      phase %= L;
    }
  }
  return out;
}

/** Linear interpolation, what an AudioBufferSourceNode does: kept only to measure the difference. */
export function linearResampleChannel(input: Float32Array, from: number, to: number): Float32Array {
  const out = new Float32Array(resampledLength(input.length, from, to));
  const step = from / to;
  for (let n = 0; n < out.length; n++) {
    const t = n * step;
    const i = Math.floor(t);
    const f = t - i;
    const a = i < input.length ? input[i] : 0;
    const b = i + 1 < input.length ? input[i + 1] : 0;
    out[n] = a + (b - a) * f;
  }
  return out;
}
