import { describe, expect, it } from "vitest";
import { baseName, describeFacts, formatRanges, orderedStems, PASTELS, stageChecklist, stageLabel, stemColour, stemHatch, stemLabel, stemStyle } from "./describe";
import { sampleResult } from "./test/fixtures";

describe("description helpers", () => {
  it("builds the facts row from the result without inventing values", () => {
    const facts = describeFacts(sampleResult());
    const byLabel = Object.fromEntries(facts.map((f) => [f.label, f.value]));
    expect(byLabel).toMatchObject({ Duration: "3:03", Tempo: "120 BPM", Key: "A minor", Loudness: "-11.8 LUFS", "Sample rate": "44.1 kHz" });

    // The key's hint uses the summary's words and no raw number (0.07 would read as 7 %).
    const hints = Object.fromEntries(facts.map((f) => [f.label, f.hint]));
    expect(hints.Key).toBe("probably; next best fit: C major");
    const sure = sampleResult();
    sure.description.key!.confidence = 0.16;
    expect(describeFacts(sure).find((f) => f.label === "Key")?.hint).toBe("likely; next best fit: C major");

    const r = sampleResult();
    r.description.tempo_bpm = null;
    r.description.key = null;
    r.description.loudness_lufs = null;
    const missing = Object.fromEntries(describeFacts(r).map((f) => [f.label, f.value]));
    expect(missing).toMatchObject({ Tempo: "-", Key: "-", Loudness: "-" });
    // The technical details are marked, so the panel can set them smaller than the musical ones.
    expect(facts.filter((f) => f.minor).map((f) => f.label)).toEqual(["Sample rate", "Model"]);
  });

  it("formats active ranges, truncating long lists", () => {
    expect(formatRanges([])).toBe("never");
    expect(formatRanges([[0, 95.2], [101, 183.42]])).toBe("0:00–1:35, 1:41–3:03");
    expect(formatRanges([[0, 1], [2, 3], [4, 5], [6, 7]], 2)).toBe("0:00–0:01, 0:02–0:03 +2 more");
  });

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
    expect(stemStyle("bass")).toEqual({ "--wash": "var(--stem-bass)", "--hatch": "var(--stem-bass-hatch)" });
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
