// Old (granular) against new (phase vocoder) pitch correction, measured offline
// on synthetic signals that follow the real path: the original is read at the
// practice speed with linear interpolation (what `playbackRate` and the export
// do, `addResampled`), then the summed signal goes through the shifter at
// `pitchRatio(speed, keepPitch, semitones)` in 128-sample blocks, like the
// worklet, and the shifter's delay is removed, like the export.
//
// The ideal is the original's partials at their original pitch (times the
// transpose), slowed: the same notes, lasting 1 / speed as long.
//
// Print the table:  npx vitest run src/mixer/pitchQuality.test.ts --silent=false
import { describe, expect, it } from "vitest";
import { addResampled } from "./exportMix";
import { FFT, PhaseVocoderShifter } from "./phaseVocoder";
import { GRAIN_SECONDS, GranularPitchShifter } from "./pitchShifter";
import { pitchRatio } from "./practice";

const SR = 44100;
const BLOCK = 128;

interface Shifter {
  process(inputs: readonly Float32Array[], outputs: Float32Array[], ratio: number): void;
}
interface Contender {
  name: string;
  make: () => { shifter: Shifter; latency: (ratio: number) => number };
}

const OLD: Contender = {
  name: "old granular",
  make: () => {
    const grain = Math.round(SR * GRAIN_SECONDS);
    return { shifter: new GranularPitchShifter(2, grain), latency: () => Math.floor(grain / 2) };
  },
};
const NEW: Contender = {
  name: "new phase vocoder",
  make: () => {
    const s = new PhaseVocoderShifter(2, SR);
    return { shifter: s, latency: (r) => s.latencyFrames(r) };
  },
};

// ---------- signals ----------

interface Partial {
  freq: number;
  amp: number;
}

/** A sustained tone: `f0` with harmonics 1..n at amplitude a / h. */
function harmonics(f0: number, n: number, a: number): Partial[] {
  return Array.from({ length: n }, (_, i) => ({ freq: f0 * (i + 1), amp: a / (i + 1) }));
}

const SIGNALS: Record<string, { partials: Partial[]; main: number[] }> = {
  "sine A3 (220 Hz)": { partials: [{ freq: 220, amp: 0.5 }], main: [220] },
  "tone A3 (220 Hz, 6 harmonics)": { partials: harmonics(220, 6, 0.3), main: [220, 440, 660] },
  "A minor chord (A3 C4 E4, 4 harmonics each)": {
    partials: [220, 261.63, 329.63].flatMap((f) => harmonics(f, 4, 0.15)),
    main: [220, 261.63, 329.63],
  },
  "bass A1 (55 Hz, 8 harmonics)": { partials: harmonics(55, 8, 0.3), main: [55, 110, 165] },
};

function synth(partials: Partial[], frames: number, scale = 1): Float32Array {
  const out = new Float32Array(frames);
  partials.forEach((p, k) => {
    const w = (2 * Math.PI * p.freq * scale) / SR;
    const phase = k * 1.234; // fixed, different phases per partial
    for (let i = 0; i < frames; i++) out[i] += p.amp * Math.sin(w * i + phase);
  });
  return out;
}

/** The practice path: slow by `speed` (tape-like), then the shifter, delay removed. Mono in both channels. */
function practicePath(c: Contender, original: Float32Array, speed: number, semitones: number): Float32Array {
  const frames = Math.ceil(original.length / speed);
  const slowed = new Float32Array(frames);
  addResampled(slowed, original, 1, speed, 0, frames);
  const ratio = pitchRatio(speed, true, semitones);
  const { shifter, latency } = c.make();
  const lat = latency(ratio);
  const out = new Float32Array(frames);
  const total = frames + lat;
  for (let from = 0; from < total; from += BLOCK) {
    const n = Math.min(BLOCK, total - from);
    const inBlock = new Float32Array(n);
    if (from < frames) inBlock.set(slowed.subarray(from, Math.min(frames, from + n)));
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    shifter.process([inBlock, inBlock], [l, r], ratio);
    for (let k = 0; k < n; k++) {
      const at = from + k - lat;
      if (at >= 0 && at < frames) out[at] = l[k];
    }
  }
  return out;
}

// ---------- metrics ----------

const SPECTRUM_SIZE = 65536; // 1.49 s, 0.67 Hz per bin
const analysisFft = new FFT(SPECTRUM_SIZE);

