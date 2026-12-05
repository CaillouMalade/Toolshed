import { describe, expect, it } from "vitest";
import { DEFAULT_OVERHEAD_S, estimateChange, estimateRun, formatEstimate, likelyDevice, MEASURED_SPEED, overheadOf, remainingWords, speedOf } from "./estimate";
import { libraryEntry } from "./test/linkFixtures";

describe("time estimates", () => {
  it("uses the speed measured on the development laptop until this machine has runs", () => {
    expect(speedOf("bs_roformer_sw", "cuda", [])).toBeCloseTo(42.4 / 177);
    expect(speedOf("htdemucs_ft", "cpu", [])).toBeNull();
    expect(speedOf("made_up", "cuda", [])).toBeNull();
  });

  it("learns from this machine's own runs (the median), per model and device", () => {
    const runs = [
      libraryEntry({ model: "bs_roformer_sw", device: "cuda", duration_s: 100, timings: { separate_s: 30, total_s: 40 } }),
      libraryEntry({ model: "bs_roformer_sw", device: "cuda", duration_s: 200, timings: { separate_s: 40, total_s: 50 } }),
      libraryEntry({ model: "bs_roformer_sw", device: "cuda", duration_s: 100, timings: { separate_s: 90, total_s: 100 } }),
      libraryEntry({ model: "bs_roformer_sw", device: "cpu", duration_s: 100, timings: { separate_s: 500, total_s: 520 } }),
    ];
    expect(speedOf("bs_roformer_sw", "cuda", runs)).toBeCloseTo(0.3);
    expect(overheadOf("cuda", runs)).toBe(10);
    expect(estimateRun("bs_roformer_sw", "cuda", 180, runs)).toBeCloseTo(0.3 * 180 + 10);
    // A run without timings (older library tracks) is not counted.
    expect(speedOf("htdemucs_6s", "cuda", [libraryEntry({ model: "htdemucs_6s", timings: {} })])).toBeCloseTo(MEASURED_SPEED.htdemucs_6s.cuda!);
  });

  it("knows nothing for a track of unknown length", () => {
    expect(estimateRun("bs_roformer_sw", "cuda", 0, [])).toBeNull();
    expect(estimateChange("bleed", null, "cuda", 0, [])).toBeNull();
    expect(estimateRun("bs_roformer_sw", "cuda", 177, [])).toBeCloseTo(42.4 + DEFAULT_OVERHEAD_S);
  });

  it("guesses the device from Settings, else the latest run, else the default model", () => {
    expect(likelyDevice(["--device", "cpu"], [libraryEntry({ device: "cuda" })], null)).toBe("cpu");
    expect(likelyDevice(["--device=cuda"], [], null)).toBe("cuda");
    expect(likelyDevice([], [libraryEntry({ device: "cpu" })], "bs_roformer_sw")).toBe("cpu");
    expect(likelyDevice([], [], "htdemucs_6s")).toBe("cpu");
    expect(likelyDevice([], [], "bs_roformer_sw")).toBe("cuda");
  });

  it("times a change: arithmetic for the bleed, a model run for the rest", () => {
    expect(estimateChange("bleed", null, "cuda", 200, [])).toBe(14);
    expect(estimateChange("model", "melband_guitar", "cuda", 177, [])).toBeCloseTo(17.5 + 6 + 177 / 20);
    expect(estimateChange("model", "melband_guitar", "cpu", 177, [])).toBeNull();
  });

  it("rounds the words so they never promise precision", () => {
    expect(formatEstimate(4)).toBe("a few seconds");
    expect(formatEstimate(12)).toBe("about 10 s");
    expect(formatEstimate(47)).toBe("about 45 s");
    expect(formatEstimate(65)).toBe("about 1 min");
    expect(formatEstimate(150)).toBe("about 2.5 min");
    expect(remainingWords(100, 40)).toBe("about 1 min left");
    expect(remainingWords(100, 99)).toBeNull();
  });
});
