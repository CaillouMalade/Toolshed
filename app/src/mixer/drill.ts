// "Build up speed": a speed ladder over one A-B loop. Pure: no audio, no timers. What a pass is
// worth, when the next one starts and where its count-in falls are worked out here;
// audioEngine.ts plays the plans, drills.ts says what is kept. Reasons: docs/justification/app.md
// section 54.

import { countInClicks } from "./practice";

export type CountInMode = "every_pass" | "on_step";

/** One ladder, as `drills.json` keeps it. */
export interface Drill {
  id: string;
  start: number;
  end: number;
  from_speed: number;
  to_speed: number;
  step: number;
  passes_per_step: number;
  count_in: CountInMode;
  current_speed: number;
  passes_at_speed: number;
  /** The last speed whose full set of passes was completed. */
  best_speed: number | null;
  updated_utc: string;
}

export type DrillPhase = "idle" | "counting" | "playing" | "paused" | "done";

/** Speeds closer than this are the same speed (they are decimals added up). */
const SAME_SPEED = 1e-6;
/** Without beats there is nothing to count: this much silence stands for it at a speed change. */
export const SPEED_GAP_S = 0.5;
/** Beats in a bar when the track has no time signature. */
export const DEFAULT_COUNT = 4;

/** The set at the last speed is complete: the loop goes on, nothing more is counted. */
export function reached(d: Drill): boolean {
  return d.current_speed >= d.to_speed - SAME_SPEED && d.best_speed !== null && d.best_speed >= d.to_speed - SAME_SPEED;
}

/** Where the ladder stands once the pass being played is complete. */
export function nextPass(d: Drill): { speed: number; passesAtSpeed: number; done: boolean } {
  if (reached(d)) return { speed: d.current_speed, passesAtSpeed: 0, done: true };
  if (d.passes_at_speed + 1 < d.passes_per_step) return { speed: d.current_speed, passesAtSpeed: d.passes_at_speed + 1, done: false };
  if (d.current_speed >= d.to_speed - SAME_SPEED) return { speed: d.current_speed, passesAtSpeed: 0, done: true };
  return { speed: Math.min(d.to_speed, Math.round((d.current_speed + d.step) * 100) / 100), passesAtSpeed: 0, done: false };
}

/** The ladder after one more complete pass. */
export function completePass(d: Drill): Drill {
  if (reached(d)) return d;
  const next = nextPass(d);
  const setDone = d.passes_at_speed + 1 >= d.passes_per_step;
  return { ...d, current_speed: next.speed, passes_at_speed: next.passesAtSpeed, best_speed: setDone ? d.current_speed : d.best_speed };
}

/** Passes left at this speed (no end once the ladder is). */
export function passesLeft(d: Drill): number {
  return reached(d) ? Infinity : d.passes_per_step - d.passes_at_speed;
}

/** The passes at one speed run on without a stop: asked for, or nothing to count in with. */
export function runsOn(d: Drill, beats: readonly number[]): boolean {
  return d.count_in === "on_step" || beats.length < 2;
}

/** One scheduled pass, or a run of `passes` without a stop. AudioContext seconds. */
export interface PassPlan {
  token: number;
  /** 1 for the first pass at its speed. */
  pass: number;
  speed: number;
  clicksAt: number[];
  musicAt: number;
  endsAt: number;
  /** Times round the loop, the first one perhaps from part-way. */
  passes: number;
  /** Track seconds the music starts from. */
  offset: number;
  /** Seconds the pitch corrector delays this pass by. */
  delay: number;
}

export interface PlanOptions {
  token?: number;
  beatsPerBar?: number;
  /** Track seconds to start from (A unless a pass is resumed part-way). */
  offset?: number;
  passes?: number;
  /** Start without a count-in or gap (a jump inside the loop). */
  atOnce?: boolean;
  /** The silence to leave when there is nothing to count. */
  gap?: number;
  /** Rounds a start up to a whole sample. */
  onFrame?: (seconds: number) => number;
}

/**
 * The next pass of `d`. `prevEnd` is when the one before has been heard to its end (its sources'
 * end and its own corrector delay): its speed is over and nothing of it is still to come, so the
 * new speed can be set there. The clicks bypass the corrector, so they wait for it.
 */
export function planPass(d: Drill, beats: readonly number[], prevEnd: number, correctorDelay: number, opts: PlanOptions = {}): PassPlan {
  const offset = opts.offset ?? d.start;
  const passes = opts.passes ?? 1;
  const count = opts.atOnce ? null : countInClicks(beats, offset, d.current_speed, opts.beatsPerBar ?? DEFAULT_COUNT);
  const lead = count ? count.lead : opts.atOnce ? 0 : (opts.gap ?? 0);
  const musicAt = (opts.onFrame ?? ((t) => t))(prevEnd + lead);
  return {
    token: opts.token ?? 0,
    pass: d.passes_at_speed + 1,
    speed: d.current_speed,
    clicksAt: count ? count.clicks.map((c) => musicAt + c + correctorDelay) : [],
    musicAt,
    endsAt: passEnd(d, { musicAt, offset, speed: d.current_speed }, passes),
    passes,
    offset,
    delay: correctorDelay,
  };
}

/** When the sources reach B for the `n`th time (1 = the first). */
export function passEnd(d: Pick<Drill, "start" | "end">, plan: Pick<PassPlan, "musicAt" | "offset" | "speed">, n: number): number {
  return plan.musicAt + (n * (d.end - d.start) - (plan.offset - d.start)) / plan.speed;
}

/** When a pass has been heard to its end. */
export function heardEnd(plan: PassPlan): number {
  return plan.endsAt + plan.delay;
}

/** Where a ladder being played is. */
export interface DrillRun {
  phase: DrillPhase;
  drill: Drill;
}

export type DrillEvent = { type: "start"; drill: Drill } | { type: "count" } | { type: "music" } | { type: "pass" } | { type: "pause" } | { type: "stop" };

export function drillReducer(run: DrillRun, event: DrillEvent): DrillRun {
  if (event.type === "start") return { phase: "paused", drill: event.drill };
  if (run.phase === "idle") return run;
  switch (event.type) {
    case "count":
    case "music": {
      const phase = reached(run.drill) ? "done" : event.type === "count" ? "counting" : "playing";
      return phase === run.phase ? run : { ...run, phase };
    }
    case "pass": {
      if (run.phase === "paused" || reached(run.drill)) return run;
      const drill = completePass(run.drill);
      return { phase: reached(drill) ? "done" : run.phase, drill };
    }
    case "pause":
      return { ...run, phase: "paused" };
    case "stop":
      return { ...run, phase: "idle" };
  }
}