/** Power spectrum of `x` (from `start`, SPECTRUM_SIZE samples) with a 4-term Blackman-Harris window (sidelobes -92 dB). */
function powerSpectrum(x: Float32Array, start: number): Float64Array {
  const N = SPECTRUM_SIZE;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const t = (2 * Math.PI * i) / N;
    const w = 0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t);
    re[i] = x[start + i] * w;
  }
  analysisFft.transform(re, im);
  const p = new Float64Array(N / 2);
  for (let k = 0; k < N / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
  return p;
}

const BIN_HZ = SR / SPECTRUM_SIZE;

/** Frequency of the strongest peak within +/-50 cents of `target` (Gaussian interpolation between bins). */
function peakFrequency(p: Float64Array, target: number): number {
  const lo = Math.floor((target * 2 ** (-50 / 1200)) / BIN_HZ);
  const hi = Math.ceil((target * 2 ** (50 / 1200)) / BIN_HZ);
  let best = lo;
  for (let k = lo; k <= hi; k++) if (p[k] > p[best]) best = k;
  const a = Math.log(p[best - 1] + 1e-30);
  const b = Math.log(p[best] + 1e-30);
  const c = Math.log(p[best + 1] + 1e-30);
  const d = a - 2 * b + c;
  const offset = d < 0 ? (0.5 * (a - c)) / d : 0;
  return (best + offset) * BIN_HZ;
}

/** Signal-to-(noise + distortion): power within +/-3 Hz of the ideal partials against the rest (20 Hz to 20 kHz). */
function snrDb(p: Float64Array, freqs: number[]): number {
  const inBand = new Uint8Array(p.length);
  for (const f of freqs) {
    const lo = Math.max(0, Math.floor((f - 3) / BIN_HZ));
    const hi = Math.min(p.length - 1, Math.ceil((f + 3) / BIN_HZ));
    for (let k = lo; k <= hi; k++) inBand[k] = 1;
  }
  let s = 0;
  let n = 0;
  for (let k = Math.floor(20 / BIN_HZ); k < Math.min(p.length, 20000 / BIN_HZ); k++) {
    if (inBand[k]) s += p[k];
    else n += p[k];
  }
  return 10 * Math.log10(s / Math.max(n, 1e-30));
}

/** Warble: std / mean of the RMS level over 10 ms frames, in percent. */
function warblePercent(x: Float32Array, from: number, to: number): number {
  const frame = Math.round(SR * 0.01);
  const levels: number[] = [];
  for (let at = from; at + frame <= to; at += frame) {
    let e = 0;
    for (let i = at; i < at + frame; i++) e += x[i] * x[i];
    levels.push(Math.sqrt(e / frame));
  }
  const mean = levels.reduce((a, b) => a + b, 0) / levels.length;
  const sd = Math.sqrt(levels.reduce((a, b) => a + (b - mean) ** 2, 0) / levels.length);
  return (100 * sd) / mean;
}

interface Measure {
  centsError: number; // largest |error| over the main partials
  warble: number; // percent
  snr: number; // dB
}

function measure(y: Float32Array, partials: Partial[], main: number[], scale: number): Measure {
  const start = Math.round(0.5 * SR);
  const p = powerSpectrum(y, start);
  let centsError = 0;
  for (const f of main) {
    const target = f * scale;
    centsError = Math.max(centsError, Math.abs(1200 * Math.log2(peakFrequency(p, target) / target)));
  }
  return {
    centsError,
    warble: warblePercent(y, start, start + SPECTRUM_SIZE),
    snr: snrDb(
      p,
      partials.map((q) => q.freq * scale),
    ),
  };
}

// ---------- conditions ----------

interface Condition {
  label: string;
  speed: number;
  semitones: number;
}
const CONDITIONS: Condition[] = [
  { label: "0.50x", speed: 0.5, semitones: 0 },
  { label: "0.75x", speed: 0.75, semitones: 0 },
  { label: "1.25x", speed: 1.25, semitones: 0 },
  { label: "1.50x", speed: 1.5, semitones: 0 },
  { label: "1.00x +2 st", speed: 1, semitones: 2 },
  { label: "1.00x -2 st", speed: 1, semitones: -2 },
];

/** Output length is about 2.5 s whatever the speed. */
function originalFor(partials: Partial[], speed: number): Float32Array {
  return synth(partials, Math.round(2.5 * SR * speed));
}

interface Row {
  signal: string;
  condition: string;
  ideal: Measure;
  old: Measure;
  next: Measure;
}

