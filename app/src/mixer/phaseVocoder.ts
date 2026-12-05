// Phase-vocoder pitch shifter with identity phase locking (Laroche & Dolson 1999)
// and a low-delay asymmetric window pair.
//
// Why this exists: every stem plays through an AudioBufferSourceNode whose
// `playbackRate` changes speed AND pitch together (like a tape). To keep the
// pitch, the summed mix goes through one pitch shifter on the master bus with
// ratio = 1 / speed (times the transpose). Because it runs once, after the
// stems are mixed, it cannot break the sample sync between stems. It replaces
// the granular shifter (pitchShifter.ts), whose 60 ms grains warble when they
// have to move a whole octave at 0.5x; see docs/justification/app.md section 32.
//
// How it works, for a pitch ratio r:
// 1. Resample: the input is read r samples per step with a windowed-sinc
//    interpolator (low-passed when r > 1), giving a stream "u" whose pitch is
//    already right but whose tempo is r times too fast. At 0.5x with pitch kept
//    (r = 2) u is back at the track's own pitch, so the analysis below sees the
//    notes as they are in the song, not an octave down.
// 2. Time-stretch u by r with a phase vocoder: every hop (Hs = M/4 output
//    samples) the latest N samples of u are windowed and FFT'd. Each spectral
//    peak's phase advances by its measured frequency times Hs; every bin around
//    a peak keeps its phase relative to the peak ("identity phase locking"),
//    which keeps each partial's shape and avoids the "phasiness" of a plain
//    phase vocoder. One rotation per region is computed on the sum of the
//    channels and applied to every channel, so the phase between left and
//    right, and so the stereo image, is kept exactly.
// 3. Low delay: the analysis window is long (N = 4096 samples, 93 ms at
//    44.1 kHz, enough to separate the notes of a chord or the harmonics of a
//    bass note) but asymmetric: a slow Hann rise, then a quarter-cosine fall over
//    the last M samples. Only those last M samples (1456, 33 ms) of each inverse
//    FFT are kept, with a synthesis window chosen so analysis x synthesis is a
//    Hann window of length M. Frequency resolution comes from N, delay from M:
//    about M/2 x (1 + r) samples, 50 ms at 0.5x (r = 2), 35 ms at +2 semitones.
// Scheduling is sample by sample: a frame is made when the output reaches the
// end of the finished overlap-add region (every Hs samples), on the newest u.
// The result therefore does not depend on the block size. A ratio change
// between blocks changes the resampler's step; the vocoder follows (no click).
//
// Ratio 1 is an exact pass-through (input copied to output, no delay). Going
// between pass-through and shifting crossfades over 20 ms, because the two
// paths have different delays.

/** Analysis window, in seconds: rounded up to a power of two (4096 samples at 44.1 and 48 kHz). */
export const ANALYSIS_SECONDS = 0.085;
/** Kept (synthesis) part of each frame, in seconds: 1456 samples at 44.1 kHz, 1584 at 48 kHz. */
export const SYNTHESIS_SECONDS = 0.033;
/** Crossfade between the exact pass-through and the shifted signal. */
export const BYPASS_FADE_SECONDS = 0.02;
/** Ratios closer to 1 than this are an exact pass-through. */
export const UNITY_TOLERANCE = 1e-4;
/** The worklet's ratio range. */
export const MIN_RATIO = 0.25;
export const MAX_RATIO = 4;

/** Smallest power of two at least `seconds * sampleRate` (and at least 64). */
export function powerOfTwoFor(sampleRate: number, seconds: number): number {
  let n = 64;
  while (n < sampleRate * seconds) n <<= 1;
  return n;
}

/** Kept part of each frame at a sample rate: SYNTHESIS_SECONDS, rounded to a multiple of 8. */
export function synthesisSizeFor(sampleRate: number): number {
  return Math.max(64, 8 * Math.round((sampleRate * SYNTHESIS_SECONDS) / 8));
}

// ---------- FFT ----------

/**
 * In-place iterative radix-2 complex FFT of a fixed power-of-two size.
 * Twiddle factors are stored stage by stage, so each stage reads them in order.
 */
export class FFT {
  readonly size: number;
  private readonly swaps: Uint32Array; // pairs (i, j) to exchange for the bit-reversed order
  private readonly twRe: Float64Array; // stage with half-size h starts at index h - 1
  private readonly twIm: Float64Array;

