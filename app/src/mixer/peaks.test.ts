import { describe, expect, it } from "vitest";
import { computePeaks, normalizePeaks } from "./peaks";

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
  it("normalises to a max of 1 and keeps silence silent", () => {
    expect(Array.from(normalizePeaks(new Float32Array([0.25, 0.5])))).toEqual([0.5, 1]);
    expect(Array.from(normalizePeaks(new Float32Array([0, 0])))).toEqual([0, 0]);
  });
});
