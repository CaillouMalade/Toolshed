import { describe, expect, it } from "vitest";
import type { EditInfo } from "./contract";
import {
  bleedWords,
  changeWords,
  currentBleed,
  doneWords,
  editLabel,
  instrumentsWords,
  missingFinder,
  isSpecialist,
  modelName,
  partWords,
  progressWords,
  redoModels,
  reworkErrorView,
  specialistTarget,
  splitModels,
} from "./fixes";
import { sampleModels } from "./test/modelFixtures";

const SIX = ["vocals", "drums", "bass", "guitar", "piano", "other"];
const edit = (over: Partial<EditInfo>): EditInfo => ({ id: 1, action: "bleed", part: "bass", label: "", changed: ["bass", "drums"], ...over });

describe("what the fix panel offers", () => {
  it("redoes a part with any other model that makes it, specialists only for their own instrument", () => {
    const list = sampleModels();
    expect(redoModels(list, "bass", SIX, "bs_roformer_sw").map((m) => m.name)).toEqual(["htdemucs_6s", "htdemucs_ft"]);
    expect(redoModels(list, "guitar", SIX, "bs_roformer_sw").map((m) => m.name)).toEqual(["htdemucs_6s", "melband_guitar"]);
    // A 4-part model's "other" holds the guitar and piano a 6-part run has: not a redo of "other".
    expect(redoModels(list, "other", SIX, "bs_roformer_sw").map((m) => m.name)).toEqual(["htdemucs_6s"]);
    expect(redoModels(list, "piano", SIX, "htdemucs_6s").map((m) => m.name)).toEqual(["bs_roformer_sw"]);
    expect(redoModels(null, "bass", SIX, "x")).toEqual([]);
  });

  it("never offers test helpers or models the engine could not read", () => {
    const names = redoModels(sampleModels(), "drums", ["drums", "other"], "x").map((m) => m.name);
    expect(names).not.toContain("mock-duo");
    expect(names).not.toContain("broken");
  });

  it("lets a specialist look inside any part but its own", () => {
    const list = sampleModels();
    expect(splitModels(list, "other").map((m) => m.name)).toEqual(["melband_guitar"]);
    expect(splitModels(list, "guitar")).toEqual([]);
    const guitar = list.models.find((m) => m.name === "melband_guitar")!;
    expect(isSpecialist(guitar)).toBe(true);
    expect(specialistTarget(guitar)).toBe("guitar");
    expect(isSpecialist(list.models[2])).toBe(false);
  });
});

describe("the words", () => {
  it("names parts and models for people", () => {
    expect(partWords("other")).toBe("Other");
    expect(partWords("bass")).toBe("the bass");
    expect(modelName(sampleModels(), "htdemucs_ft")).toBe("HT Demucs FT");
    expect(modelName(sampleModels(), "unknown_model")).toBe("unknown_model");
    expect(modelName(null, null)).toBe("another model");
  });

  it("reads the bleed in force from the last change only", () => {
    expect(currentBleed([], "bass")).toBe(0);
    expect(currentBleed([edit({ amount: -0.5 })], "bass")).toBe(-0.5);
    expect(currentBleed([edit({ amount: -0.5 })], "drums")).toBe(0);
    expect(currentBleed([edit({ amount: -0.5 }), edit({ id: 2, action: "redo", model: "htdemucs_ft" })], "bass")).toBe(0);
    // storage prototype: a change whose earlier parts were removed is built on, not replaced
    expect(currentBleed([edit({ amount: -0.5, undoable: false })], "bass")).toBe(0);
  });

  it("says a bleed amount in words", () => {
    expect(bleedWords(0)).toBe("As separated");
    expect(bleedWords(-0.5)).toBe("Less bleed, 50%");
    expect(bleedWords(0.25)).toBe("More complete, 25%");
  });

  it("labels each change, with what a specialist found", () => {
    const list = sampleModels();
    expect(editLabel(edit({ amount: -1 }), list)).toBe("The bass: less bleed, 100%");
    expect(editLabel(edit({ action: "redo", part: "other", model: "htdemucs_6s" }), list)).toBe("Other redone with HT Demucs 6");
    expect(editLabel(edit({ action: "split", part: "other", model: "melband_guitar", changed: ["other", "guitar"] }), list)).toBe(
      "Guitar taken out of Other by the guitar model",
    );
    expect(editLabel(edit({ action: "future", label: "Something new" }), list)).toBe("Something new");
  });

  it("says what is running and what was done", () => {
    const list = sampleModels();
    expect(changeWords({ action: "redo", part: "bass", model: "htdemucs_ft" }, list)).toBe("Redoing the bass with HT Demucs FT");
    expect(changeWords({ action: "split", part: "other", model: "melband_guitar" }, list)).toBe("Looking inside Other with the guitar model");
    expect(doneWords({ action: "split", part: "other", model: "melband_guitar" }, list)).toBe(
      "Done: the guitar model looked inside Other; what it found is in the guitar part now.",
    );
    expect(changeWords({ action: "reset" }, list)).toBe("Going back to the first separation");
    expect(doneWords({ action: "bleed", part: "drums", amount: -0.25 }, list)).toBe("Applied to the drums: less bleed, 25%.");
    expect(doneWords({ action: "redo", part: "bass", model: "htdemucs_ft" }, list)).toMatch(/^Done: the bass redone with HT Demucs FT\. Listen, and undo/);
    expect(doneWords({ action: "undo" }, list)).toBe("The last change was undone.");
  });

  it("says what to do after a failed change, and that nothing changed", () => {
    const model = reworkErrorView({ kind: "engine_failed", message: "x", engine_error_type: "model" });
    expect(model.title).toBe("The model could not be loaded");
    expect(model.hint).toMatch(/internet connection.*The parts are as they were\./);
    expect(reworkErrorView({ kind: "engine_failed", message: "x", engine_error_type: "separation" }).hint).toMatch(/lighter model/);
    expect(reworkErrorView({ kind: "busy", message: "x" }).title).toBe("Another track is being separated");
    expect(reworkErrorView({ kind: "engine_failed", message: "x" }).hint).toBe("Try again. The parts are as they were.");
    const full = { kind: "engine_failed", message: "x", engine_error_type: "io" } as const;
    expect(reworkErrorView(full, false).hint).toMatch(/disk space/);
    expect(reworkErrorView(full, true).hint).toBe("Free some space on the phone, then try again. The parts are as they were.");
  });
});

