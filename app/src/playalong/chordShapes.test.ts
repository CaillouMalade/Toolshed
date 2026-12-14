import { describe, expect, it } from "vitest";
import { type ChordQuality, chordShape, withBass, DIAGRAM_FRETS, findBarre, INTERVALS, shapeBass, shapePitchClasses } from "./chordShapes";

const QUALITIES = Object.keys(INTERVALS) as ChordQuality[];

const triad = (root: number, minor: boolean) => [root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12].sort((a, b) => a - b);

describe("chord shapes", () => {
  it("every shape plays exactly the notes of its chord, with the root in the bass", () => {
    for (let root = 0; root < 12; root++) {
      for (const quality of ["maj", "min"] as const) {
        const { frets } = chordShape(root, quality);
        expect(shapePitchClasses(frets), `${root} ${quality}`).toEqual(triad(root, quality === "min"));
        expect(shapeBass(frets), `${root} ${quality}`).toBe(root);
      }
    }
  });

  it("every power chord plays its root and fifth only, the root in the bass, on three strings", () => {
    for (let root = 0; root < 12; root++) {
      const { frets, barre } = chordShape(root, "5");
      expect(shapePitchClasses(frets), `${root}5`).toEqual([root, (root + 7) % 12].sort((a, b) => a - b));
      expect(shapeBass(frets), `${root}5`).toBe(root);
      expect(frets.filter((f) => f >= 0)).toHaveLength(3);
      expect(barre).toBeNull();
    }
  });

  it("every other chord plays only its own notes, with its root in the bass and its third and seventh", () => {
    for (let root = 0; root < 12; root++) {
      for (const quality of QUALITIES) {
        const { frets } = chordShape(root, quality);
        const tones = INTERVALS[quality].map((i) => (root + i) % 12);
        const played = shapePitchClasses(frets);
        expect(played.every((pc) => tones.includes(pc)), `${root} ${quality} plays ${played}`).toBe(true);
        expect(shapeBass(frets), `${root} ${quality}`).toBe(root);
        // Every note but the fifth is there (a seventh chord may leave the fifth out, as C7 does).
        const needed = tones.filter((_, i) => !(INTERVALS[quality][i] === 7 && tones.length > 3));
        for (const pc of needed) expect(played, `${root} ${quality} lacks ${pc}`).toContain(pc);
      }
    }
  });

  it("fits every shape in the diagram's frets", () => {
    for (let root = 0; root < 12; root++) {
      for (const quality of QUALITIES) {
        const { frets, baseFret } = chordShape(root, quality);
        for (const f of frets) if (f > 0) expect(f - baseFret).toBeLessThan(DIAGRAM_FRETS);
      }
    }
  });

  it("finds the barre of a barre chord and none in an open one", () => {
    expect(chordShape(5, "maj").barre).toEqual({ fret: 1, from: 0, to: 5 }); // F
    expect(chordShape(10, "maj").barre).toEqual({ fret: 1, from: 1, to: 5 }); // Bb
    expect(chordShape(0, "maj").barre).toBeNull(); // C
    expect(chordShape(4, "min").barre).toBeNull(); // Em
    expect(chordShape(9, "min").barre).toBeNull(); // Am: the 1 is on one string only
    expect(findBarre([-1, -1, -1, -1, -1, -1])).toBeNull();
  });

  it("starts the diagram at the nut for open chords and at the barre higher up", () => {
    expect(chordShape(7, "maj").baseFret).toBe(1); // G
    expect(chordShape(3, "maj").baseFret).toBe(6); // Eb, barre at the 6th fret
    expect(chordShape(1, "min").baseFret).toBe(4); // C#m
  });
});

it("uses the indicated bass on slash chords after shifting", () => {
  for (const [root, bass] of [[0, 4], [2, 6], [0, -8]]) {
    const shape = withBass(chordShape(root, "maj"), bass)!;
    expect(shapeBass(shape.frets)).toBe((bass + 12) % 12);
    expect(shapePitchClasses(shape.frets)).toEqual(shapePitchClasses(chordShape(root, "maj").frets));
  }
});