  constructor(size: number) {
    if (size < 4 || (size & (size - 1)) !== 0) throw new Error(`FFT size must be a power of two, at least 4: ${size}`);
    this.size = size;
    const bits = Math.log2(size);
    const swaps: number[] = [];
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      if (i < r) swaps.push(i, r);
    }
    this.swaps = Uint32Array.from(swaps);
    this.twRe = new Float64Array(size);
    this.twIm = new Float64Array(size);
    for (let h = 1; h < size; h <<= 1) {
      for (let k = 0; k < h; k++) {
        this.twRe[h - 1 + k] = Math.cos((Math.PI * k) / h);
        this.twIm[h - 1 + k] = -Math.sin((Math.PI * k) / h);
      }
    }
  }

  /** Forward (e^-j) or inverse (e^+j, unscaled) transform of (re, im), in place. */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size;
    const swaps = this.swaps;
    for (let s = 0; s < swaps.length; s += 2) {
      const i = swaps[s];
      const j = swaps[s + 1];
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
    // First stage (size 2) has no multiplications.
    for (let a = 0; a < n; a += 2) {
      const xr = re[a + 1];
      const xi = im[a + 1];
      re[a + 1] = re[a] - xr;
      im[a + 1] = im[a] - xi;
      re[a] += xr;
      im[a] += xi;
    }
    const twRe = this.twRe;
    const twIm = this.twIm;
    const sign = inverse ? -1 : 1;
    for (let half = 2; half < n; half <<= 1) {
      const size = half << 1;
      const base = half - 1;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = twRe[base + k];
          const wi = sign * twIm[base + k];
          const a = start + k;
          const b = a + half;
          const br = re[b];
          const bi = im[b];
          const xr = br * wr - bi * wi;
          const xi = br * wi + bi * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }
}

// ---------- windowed-sinc resampling ----------

/** Zero crossings of the sinc on each side (16 taps when not low-passing). */
export const SINC_HALF_TAPS = 8;
const KAISER_BETA = 7;
const KERNEL_STEPS = 512; // table points per unit of time
/** When reading faster than 1 (r > 1), the low-pass sits this far below the new Nyquist. */
const DECIMATION_CUTOFF = 0.95;

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
    if (term < 1e-14 * sum) break;
  }
  return sum;
}

/** Kaiser-windowed sinc on [0, H], KERNEL_STEPS points per unit (symmetric, so only one side). */
const KERNEL: Float64Array = (() => {
  const H = SINC_HALF_TAPS;
  const table = new Float64Array(H * KERNEL_STEPS + 2);
  const norm = besselI0(KAISER_BETA);
  for (let i = 0; i < table.length; i++) {
    const t = i / KERNEL_STEPS;
    const x = t / H;
    const win = x >= 1 ? 0 : besselI0(KAISER_BETA * Math.sqrt(1 - x * x)) / norm;
    table[i] = (t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)) * win;
  }
  return table;
})();

/**
 * Value of the ring buffer `buf` (absolute index wrapped with `mask`) at the
 * fractional position `pos`, band-limited to `1 / stretch` of the Nyquist
 * frequency (`stretch` >= 1; 1 = plain interpolation). Weights are normalised
 * so a constant stays exactly constant. Reads up to `ceil(SINC_HALF_TAPS * stretch)`
 * samples after `pos`.
 */
export function sincRead(buf: ArrayLike<number>, mask: number, pos: number, stretch = 1): number {
  const i0 = Math.floor(pos);
  const frac = pos - i0;
  if (frac === 0 && stretch === 1) return buf[i0 & mask];
  const reach = SINC_HALF_TAPS * stretch;
  const first = Math.ceil(pos - reach);
  const last = Math.floor(pos + reach);
  const scale = KERNEL_STEPS / stretch;
  let s = 0;
  let wsum = 0;
  for (let k = first; k <= last; k++) {
    const x = Math.abs(k - pos) * scale;
    const xi = Math.floor(x);
    const a = x - xi;
    const w = KERNEL[xi] + a * (KERNEL[xi + 1] - KERNEL[xi]);
    s += buf[k & mask] * w;
    wsum += w;
  }
  return s / wsum;
}

// ---------- the shifter ----------

const TWO_PI = 2 * Math.PI;
function princarg(x: number): number {
  return x - TWO_PI * Math.round(x / TWO_PI);
}

export function isUnityRatio(ratio: number): boolean {
  return !Number.isFinite(ratio) || Math.abs(ratio - 1) < UNITY_TOLERANCE;
}

