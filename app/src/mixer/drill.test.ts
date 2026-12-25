import { describe, expect, it } from "vitest";
import { newDrill } from "../drills";
import { completePass, drillReducer, heardEnd, nextPass, passEnd, passesLeft, planPass, reached, runsOn, type Drill, type DrillRun } from "./drill";
import { countInClicks } from "./practice";

const drill = (over: Partial<Drill> = {}): Drill => ({ ...newDrill(2, 4, 1), ...over });
const beats = Array.from({ length: 20 }, (_, i) => i * 0.5);

describe("the ladder", () => {
  it("the usual one is exactly 28 passes, 0.70x to 1.00x, four at each speed", () => {
    let d = drill();
    const played: number[] = [];
    while (!reached(d)) {
      played.push(d.current_speed);
      d = completePass(d);
      expect(played.length).toBeLessThanOrEqual(28);
    }
    expect(played).toHaveLength(28);
    expect(played).toEqual([0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1].flatMap((s) => [s, s, s, s]));
    expect(d).toMatchObject({ current_speed: 1, passes_at_speed: 0, best_speed: 1 });
    // The loop goes on after it; nothing more is counted.
    expect(completePass(d)).toBe(d);
    expect(passesLeft(d)).toBe(Infinity);
  });

  it("the last step stops at the target, and the best speed is the last one completed", () => {
    let d = drill({ from_speed: 0.9, current_speed: 0.9, to_speed: 1, step: 0.07, passes_per_step: 1 });
    expect(d.best_speed).toBeNull();
    d = completePass(d);
    expect(d).toMatchObject({ current_speed: 0.97, best_speed: 0.9 });
    d = completePass(d);
    expect(d).toMatchObject({ current_speed: 1, best_speed: 0.97 });
    expect(nextPass(d)).toEqual({ speed: 1, passesAtSpeed: 0, done: true });
  });

  it("speeds stay decimals of a hundredth over the longest ladder", () => {
    let d = drill({ from_speed: 0.5, current_speed: 0.5, to_speed: 1.5, step: 0.01, passes_per_step: 1 });
    let passes = 0;
    for (; !reached(d); passes++) {
      expect(d.current_speed).toBe(Number(d.current_speed.toFixed(2)));
      d = completePass(d);
    }
    expect(passes).toBe(101);
  });
});

describe("planPass", () => {
  it("the music ends L / r later; the next starts after the corrector's delay and the count-in", () => {
    const d = drill({ current_speed: 0.8 });
    const first = planPass(d, beats, 10, 0.05);
    const lead = countInClicks(beats, 2, 0.8, 4)!.lead;
    expect(first.musicAt).toBeCloseTo(10 + lead, 12);
    expect(first.endsAt).toBeCloseTo(first.musicAt + 2 / 0.8, 12);
    expect(heardEnd(first)).toBeCloseTo(first.endsAt + 0.05, 12);
    const next = planPass(d, beats, heardEnd(first), 0.05);
    expect(next.musicAt).toBeCloseTo(first.endsAt + 0.05 + lead, 12);
  });

  it("the clicks go around the corrector, so they wait for its delay: a beat apart, up to the music", () => {
    const plan = planPass(drill({ current_speed: 0.5 }), beats, 0, 0.06);
    expect(plan.clicksAt).toHaveLength(4);
    plan.clicksAt.forEach((at, i) => expect(at).toBeCloseTo(plan.musicAt + 0.06 - (4 - i), 9));
  });

  it("without beats: the silence asked for, and no click", () => {
    expect(planPass(drill(), [], 3, 0, { gap: 0.5 })).toMatchObject({ musicAt: 3.5, clicksAt: [] });
    expect(planPass(drill(), [], 3, 0)).toMatchObject({ musicAt: 3 });
    expect(runsOn(drill(), [])).toBe(true);
    expect(runsOn(drill(), beats)).toBe(false);
    expect(runsOn(drill({ count_in: "on_step" }), beats)).toBe(true);
  });

  it("from part-way, and several times round", () => {
    const d = drill({ current_speed: 1 });
    const plan = planPass(d, [], 0, 0, { offset: 3, passes: 3 });
    expect(passEnd(d, plan, 1)).toBeCloseTo(1, 12);
    expect(plan.endsAt).toBeCloseTo(5, 12);
  });
});

describe("drillReducer", () => {
  const start = drillReducer({ phase: "idle", drill: drill() }, { type: "start", drill: drill() });
  const then = (run: DrillRun, ...types: ("count" | "music" | "pass" | "pause" | "stop")[]) => types.reduce((r, type) => drillReducer(r, { type }), run);

  it("counts, plays, counts a pass, and goes back to counting", () => {
    expect(then(start, "count").phase).toBe("counting");
    expect(then(start, "count", "music").phase).toBe("playing");
    expect(then(start, "count", "music", "pass").drill.passes_at_speed).toBe(1);
  });

  it("a pass that ends while paused or stopped is not one", () => {
    const paused = then(start, "count", "music", "pause");
    expect(then(paused, "pass")).toBe(paused);
    const stopped = then(start, "count", "stop");
    expect(stopped.phase).toBe("idle");
    expect(then(stopped, "pass")).toBe(stopped);
  });

  it("is done at the target, and stays done", () => {
    let run = then(start, "music");
    for (let i = 0; i < 28; i++) run = then(run, "pass");
    expect(run.phase).toBe("done");
    expect(then(run, "count").phase).toBe("done");
    expect(then(run, "pass")).toBe(run);
  });
});
