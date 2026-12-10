// Generated test tones for the tuner (tests and scripts/tuner-measure.mjs only, never bundled):
// sines, plucked strings built from their partials, and Karplus-Strong strings. No recordings,
// so nothing copyrighted. No imports, so Node can load the file directly.

/** A small seeded random generator (mulberry32), so every run hears the same noise. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sine(hz: number, sampleRate: number, seconds: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sampleRate);
  return out;
}

export interface PluckOptions {
  /** Where along the string it is plucked, 0..0.5 of its length (0.5 removes the even partials). */
  pluckAt: number;
  /** Inharmonicity coefficient: partial n sits at n f sqrt(1 + B n^2) / sqrt(1 + B). */
  inharmonicity: number;
  /** Decay time of the fundamental in seconds; higher partials die faster. */
  decay: number;
  /** Level of the fundamental against the plucked-string shape (under 1 for a thin pickup or a small speaker). */
  fundamental: number;
  /** How much sharper the string starts, in cents, settling within about 0.1 s (a hard pluck). */
  attackCents: number;
  /** Level of the pick's noise burst at the start, against the peak. */
  pickNoise: number;
  /** Peak level. */
  amp: number;
  seed: number;
  /** Partial n's level falls as 1 / n^rolloff (lower is brighter: a pick near the bridge, a roundwound string). */
  rolloff: number;
}

export const PLUCK_DEFAULTS: PluckOptions = {
  pluckAt: 0.2,
  inharmonicity: 0.0001,
  decay: 2.5,
  fundamental: 1,
  attackCents: 6,
  pickNoise: 0.15,
  amp: 0.5,
  seed: 1,
  rolloff: 1.3,
};

/**
 * A plucked string from its partials: the pluck position shapes their levels, each decays at its
 * own rate, the partials stretch with stiffness, the pitch settles after the attack, and the pick
 * adds a short burst of noise. The settled frequency of the first partial is exactly `hz`.
 */
export function pluck(hz: number, sampleRate: number, seconds: number, options: Partial<PluckOptions> = {}): Float32Array {
  const o = { ...PLUCK_DEFAULTS, ...options };
  const n = Math.round(seconds * sampleRate);
  const out = new Float64Array(n);
  const random = rng(o.seed);
  const nyquist = sampleRate / 2;
  for (let k = 1; k < 60; k++) {
    const fk = (k * hz * Math.sqrt(1 + o.inharmonicity * k * k)) / Math.sqrt(1 + o.inharmonicity);
    if (fk > nyquist * 0.8 || fk > 8000) break;
    let a = Math.abs(Math.sin(k * Math.PI * o.pluckAt)) / k ** o.rolloff;
    if (k === 1) a *= o.fundamental;
    if (a < 1e-4) continue;
    const tau = o.decay / (1 + 0.25 * (k - 1));
    let phase = random() * 2 * Math.PI;
    for (let i = 0; i < n; i++) {
      const t = i / sampleRate;
      const bend = 2 ** ((o.attackCents * Math.exp(-t / 0.04)) / 1200);
      phase += (2 * Math.PI * fk * bend) / sampleRate;
      out[i] += a * Math.sin(phase) * Math.exp(-t / tau);
    }
  }
  // A 4 ms rise, and the pick's noise, low-passed once.
  const rise = Math.round(0.004 * sampleRate);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    if (i < rise) out[i] *= i / rise;
    peak = Math.max(peak, Math.abs(out[i]));
  }
  const noiseLen = Math.round(0.02 * sampleRate);
  let lp = 0;
  for (let i = 0; i < Math.min(n, noiseLen); i++) {
    lp += 0.3 * (random() * 2 - 1 - lp);
    out[i] += peak * o.pickNoise * lp * (1 - i / noiseLen);
  }
  peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const res = new Float32Array(n);
  for (let i = 0; i < n; i++) res[i] = (out[i] / (peak || 1)) * o.amp;
  return res;
}

/**
 * Karplus-Strong: a delay line fed with noise, averaged and fed back, with an all-pass filter
 * for the fraction of a sample so the pitch is right. Sounds like a nylon or a muted string.
 */