function clampRatio(ratio: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

/**
 * How drum hits and other attacks are treated (docs/justification/app.md section 40):
 * - "off": like any other sound. Each of the overlapping frames plays the attack a little further
 *   on, so at 0.5x an attack rises over about 10 ms instead of 1 to 2 (as slowly as on a tape).
 * - "splice": a detector on the resampled stream finds attacks; around each one, the output is
 *   crossfaded to the stream itself for a moment (already at the right pitch, at the original
 *   speed), so the attack is as sharp as in the track, then back to the vocoder. Only when the
 *   stream is read faster than it plays (ratio above 1: slowing down, or transposing up).
 */
export type TransientMode = "off" | "splice";

/** First-difference energy of a 64-sample block against the mean of the 16 before it (23 ms), to call it an attack (9 dB). */
export const ATTACK_RISE = 8;
/** ...and against the block just before it (6 dB): a hit jumps within 1.5 ms, a swell does not. */
export const ATTACK_JUMP = 4;
/** Blocks quieter than this against the recent loudest are never attacks (-40 dB). */
const ATTACK_FLOOR = 1e-4;
/** ...nor blocks whose difference is below -80 dBFS (RMS per sample): the tail of a swell out of silence. */
const ATTACK_SILENCE = 1e-8;
const ATTACK_BLOCK = 64;
const ATTACK_HISTORY = 16;
/** At least this long between two attacks, in seconds of the stream (the track's own time). */
const ATTACK_GAP_SECONDS = 0.05;
/** The splice starts this long before the attack, fades in over FADE_IN, holds, then fades out. */
const SPLICE_PRE_SECONDS = 0.003;
const SPLICE_FADE_IN_SECONDS = 0.002;
const SPLICE_HOLD_SECONDS = 0.02;
const SPLICE_FADE_OUT_SECONDS = 0.01;
/** Splice only when the stream is read at least this much faster than it plays. */
const SPLICE_MIN_RATIO = 1.05;

export interface PhaseVocoderOptions {
  /** How attacks are treated. Default "splice". */
  transients?: TransientMode;
  /** Analysis window and FFT size (power of two). Default: powerOfTwoFor(sampleRate, ANALYSIS_SECONDS). */
  fftSize?: number;
  /** Kept part of each frame (a multiple of 8, at most fftSize). Default: synthesisSizeFor(sampleRate). */
  synthesisSize?: number;
}

/**
 * Analysis window `wa` (length N) and synthesis window `ws` (nonzero on the last M samples):
 * `wa` rises as a Hann half over N - M samples and falls as a cosine quarter over the last M;
 * `ws` is chosen so wa * ws is a Hann window of length M on the last M samples. (Measured
 * against a fall over M/2, and a Hann-half fall, this one gave the cleanest output.)
 */
function windows(N: number, M: number): { wa: Float64Array; ws: Float64Array } {
  const rise = N - M;
  const wa = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    wa[n] = n < rise ? 0.5 - 0.5 * Math.cos((Math.PI * n) / rise) : Math.cos((Math.PI * (n - rise)) / (2 * M));
  }
  const ws = new Float64Array(N);
  for (let n = N - M; n < N; n++) {
    const hann = 0.5 - 0.5 * Math.cos((TWO_PI * (n - (N - M))) / M);
    ws[n] = wa[n] > 1e-9 ? hann / wa[n] : 0;
  }
  return { wa, ws };
}

export class PhaseVocoderShifter {
  readonly fftSize: number;
  readonly synthesisSize: number;
  readonly hop: number;
  readonly sampleRate: number;
  private readonly channels: number;
  private readonly fft: FFT;
  private readonly wa: Float64Array;
  private readonly ws: Float64Array;
  private readonly fadeSamples: number;

  // Input, kept just long enough for the resampler.
  private readonly inBufs: Float32Array[];
  private readonly inMask: number;
  private count = 0; // absolute index of the next input sample
  // The resampled stream u (always produced, so the vocoder has history when it starts).
  private readonly uBufs: Float64Array[];
  private readonly uMask: number;
  private uCount = 0; // absolute index of the next u sample
  private uPos = 0; // input position of the next u sample
  // Overlap-add output.
  private readonly yBufs: Float64Array[];
  private readonly yMask: number;
  private synthStart = 0; // where the next frame's kept part starts; everything before is finished
  private readPos = 0;

