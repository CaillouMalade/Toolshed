import { describe, expect, it } from "vitest";
import { BYPASS_FADE_SECONDS, FFT, PhaseVocoderShifter, sincRead } from "./phaseVocoder";
import { GRAIN_SECONDS, GranularPitchShifter } from "./pitchShifter";

const SR = 44100;

function sine(freq: number, seconds: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

function noise(length: number, seed: number): Float32Array {
  const out = new Float32Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = s / 4294967296 - 0.5;
  }
  return out;
}

interface Shifter {
  process(inputs: readonly Float32Array[], outputs: Float32Array[], ratio: number): void;
}

/** Run channels through the shifter in blocks, like an AudioWorklet; `ratioAt(i)` gives each block's ratio. */
function run(s: Shifter, input: Float32Array[], ratioAt: number | ((start: number) => number), block = 128): Float32Array[] {
  const length = input[0].length;
  const out = input.map(() => new Float32Array(length));
  for (let i = 0; i < length; i += block) {
    const ins = input.map((c) => c.subarray(i, i + block));
    const outs = ins.map((c) => new Float32Array(c.length));
    s.process(ins, outs, typeof ratioAt === "number" ? ratioAt : ratioAt(i));
    outs.forEach((o, ch) => out[ch].set(o, i));
  }
  return out;
}

/** Frequency from the first and last upward zero crossings, each interpolated between samples. */
function zeroCrossingHz(x: Float32Array): number {
  let n = 0;
  let first = -1;
  let last = -1;
  for (let i = 1; i < x.length; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      const t = i - 1 + x[i - 1] / (x[i - 1] - x[i]);
      if (first < 0) first = t;
      last = t;
      n++;
    }
  }
  return ((n - 1) * SR) / (last - first);
}

function rms(x: Float32Array): number {
  let s = 0;
  for (const v of x) s += v * v;
  return Math.sqrt(s / x.length);
}

