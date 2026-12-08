import { describe, expect, it } from "vitest";
import {
  DEFAULT_OVERHEAD_S,
  ENGINE_START_S,
  estimateChange,
  estimateRun,
  estimateWording,
  formatEstimate,
  likelyDevice,
  LOAD_S_PER_S,
  MEASURED_SPEED,
  overheadOf,
  remainingFromPace,
  remainingWords,
  separationFraction,
  speedOf,
} from "./estimate";
import { libraryEntry } from "./test/linkFixtures";

describe("time estimates", () => {
  it("counts the engine starting and the parts loading into the mixer, as measured in the app", () => {
    // 150 s with bs_roformer_4stems_ft on an idle machine: the engine said 40.05 s in all; from the
    // click to the mixer took 45.87 s (docs/justification/app.md section 33).
    const runs = [libraryEntry({ model: "bs_roformer_4stems_ft", device: "cuda", duration_s: 150, timings: { separate_s: 32.8, total_s: 40.05 } })];
    const estimate = estimateRun("bs_roformer_4stems_ft", "cuda", 150, runs)!;
    expect(Math.abs(estimate - 45.87) / 45.87).toBeLessThan(0.05);
  });

  it("does not learn a run's usual time from a run that downloaded its model", () => {
    const runs = [
      libraryEntry({ model: "bs_roformer_sw", device: "cuda", duration_s: 100, timings: { separate_s: 30, total_s: 40 } }),
      libraryEntry({ model: "bs_roformer_sw", device: "cuda", duration_s: 100, timings: { separate_s: 30, total_s: 240 }, first_download: true }),
      libraryEntry({ model: "bs_roformer_sw", device: "cuda", duration_s: 100, timings: { separate_s: 30, total_s: 230 }, first_download: true }),
    ];
    expect(overheadOf("cuda", runs)).toBe(10);
  });

  it("corrects the time left from the separation's own pace", () => {
    // Too early to tell.
    expect(remainingFromPace(0.1, 2, 40)).toBeNull();
    // Half done in 10 s: about 10 s more, plus writing and loading the parts.
    const left = remainingFromPace(0.5, 10, 40)!;
    expect(left).toBeGreaterThan(10);
    expect(left).toBeLessThan(13);
    // A run twice as slow as usual (another program on the graphics card) says so by itself.
    expect(remainingFromPace(0.5, 20, 40)! - remainingFromPace(0.5, 10, 40)!).toBeCloseTo(10);
    expect(separationFraction("separate", 47.5)).toBeCloseTo(0.5);
    expect(separationFraction("load_model", 8)).toBeNull();
  });

  it("uses the speed measured on the development laptop until this machine has runs", () => {
    expect(speedOf("bs_roformer_sw", "cuda", [])).toBeCloseTo(20.6 / 180);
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
    expect(estimateRun("bs_roformer_sw", "cuda", 180, runs)).toBeCloseTo(ENGINE_START_S + 0.3 * 180 + 10 + LOAD_S_PER_S * 180);
    // A run without timings (older library tracks) is not counted.
    expect(speedOf("htdemucs_6s", "cuda", [libraryEntry({ model: "htdemucs_6s", timings: {} })])).toBeCloseTo(MEASURED_SPEED.htdemucs_6s.cuda!);
  });

  it("knows nothing for a track of unknown length", () => {
    expect(estimateRun("bs_roformer_sw", "cuda", 0, [])).toBeNull();
    expect(estimateChange("bleed", null, "cuda", 0, [])).toBeNull();
    expect(estimateRun("bs_roformer_sw", "cuda", 180, [])).toBeCloseTo(ENGINE_START_S + 20.6 + DEFAULT_OVERHEAD_S + LOAD_S_PER_S * 180);
  });

  it("guesses the device from Settings, else the latest run, else the default model", () => {
    expect(likelyDevice(["--device", "cpu"], [libraryEntry({ device: "cuda" })], null)).toBe("cpu");
    expect(likelyDevice(["--device=cuda"], [], null)).toBe("cuda");
    expect(likelyDevice([], [libraryEntry({ device: "cpu" })], "bs_roformer_sw")).toBe("cpu");
    expect(likelyDevice([], [], "htdemucs_6s")).toBe("cpu");
    expect(likelyDevice([], [], "bs_roformer_sw")).toBe("cuda");
  });

  it("says a Mac's BS-RoFormer SW run as up to 5 min until the Mac has runs of its own", () => {
    // v0.2 had no "mps": a Mac fell back to the processor's pace and said about 20 min for 4:45.
    expect(likelyDevice([], [], "bs_roformer_sw", "mps")).toBe("mps");
    expect(likelyDevice(["--device", "mps"], [libraryEntry({ device: "cpu" })], null)).toBe("mps");
    expect(estimateWording("bs_roformer_sw", "mps", [])).toBe("up to");
    expect(formatEstimate(estimateRun("bs_roformer_sw", "mps", 285, [])!, "up to")).toBe("up to 5 min");
    expect(formatEstimate(estimateRun("bs_roformer_sw", "mps", 180, [])!, "up to")).toBe("up to 5 min");
    expect(estimateRun("bs_roformer_sw", "mps", 570, [])).toBe(600); // a song twice as long
    expect(remainingWords(300, 60, "up to")).toBe("up to 4 min left");
    // Not measured on the Apple GPU: no time at all rather than a made-up one.
    expect(estimateRun("htdemucs_6s", "mps", 180, [])).toBeNull();
    // Once this Mac has a run, its own pace, said as "about".
    const own = [libraryEntry({ model: "bs_roformer_sw", device: "mps", duration_s: 200, timings: { separate_s: 100, total_s: 110 } })];
    expect(estimateWording("bs_roformer_sw", "mps", own)).toBe("about");
    expect(estimateRun("bs_roformer_sw", "mps", 200, own)).toBeCloseTo(ENGINE_START_S + 100 + 10 + LOAD_S_PER_S * 200);
  });

  it("times a change: arithmetic for the bleed, a model run for the rest", () => {
    expect(estimateChange("bleed", null, "cuda", 200, [])).toBe(14);
    // The phone: NumPy and FLAC, measured on the emulator.
    expect(estimateChange("bleed", null, "cpu", 240, [], true)).toBe(86);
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
    expect(formatEstimate(5, "up to")).toBe("up to 10 s");
  });
});
