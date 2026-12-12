import { describe, expect, it } from "vitest";
import { baseName, orderedStems, PASTELS, stageChecklist, stageLabel, stemColour, stemHatch, stemLabel, stemStyle } from "./describe";
import { sampleResult } from "./test/fixtures";

describe("description helpers", () => {
  it("orders present stems by energy, absent ones last", () => {
    expect(orderedStems(sampleResult().stems).map((s) => s.name)).toEqual(["bass", "drums", "piano"]);
  });

  it("labels stems and stages, including unknown ones", () => {
    expect(stemLabel("lead_guitar")).toBe("Lead guitar");
    expect(stageLabel("separate")).toBe("Separating parts");
    expect(stageLabel("refine")).toBe("Refine");
  });

  it("gives every part one pastel wash of the design tokens, the same everywhere", () => {
    // The six stems of the default model have their own token; the mapping lives in tokens.css.
    const six = ["vocals", "drums", "bass", "guitar", "piano", "other"];
    expect(six.map(stemColour)).toEqual(six.map((n) => `var(--stem-${n})`));
    expect(stemHatch("Drums")).toBe("var(--stem-drums-hatch)");
    // Any other name always takes the same pastel, wash and deeper pencil together.
    const wash = stemColour("theremin");
    expect(PASTELS.map((p) => `var(--color-${p})`)).toContain(wash);
    expect(stemColour("theremin")).toBe(wash);
    expect(stemHatch("theremin")).toBe(wash.replace("--color-", "--color-hatch-"));
    expect(stemStyle("bass")).toEqual({ "--wash": "var(--stem-bass)", "--hatch": "var(--stem-bass-hatch)", "--deep": "var(--stem-bass-deep, var(--stem-bass-hatch))" });
  });

  it("marks stages done / active / todo", () => {
    const list = stageChecklist("separate");
    expect(list.map((s) => s.state)).toEqual(["done", "done", "active", "todo", "todo"]);
    expect(stageChecklist("weird").every((s) => s.state === "todo")).toBe(true);
  });

  it("lists the fetch stage only for a link", () => {
    expect(stageChecklist("decode").map((s) => s.id)).not.toContain("fetch");
    const link = stageChecklist("decode", true);
    expect(link[0]).toMatchObject({ id: "fetch", state: "done" });
    expect(stageChecklist("fetch", true)[0]).toMatchObject({ id: "fetch", label: "Fetching the audio", state: "active" });
  });

  it("gets file names from Windows and POSIX paths", () => {
    expect(baseName(String.raw`C:\Users\me\song.mp4`)).toBe("song.mp4");
    expect(baseName("/home/me/song.mp4")).toBe("song.mp4");
  });
});
