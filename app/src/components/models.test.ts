import { describe, expect, it } from "vitest";
import type { EngineModel, ModelList } from "../contract";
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
  it("labels a model by its name and parts, and by the engine's readable name when there is one", () => {
    expect(modelOptionLabel(model({ name: "htdemucs_ft" }))).toBe("htdemucs_ft (2 parts: Vocals, Other)");
    expect(modelOptionLabel(model({ name: "melband_guitar", label: "Guitar only", sources: ["guitar", "other"] }))).toBe(
      "Guitar only - melband_guitar (2 parts: Guitar, Other)",
    );
    expect(modelOptionLabel(model({ sources: null, development_only: true }))).toBe("m (parts unknown) [development]");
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
});
