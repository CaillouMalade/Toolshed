import { describe, expect, it } from "vitest";
import { applyEdits, chordLine, editLabel, isEdited, NO_EDITS, withEdit, withoutEdit } from "./chordEdits";
import type { ChordEdits, ChordSegment, ChordSheetResult, ChordsResult } from "./types";

const seg = (start: number, end: number, root: number | null, quality: ChordSegment["quality"], label: string): ChordSegment =>
  ({ start, end, root, quality, label });
const C_MAJOR = { tonic: "C", mode: "major" as const, label: "C major" };
const F_MAJOR = { tonic: "F", mode: "major" as const, label: "F major" };

const audio = {
  schema_version: 1, kind: "chords", key: C_MAJOR, spelling: "sharps", beats: [], tempo_bpm: 120, duration_s: 8, stems: [],
  chords: [seg(0, 2, 0, "maj", "C"), seg(2, 4, 9, "min", "Am"), seg(4, 6, 5, "maj", "F"), seg(6, 8, 7, "7", "G7")],
} as ChordsResult;
const sheet = {
  schema_version: 1, kind: "chord_sheet", capo: 0, shift: 0, fit: 0.8, sheet_chords: 2, placed: 2, key: F_MAJOR,
  spelling: "flats", beats: [], duration_s: 8, chords: [seg(0, 4, 10, "maj7", "Bbmaj7"), seg(4, 8, 3, "7", "Eb7/G")],
} as ChordSheetResult;

describe("the chord line", () => {
  it("is the audio's unless the user chose a sheet that exists", () => {
    expect(chordLine(audio, null, null)?.source).toBe("audio");
    expect(chordLine(audio, sheet, null)?.source).toBe("audio");
    const useSheet: ChordEdits = { ...NO_EDITS, use: "sheet" };
    const line = chordLine(audio, sheet, useSheet)!;
    expect(line.source).toBe("sheet");
    expect(line.chords.map((c) => c.label)).toEqual(["Bbmaj7", "Eb7/G"]);
    expect(line.key).toEqual(F_MAJOR);
    expect(chordLine(audio, null, useSheet)?.source).toBe("audio"); // the sheet was removed
    expect(chordLine(null, null, null)).toBeNull();
  });

  it("lays a fixed chord over the line, cutting what it covers", () => {
    const out = applyEdits(audio.chords, [{ start: 3, end: 5, root: 2, quality: "min", label: "Dm" }]);
    expect(out.map((c) => [c.start, c.end, c.label])).toEqual([[0, 2, "C"], [2, 3, "Am"], [3, 5, "Dm"], [5, 6, "F"], [6, 8, "G7"]]);
    expect(audio.chords[1].end).toBe(4); // the result it was given is untouched
  });

  it("keeps the edits when the chords are found again", () => {
    let edits = withEdit(null, audio.chords[1], 2, "min7", C_MAJOR);
    edits = withEdit(edits, audio.chords[3], 7, "maj", C_MAJOR);
    const again = { ...audio, chords: [seg(0, 4, 0, "maj", "C"), seg(4, 8, 5, "maj", "F")] };
    expect(chordLine(again, null, edits)!.chords.map((c) => c.label)).toEqual(["C", "Dm7", "F", "G"]);
    expect(chordLine(again, null, edits)!.edited).toBe(2);
  });

  it("changes, replaces and removes an edit of a span", () => {
    const one = withEdit(null, audio.chords[0], 0, "maj7", C_MAJOR);
    expect(one.edits).toEqual([{ start: 0, end: 2, root: 0, quality: "maj7", label: "Cmaj7" }]);
    const two = withEdit(one, audio.chords[0], 0, "sus4", C_MAJOR);
    expect(two.edits.map((e) => e.label)).toEqual(["Csus4"]);
    expect(isEdited(two, audio.chords[0])).toBe(true);
    expect(isEdited(two, audio.chords[1])).toBe(false);
    expect(withoutEdit(two, audio.chords[0]).edits).toEqual([]);
    expect(withEdit(two, audio.chords[0], 0, "maj", C_MAJOR, audio.chords[0]).edits).toEqual([]); // back to what was found
    expect(withEdit(null, audio.chords[0], null, null, C_MAJOR).edits[0].label).toBe("N");
  });

  it("spells a picked chord for the key", () => {
    expect(editLabel(10, "7", F_MAJOR)).toBe("Bb7");
    expect(editLabel(10, "7", C_MAJOR)).toBe("A#7");
    expect(editLabel(1, "hdim7", null)).toBe("C#m7b5");
  });
});