  // Spectra (bins 0..N/2).
  private readonly frameRe: Float64Array;
  private readonly frameIm: Float64Array;
  private readonly specRe: Float64Array[];
  private readonly specIm: Float64Array[];
  private readonly midRe: Float64Array;
  private readonly midIm: Float64Array;
  private readonly mag: Float64Array;
  private readonly prevMidRe: Float64Array;
  private readonly prevMidIm: Float64Array;
  private readonly prevOutRe: Float64Array;
  private readonly prevOutIm: Float64Array;
  private readonly rotRe: Float64Array;
  private readonly rotIm: Float64Array;
  private readonly peaks: Int32Array;
  private hasPrev = false;
  private prevEnd = 0;
  // Attacks (see TransientMode): the detector on u, and the splices waiting or playing.
  readonly transients: TransientMode;
  private readonly blockDiffs: Float64Array; // |first difference| of the sum of the channels, this block
  private readonly history: Float64Array; // energy of the blocks before
  private historyCount = 0;
  private blockEnergy = 0;
  private blockFill = 0;
  private loudest = 0; // slowly decaying loudest block
  private prevSum = 0;
  private lastAttack = -Infinity; // u index of the last attack
  private frameS = 0; // the last frame's synthStart and newest u index: maps u to output
  private frameEnd = -1;
  private spliceStart = 0; // output index where the current splice starts (fade in)
  private spliceU = 0; // u index played at spliceStart
  private spliceLength = 0; // 0 = no splice
  private nextStart = 0; // one splice can wait behind the current one
  private nextU = 0;
  private nextLength = 0;
  /** Attacks spliced so far, for the tests. */
  splices = 0;

  private started = false;
  private running = false;
  private warmup = 0; // samples before the crossfade to the shifted signal may begin
  private wet = 0; // 0 = pass-through, 1 = shifted

  constructor(channels: number, sampleRate: number, options: PhaseVocoderOptions = {}) {
    const N = options.fftSize ?? powerOfTwoFor(sampleRate, ANALYSIS_SECONDS);
    const M = Math.min(N, options.synthesisSize ?? synthesisSizeFor(sampleRate));
    if (M % 8 !== 0) throw new Error(`synthesisSize must be a multiple of 8: ${M}`);
    this.fftSize = N;
    this.synthesisSize = M;
    this.hop = M / 4;
    this.sampleRate = sampleRate;
    this.channels = Math.max(1, channels);
    this.fft = new FFT(N);
    this.fadeSamples = Math.max(1, Math.round(sampleRate * BYPASS_FADE_SECONDS));

    const { wa, ws } = windows(N, M);
    this.wa = wa;
    // wa * ws = Hann(M), which overlap-adds to 2 at hop M/4; the inverse FFT adds a factor N.
    this.ws = ws.map((v) => v / (2 * N));

    const ringFor = (n: number) => {
      let size = 1;
      while (size < n) size <<= 1;
      return size;
    };
    const inSize = ringFor(4 * SINC_HALF_TAPS * MAX_RATIO + 256);
    this.inMask = inSize - 1;
    this.inBufs = Array.from({ length: this.channels }, () => new Float32Array(inSize));
    const uSize = ringFor(2 * N);
    this.uMask = uSize - 1;
    this.uBufs = Array.from({ length: this.channels }, () => new Float64Array(uSize));
    const ySize = ringFor(2 * M + 64);
    this.yMask = ySize - 1;
    this.yBufs = Array.from({ length: this.channels }, () => new Float64Array(ySize));

    const bins = N / 2 + 1;
    this.frameRe = new Float64Array(N);
    this.frameIm = new Float64Array(N);
    this.specRe = Array.from({ length: this.channels }, () => new Float64Array(bins));
    this.specIm = Array.from({ length: this.channels }, () => new Float64Array(bins));
    this.midRe = new Float64Array(bins);
    this.midIm = new Float64Array(bins);
    this.mag = new Float64Array(bins);
    this.prevMidRe = new Float64Array(bins);
    this.prevMidIm = new Float64Array(bins);
    this.prevOutRe = new Float64Array(bins);
    this.prevOutIm = new Float64Array(bins);
    this.rotRe = new Float64Array(bins);
    this.rotIm = new Float64Array(bins);
    this.peaks = new Int32Array(bins);

    this.transients = options.transients ?? "splice";
    this.blockDiffs = new Float64Array(ATTACK_BLOCK);
    this.history = new Float64Array(ATTACK_HISTORY);
  }

  get channelCount(): number {
    return this.channels;
  }

  /**
   * Delay, in output samples, of the shifted signal at a constant `ratio`
   * (0 at pass-through). The export drops this many samples at the start.
   */
  latencyFrames(ratio: number): number {
    return latencyFor(this.synthesisSize, ratio);
  }