const rows: Row[] = [];
function results(): Row[] {
  if (rows.length > 0) return rows;
  for (const [signal, { partials, main }] of Object.entries(SIGNALS)) {
    for (const c of CONDITIONS) {
      const scale = 2 ** (c.semitones / 12);
      const original = originalFor(partials, c.speed);
      const frames = Math.ceil(original.length / c.speed);
      const ideal = measure(synth(partials, frames, scale), partials, main, scale);
      const old = measure(practicePath(OLD, original, c.speed, c.semitones), partials, main, scale);
      const next = measure(practicePath(NEW, original, c.speed, c.semitones), partials, main, scale);
      rows.push({ signal, condition: c.label, ideal, old, next });
    }
  }
  return rows;
}

function find(signal: string, condition: string): Row {
  const row = results().find((r) => r.signal.startsWith(signal) && r.condition === condition);
  if (!row) throw new Error(`no row ${signal} ${condition}`);
  return row;
}

// ---------- transients ----------

/** Drum-like bursts: decaying noise (5 ms time constant) every 0.5 s of the original, starting at 0.25 s. */
function bursts(frames: number): { x: Float32Array; onsets: number[] } {
  const x = new Float32Array(frames);
  const onsets: number[] = [];
  let seed = 12345;
  for (let at = Math.round(0.25 * SR); at < frames - SR * 0.1; at += Math.round(0.5 * SR)) {
    onsets.push(at);
    for (let i = 0; i < Math.round(0.08 * SR) && at + i < frames; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      x[at + i] += 0.8 * (seed / 4294967296 - 0.5) * 2 * Math.exp(-i / (0.005 * SR));
    }
  }
  return { x, onsets };
}

interface TransientMeasure {
  preEchoDb: number; // energy from 50 ms to 2 ms before the onset, against the whole burst
  farPreEchoDb: number; // energy from 50 ms to 20 ms before the onset, against the whole burst
  spreadMs: number; // time for the burst's energy to go from 5% to 95%
  lateMs: number; // where 50% of the energy is reached, after the onset
}

function transientMeasure(y: Float32Array, onsets: number[]): TransientMeasure {
  const ms = SR / 1000;
  let pre = 0;
  let farPre = 0;
  let total = 0;
  const spreads: number[] = [];
  const lates: number[] = [];
  for (const o of onsets) {
    const from = Math.round(o - 50 * ms);
    const to = Math.min(y.length, Math.round(o + 150 * ms));
    let e = 0;
    const cum: number[] = [];
    for (let i = from; i < to; i++) {
      e += y[i] * y[i];
      cum.push(e);
      if (i < o - 2 * ms) pre += y[i] * y[i];
      if (i < o - 20 * ms) farPre += y[i] * y[i];
    }
    total += e;
    const at = (f: number) => cum.findIndex((v) => v >= f * e);
    spreads.push((at(0.95) - at(0.05)) / ms);
    lates.push((at(0.5) + from - o) / ms);
  }
  const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const db = (v: number) => Math.max(-120, 10 * Math.log10(v / total));
  return { preEchoDb: db(pre), farPreEchoDb: db(farPre), spreadMs: avg(spreads), lateMs: avg(lates) };
}

function transientAt(c: Contender | null, speed: number): TransientMeasure {
  const { x, onsets } = bursts(Math.round(2 * SR));
  const slowedOnsets = onsets.map((o) => Math.round(o / speed));
  if (!c) {
    // Reference: the tape-slowed signal, no correction (the onset where it belongs, the decay 1 / speed longer).
    const frames = Math.ceil(x.length / speed);
    const slowed = new Float32Array(frames);
    addResampled(slowed, x, 1, speed, 0, frames);
    return transientMeasure(slowed, slowedOnsets);
  }
  return transientMeasure(practicePath(c, x, speed, 0), slowedOnsets);
}

// ---------- CPU ----------

function msPerSecond(c: Contender, ratio: number): number {
  const seconds = 10;
  const { shifter } = c.make();
  const inL = synth(SIGNALS["A minor chord (A3 C4 E4, 4 harmonics each)"].partials, BLOCK * 64);
  const inR = inL.map((v) => -0.5 * v);
  const outL = new Float32Array(BLOCK);
  const outR = new Float32Array(BLOCK);
  const blocks = Math.round((seconds * SR) / BLOCK);
  const t0 = performance.now();
  for (let b = 0; b < blocks; b++) {
    const k = (b % 64) * BLOCK;
    shifter.process([inL.subarray(k, k + BLOCK), inR.subarray(k, k + BLOCK)], [outL, outR], ratio);
  }
  return (performance.now() - t0) / seconds;
}

// ---------- the report and the assertions ----------

const transientRows: { speed: number; ref: TransientMeasure; old: TransientMeasure; next: TransientMeasure }[] = [];
function transients() {
  if (transientRows.length === 0) {
    for (const speed of [0.5, 0.75]) transientRows.push({ speed, ref: transientAt(null, speed), old: transientAt(OLD, speed), next: transientAt(NEW, speed) });
  }
  return transientRows;
}

