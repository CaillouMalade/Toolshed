import { describe, expect, it } from "vitest";
import { LIMITER_THRESHOLD, limiterCurve, shapeSample, softLimit } from "./limiter";

describe("master limiter", () => {
  it("leaves everything below the threshold untouched", () => {
    for (const x of [0, 1e-6, -0.001, 0.25, -0.5, 0.9, LIMITER_THRESHOLD, -LIMITER_THRESHOLD]) expect(softLimit(x)).toBe(x);
  });

  it("never goes past full scale and keeps getting louder up to it", () => {
    let last = LIMITER_THRESHOLD;
    for (let x = LIMITER_THRESHOLD + 0.01; x < 4; x += 0.01) {
      const y = softLimit(x);
      expect(y).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(last);
      expect(softLimit(-x)).toBe(-y);
      last = y;
    }
    // A peak at +6 dB (2.0) is held just under full scale.
    expect(softLimit(2)).toBeGreaterThan(0.999);
  });

  it("is smooth at the threshold (no corner to hear)", () => {
    const d = 1e-5;
    const slopeBelow = (softLimit(LIMITER_THRESHOLD) - softLimit(LIMITER_THRESHOLD - d)) / d;
    const slopeAbove = (softLimit(LIMITER_THRESHOLD + d) - softLimit(LIMITER_THRESHOLD)) / d;
    expect(Math.abs(slopeBelow - slopeAbove)).toBeLessThan(1e-3);
  });

  it("passes the music through the wave shaper within 5e-7 (-126 dBFS) of the input", () => {
    const curve = limiterCurve();
    let worst = 0;
    for (let i = 0; i < 20000; i++) {
      const x = Math.fround(Math.sin(i * 12.9898) * 0.94);
      worst = Math.max(worst, Math.abs(shapeSample(x, curve) - x));
    }
    expect(worst).toBeLessThan(5e-7);
    expect(shapeSample(8, curve)).toBeLessThanOrEqual(1);
    expect(shapeSample(-8, curve)).toBeGreaterThanOrEqual(-1);
  });
});