  /**
   * Process one block. `inputs[ch]` may be missing (silence). `ratio` is the
   * pitch factor: 2 = one octave up, 0.5 = one octave down, 1 = pass-through.
   */
  process(inputs: readonly Float32Array[], outputs: Float32Array[], ratio: number): void {
    const n = outputs.length > 0 ? outputs[0].length : 0;
    const channels = Math.min(outputs.length, this.channels);
    const unity = isUnityRatio(ratio);
    const q = unity ? 1 : clampRatio(ratio);
    const stretch = q > 1 ? q / DECIMATION_CUTOFF : 1;
    const ahead = lookAhead(q);
    const target = unity ? 0 : 1;
    const step = 1 / this.fadeSamples;
    const splicing = this.transients === "splice" && !unity && q >= SPLICE_MIN_RATIO;
    if (!splicing) this.spliceLength = this.nextLength = 0;

    if (!this.started) {
      // A fresh shifter starts as if it had been running on silence: no fade, no warm-up.
      this.started = true;
      this.wet = target;
      this.running = target === 1;
    }

    for (let i = 0; i < n; i++) {
      const at = this.count & this.inMask;
      for (let ch = 0; ch < this.channels; ch++) {
        const input = inputs[ch];
        this.inBufs[ch][at] = input && i < input.length ? input[i] : 0;
      }
      const newest = this.count;
      this.count++;

      // 1. Resample into u, as far as the interpolator's look-ahead allows.
      while (this.uPos + ahead <= newest) {
        const u = this.uCount & this.uMask;
        let sum = 0;
        for (let ch = 0; ch < this.channels; ch++) {
          const v = sincRead(this.inBufs[ch], this.inMask, this.uPos, stretch);
          this.uBufs[ch][u] = v;
          sum += v;
        }
        if (splicing) this.detect(sum, q);
        this.uCount++;
        this.uPos += q;
      }

      if (target === 1 && !this.running) this.start();
      if (!this.running) {
        for (let ch = 0; ch < channels; ch++) outputs[ch][i] = this.inBufs[ch][at];
        continue;
      }

      // 2. A new frame each time the output reaches the end of the finished region.
      if (this.readPos >= this.synthStart) this.frame(q);
      const y = this.readPos & this.yMask;
      const splice = this.spliceLength > 0 ? this.spliceGain(this.readPos) : 0;
      if (splice > 0) {
        // Equal power: the stream and the vocoder's output are not in phase.
        const gu = Math.sin((Math.PI / 2) * splice);
        const gy = Math.cos((Math.PI / 2) * splice);
        const k = (this.spliceU + (this.readPos - this.spliceStart)) & this.uMask;
        for (let ch = 0; ch < this.channels; ch++) this.yBufs[ch][y] = gy * this.yBufs[ch][y] + gu * this.uBufs[ch][k];
      }
      this.readPos++;

      if (this.warmup > 0) this.warmup--;
      else if (this.wet !== target) {
        this.wet = target === 1 ? Math.min(1, this.wet + step) : Math.max(0, this.wet - step);
      }
      if (this.wet >= 1) {
        for (let ch = 0; ch < channels; ch++) outputs[ch][i] = this.yBufs[ch][y];
      } else {
        // Equal-power crossfade: the two paths are delayed differently, so they are mostly uncorrelated.
        const gw = Math.sin((Math.PI / 2) * this.wet);
        const gd = Math.cos((Math.PI / 2) * this.wet);
        for (let ch = 0; ch < channels; ch++) outputs[ch][i] = gd * this.inBufs[ch][at] + gw * this.yBufs[ch][y];
        if (this.wet <= 0 && target === 0) this.running = false;
      }
    }
    for (let ch = channels; ch < outputs.length; ch++) outputs[ch].fill(0);
  }

  /** Back to the initial state (silence in the history, nothing started). */
  reset(): void {
    for (const b of this.inBufs) b.fill(0);
    for (const b of this.uBufs) b.fill(0);
    for (const b of this.yBufs) b.fill(0);
    this.count = 0;
    this.uCount = 0;
    this.uPos = 0;
    this.synthStart = 0;
    this.readPos = 0;
    this.hasPrev = false;
    this.clearAttacks();
    this.started = false;
    this.running = false;
    this.warmup = 0;
    this.wet = 0;
  }

  /**
   * Switch the vocoder on while the pass-through plays. The overlap-add needs
   * M - Hs samples to reach full level, so the crossfade waits for that.
   */
  private start(): void {
    for (const b of this.yBufs) b.fill(0);
    this.hasPrev = false;
    this.clearAttacks();
    this.synthStart = this.readPos;
    this.warmup = this.synthesisSize - this.hop;
    this.running = true;
  }

