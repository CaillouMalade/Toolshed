// Tunings for the tuner (proto-tuner, 2026-12-09): chromatic, or one of nine string sets, where
// the tuner also says which string the note is closest to and how far it is from that string.
// No Web Audio and no React here, so the tests run it as it is.

import { BASS_MIN_HZ, MIN_HZ, type TunerReading } from "./pitch.ts";

export type TuningId = "chromatic" | "guitar" | "drop-d" | "half-down" | "dadgad" | "open-d" | "open-e" | "open-g" | "open-c" | "bass";

export interface Tuning {
  id: TuningId;
  /** What the select shows. */
  label: string;
  /** The strings as MIDI notes, lowest first; empty for chromatic. */
  strings: number[];
  /** Spelled with flats (E♭ A♭ ...), as players write half-step-down. */
  flats: boolean;
  /** The lowest frequency the detector looks for: down to a 5-string's B0 only for the bass. */
  minHz: number;
}

export const TUNINGS: Tuning[] = [
  { id: "chromatic", label: "Chromatic", strings: [], flats: false, minHz: MIN_HZ },
  { id: "guitar", label: "Guitar", strings: [40, 45, 50, 55, 59, 64], flats: false, minHz: MIN_HZ }, // E2 A2 D3 G3 B3 E4
  { id: "drop-d", label: "Drop D", strings: [38, 45, 50, 55, 59, 64], flats: false, minHz: MIN_HZ }, // D2 A2 D3 G3 B3 E4
  { id: "half-down", label: "Half-step down", strings: [39, 44, 49, 54, 58, 63], flats: true, minHz: MIN_HZ }, // E♭2 A♭2 D♭3 G♭3 B♭3 E♭4
  // Open and modal tunings (utilities-v2, 2026-12-11): each string retuned from standard, so the
  // lowest is still around D2 (C2 for open C, the lowest the tuner meets on a guitar, 65.4 Hz).
  { id: "dadgad", label: "DADGAD", strings: [38, 45, 50, 55, 57, 62], flats: false, minHz: MIN_HZ }, // D2 A2 D3 G3 A3 D4
  { id: "open-d", label: "Open D", strings: [38, 45, 50, 54, 57, 62], flats: false, minHz: MIN_HZ }, // D2 A2 D3 F♯3 A3 D4
  { id: "open-e", label: "Open E", strings: [40, 47, 52, 56, 59, 64], flats: false, minHz: MIN_HZ }, // E2 B2 E3 G♯3 B3 E4
  { id: "open-g", label: "Open G", strings: [38, 43, 50, 55, 59, 62], flats: false, minHz: MIN_HZ }, // D2 G2 D3 G3 B3 D4
  { id: "open-c", label: "Open C", strings: [36, 43, 48, 55, 60, 64], flats: false, minHz: MIN_HZ }, // C2 G2 C3 G3 C4 E4
  { id: "bass", label: "Bass", strings: [28, 33, 38, 43], flats: false, minHz: BASS_MIN_HZ }, // E1 A1 D2 G2; reads a 5-string's B0 too
];

export function tuningById(id: string | null | undefined): Tuning {
  return TUNINGS.find((t) => t.id === id) ?? TUNINGS[0];
}

const SHARPS = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const FLATS = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];

/** "E♭" and 2 for MIDI 39 with flats; "D♯" and 2 without. */
export function spell(midi: number, flats: boolean): { name: string; octave: number } {
  const n = Math.round(midi);
  return { name: (flats ? FLATS : SHARPS)[((n % 12) + 12) % 12], octave: Math.floor(n / 12) - 1 };
}

export interface StringReading {
  /** Which string, 0 for the lowest. */
  index: number;
  /** The string's note, as MIDI. */
  midi: number;
  /** How far the note is from that string, in whole cents (can pass ±50: a string two semitones flat is −200). */
  cents: number;
  /** On that very string's note and in tune (the tracker's in-tune band, 5 cents). */
  inTune: boolean;
}

/**
 * The string a reading is closest to, and how far from it. The reading's note and its
 * (smoothed, whole) cents give where the sound is; on a tie the lower string.
 */
export function nearestString(tuning: Tuning, reading: TunerReading): StringReading | null {
  if (tuning.strings.length === 0) return null;
  const at = reading.midi * 100 + reading.cents;
  let index = 0;
  for (let i = 1; i < tuning.strings.length; i++) if (Math.abs(tuning.strings[i] * 100 - at) < Math.abs(tuning.strings[index] * 100 - at)) index = i;
  const midi = tuning.strings[index];
  return { index, midi, cents: Math.round(at - midi * 100), inTune: reading.midi === midi && reading.inTune };
}

const KEY = "musicEncoder.tunerTuning";

/** The tuning last chosen; chromatic when none was, or the storage cannot be read. */
export function readTuning(): Tuning {
  try {
    return tuningById(window.localStorage.getItem(KEY));
  } catch {
    return TUNINGS[0];
  }
}

export function writeTuning(id: TuningId): void {
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    // Not kept: the choice lasts until the app is closed.
  }
}