const f1 = (v: number) => v.toFixed(1);
const f2 = (v: number) => v.toFixed(2);

describe("pitch correction quality, old granular against new phase vocoder", { timeout: 120_000 }, () => {
  it("prints the measurement table", () => {
    const lines = [
      "| signal | speed / transpose | pitch error, cents (ideal / old / new) | warble % (ideal / old / new) | SNR dB (ideal / old / new) |",
      "|---|---|---|---|---|",
      ...results().map(
        (r) =>
          `| ${r.signal} | ${r.condition} | ${f2(r.ideal.centsError)} / ${f2(r.old.centsError)} / ${f2(r.next.centsError)} | ${f2(r.ideal.warble)} / ${f2(r.old.warble)} / ${f2(r.next.warble)} | ${f1(r.ideal.snr)} / ${f1(r.old.snr)} / ${f1(r.next.snr)} |`,
      ),
    ];
    console.log(lines.join("\n"));

    console.log(
      [
        "| speed | pre-echo 50-2 ms before, dB (tape / old / new) | pre-echo 50-20 ms before, dB (tape / old / new) | 5-95% energy span ms (tape / old / new) | 50% energy after onset ms (tape / old / new) |",
        "|---|---|---|---|---|",
        ...transients().map(
          ({ speed, ref, old, next }) =>
            `| ${speed.toFixed(2)}x | ${f1(ref.preEchoDb)} / ${f1(old.preEchoDb)} / ${f1(next.preEchoDb)} | ${f1(ref.farPreEchoDb)} / ${f1(old.farPreEchoDb)} / ${f1(next.farPreEchoDb)} | ${f1(ref.spreadMs)} / ${f1(old.spreadMs)} / ${f1(next.spreadMs)} | ${f1(ref.lateMs)} / ${f1(old.lateMs)} / ${f1(next.lateMs)} |`,
        ),
      ].join("\n"),
    );

    msPerSecond(NEW, 2); // warm up the JIT
    msPerSecond(OLD, 2);
    console.log(
      [
        "| ratio | old ms per s of stereo audio | new ms per s | new latency ms |",
        "|---|---|---|---|",
        ...[2, 4 / 3, 2 ** (2 / 12), 2 ** (-2 / 12), 0.8, 1 / 1.5, 4, 1 / 3].map((r) => {
          const lat = (NEW.make().latency)(r);
          return `| ${r.toFixed(3)} | ${f2(msPerSecond(OLD, r))} | ${f2(msPerSecond(NEW, r))} | ${f1((1000 * lat) / SR)} |`;
        }),
      ].join("\n"),
    );
  });

  it("at 0.50x the new shifter is clearly better than the old on warble and SNR", () => {
    // Warble only means something on a steady, single-pitch signal: a chord beats by itself.
    for (const signal of ["sine", "tone"]) {
      const r = find(signal, "0.50x");
      expect(r.next.warble).toBeLessThan(r.old.warble / 4);
      expect(Math.abs(r.next.warble - r.ideal.warble)).toBeLessThan(1.5);
    }
    for (const signal of ["sine", "tone", "A minor", "bass"]) {
      const r = find(signal, "0.50x");
      expect(r.next.snr, signal).toBeGreaterThan(r.old.snr + 20);
    }
  });

  it("keeps the main partials within 1 cent of the ideal pitch in every condition", () => {
    for (const r of results()) expect(r.next.centsError, `${r.signal} ${r.condition}`).toBeLessThan(1);
  });

  it("beats the old one in every condition: SNR everywhere, warble on steady tones", () => {
    for (const r of results()) {
      expect(r.next.snr, `${r.signal} ${r.condition}`).toBeGreaterThan(r.old.snr + 2);
      if (/^(sine|tone)/.test(r.signal)) expect(r.next.warble, `${r.signal} ${r.condition}`).toBeLessThan(r.old.warble);
    }
  });

  it("smears drum-like bursts less than the old one, within a stated bound", () => {
    for (const { speed, old, next } of transients()) {
      expect(next.spreadMs, `${speed}x`).toBeLessThan(old.spreadMs);
      expect(next.preEchoDb, `${speed}x`).toBeLessThan(old.preEchoDb);
      // Bound: nothing audible arrives more than 20 ms early, and 90% of the energy is within 30 ms.
      expect(next.farPreEchoDb, `${speed}x`).toBeLessThan(-40);
      expect(next.spreadMs, `${speed}x`).toBeLessThan(30);
    }
  });
});