describe("finding the piano and the guitar inside Other (4-part runs)", () => {
  const four = ["drums", "bass", "other", "vocals"];
  it("offers the default 6-part model for the instruments the run lacks", () => {
    const f = missingFinder(sampleModels(), "other", four)!;
    expect(f.model.name).toBe("bs_roformer_sw");
    expect(f.finds).toEqual(["piano", "guitar"]);
    expect(instrumentsWords(f.finds)).toBe("the piano and the guitar");
    // After the guitar specialist ran, only the piano is still missing.
    expect(missingFinder(sampleModels(), "other", [...four, "guitar"])!.finds).toEqual(["piano"]);
  });

  it("offers nothing on a 6-part run, on another part, or without a model that makes them", () => {
    expect(missingFinder(sampleModels(), "other", ["drums", "bass", "other", "vocals", "guitar", "piano"])).toBeNull();
    expect(missingFinder(sampleModels(), "bass", four)).toBeNull();
    const fourOnly = { ...sampleModels(), models: sampleModels().models.filter((m) => !m.sources?.includes("piano")) };
    expect(missingFinder(fourOnly, "other", four)).toBeNull();
  });

  it("says what happened in words that fit a model finding several instruments", () => {
    const split = { action: "split", part: "other", model: "bs_roformer_sw" } as const;
    expect(doneWords(split, sampleModels())).toBe("Done: BS-RoFormer SW looked inside Other; the instruments it found have their own parts now.");
    // What it found, by the parts it added (the shares the app measured on 8 MUSDB clips).
    expect(doneWords(split, sampleModels(), [{ name: "guitar", share: 0.158 }, { name: "piano", share: 0.029 }])).toBe(
      "Done: BS-RoFormer SW found the guitar (16% of the track) and the piano (3%) in Other; each has its own part now.",
    );
    expect(doneWords(split, sampleModels(), [{ name: "guitar", share: 0.2 }, { name: "piano", share: 0 }])).toBe(
      "Done: BS-RoFormer SW found the guitar (20% of the track) in Other; each has its own part now. Next to nothing of the piano: that part is nearly silent.",
    );
    // An electronic track with neither (measured: both parts silent).
    expect(doneWords(split, sampleModels(), [{ name: "guitar", share: 0 }, { name: "piano", share: 0.001 }])).toBe(
      "Done, but BS-RoFormer SW found next to nothing of the guitar and the piano in Other: the new parts are nearly silent. Undo the change to remove them.",
    );
  });
});

describe("the engine's progress in plain words", () => {
  const list = sampleModels();
  it("names models and devices for people", () => {
    expect(progressWords(list, "Loading bs_roformer_sw on cuda")).toBe("BS-RoFormer SW, on the graphics card");
    expect(progressWords(list, "Loading melband_guitar on cpu")).toBe("the guitar model, on the processor");
    expect(progressWords(list, "bs_roformer_sw ready")).toBe("BS-RoFormer SW is ready");
    expect(progressWords(list, "Separating on cuda")).toBe("on the graphics card");
    expect(progressWords(list, "Separating (cuda): chunk 3/10")).toBe("on the graphics card: 3 of 10 pieces");
    expect(progressWords(list, "Separating (cpu): htdemucs_ft (1/2): chunk 4/9")).toBe("on the processor: HT Demucs FT (1 of 2): 4 of 9 pieces");
  });
  it("says what was read and saved", () => {
    expect(progressWords(list, "Reading input with ffmpeg")).toBe("");
    expect(progressWords(list, "Wrote stems/vocals.wav")).toBe("saved the vocals");
    expect(progressWords(list, "Wrote stems/other.wav")).toBe("saved Other");
    expect(progressWords(list, "Wrote mix.wav")).toBe("saved the mix");
    // FLAC parts (the phone's, and the desktop's since the storage prototype), a change's file,
    // and the phone's own words for reading the file.
    expect(progressWords(list, "Wrote stems/vocals.flac")).toBe("saved the vocals");
    expect(progressWords(list, "Wrote stems/vocals.e3.flac")).toBe("saved the vocals");
    expect(progressWords(list, "Wrote mix.flac")).toBe("saved the mix");
    expect(progressWords(list, "Reading the file")).toBe("");
    expect(progressWords(list, "Separating (cpu): chunk 34/85")).toBe("on the processor: 34 of 85 pieces");
  });
  it("keeps what it does not know, with ids still replaced, and works without a model list", () => {
    expect(progressWords(list, "No CUDA graphics card for this run: using htdemucs_6s, because bs_roformer_sw is very slow on a processor")).toBe(
      "No CUDA graphics card for this run: using HT Demucs 6, because BS-RoFormer SW is very slow on a processor",
    );
    expect(progressWords(list, "Decoded 40.0 s of audio")).toBe("Decoded 40.0 s of audio");
    expect(progressWords(null, "Loading bs_roformer_sw on cuda")).toBe("BS-RoFormer SW, on the graphics card") // the offered two are named even without the list;
  });
});
