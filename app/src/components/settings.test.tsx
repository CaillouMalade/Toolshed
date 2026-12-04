import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EngineModel, EngineStatus, ModelList } from "../contract";
import { SettingsPanel } from "./Panels";

const SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"];
const model = (over: Partial<EngineModel>): EngineModel => ({
  name: "m",
  default: false,
  sources: SIX,
  uses_accelerator: true,
  development_only: false,
  description: "",
  ...over,
});
const sw = model({ name: "bs_roformer_sw", label: "BS-RoFormer SW (6 stems, best quality)", download_mb: 699, licence: "No licence declared: non-commercial, personal use only." });
const demucs = model({ name: "htdemucs_6s", label: "HT Demucs (6 stems, fast)", download_mb: 55, licence: "Likely CC BY-NC." });

const status = (chosen: string | null): EngineStatus => ({
  command: ["music-encoder-engine"],
  extra_args: [],
  model: chosen,
  source: "default",
  resolved_program: "C:\engine\music-encoder-engine.exe",
  found: true,
  runs_dir: "C:\runs",
});

function settings(list: ModelList, chosen: string | null = null): string {
  const nothing = async () => {};
  return renderToStaticMarkup(
    <SettingsPanel status={status(chosen)} models={{ status: "ready", list }} onSave={nothing} onChooseModel={nothing} onReloadModels={() => {}} onClose={() => {}} />,
  );
}

describe("model picker in Settings", () => {
  it("with a graphics card, names bs_roformer_sw as the engine default and shows its download and licence", () => {
    const html = settings({ default: "bs_roformer_sw", models: [{ ...sw, default: true }, demucs] });
    expect(html).toContain("Engine default (bs_roformer_sw)");
    expect(html).toContain("BS-RoFormer SW (6 stems, best quality) - bs_roformer_sw (6 parts:");
    expect(html).toContain("Downloads about 699 MB the first time it is used. Licence: No licence declared: non-commercial, personal use only.");
    expect(html).not.toContain("model-list-note");
  });

  it("without CUDA, names htdemucs_6s as the engine default and shows the engine's reason", () => {
    const note = "No CUDA graphics card was found, so the default is HT Demucs (6 stems, fast).";
    const html = settings({ default: "htdemucs_6s", note, models: [{ ...demucs, default: true }, sw] });
    expect(html).toContain("Engine default (htdemucs_6s)");
    expect(html).toContain(`data-testid="model-list-note">${note}</p>`);
    // The notes under the list describe the model that will run: the default one.
    expect(html).toContain("Downloads about 55 MB the first time it is used. Licence: Likely CC BY-NC.");
    // The better model can still be chosen by hand, and is then described.
    expect(settings({ default: "htdemucs_6s", note, models: [{ ...demucs, default: true }, sw] }, "bs_roformer_sw")).toContain("Downloads about 699 MB");
  });
});
