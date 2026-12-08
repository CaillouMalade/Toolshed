// The capo (v0.4.1): with a capo on fret N, the chords are played with the shapes of chords N
// semitones lower. It changes what Play along shows, never the sound: every chord name and
// diagram is moved down by the capo, after the mixer's transpose has moved them up or down.
// Saved per track (the run folder's name) in this computer's storage.

/** The highest fret offered: past it the frets are too short to play shapes on most guitars. */
export const CAPO_MAX = 9;

export function clampCapo(fret: number): number {
  if (!Number.isFinite(fret)) return 0;
  return Math.min(CAPO_MAX, Math.max(0, Math.round(fret)));
}

/**
 * How far the shapes are from the chords as written: the transpose moves the sound (and so the
 * chords heard), the capo then takes its frets off the shapes.
 */
export function shapeShift(transpose: number, capo: number): number {
  return transpose - clampCapo(capo);
}

const ORDINAL = new Intl.PluralRules("en", { type: "ordinal" });
const SUFFIX: Record<string, string> = { one: "st", two: "nd", few: "rd", other: "th" };

/** "none", "1st fret", "2nd fret", "3rd fret", "4th fret"... */
export function capoWords(fret: number): string {
  const n = clampCapo(fret);
  return n === 0 ? "none" : `${n}${SUFFIX[ORDINAL.select(n)] ?? "th"} fret`;
}

const key = (runDir: string) => {
  const id = runDir.split(/[\/]/).filter(Boolean).pop() ?? runDir;
  return `musicEncoder.capo.${id}`;
};

/** The capo saved for this track, 0 when none. */
export function readCapo(runDir: string): number {
  try {
    return clampCapo(Number(window.localStorage.getItem(key(runDir)) ?? 0));
  } catch {
    return 0;
  }
}

export function writeCapo(runDir: string, fret: number): void {
  try {
    if (fret === 0) window.localStorage.removeItem(key(runDir));
    else window.localStorage.setItem(key(runDir), String(fret));
  } catch {
    // Not kept: the capo lasts while the track is open.
  }
}
