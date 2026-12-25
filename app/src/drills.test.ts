import { describe, expect, it } from "vitest";
import { continuedFrom, drillFor, MAX_DRILLS, newDrill, putDrill, restarted, started, toDrillsFile, validDrills, withSettings } from "./drills";
import { completePass, type Drill } from "./mixer/drill";

const drill = (over: Partial<Drill> = {}): Drill => ({ ...newDrill(72.4, 84.1, 1), ...over });
const file = (over: Record<string, unknown> = {}) => ({ ...toDrillsFile([drill()]), ...over });

describe("a new ladder", () => {
  it("from 0.70x to 1.00x, or from the speed of a loop kept slower", () => {
    expect(drill()).toMatchObject({ id: "d1", from_speed: 0.7, to_speed: 1, step: 0.05, passes_per_step: 4, count_in: "every_pass", current_speed: 0.7, passes_at_speed: 0, best_speed: null });
    expect(newDrill(1, 2, 0.62)).toMatchObject({ from_speed: 0.62, current_speed: 0.62 });
    expect(newDrill(1, 2, 1.2).from_speed).toBe(0.7);
    expect(newDrill(1, 2, 1, [drill(), drill({ id: "d3" })]).id).toBe("d2");
  });
});

describe("validDrills", () => {
  it("takes what the app writes, and keeps fields it does not know", () => {
    const raw = file({ drills: [{ ...drill(), note: "later" }] });
    expect(validDrills(JSON.parse(JSON.stringify(raw)))).toEqual(raw);
    expect(validDrills(toDrillsFile([]))).toEqual({ schema_version: 1, kind: "drills", drills: [] });
  });

  it("refuses another kind, a newer version and every value outside its range", () => {
    for (const bad of [null, [], "x", file({ schema_version: 2 }), file({ kind: "practice" }), file({ drills: {} })]) expect(validDrills(bad)).toBeNull();
    const wrong: Record<string, unknown>[] = [
      { id: "" },
      { id: 3 },
      { start: -1 },
      { end: 72.5 },
      { start: "72" },
      { from_speed: 0.4, current_speed: 0.4 },
      { to_speed: 1.6 },
      { current_speed: 0.6 },
      { current_speed: 1.1 },
      { step: 0 },
      { step: 0.3 },
      { passes_per_step: 0 },
      { passes_per_step: 17 },
      { passes_per_step: 2.5 },
      { passes_at_speed: 4 },
      { passes_at_speed: -1 },
      { count_in: "never" },
      { best_speed: 2 },
      { best_speed: undefined },
      { updated_utc: 5 },
      { step: Number.NaN },
    ];
    for (const w of wrong) expect(validDrills(file({ drills: [{ ...drill(), ...w }] })), JSON.stringify(w)).toBeNull();
  });

  it("at most twelve, each with its own id", () => {
    const many = (n: number) => file({ drills: Array.from({ length: n }, (_, i) => drill({ id: `d${i}`, start: i * 10, end: i * 10 + 5 })) });
    expect(validDrills(many(12))).not.toBeNull();
    expect(validDrills(many(13))).toBeNull();
    expect(validDrills(file({ drills: [drill(), drill({ start: 1, end: 2 })] }))).toBeNull();
  });
});

describe("the ladder's settings", () => {
  it("one end follows the other, and where it stands stays inside", () => {
    expect(withSettings(drill(), { from_speed: 1.1 })).toMatchObject({ from_speed: 1.1, to_speed: 1.1, current_speed: 1.1 });
    expect(withSettings(drill(), { to_speed: 0.6 })).toMatchObject({ from_speed: 0.6, to_speed: 0.6, current_speed: 0.6 });
    expect(withSettings(drill({ current_speed: 0.8, passes_at_speed: 2 }), { from_speed: 0.75 })).toMatchObject({ current_speed: 0.8, passes_at_speed: 2 });
    expect(withSettings(drill({ passes_at_speed: 3 }), { passes_per_step: 2 }).passes_at_speed).toBe(0);
    expect(validDrills(file({ drills: [withSettings(drill({ passes_at_speed: 3 }), { passes_per_step: 1 })] }))).not.toBeNull();
  });

  it("a higher target after the end goes on from the next speed", () => {
    expect(withSettings(drill({ current_speed: 1, best_speed: 1 }), { to_speed: 1.2 })).toMatchObject({ current_speed: 1.05, best_speed: 1 });
  });

  it("start again, and carry on from a speed set by hand", () => {
    const d = drill({ current_speed: 0.85, passes_at_speed: 2, best_speed: 0.8 });
    expect(started(d)).toBe(true);
    expect(restarted(d)).toMatchObject({ current_speed: 0.7, passes_at_speed: 0, best_speed: null });
    expect(started(restarted(d))).toBe(false);
    expect(continuedFrom(d, 0.6)).toMatchObject({ from_speed: 0.6, current_speed: 0.6, passes_at_speed: 0 });
    expect(continuedFrom(d, 1.2)).toMatchObject({ to_speed: 1.2, current_speed: 1.2 });
    // A set begun again at the target after it was reached can still be completed.
    expect(completePass(continuedFrom(d, 0.9)).passes_at_speed).toBe(1);
  });
});

describe("the list", () => {
  it("finds a loop's ladder within a tenth of a second, and replaces it by id", () => {
    const list = [drill(), drill({ id: "d2", start: 5, end: 9 })];
    expect(drillFor(list, 72.45, 84.02)?.id).toBe("d1");
    expect(drillFor(list, 72.6, 84.1)).toBeNull();
    expect(drillFor(list, null, 84.1)).toBeNull();
    expect(putDrill(list, drill({ current_speed: 0.8 }), [])[0].current_speed).toBe(0.8);
    expect(putDrill(list, drill({ id: "d3", start: 20, end: 24 }), [])).toHaveLength(3);
  });

  it("full: a ladder whose loop is gone makes room, one that is kept never does", () => {
    const list = Array.from({ length: MAX_DRILLS }, (_, i) => drill({ id: `d${i}`, start: i * 10, end: i * 10 + 5 }));
    const loops = list.map((d) => ({ start: d.start, end: d.end, speed: 1 }));
    const more = drill({ id: "new", start: 500, end: 510 });
    expect(putDrill(list, more, loops)).toEqual(list);
    const after = putDrill(list, more, loops.slice(1));
    expect(after).toHaveLength(MAX_DRILLS);
    expect(after.map((d) => d.id)).not.toContain("d0");
    expect(after.at(-1)?.id).toBe("new");
  });
});
