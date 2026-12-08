import { describe, expect, it } from "vitest";
import { capoWords, CAPO_MAX, clampCapo, shapeShift } from "./capo";
import { chordName, keyName } from "./timeline";
import type { KeyInfo } from "./types";

const chord = (root: number, quality: "maj" | "min" | "5", label: string) => ({ root, quality, label });
const E_MAJOR = { tonic: "E", mode: "major", label: "E major" } as KeyInfo;
const A_MINOR = { tonic: "A", mode: "minor", label: "A minor" } as KeyInfo;
const shape = (c: ReturnType<typeof chord>, transpose: number, capo: number, key: KeyInfo) => chordName(c, shapeShift(transpose, capo), key);

describe("the capo", () => {
  it("stays on the frets it offers", () => {
    expect(clampCapo(-2)).toBe(0);
    expect(clampCapo(4.4)).toBe(4);
    expect(clampCapo(30)).toBe(CAPO_MAX);
    expect(clampCapo(Number.NaN)).toBe(0);
    expect(CAPO_MAX).toBe(9);
  });

  it("says where it is", () => {
    expect(capoWords(0)).toBe("none");
    expect(capoWords(1)).toBe("1st fret");
    expect(capoWords(2)).toBe("2nd fret");
    expect(capoWords(3)).toBe("3rd fret");
    expect(capoWords(4)).toBe("4th fret");
    expect(capoWords(9)).toBe("9th fret");
  });

  it("shows the shapes N semitones below the chords heard", () => {
    // E major, capo 4: the shapes of C major.
    expect(shape(chord(4, "maj", "E"), 0, 4, E_MAJOR)).toBe("C");
    expect(shape(chord(9, "maj", "A"), 0, 4, E_MAJOR)).toBe("F");
    expect(shape(chord(1, "min", "C#m"), 0, 4, E_MAJOR)).toBe("Am");
    expect(shape(chord(11, "5", "B5"), 0, 4, E_MAJOR)).toBe("G5");
    expect(keyName(E_MAJOR, shapeShift(0, 4))).toBe("C major");
    // No capo, no transpose: the engine's own names.
    expect(shape(chord(4, "maj", "E"), 0, 0, E_MAJOR)).toBe("E");
  });

  it("composes with the mixer's transpose: up 2 then capo 2 is the original shapes", () => {
    expect(shape(chord(4, "maj", "E"), 2, 0, E_MAJOR)).toBe("F#");
    expect(shape(chord(4, "maj", "E"), 2, 2, E_MAJOR)).toBe("E");
    expect(shape(chord(1, "min", "C#m"), 2, 2, E_MAJOR)).toBe("C#m");
    // Down 1 and capo 3: four semitones below, E becomes C.
    expect(shape(chord(4, "maj", "E"), -1, 3, E_MAJOR)).toBe("C");
    expect(shapeShift(-1, 3)).toBe(-4);
  });

  it("spells the shapes for the key they are in, with flats where that key has them", () => {
    // E major, capo 3: the shapes are in C# major, written Db major (5 flats, not 7 sharps).
    expect(keyName(E_MAJOR, shapeShift(0, 3))).toBe("Db major");
    expect(shape(chord(4, "maj", "E"), 0, 3, E_MAJOR)).toBe("Db");
    expect(shape(chord(11, "maj", "B"), 0, 3, E_MAJOR)).toBe("Ab");
    // A minor, capo 3: F# minor, with sharps.
    expect(keyName(A_MINOR, shapeShift(0, 3))).toBe("F# minor");
    expect(shape(chord(4, "min", "Em"), 0, 3, A_MINOR)).toBe("C#m");
    // A minor, capo 2: G minor, with flats.
    expect(shape(chord(0, "maj", "C"), 0, 2, A_MINOR)).toBe("Bb");
  });
});
