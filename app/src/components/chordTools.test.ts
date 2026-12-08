import { describe, expect, it } from "vitest";
import type { ChordSegment } from "../playalong/types";
import { CHORD_MODEL_NOTE, chordNear, SHEET_NOTE, sheetChoice } from "./ChordTools";

const seg = (start: number, end: number, root: number): ChordSegment => ({ start, end, root, quality: "maj", label: "" });

describe("chord tools", () => {
  it("plays from a newly lined-up sheet only when it fits the song", () => {
    expect(sheetChoice(0.82)).toBe("sheet");
    expect(sheetChoice(0.5)).toBe("sheet");
    expect(sheetChoice(0.3)).toBe("audio");
  });

  it("fixes the chord under the playhead, or else the nearest one", () => {
    const chords = [seg(1, 3, 0), seg(3, 5, 7), seg(8, 10, 9)];
    expect(chordNear(chords, 4)?.root).toBe(7);
    expect(chordNear(chords, 3)?.root).toBe(7);
    expect(chordNear(chords, 0)?.root).toBe(0);
    expect(chordNear(chords, 6)?.root).toBe(7);
    expect(chordNear(chords, 7.5)?.root).toBe(9);
    expect(chordNear(chords, 60)?.root).toBe(9);
    expect(chordNear([], 2)).toBeNull();
  });

  it("names the download and the personal-use limit of the chord model", () => {
    expect(CHORD_MODEL_NOTE).toMatch(/28 MB/);
    expect(CHORD_MODEL_NOTE).toMatch(/MIT/);
    expect(CHORD_MODEL_NOTE).toMatch(/not licensed for commercial use/);
  });

  it("says where a pasted sheet is kept", () => {
    expect(SHEET_NOTE).toMatch(/on this computer/);
  });
});