export function karplusStrong(hz: number, sampleRate: number, seconds: number, seed = 1, amp = 0.5): Float32Array {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const random = rng(seed);
  // The two-point average delays by half a sample; the all-pass makes up the fraction.
  const loop = sampleRate / hz - 0.5;
  let len = Math.floor(loop - 0.1);
  let frac = loop - len;
  if (frac < 0.1) {
    len -= 1;
    frac += 1;
  }
  const c = (1 - frac) / (1 + frac);
  const line = new Float64Array(len);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    lp += 0.5 * (random() * 2 - 1 - lp);
    line[i] = lp;
  }
  let idx = 0;
  let prev = 0;
  let apIn = 0;
  let apOut = 0;
  const loss = 0.9985;
  for (let i = 0; i < n; i++) {
    const cur = line[idx];
    const avg = loss * 0.5 * (cur + prev);
    prev = cur;
    // First-order all-pass: y[n] = c x[n] + x[n-1] - c y[n-1].
    const y = c * avg + apIn - c * apOut;
    apIn = avg;
    apOut = y;
    line[idx] = y;
    idx = (idx + 1) % len;
    out[i] = cur;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  for (let i = 0; i < n; i++) out[i] = (out[i] / (peak || 1)) * amp;
  return out;
}

/** Adds white noise at `snrDb` under the signal's RMS level. */
export function withNoise(x: Float32Array, snrDb: number, seed = 7): Float32Array {
  const random = rng(seed);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  const level = Math.sqrt(s / x.length) * 10 ** (-snrDb / 20) * Math.sqrt(3);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] + level * (random() * 2 - 1);
  return out;
}

/** One signal after another, each starting `gap` seconds after the start of the previous one, the earlier ones still ringing. */
export function overlap(parts: Float32Array[], sampleRate: number, gap: number): Float32Array {
  const step = Math.round(gap * sampleRate);
  const total = step * (parts.length - 1) + Math.max(...parts.map((p) => p.length));
  const out = new Float32Array(total);
  parts.forEach((p, k) => {
    for (let i = 0; i < p.length; i++) out[k * step + i] += p[i];
  });
  return out;
}

/**
 * Mains hum: `hz` (50 or 60) with its harmonics at the given levels against the first, the way
 * an unshielded cable or a ground loop adds it. Peak level about `amp`.
 */
export function hum(hz: number, sampleRate: number, seconds: number, amp: number, harmonics: number[] = [1, 0.5, 0.35, 0.2]): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  const total = harmonics.reduce((a, b) => a + Math.abs(b), 0) || 1;
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (let k = 0; k < harmonics.length; k++) v += harmonics[k] * Math.sin((2 * Math.PI * hz * (k + 1) * i) / sampleRate + k);
    out[i] = (amp * v) / total;
  }
  return out;
}

/** Pink noise (equal energy per octave, as a room's fans and traffic), RMS `level`. Paul Kellet's filter. */
export function pinkNoise(sampleRate: number, seconds: number, level: number, seed = 11): Float32Array {
  const random = rng(seed);
  const out = new Float32Array(Math.round(seconds * sampleRate));
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let s = 0;
  for (let i = 0; i < out.length; i++) {
    const w = random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    s += out[i] * out[i];
  }
  const k = level / Math.sqrt(s / Math.max(1, out.length) || 1);
  for (let i = 0; i < out.length; i++) out[i] *= k;
  return out;
}

/** White noise with RMS `level`. */
export function whiteNoise(sampleRate: number, seconds: number, level: number, seed = 13): Float32Array {
  const random = rng(seed);
  const out = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) out[i] = level * Math.sqrt(3) * (random() * 2 - 1);
  return out;
}

/** a + b, sample by sample (the length of a). */
export function mix(a: Float32Array, ...rest: Float32Array[]): Float32Array {
  const out = Float32Array.from(a);
  for (const b of rest) for (let i = 0; i < out.length && i < b.length; i++) out[i] += b[i];
  return out;
}
