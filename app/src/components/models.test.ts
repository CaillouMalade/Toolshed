import { describe, expect, it } from "vitest";
import type { EngineModel, ModelList } from "../contract";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { sampleModels } from "../test/modelFixtures";
import { MODEL_FACTS, ModelPicker, pickerModels } from "./ModelPicker";
import { modelDownloadNote, modelOptionLabel, offeredModels } from "./Panels";

const model = (over: Partial<EngineModel>): EngineModel => ({
  name: "m",
  default: false,
  sources: ["vocals", "other"],
  uses_accelerator: true,
  development_only: false,
  description: "",
  ...over,
});

describe("model picker", () => {
  it("labels a model by the engine's readable name (its technical name only without one) and its parts", () => {
    expect(modelOptionLabel(model({ name: "htdemucs_ft" }))).toBe("htdemucs_ft: Vocals, Other");
    expect(modelOptionLabel(model({ name: "melband_guitar", label: "Guitar only", sources: ["guitar", "other"] }))).toBe(
      "Guitar only: Guitar, Other",
    );
    expect(modelOptionLabel(model({ sources: null, development_only: true }))).toBe("m: parts unknown [development]");
  });

  it("mentions the first-use download only when the engine gives a size above zero", () => {
    expect(modelDownloadNote(model({}))).toBeNull();
    expect(modelDownloadNote(model({ download_mb: 0 }))).toBeNull();
    expect(modelDownloadNote(model({ download_mb: 667 }))).toBe("Downloads about 667 MB the first time it is used.");
    expect(modelDownloadNote(model({ download_mb: 1200 }))).toBe("Downloads about 1.2 GB the first time it is used.");
    // The engine says whether the weights are here: nothing to say once they are.
    expect(modelDownloadNote(model({ download_mb: 667, downloaded: true }))).toBeNull();
    expect(modelDownloadNote(model({ download_mb: 667, downloaded: false }))).toBe("Downloads about 667 MB first (once).");
  });

  it("hides development-only models from users unless one is already chosen", () => {
    const list: ModelList = { default: "a", models: [model({ name: "a", default: true }), model({ name: "dev", development_only: true })] };
    expect(offeredModels(list, null, false).map((m) => m.name)).toEqual(["a"]);
    expect(offeredModels(list, "dev", false).map((m) => m.name)).toEqual(["a", "dev"]);
    expect(offeredModels(list, null, true).map((m) => m.name)).toEqual(["a", "dev"]);
  });

  it("offers only the two 6-part models, the best first", () => {
    expect(pickerModels(sampleModels(), false).map((m) => m.name)).toEqual(["bs_roformer_sw", "htdemucs_6s"]);
    expect(MODEL_FACTS.bs_roformer_sw).toMatchObject({ speed: 1, quality: 5, subtitle: "Slower but better." });
    expect(MODEL_FACTS.htdemucs_6s).toMatchObject({ speed: 5, quality: 2, subtitle: "Quick backing tracks; weak on single instruments." });
  });

  it("shows each model's gauges, subtitle and time: this computer's own when it has runs, else the measured one", () => {
    const list = sampleModels();
    const html = renderToStaticMarkup(
      createElement(ModelPicker, {
        list,
        models: pickerModels(list, false),
        value: "htdemucs_6s",
        name: "m",
        legend: "Separation model",
        onChange: () => {},
        timing: (m: string) => (m === "htdemucs_6s" ? "about 10 s for a 3-minute song on this computer" : null),
      }),
    );
    expect(html).toContain('aria-label="Speed: 1 out of 5"');
    expect(html).toContain('aria-label="Quality: 5 out of 5"');
    expect(html).toContain('aria-label="Speed: 5 out of 5"');
    expect(html).toContain('aria-label="Quality: 2 out of 5"');
    expect(html).toContain("Slower but better.");
    expect(html).toContain("42 s for a 3-minute song on an RTX 4050; 119.6 s for one song on a Mac, in one test.");
    expect(html).toContain("About 10 s for a 3-minute song on this computer.");
    expect(html).not.toContain("6.5 s");
    expect((html.match(/pip-on/g) ?? []).length).toBe(1 + 5 + 5 + 2);
    expect(html).toMatch(/checked="" value="htdemucs_6s"|value="htdemucs_6s" checked=""/);
  });
});
