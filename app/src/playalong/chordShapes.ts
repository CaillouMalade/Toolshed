// How to play each chord on a guitar in standard tuning (E A D G B E): one common shape per
// chord, the open shape where there is one, else the E-shape or A-shape barre. The engine names
// major, minor and seventh chords (power chords before chords v2); a pasted chord sheet can
// also hold sus, diminished, augmented and sixth chords (engine/CONTRACT.md, "Play along"):
// those get one movable shape rooted on the A string. Written for this app from ordinary guitar
// practice; no chord library or chord sheet was copied (THIRD_PARTY_NOTICES.md).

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

const DOMINANT7: Frets[] = [
  [X, 3, 2, 3, 1, 0], // C7
  [X, 4, 6, 4, 6, 4], // C#7
  [X, X, 0, 2, 1, 2], // D7
  [X, 6, 8, 6, 8, 6], // Eb7
  [0, 2, 0, 1, 0, 0], // E7
  [1, 3, 1, 2, 1, 1], // F7
  [2, 4, 2, 3, 2, 2], // F#7
  [3, 2, 0, 0, 0, 1], // G7
  [4, 6, 4, 5, 4, 4], // G#7
  [X, 0, 2, 0, 2, 0], // A7
  [X, 1, 3, 1, 3, 1], // Bb7
  [X, 2, 1, 2, 0, 2], // B7
];
const MAJOR7: Frets[] = [
  [X, 3, 2, 0, 0, 0], // Cmaj7
  [X, 4, 6, 5, 6, 4], // C#maj7
  [X, X, 0, 2, 2, 2], // Dmaj7
  [X, 6, 8, 7, 8, 6], // Ebmaj7
  [0, 2, 1, 1, 0, 0], // Emaj7
  [X, X, 3, 2, 1, 0], // Fmaj7
  [2, X, 3, 3, 2, X], // F#maj7
  [3, X, 4, 4, 3, X], // Gmaj7
  [4, X, 5, 5, 4, X], // G#maj7
  [X, 0, 2, 1, 2, 0], // Amaj7
  [X, 1, 3, 2, 3, 1], // Bbmaj7
  [X, 2, 4, 3, 4, 2], // Bmaj7
];
const MINOR7: Frets[] = [
  [X, 3, 5, 3, 4, 3], // Cm7
  [X, 4, 6, 4, 5, 4], // C#m7
  [X, X, 0, 2, 1, 1], // Dm7
  [X, 6, 8, 6, 7, 6], // Ebm7
  [0, 2, 0, 0, 0, 0], // Em7
  [1, 3, 1, 1, 1, 1], // Fm7
  [2, 4, 2, 2, 2, 2], // F#m7
  [3, 5, 3, 3, 3, 3], // Gm7
  [4, 6, 4, 4, 4, 4], // G#m7
  [X, 0, 2, 0, 1, 0], // Am7
  [X, 1, 3, 1, 2, 1], // Bbm7
  [X, 2, 0, 2, 0, 2], // Bm7
];
// The rarer chords: one movable shape each, root on the A string at fret f (the open A shape
// at f = 0), as offsets from f for the A, D, G, B and high E strings (null: not played).
const ON_A: Record<string, readonly (number | null)[]> = {
  sus2: [0, 2, 2, 0, 0],
  sus4: [0, 2, 2, 3, 0],
  dim: [0, 1, 2, 1, null],
  aug: [0, 3, 2, 2, null],
  maj6: [0, 2, 2, 2, 2],
  min6: [0, 2, 2, 1, 2],
  dim7: [0, 1, 2, 1, 2],
  hdim7: [0, 1, 0, 1, null],
  minmaj7: [0, 2, 1, 1, 0],
};

export type ChordQuality =
  | "maj" | "min" | "5" | "7" | "maj7" | "min7" | "sus2" | "sus4" | "dim" | "aug" | "maj6" | "min6" | "dim7"
  | "hdim7" | "minmaj7";

/** The notes of each quality above its root, in semitones (as the engine's chords.INTERVALS). */
export const INTERVALS: Record<ChordQuality, readonly number[]> = {
  maj: [0, 4, 7], min: [0, 3, 7], "5": [0, 7], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10],
  sus2: [0, 2, 7], sus4: [0, 5, 7], dim: [0, 3, 6], aug: [0, 4, 8], maj6: [0, 4, 7, 9], min6: [0, 3, 7, 9],
  dim7: [0, 3, 6, 9], hdim7: [0, 3, 6, 10], minmaj7: [0, 3, 7, 11],
};

function fretsFor(root: number, quality: ChordQuality): Frets {
  const pc = ((root % 12) + 12) % 12;
  const table: Partial<Record<ChordQuality, Frets[]>> = {
    maj: MAJOR, min: MINOR, "5": POWER, "7": DOMINANT7, maj7: MAJOR7, min7: MINOR7,
  };
  const fixed = table[quality];
  if (fixed) return fixed[pc];
  const offsets = ON_A[quality] ?? ON_A.sus4;
  const f = (pc - 9 + 12) % 12;
  return [X, ...offsets.map((o) => (o === null ? X : f + o))] as unknown as Frets;
}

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
  return diagram(fretsFor(root, quality));
}

function diagram(frets: Frets): ChordShape {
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

/** Keep the chord tones and change just the bottom of the shape for a slash bass. */
export function withBass(base: ChordShape, bass: number): ChordShape | null {
  const pc = ((bass % 12) + 12) % 12;
  if (shapeBass(base.frets) === pc) return base;
  const tuning = [40, 45, 50, 55, 59, 64];
  const tones = shapePitchClasses(base.frets);
  for (let s = 0; s < 3; s++) {
    for (let f = (pc + 120 - tuning[s]) % 12; f <= 15; f += 12) {
      const frets = base.frets.map((n, i) => i < s ? X : i === s ? f : n) as unknown as Frets;
      if (frets.some((n, i) => i > s && n >= 0 && tuning[i] + n <= tuning[s] + f)) continue;
      const held = frets.filter(n => n > 0);
      if (Math.max(...held) - Math.min(...held) >= DIAGRAM_FRETS) continue;
      const played = shapePitchClasses(frets);
      if (!tones.every(t => played.includes(t))) continue;
      const shape = diagram(frets);
      const fingers = held.filter(n => n !== shape.barre?.fret).length + (shape.barre ? 1 : 0);
      if (fingers <= 4) return shape;
    }
  }
  return null;
}
