import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "../contract";
import { initialState, reducer, type AppState } from "../state";
import { sampleResult } from "../test/fixtures";
import { altName, findVersion, gram, matchGain, MATCH_LIMIT, mixEnergy, otherPickerModel } from "./compare";

const entry = (id: string, model: string, input: string, over: Partial<LibraryEntry> = {}) => ({ id, model, input, source_url: null, ...over }) as LibraryEntry;

describe("A/B: the other model's version of a track", () => {
  it("is the newest library run of the same file or link with the other model", () => {
    expect(otherPickerModel("bs_roformer_sw")).toBe("htdemucs_6s");
    expect(otherPickerModel("htdemucs_6s")).toBe("bs_roformer_sw");
    expect(otherPickerModel("htdemucs_ft")).toBeNull();
    const entries = [
      entry("run-4", "htdemucs_6s", "C:\\music\\other.wav"),
      entry("run-3", "htdemucs_6s", "C:\\music\\song.wav"),
      entry("run-2", "bs_roformer_sw", "C:\\music\\song.wav"),
      entry("run-1", "htdemucs_6s", "C:\\music\\song.wav"),
    ];
    const current = { id: "run-2", input: "C:\\music\\song.wav" };
    expect(findVersion(entries, current, "htdemucs_6s")?.id).toBe("run-3");
    expect(findVersion(entries, current, "bs_roformer_sw")).toBeNull(); // itself is not a version
    expect(findVersion(entries, { id: "x", input: null }, "htdemucs_6s")).toBeNull();
    // A Deezer track matched on YouTube: the link looked up is the same.
    const deezer = [entry("run-9", "htdemucs_6s", "https://youtube.com/watch?v=a", { source_url: "https://deezer.com/track/1" })];
    expect(findVersion(deezer, { id: "run-8", input: "https://youtube.com/watch?v=b", sourceUrl: "https://deezer.com/track/1" }, "htdemucs_6s")?.id).toBe("run-9");
    expect(altName("vocals")).toBe("b:vocals");
  });

  it("weighs a mix's loudness from the parts' inner products, cross terms included", () => {
    const n = 4000;
    const a = Float32Array.from({ length: n }, (_, i) => Math.sin(i / 7));
    const b = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(i / 7)); // the same sound, half as loud: bleed
    const G = gram([[a], [b]], 1);
    // Energy of a + b, mixed for real, against g'Gg.
    let real = 0;
    for (let i = 0; i < n; i++) real += (a[i] + b[i]) ** 2;
    expect(mixEnergy(G, [1, 1])).toBeCloseTo(real, 1);
    expect(mixEnergy(G, [1, 0])).toBeCloseTo(G[0][0], 6);
    // Stereo parts are weighed as mono.
    expect(gram([[a, a]], 1)[0][0]).toBeCloseTo(G[0][0], 3);
  });

  it("brings the heard version to the other's loudness for the same settings, within 6 dB", () => {
    const loud = [[4, 0], [0, 1]]; // part 0 twice as loud (4x the energy) as in `soft`
    const soft = [[1, 0], [0, 1]];
    expect(matchGain(loud, soft, [1, 0])).toBeCloseTo(0.5, 9); // part 0 alone: -6 dB
    expect(matchGain(loud, soft, [0, 1])).toBeCloseTo(1, 9); // part 1 alone: the same
    expect(matchGain(loud, soft, [1, 1])).toBeCloseTo(Math.sqrt(2 / 5), 9);
    expect(matchGain([[100, 0], [0, 1]], soft, [1, 0])).toBe(1 / MATCH_LIMIT);
    expect(matchGain(soft, [[0, 0], [0, 0]], [1, 1])).toBe(1); // nothing to match
  });
});

describe("A/B in the reducer", () => {
  const ready = (): AppState => {
    let s = reducer(initialState, { type: "run_requested", inputPath: "C:\\music\\song.wav" });
    s = reducer(s, { type: "run_started", runDir: "C:\\runs\\run-2" });
    s = reducer(s, { type: "run_succeeded", outcome: { run_dir: "C:\\runs\\run-2", result: sampleResult() } });
    return reducer(s, { type: "audio_loaded" });
  };

  it("loads, then switches, only for the track in the mixer", () => {
    let s = reducer(ready(), { type: "compare_found", forRun: "C:\\runs\\run-2", id: "run-3", model: "bs_roformer_sw" });
    expect(s.compare).toMatchObject({ status: "loading", heard: "a", model: "bs_roformer_sw" });
    expect(reducer(s, { type: "compare_hear", heard: "b" })).toBe(s); // not loaded yet
    s = reducer(s, { type: "compare_loaded", forRun: "C:\\runs\\run-2", id: "run-3" });
    s = reducer(s, { type: "compare_hear", heard: "b" });
    expect(s.compare?.heard).toBe("b");
    // Found again (the library refreshed): nothing changes.
    expect(reducer(s, { type: "compare_found", forRun: "C:\\runs\\run-2", id: "run-3", model: "bs_roformer_sw" })).toBe(s);
    // For another run: ignored.
    expect(reducer(s, { type: "compare_found", forRun: "C:\\runs\\run-9", id: "run-3", model: "x" })).toBe(s);
    const failed = reducer(reducer(ready(), { type: "compare_found", forRun: "C:\\runs\\run-2", id: "run-3", model: "m" }), {
      type: "compare_failed",
      forRun: "C:\\runs\\run-2",
      id: "run-3",
      message: "gone",
    });
    expect(failed.compare).toMatchObject({ status: "failed", heard: "a", message: "gone" });
  });
});
