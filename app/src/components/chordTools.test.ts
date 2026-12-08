import { describe, expect, it } from "vitest";
import { CHORD_MODEL_NOTE, sheetWords } from "./ChordTools";

describe("chord tools", () => {
  it("says how well a pasted sheet fits, and what it took", () => {
    expect(sheetWords(0.82, 0, 0)).toBe("Your sheet fits the song well (82%).");
    expect(sheetWords(0.55, 2, 0)).toBe("Your sheet fits the song in part (55%), moved 2 semitones up to match the recording.");
    expect(sheetWords(0.7, 11, 3)).toBe("Your sheet fits the song well (70%), moved 1 semitone down to match the recording (it asks for a capo on fret 3).");
    expect(sheetWords(0.3, 0, 0)).toMatch(/hardly fits.*same song\?/);
  });

  it("names the download and the personal-use limit of the chord model", () => {
    expect(CHORD_MODEL_NOTE).toMatch(/28 MB/);
    expect(CHORD_MODEL_NOTE).toMatch(/MIT/);
    expect(CHORD_MODEL_NOTE).toMatch(/not licensed for commercial use/);
  });
});
