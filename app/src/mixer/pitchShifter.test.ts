import { describe, expect, it } from "vitest";
import { GranularPitchShifter } from "./pitchShifter";

const SR = 44100;

function sine(freq: number, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

/** Run a mono signal through the shifter in 128-sample blocks, like an AudioWorklet. */
function run(shifter: GranularPitchShifter, input: Float32Array, ratio: number): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 128) {
    const inBlock = input.subarray(i, i + 128);
    const outBlock = new Float32Array(inBlock.length);
    shifter.process([inBlock], [outBlock], ratio);
    out.set(outBlock, i);
  }
  return out;
}

/** Dominant frequency by counting upward zero crossings. */
function zeroCrossingHz(x: Float32Array): number {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n / (x.length / SR);
}

/** Magnitude of one frequency via a single-bin DFT, normalised. */
function binMagnitude(x: Float32Array, freq: number): number {
  let re = 0;
  let im = 0;
  for (let i = 0; i < x.length; i++) {
    const p = (2 * Math.PI * freq * i) / SR;
    re += x[i] * Math.cos(p);
    im -= x[i] * Math.sin(p);
  }
  return (2 * Math.hypot(re, im)) / x.length;
}

/**
 * Energy within +/-10% of `centre`. A granular shifter spreads a sine into
 * sidebands spaced by the grain rate, so the exact bin can be empty; the band
 * around it is what the ear hears as the pitch.
 */
function bandEnergy(x: Float32Array, centre: number): number {
  let e = 0;
  for (let f = centre * 0.9; f <= centre * 1.1; f += 0.5) e += binMagnitude(x, f) ** 2;
  return e;
}

describe("GranularPitchShifter", () => {
  it("passes audio through unchanged at ratio 1", () => {
    const s = new GranularPitchShifter(1, 2646);
    const x = sine(440, 0.2);
    expect(Array.from(run(s, x, 1))).toEqual(Array.from(x));
  });

  it.each([
    [0.8, 440],
    [1.25, 440],
    [2, 220], // speed 0.5x corrected one octave up
    [1 / 1.5, 660], // speed 1.5x corrected down
  ])("shifts pitch by ratio %f (input %f Hz)", (ratio, freq) => {
    const s = new GranularPitchShifter(1, 2646);
    const y = run(s, sine(freq, 2), ratio).subarray(SR / 2); // skip the first window
    const expected = freq * ratio;
    // Measured 2026-12-04: within 1% for ratios <= 1.25, about +3% for an octave up.
    expect(zeroCrossingHz(y)).toBeGreaterThan(expected * 0.96);
    expect(zeroCrossingHz(y)).toBeLessThan(expected * 1.04);
    // The energy moved to the new pitch and left the old one.
    expect(bandEnergy(y, expected)).toBeGreaterThan(0.5);
    expect(bandEnergy(y, expected)).toBeGreaterThan(100 * bandEnergy(y, freq));
  });

  it("keeps a steady level (taps crossfade to unity)", () => {
    const s = new GranularPitchShifter(1, 2646);
    const y = run(s, sine(330, 2), 1.2).subarray(SR / 2);
    let sum = 0;
    for (const v of y) sum += v * v;
    const rms = Math.sqrt(sum / y.length);
    // A pure sine has RMS 0.707; phase cancellation between taps costs a little.
    expect(rms).toBeGreaterThan(0.5);
    expect(rms).toBeLessThan(0.75);
  });

  it("keeps stereo channels independent and fills missing input with silence", () => {
    const s = new GranularPitchShifter(2, 1024);
    const l = new Float32Array(128).fill(0.5);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    s.process([l], [outL, outR], 1);
    expect(outL[0]).toBe(0.5);
    expect(outR.every((v) => v === 0)).toBe(true);
  });
});
