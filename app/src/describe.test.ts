import { describe, expect, it } from "vitest";
import { baseName, describeFacts, formatRanges, orderedStems, stageChecklist, stageLabel, stemColour, stemLabel } from "./describe";
import { sampleResult } from "./test/fixtures";

describe("description helpers", () => {
  it("builds the facts row from the result without inventing values", () => {
    const facts = describeFacts(sampleResult());
    const byLabel = Object.fromEntries(facts.map((f) => [f.label, f.value]));
    expect(byLabel).toMatchObject({ Duration: "3:03", Tempo: "120 BPM", Key: "A minor", Loudness: "-11.8 LUFS", "Sample rate": "44.1 kHz" });

    const r = sampleResult();
    r.description.tempo_bpm = null;
    r.description.key = null;
    r.description.loudness_lufs = null;
    const missing = Object.fromEntries(describeFacts(r).map((f) => [f.label, f.value]));
    expect(missing).toMatchObject({ Tempo: "-", Key: "-", Loudness: "-" });
  });

  it("formats active ranges, truncating long lists", () => {
    expect(formatRanges([])).toBe("never");
    expect(formatRanges([[0, 95.2], [101, 183.42]])).toBe("0:00-1:35, 1:41-3:03");
    expect(formatRanges([[0, 1], [2, 3], [4, 5], [6, 7]], 2)).toBe("0:00-0:01, 0:02-0:03 +2 more");
  });

  it("orders present stems by energy, absent ones last", () => {
    expect(orderedStems(sampleResult().stems).map((s) => s.name)).toEqual(["bass", "drums", "piano"]);
  });

  it("labels stems and stages, including unknown ones", () => {
    expect(stemLabel("lead_guitar")).toBe("Lead guitar");
    expect(stageLabel("separate")).toBe("Separating parts");
    expect(stageLabel("refine")).toBe("Refine");
    expect(stemColour("drums")).toBe("#e0a040");
    expect(stemColour("theremin")).toMatch(/^hsl\(/);
  });

  it("marks stages done / active / todo", () => {
    const list = stageChecklist("separate");
    expect(list.map((s) => s.state)).toEqual(["done", "done", "active", "todo", "todo"]);
    expect(stageChecklist("weird").every((s) => s.state === "todo")).toBe(true);
  });

  it("gets file names from Windows and POSIX paths", () => {
    expect(baseName(String.raw`C:\Users\me\song.mp4`)).toBe("song.mp4");
    expect(baseName("/home/me/song.mp4")).toBe("song.mp4");
  });
});