function maxStep(x: Float32Array): number {
  let m = 0;
  for (let i = 1; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

describe("FFT", () => {
  it("matches a direct DFT and inverts back (scaled by N)", () => {
    const N = 64;
    const x = Array.from({ length: N }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1) + (i % 5) * 0.1);
    const re = Float64Array.from(x);
    const im = new Float64Array(N);
    new FFT(N).transform(re, im);
    for (let k = 0; k < N; k++) {
      let dr = 0;
      let di = 0;
      for (let n = 0; n < N; n++) {
        dr += x[n] * Math.cos((2 * Math.PI * k * n) / N);
        di -= x[n] * Math.sin((2 * Math.PI * k * n) / N);
      }
      expect(re[k]).toBeCloseTo(dr, 9);
      expect(im[k]).toBeCloseTo(di, 9);
    }
    new FFT(N).transform(re, im, true);
    for (let n = 0; n < N; n++) {
      expect(re[n] / N).toBeCloseTo(x[n], 12);
      expect(im[n] / N).toBeCloseTo(0, 12);
    }
  });
});

describe("sincRead", () => {
  const buf = Float32Array.from(noise(256, 3));

  it("returns the sample itself at whole positions", () => {
    for (let i = 20; i < 40; i++) expect(sincRead(buf, 255, i)).toBe(buf[i]);
  });

  it("keeps a constant exactly constant, also when low-passing", () => {
    const ones = new Float32Array(256).fill(0.25);
    for (const stretch of [1, 2.1, 4.2]) expect(sincRead(ones, 255, 100.37, stretch)).toBeCloseTo(0.25, 12);
  });

  it("interpolates a sine between samples (error below -65 dB at 2 kHz)", () => {
    const s = sine(2000, 0.01, 1);
    for (const pos of [100.1, 150.5, 200.93]) {
      expect(Math.abs(sincRead(s, 0xffffffff, pos) - Math.sin((2 * Math.PI * 2000 * pos) / SR))).toBeLessThan(5e-4);
    }
  });
});

describe("PhaseVocoderShifter", () => {
  it("passes audio through bit for bit at ratio 1, whatever the block size", () => {
    const l = noise(SR, 1);
    const r = noise(SR, 2);
    for (const block of [128, 77, 4096]) {
      const out = run(new PhaseVocoderShifter(2, SR), [l, r], 1, block);
      expect(out[0]).toEqual(l);
      expect(out[1]).toEqual(r);
    }
  });

  it("is bit for bit again once the fade back to ratio 1 is over", () => {
    const x = noise(SR * 2, 5);
    const back = SR; // shifted for the first second, then ratio 1
    const out = run(new PhaseVocoderShifter(1, SR), [x], (i) => (i < back ? 1.5 : 1))[0];
    const fadeEnd = back + 128 + Math.round(SR * BYPASS_FADE_SECONDS);
    expect(out.subarray(fadeEnd)).toEqual(x.subarray(fadeEnd));
    expect(Array.from(out.subarray(back - 1000, back)).some((v, i) => v !== x[back - 1000 + i])).toBe(true);
  });

  it.each([
    [2, 220], // 0.5x with pitch kept
    [4 / 3, 330], // 0.75x
    [0.8, 440], // 1.25x
    [1 / 1.5, 660], // 1.5x
    [2 ** (2 / 12), 440], // +2 semitones
    [4, 110],
    [0.25, 880],
  ])("moves a sine by ratio %f (input %f Hz) to within 0.02%", (ratio, freq) => {
    const s = new PhaseVocoderShifter(1, SR);
    const y = run(s, [sine(freq, 2)], ratio)[0].subarray(SR / 2);
    expect(Math.abs(zeroCrossingHz(y) / (freq * ratio) - 1)).toBeLessThan(0.0002);
    expect(rms(y) / (0.5 / Math.SQRT2)).toBeGreaterThan(0.98);
    expect(rms(y) / (0.5 / Math.SQRT2)).toBeLessThan(1.02);
  });

  it.each([2, 2 ** (2 / 12), 0.8, 1 / 1.5, 4, 0.25])("delays the signal by latencyFrames(%f), within 1 ms", (ratio) => {
    // A 1 kHz tone burst with a Gaussian envelope (sigma 10 ms) centred at 0.5 s: the output's
    // energy centroid should sit `latencyFrames` later.
    const x = new Float32Array(SR);
    const centre = SR / 2;
    for (let i = 0; i < x.length; i++) x[i] = Math.exp(-0.5 * ((i - centre) / (0.01 * SR)) ** 2) * Math.sin((2 * Math.PI * 1000 * i) / SR);
    const s = new PhaseVocoderShifter(1, SR);
    const y = run(s, [x], ratio)[0];
    let e = 0;
    let et = 0;
    for (let i = 0; i < y.length; i++) {
      e += y[i] * y[i];
      et += i * y[i] * y[i];
    }
    const measured = et / e - centre;
    expect(Math.abs(measured - s.latencyFrames(ratio))).toBeLessThan(SR / 1000);
  });

  it("states its delay: 50 ms or less at 0.5x and for +/-2 semitones at 44.1 and 48 kHz", () => {
    for (const sr of [44100, 48000]) {
      const s = new PhaseVocoderShifter(2, sr);
      for (const ratio of [2, 4 / 3, 2 ** (2 / 12), 2 ** (-2 / 12), 0.8, 1 / 1.5]) {
        expect((s.latencyFrames(ratio) / sr) * 1000).toBeLessThanOrEqual(50);
      }
      expect(s.latencyFrames(1)).toBe(0);
    }
  });

  it("gives the same samples whatever the block size", () => {
    const x = noise(SR, 9);
    const a = run(new PhaseVocoderShifter(1, SR), [x], 1.7, 128)[0];
    const b = run(new PhaseVocoderShifter(1, SR), [x], 1.7, 1000)[0];
    const c = run(new PhaseVocoderShifter(1, SR), [x], 1.7, 37)[0];
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("does not click when the ratio changes, also to and from pass-through (the old shifter did)", () => {
    // 220 Hz sine; the ratio changes every 0.25 s, as when the speed slider or the transpose moves.
    const ratios = [1, 1.5, 2, 2 ** (2 / 12), 1, 0.8, 1 / 1.5, 1];
    const x = sine(220, ratios.length * 0.25);
    const ratioAt = (i: number) => ratios[Math.min(ratios.length - 1, Math.floor(i / (SR * 0.25)))];
    const steady = (2 * Math.PI * 440 * 0.5) / SR; // largest step of a 0.5-amplitude sine at the highest pitch (440 Hz)
    const next = run(new PhaseVocoderShifter(1, SR), [x], ratioAt)[0];
    expect(maxStep(next)).toBeLessThan(1.5 * steady);
    const old = run(new GranularPitchShifter(1, Math.round(SR * GRAIN_SECONDS)), [x], ratioAt)[0];
    expect(maxStep(old)).toBeGreaterThan(3 * steady);
  });

  it("keeps the stereo image: a left-only input stays left-only, identical channels stay identical", () => {
    const l = noise(SR, 11);
    const silent = new Float32Array(SR);
    const [a, b] = run(new PhaseVocoderShifter(2, SR), [l, silent], 1.3);
    expect(rms(a)).toBeGreaterThan(0.1);
    expect(rms(b)).toBeLessThan(1e-12); // rounding only: the two channels share one complex FFT
    const [c, d] = run(new PhaseVocoderShifter(2, SR), [l, l], 0.7);
    expect(d).toEqual(c);
  });

  it("fills missing input with silence and extra output channels with zeros", () => {
    const s = new PhaseVocoderShifter(2, SR);
    const outs = [new Float32Array(128), new Float32Array(128), new Float32Array(128).fill(1)];
    s.process([new Float32Array(128).fill(0.5)], outs, 1);
    expect(outs[0][0]).toBe(0.5);
    expect(outs[1].every((v) => v === 0)).toBe(true);
    expect(outs[2].every((v) => v === 0)).toBe(true);
  });

  it("starts over from silence after reset()", () => {
    const x = noise(SR / 2, 13);
    const s = new PhaseVocoderShifter(1, SR);
    const first = run(s, [x], 1.25)[0];
    s.reset();
    expect(run(s, [x], 1.25)[0]).toEqual(first);
  });
});