  /** Analyse the newest N samples of u and overlap-add the kept part of one frame. */
  private frame(q: number): void {
    const N = this.fftSize;
    const M = this.synthesisSize;
    const half = N / 2;
    const fft = this.fft;
    const re = this.frameRe;
    const im = this.frameIm;
    const wa = this.wa;
    const C = this.channels;
    const end = this.uCount - 1;
    const first = end - N + 1;
    const uMask = this.uMask;

    // 1. Analysis, two real channels per complex FFT.
    for (let c0 = 0; c0 < C; c0 += 2) {
      const c1 = c0 + 1 < C ? c0 + 1 : -1;
      const a = this.uBufs[c0];
      const b = c1 >= 0 ? this.uBufs[c1] : null;
      for (let i = 0; i < N; i++) {
        const k = (first + i) & uMask;
        re[i] = a[k] * wa[i];
        im[i] = b ? b[k] * wa[i] : 0;
      }
      fft.transform(re, im);
      const r0 = this.specRe[c0];
      const i0 = this.specIm[c0];
      for (let m = 0; m <= half; m++) {
        const mm = (N - m) & (N - 1);
        // Z = A + jB with A, B real: A(m) = (Z(m) + conj Z(N-m)) / 2, B(m) = (Z(m) - conj Z(N-m)) / 2j.
        r0[m] = 0.5 * (re[m] + re[mm]);
        i0[m] = 0.5 * (im[m] - im[mm]);
        if (c1 >= 0) {
          this.specRe[c1][m] = 0.5 * (im[m] + im[mm]);
          this.specIm[c1][m] = 0.5 * (re[mm] - re[m]);
        }
      }
    }

    // 2. Sum of the channels: peaks and phase advance are measured on it.
    const midRe = this.midRe;
    const midIm = this.midIm;
    const mag = this.mag;
    for (let m = 0; m <= half; m++) {
      let sr = 0;
      let si = 0;
      for (let c = 0; c < C; c++) {
        sr += this.specRe[c][m];
        si += this.specIm[c][m];
      }
      midRe[m] = sr;
      midIm[m] = si;
      mag[m] = sr * sr + si * si;
    }

    // Reading the input slower than 1 (q < 1) leaves interpolation images above q x Nyquist: zero them.
    const cut = q < 1 ? Math.floor(0.98 * half * q) : half + 1;

    // 3. Peaks: bins louder than their two neighbours on each side.
    let peakCount = 0;
    const top = Math.min(half, cut - 1);
    for (let m = 1; m <= top; m++) {
      const v = mag[m];
      if (v <= 0) continue;
      if (v > mag[m - 1] && (m < 2 || v > mag[m - 2]) && (m + 1 > half || v >= mag[m + 1]) && (m + 2 > half || v >= mag[m + 2])) {
        this.peaks[peakCount++] = m;
      }
    }

    // 4. One phase rotation per peak; every bin in the peak's region gets it.
    const hopIn = this.hasPrev ? end - this.prevEnd : 0;
    const rotRe = this.rotRe;
    const rotIm = this.rotIm;
    let regionStart = 0;
    for (let k = 0; k < peakCount; k++) {
      const pk = this.peaks[k];
      let zr = 1;
      let zi = 0;
      const prevIn = this.prevMidRe[pk] ** 2 + this.prevMidIm[pk] ** 2;
      const prevOut = this.prevOutRe[pk] ** 2 + this.prevOutIm[pk] ** 2;
      if (hopIn > 0 && mag[pk] > 1e-24 && prevIn > 1e-24 && prevOut > 1e-24) {
        const phi = Math.atan2(midIm[pk], midRe[pk]);
        const prevPhi = Math.atan2(this.prevMidIm[pk], this.prevMidRe[pk]);
        const omega = (TWO_PI * pk) / N;
        const freq = omega + princarg(phi - prevPhi - omega * hopIn) / hopIn;
        const theta = Math.atan2(this.prevOutIm[pk], this.prevOutRe[pk]) + this.hop * freq;
        zr = Math.cos(theta - phi);
        zi = Math.sin(theta - phi);
      }
      // The region ends at the quietest bin before the next peak (or at the top).
      let regionEnd = half;
      if (k + 1 < peakCount) {
        const next = this.peaks[k + 1];
        regionEnd = pk;
        for (let m = pk + 1; m < next; m++) if (mag[m] < mag[regionEnd]) regionEnd = m;
        if (regionEnd === pk) regionEnd = next - 1;
      }
      for (let m = regionStart; m <= regionEnd; m++) {
        rotRe[m] = zr;
        rotIm[m] = zi;
      }
      regionStart = regionEnd + 1;
    }
    for (let m = regionStart; m <= half; m++) {
      rotRe[m] = 1;
      rotIm[m] = 0;
    }
    rotRe[0] = 1; // DC and Nyquist stay real
    rotIm[0] = 0;
    rotRe[half] = 1;
    rotIm[half] = 0;
    for (let m = cut; m <= half; m++) {
      rotRe[m] = 0;
      rotIm[m] = 0;
    }

    // Remember this frame's sum, before and after rotation, for the next frame's phase advance.
    for (let m = 0; m <= half; m++) {
      this.prevMidRe[m] = midRe[m];
      this.prevMidIm[m] = midIm[m];
      this.prevOutRe[m] = midRe[m] * rotRe[m] - midIm[m] * rotIm[m];
      this.prevOutIm[m] = midRe[m] * rotIm[m] + midIm[m] * rotRe[m];
    }
    this.prevEnd = end;
    this.hasPrev = true;

    // 5. Synthesis, two channels per inverse FFT; only the last M samples are kept.
    const s = this.synthStart;
    const yMask = this.yMask;
    const ws = this.ws;
    const keep = N - M;
    for (let c0 = 0; c0 < C; c0 += 2) {
      const c1 = c0 + 1 < C ? c0 + 1 : -1;
      const ar = this.specRe[c0];
      const ai = this.specIm[c0];
      const br = c1 >= 0 ? this.specRe[c1] : null;
      const bi = c1 >= 0 ? this.specIm[c1] : null;
      for (let m = 0; m <= half; m++) {
        const zr = rotRe[m];
        const zi = rotIm[m];
        const yar = ar[m] * zr - ai[m] * zi;
        const yai = ar[m] * zi + ai[m] * zr;
        let ybr = 0;
        let ybi = 0;
        if (br && bi) {
          ybr = br[m] * zr - bi[m] * zi;
          ybi = br[m] * zi + bi[m] * zr;
        }
        // W = Ya + j Yb; W(N-m) = conj(Ya) + j conj(Yb).
        re[m] = yar - ybi;
        im[m] = yai + ybr;
        if (m > 0 && m < half) {
          re[N - m] = yar + ybi;
          im[N - m] = ybr - yai;
        }
      }
      fft.transform(re, im, true);
      const ya = this.yBufs[c0];
      const yb = c1 >= 0 ? this.yBufs[c1] : null;
      // The last hop of the kept part lands where no frame has written yet: clear it first.
      for (let i = M - this.hop; i < M; i++) {
        ya[(s + i) & yMask] = 0;
        if (yb) yb[(s + i) & yMask] = 0;
      }
      for (let i = 0; i < M; i++) {
        const idx = (s + i) & yMask;
        const w = ws[keep + i];
        ya[idx] += w * re[keep + i];
        if (yb) yb[idx] += w * im[keep + i];
      }
    }
    this.frameS = s;
    this.frameEnd = end;
    this.synthStart = s + this.hop;
  }

