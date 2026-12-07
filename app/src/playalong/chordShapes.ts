// How to play each chord on a guitar in standard tuning (E A D G B E): one common shape per
// chord, the open shape where there is one, else the E-shape or A-shape barre. The engine finds
// major, minor and (since engine 0.3.0) power chords (engine/CONTRACT.md, "Play along"), so 36
// shapes cover every chord it can name. Written for this app from ordinary guitar practice; no chord library or chord
// sheet was copied (THIRD_PARTY_NOTICES.md).

/** Frets from the low E string to the high E string: -1 = not played, 0 = open. */
export type Frets = readonly [number, number, number, number, number, number];

export interface ChordShape {
  frets: Frets;
  /** The lowest fret drawn at the top of the diagram (1 = the nut is drawn). */
  baseFret: number;
  /** A finger laid across several strings at one fret, or null. */
  barre: { fret: number; from: number; to: number } | null;
}

const X = -1;
// Indexed by pitch class, C = 0.
const MAJOR: Frets[] = [
  [X, 3, 2, 0, 1, 0], // C
  [X, 4, 6, 6, 6, 4], // C# / Db
  [X, X, 0, 2, 3, 2], // D
  [X, 6, 8, 8, 8, 6], // D# / Eb
  [0, 2, 2, 1, 0, 0], // E
  [1, 3, 3, 2, 1, 1], // F
  [2, 4, 4, 3, 2, 2], // F# / Gb
  [3, 2, 0, 0, 0, 3], // G
  [4, 6, 6, 5, 4, 4], // G# / Ab
  [X, 0, 2, 2, 2, 0], // A
  [X, 1, 3, 3, 3, 1], // A# / Bb
  [X, 2, 4, 4, 4, 2], // B
];
const MINOR: Frets[] = [
  [X, 3, 5, 5, 4, 3], // Cm
  [X, 4, 6, 6, 5, 4], // C#m
  [X, X, 0, 2, 3, 1], // Dm
  [X, 6, 8, 8, 7, 6], // D#m / Ebm
  [0, 2, 2, 0, 0, 0], // Em
  [1, 3, 3, 1, 1, 1], // Fm
  [2, 4, 4, 2, 2, 2], // F#m
  [3, 5, 5, 3, 3, 3], // Gm
  [4, 6, 6, 4, 4, 4], // G#m
  [X, 0, 2, 2, 1, 0], // Am
  [X, 1, 3, 3, 2, 1], // A#m / Bbm
  [X, 2, 4, 4, 3, 2], // Bm
];
// Power chords: root, fifth and octave on three neighbouring strings, rooted on the low E
// string up to G#, on the A string from A (the open D5 on the D string).
const POWER: Frets[] = [
  [X, 3, 5, 5, X, X], // C5
  [X, 4, 6, 6, X, X], // C#5
  [X, X, 0, 2, 3, X], // D5
  [X, 6, 8, 8, X, X], // D#5
  [0, 2, 2, X, X, X], // E5
  [1, 3, 3, X, X, X], // F5
  [2, 4, 4, X, X, X], // F#5
  [3, 5, 5, X, X, X], // G5
  [4, 6, 6, X, X, X], // G#5
  [X, 0, 2, 2, X, X], // A5
  [X, 1, 3, 3, X, X], // A#5
  [X, 2, 4, 4, X, X], // B5
];

export type ChordQuality = "maj" | "min" | "5";

/** Frets shown in a diagram. */
export const DIAGRAM_FRETS = 4;

/**
 * The finger laid flat: the lowest fretted fret, held on the lowest string that plays it and on
 * the highest string, with no string between them open or muted.
 */
export function findBarre(frets: Frets): ChordShape["barre"] {
  const fretted = frets.filter((f) => f > 0);
  if (fretted.length === 0) return null;
  const low = Math.min(...fretted);
  const from = frets.indexOf(low);
  const to = frets.lastIndexOf(low);
  if (to - from < 2 || to !== 5) return null;
  for (let s = from; s <= to; s++) if (frets[s] < low) return null;
  return { fret: low, from, to };
}

/** The shape for a chord by pitch class (0 = C) and quality. */
export function chordShape(root: number, quality: ChordQuality): ChordShape {
  const frets = (quality === "min" ? MINOR : quality === "5" ? POWER : MAJOR)[((root % 12) + 12) % 12];
  const fretted = frets.filter((f) => f > 0);
  const top = Math.max(0, ...fretted);
  const baseFret = top <= DIAGRAM_FRETS ? 1 : Math.min(...fretted);
  return { frets, baseFret, barre: findBarre(frets) };
}

/** Pitch classes of the notes a shape plays (for the tests: the shape is the chord it names). */
export function shapePitchClasses(frets: Frets): number[] {
  const open = [4, 9, 2, 7, 11, 4]; // E A D G B E
  const pcs = new Set<number>();
  frets.forEach((f, s) => {
    if (f >= 0) pcs.add((open[s] + f) % 12);
  });
  return [...pcs].sort((a, b) => a - b);
}

/** The lowest note a shape plays, as a pitch class (the bass note). */
export function shapeBass(frets: Frets): number {
  const open = [4, 9, 2, 7, 11, 4];
  const s = frets.findIndex((f) => f >= 0);
  return (open[s] + frets[s]) % 12;
}
