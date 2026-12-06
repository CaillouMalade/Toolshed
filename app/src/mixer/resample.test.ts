import { describe, expect, it } from "vitest";
import { designResampler, linearResampleChannel, resampleChannel, resampledLength } from "./resample";

function sine(freq: number, rate: number, frames: number, phase = 0.3): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / rate + phase);
  return out;
}

/** Signal-to-error ratio (dB) of `got` against `want`, away from the edges. */
function snr(got: Float32Array, want: Float32Array, edge: number): number {
  let s = 0;
  let e = 0;
  for (let i = edge; i < Math.min(got.length, want.length) - edge; i++) {
    s += want[i] * want[i];
    e += (got[i] - want[i]) ** 2;
  }
  return 10 * Math.log10(s / Math.max(e, 1e-30));
}

describe("resampler", () => {
  it("reduces the rates and sizes the filter from the attenuation it needs", () => {
    const r = designResampler(44100, 48000);
    expect([r.L, r.M]).toEqual([160, 147]);
    expect(r.taps).toBeGreaterThanOrEqual(32);
    expect(r.taps % 2).toBe(0);
    // Every row passes a constant unchanged.
    for (let p = 0; p < r.L; p += 17) {
      let sum = 0;
      for (let k = 0; k < r.taps; k++) sum += r.table[p * r.taps + k];
      expect(sum).toBeCloseTo(1, 6);
    }
  });

  it("keeps the length in proportion", () => {
    expect(resampledLength(44100, 44100, 48000)).toBe(48000);
    expect(resampledLength(7938000, 44100, 48000)).toBe(8640000);
    expect(resampleChannel(new Float32Array(441), designResampler(44100, 48000)).length).toBe(480);
  });

  // The sine converted must match the same sine computed at the new rate: any ripple, image or
  // alias shows as error. 85 dB is far below hearing next to the music.
  for (const [from, to] of [
    [44100, 48000],
    [48000, 44100],
    [44100, 96000],
  ]) {
    for (const freq of [440, 5000, 12000, 18000]) {
      it(`${from} -> ${to} Hz: a ${freq} Hz sine comes out clean`, () => {
        const r = designResampler(from, to);
        const frames = Math.round(from * 0.25);
        const got = resampleChannel(sine(freq, from, frames), r);
        const want = sine(freq, to, got.length);
        expect(snr(got, want, r.taps * 2)).toBeGreaterThan(85);
      });
    }
  }

  it("is much cleaner than the linear interpolation a source node would do", () => {
    const from = 44100;
    const to = 48000;
    const x = sine(10000, from, from / 4);
    const want = sine(10000, to, resampledLength(x.length, from, to));
    const sinc = snr(resampleChannel(x, designResampler(from, to)), want, 64);
    const linear = snr(linearResampleChannel(x, from, to), want, 64);
    expect(linear).toBeLessThan(30);
    expect(sinc - linear).toBeGreaterThan(55);
  });

  it("leaves silence silent and a constant constant", () => {
    const r = designResampler(44100, 48000);
    expect(resampleChannel(new Float32Array(1000), r).every((v) => v === 0)).toBe(true);
    const dc = resampleChannel(new Float32Array(4000).fill(0.25), r);
    for (let i = 100; i < dc.length - 100; i++) expect(Math.abs(dc[i] - 0.25)).toBeLessThan(1e-6);
  });
});
