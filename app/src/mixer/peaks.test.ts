import { describe, expect, it } from "vitest";
import { computePeaks, normalizeTogether } from "./peaks";

describe("computePeaks", () => {
  it("takes the max absolute value per bucket across channels", () => {
    const l = new Float32Array([0.1, -0.5, 0.2, 0.0]);
    const r = new Float32Array([0.0, 0.1, -0.9, 0.3]);
    expect(Array.from(computePeaks([l, r], 2))).toEqual([0.5, Math.fround(0.9)]);
  });
  it("handles more buckets than samples and empty input", () => {
    expect(computePeaks([new Float32Array([1, -1])], 4)).toHaveLength(4);
    expect(computePeaks([], 4)).toHaveLength(4);
    expect(computePeaks([new Float32Array(10)], 0)).toHaveLength(0);
  });
});

describe("normalizeTogether", () => {
  it("puts every part on one scale, so a near-silent part stays small", () => {
    const out = normalizeTogether({ bass: new Float32Array([0.2, 0.8]), vocals: new Float32Array([0.004, 0.008]) });
    expect(Array.from(out.bass)).toEqual([0.25, 1]);
    expect(Math.max(...out.vocals)).toBeCloseTo(0.01, 6);
  });
  it("keeps an all-silent track silent", () => {
    expect(Array.from(normalizeTogether({ a: new Float32Array([0, 0]) }).a)).toEqual([0, 0]);
  });
});