  private clearAttacks(): void {
    this.historyCount = 0;
    this.blockEnergy = 0;
    this.blockFill = 0;
    this.loudest = 0;
    this.prevSum = 0;
    this.lastAttack = -Infinity;
    this.frameEnd = -1;
    this.spliceLength = 0;
    this.nextLength = 0;
  }

  /**
   * The attack detector, fed every u sample (the sum of the channels) while splicing. The energy
   * of the first difference (which favours the clicks and noise of an attack over sustained low
   * notes) in 64-sample blocks: a block ATTACK_RISE times louder than the mean of the 16 before
   * it and ATTACK_JUMP times louder than the one just before, and not far below the recent
   * loudest, holds an attack; it is placed at the first sample of the block whose difference
   * reaches a quarter of the block's largest.
   */
  private detect(sum: number, q: number): void {
    const d = Math.abs(sum - this.prevSum);
    this.prevSum = sum;
    this.blockDiffs[this.blockFill++] = d;
    this.blockEnergy += d * d;
    if (this.blockFill < ATTACK_BLOCK) return;
    const e = this.blockEnergy;
    const prev = this.historyCount > 0 ? this.history[0] : Infinity;
    const blockStart = this.uCount - ATTACK_BLOCK + 1;
    this.blockEnergy = 0;
    this.blockFill = 0;
    this.loudest = Math.max(e, this.loudest * 0.995);
    let mean = 0;
    for (let k = 0; k < this.historyCount; k++) mean += this.history[k];
    mean = this.historyCount > 0 ? mean / this.historyCount : Infinity;
    // Shift the history (8 values) and add this block.
    if (this.historyCount < ATTACK_HISTORY) this.historyCount++;
    for (let k = this.historyCount - 1; k > 0; k--) this.history[k] = this.history[k - 1];
    this.history[0] = e;
    if (this.historyCount < ATTACK_HISTORY || e <= ATTACK_RISE * mean || e <= ATTACK_JUMP * prev || e < ATTACK_FLOOR * this.loudest || e < ATTACK_SILENCE * ATTACK_BLOCK) return;
    let peak = 0;
    for (let k = 0; k < ATTACK_BLOCK; k++) peak = Math.max(peak, this.blockDiffs[k]);
    let at = 0;
    while (this.blockDiffs[at] < 0.25 * peak) at++;
    const attack = blockStart + at;
    if (attack - this.lastAttack < ATTACK_GAP_SECONDS * this.sampleRate) return;
    this.lastAttack = attack;
    this.schedule(attack, q);
  }

