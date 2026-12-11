import { describe, expect, it } from "vitest";
import { type TunerReading } from "./pitch";
import { nearestString, readTuning, spell, TUNINGS, tuningById } from "./tunings";

const reading = (midi: number, cents: number, inTune = Math.abs(cents) <= 5): TunerReading => ({ midi, name: "", octave: 0, cents, inTune, held: false, hz: 440 * 2 ** ((midi + cents / 100 - 69) / 12) });
const by = (id: string) => tuningById(id);

describe("tunings (proto-tuner)", () => {
  it("has chromatic and the four string sets, lowest string first", () => {
    expect(TUNINGS.map((t) => [t.label, t.strings.map((m) => `${spell(m, t.flats).name}${spell(m, t.flats).octave}`).join(" ")])).toEqual([
      ["Chromatic", ""],
      ["Guitar", "E2 A2 D3 G3 B3 E4"],
      ["Drop D", "D2 A2 D3 G3 B3 E4"],
      ["Half-step down", "E♭2 A♭2 D♭3 G♭3 B♭3 E♭4"],
      ["Bass", "E1 A1 D2 G2"],
    ]);
    expect(TUNINGS.filter((t) => t.minHz < 38).map((t) => t.id)).toEqual(["bass"]); // only the bass reaches down to B0
    expect(tuningById("nonsense").id).toBe("chromatic");
    expect(tuningById(null).id).toBe("chromatic");
  });

  it("finds no string in chromatic", () => {
    expect(nearestString(by("chromatic"), reading(40, 3))).toBeNull();
  });

  it("finds the nearest string and the cents from it, past 50 when far", () => {
    expect(nearestString(by("guitar"), reading(40, -12))).toEqual({ index: 0, midi: 40, cents: -12, inTune: false });
    expect(nearestString(by("guitar"), reading(40, 3))).toEqual({ index: 0, midi: 40, cents: 3, inTune: true });
    // D2 on a standard guitar: the low E, two semitones flat.
    expect(nearestString(by("guitar"), reading(38, 0))).toEqual({ index: 0, midi: 40, cents: -200, inTune: false });
    // The same D2 in drop D: on the string, in tune.
    expect(nearestString(by("drop-d"), reading(38, 2))).toEqual({ index: 0, midi: 38, cents: 2, inTune: true });
    // Tuning the low E down to D: E2 is the D string, 200 cents sharp.
    expect(nearestString(by("drop-d"), reading(40, 0))!.cents).toBe(200);
    // B3 a little flat on a half-step-down guitar: the B♭ string, sharp.
    expect(nearestString(by("half-down"), reading(59, -10))).toMatchObject({ index: 4, midi: 58, cents: 90 });
    expect(nearestString(by("bass"), reading(33, -4))).toEqual({ index: 1, midi: 33, cents: -4, inTune: true });
    // A 5-string's B0 on a 4-string bass: the low E, far flat.
    expect(nearestString(by("bass"), reading(23, 0))).toMatchObject({ index: 0, cents: -500 });
  });

  it("takes the lower string on a tie, and is not in tune on a neighbouring note", () => {
    expect(nearestString(by("guitar"), reading(57, 0))!.index).toBe(3); // A3: G3 and B3 both 200 away
    expect(nearestString(by("guitar"), reading(41, -50, false))).toMatchObject({ index: 0, cents: 50, inTune: false });
  });

  it("falls back to chromatic when the storage cannot be read", () => {
    expect(readTuning().id).toBe("chromatic"); // no window in these tests
  });
});
