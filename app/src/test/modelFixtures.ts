import type { EngineModel, ModelList } from "../contract";

function model(name: string, sources: string[] | null, over: Partial<EngineModel> = {}): EngineModel {
  return { name, default: false, sources, uses_accelerator: true, development_only: false, description: "", ...over };
}

/** Models like the real engine's: two whole-track separators, one with 4 parts, a guitar specialist and a test helper. */
export function sampleModels(): ModelList {
  return {
    default: "bs_roformer_sw",
    default_cpu: "htdemucs_6s",
    models: [
      model("bs_roformer_sw", ["vocals", "drums", "bass", "guitar", "piano", "other"], { default: true, label: "BS-RoFormer SW" }),
      model("htdemucs_6s", ["drums", "bass", "other", "vocals", "guitar", "piano"], { label: "HT Demucs 6" }),
      model("htdemucs_ft", ["drums", "bass", "other", "vocals"], { label: "HT Demucs FT" }),
      model("melband_guitar", ["guitar", "other"], { label: "Mel-Band guitar" }),
      model("mock-duo", ["drums", "other"], { development_only: true }),
      model("broken", null),
    ],
  };
}