  /**
   * Plan a splice around the attack at u index `attack`. The last frame maps u to output: its
   * kept part's middle, u index end - M/2, plays at synthStart + M/2, and u runs q times slower
   * in the output. The splice reads u at speed 1, so it may last only as long as u stays ahead.
   */
  private schedule(attack: number, q: number): void {
    if (!this.running || this.frameEnd < 0) return;
    const sr = this.sampleRate;
    const M = this.synthesisSize;
    const pre = Math.round(SPLICE_PRE_SECONDS * sr);
    const at = Math.round(this.frameS + M / 2 + q * (attack - (this.frameEnd - M / 2)));
    const start = at - pre;
    // Too late (the output is already there) or the stream would not be ready: no splice.
    if (start <= this.readPos + 1) return;
    // u index `this.uCount - 1` is ready now (output this.readPos); by output o it is about
    // (o - readPos) / q further on. Reading u[spliceU + i] at output start + i needs that sample.
    const ahead = this.uCount - 1 - (attack - pre) + (start - this.readPos) / q;
    const room = Math.floor(0.9 * (ahead / (1 - 1 / q)));
    const wanted = Math.round((SPLICE_FADE_IN_SECONDS + SPLICE_HOLD_SECONDS + SPLICE_FADE_OUT_SECONDS) * sr) + pre;
    const length = Math.min(wanted, room);
    if (length < pre + Math.round((SPLICE_FADE_IN_SECONDS + SPLICE_FADE_OUT_SECONDS) * sr)) return;
    if (this.spliceLength > 0 && start < this.spliceStart + this.spliceLength) {
      // The current splice is still playing there: this attack waits for it, or is cut by it.
      if (this.nextLength > 0) return;
      this.nextStart = start;
      this.nextU = attack - pre;
      this.nextLength = length;
    } else {
      this.spliceStart = start;
      this.spliceU = attack - pre;
      this.spliceLength = length;
    }
    this.splices++;
  }

  /** How much of the output at index `o` comes from the stream (0 to 1). */
  private spliceGain(o: number): number {
    let i = o - this.spliceStart;
    if (i >= this.spliceLength && this.nextLength > 0 && o >= this.nextStart) {
      this.spliceStart = this.nextStart;
      this.spliceU = this.nextU;
      this.spliceLength = this.nextLength;
      this.nextLength = 0;
      i = o - this.spliceStart;
    }
    if (i < 0) return 0;
    if (i >= this.spliceLength) {
      if (this.nextLength === 0) this.spliceLength = 0;
      return 0;
    }
    const sr = this.sampleRate;
    const fadeIn = Math.round(SPLICE_FADE_IN_SECONDS * sr);
    const fadeOut = Math.round(SPLICE_FADE_OUT_SECONDS * sr);
    if (i < fadeIn) return (i + 0.5) / fadeIn;
    const left = this.spliceLength - i;
    return left < fadeOut ? (left - 0.5) / fadeOut : 1;
  }
}

/**
 * Delay, in output samples, of a shifter with the default windows at `sampleRate` and a constant
 * `ratio` (0 at pass-through): what the playhead subtracts so it shows what is being heard.
 */
export function shifterLatencyFrames(sampleRate: number, ratio: number): number {
  return latencyFor(synthesisSizeFor(sampleRate), ratio);
}

function latencyFor(M: number, ratio: number): number {
  if (isUnityRatio(ratio)) return 0;
  const q = clampRatio(ratio);
  // The resampler waits for its look-ahead; the kept part's centre is M/2 u-samples
  // (M/2 * q input samples) before the newest u sample; it is played M/2 samples later.
  return Math.round(lookAhead(q) + q / 2 + (M / 2) * q + M / 2);
}

/** Input samples the resampler must wait for after a u sample's position, at step `q`. */
function lookAhead(q: number): number {
  return Math.ceil(SINC_HALF_TAPS * (q > 1 ? q / DECIMATION_CUTOFF : 1));
}
