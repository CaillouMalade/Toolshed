// The speed ladders a track keeps (`drills.json`): the file's rules, a new ladder's settings, and
// the list as it changes. Pure; where the file is kept is practiceStore.ts, what a pass is worth
// is mixer/drill.ts. A file of its own: apps before the drills rebuild practice.json from what
// they know and would drop them.

import { reached, type CountInMode, type Drill } from "./mixer/drill";
import { MAX_SPEED, MIN_SPEED } from "./mixer/gains";
import { MIN_LOOP_S } from "./mixer/practice";
import { keptIndex, SAME_LOOP_S, type KeptLoop } from "./practiceMemory";

export const DRILLS_SCHEMA_VERSION = 1;
export const MAX_DRILLS = 12;
export const MAX_DRILLS_BYTES = 64 * 1024;
export const MIN_STEP = 0.01;
export const MAX_STEP = 0.25;
export const MAX_PASSES = 16;
const SLACK = 1e-9;

export interface DrillsFile {
  schema_version: typeof DRILLS_SCHEMA_VERSION;
  kind: "drills";
  drills: Drill[];
}

export function toDrillsFile(drills: readonly Drill[]): DrillsFile {
  return { schema_version: DRILLS_SCHEMA_VERSION, kind: "drills", drills: [...drills] };
}

const within = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min - SLACK && v <= max + SLACK;
const isSpeed = (v: unknown): v is number => within(v, MIN_SPEED, MAX_SPEED);

function validDrill(raw: unknown): raw is Drill {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const d = raw as Record<string, unknown>;
  return (
    typeof d.id === "string" &&
    d.id.length > 0 &&
    d.id.length <= 64 &&
    within(d.start, 0, Infinity) &&
    within(d.end, 0, Infinity) &&
    d.end - d.start >= MIN_LOOP_S - SLACK &&
    isSpeed(d.from_speed) &&
    isSpeed(d.to_speed) &&
    isSpeed(d.current_speed) &&
    d.from_speed <= d.current_speed + SLACK &&
    d.current_speed <= d.to_speed + SLACK &&
    within(d.step, MIN_STEP, MAX_STEP) &&
    Number.isInteger(d.passes_per_step) &&
    within(d.passes_per_step, 1, MAX_PASSES) &&
    Number.isInteger(d.passes_at_speed) &&
    within(d.passes_at_speed, 0, d.passes_per_step - 1) &&
    (d.count_in === "every_pass" || d.count_in === "on_step") &&
    (d.best_speed === null || isSpeed(d.best_speed)) &&
    typeof d.updated_utc === "string" &&
    d.updated_utc.length <= 64
  );
}

/**
 * The file as read, checked: null when this app cannot use it (another kind, a newer version, a
 * value outside its range). Fields it does not know are kept with their ladder.
 */
export function validDrills(raw: unknown): DrillsFile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (f.schema_version !== DRILLS_SCHEMA_VERSION || f.kind !== "drills" || !Array.isArray(f.drills)) return null;
  if (f.drills.length > MAX_DRILLS || !f.drills.every(validDrill)) return null;
  if (new Set(f.drills.map((d) => d.id)).size !== f.drills.length) return null;
  return raw as DrillsFile;
}

/** "2026-12-25T06:40:00Z" */
export function utcNow(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z");
}

/** The ladder kept for this loop (both ends within a tenth of a second), if any. */
export function drillFor(drills: readonly Drill[] | undefined, start: number | null, end: number | null): Drill | null {
  if (!drills || start === null || end === null) return null;
  return drills.find((d) => sameLoop(d, start, end)) ?? null;
}

export function sameLoop(d: Pick<Drill, "start" | "end">, start: number, end: number): boolean {
  return Math.abs(d.start - start) <= SAME_LOOP_S && Math.abs(d.end - end) <= SAME_LOOP_S;
}

/** A new ladder for a loop practised at `speed`: from there when it is slow, else from 0.70x. */
export function newDrill(start: number, end: number, speed: number, drills: readonly Drill[] = []): Drill {
  let n = 1;
  while (drills.some((d) => d.id === `d${n}`)) n++;
  const from = speed < 1 ? speed : 0.7;
  return {
    id: `d${n}`,
    start,
    end,
    from_speed: from,
    to_speed: 1,
    step: 0.05,
    passes_per_step: 4,
    count_in: "every_pass",
    current_speed: from,
    passes_at_speed: 0,
    best_speed: null,
    updated_utc: utcNow(),
  };
}

/** The settings the card offers. */
export interface DrillSettings {
  from_speed: number;
  to_speed: number;
  step: number;
  passes_per_step: number;
  count_in: CountInMode;
}

/** The ladder with one setting changed; where it stands moves only as far as it must. */
export function withSettings(d: Drill, change: Partial<DrillSettings>): Drill {
  const next = { ...d, ...change };
  // The end being set wins: the other one follows it.
  if (next.from_speed > next.to_speed) {
    if (change.to_speed !== undefined) next.from_speed = next.to_speed;
    else next.to_speed = next.from_speed;
  }
  next.current_speed = Math.min(next.to_speed, Math.max(next.from_speed, next.current_speed));
  if (next.current_speed !== d.current_speed || next.passes_at_speed >= next.passes_per_step) next.passes_at_speed = 0;
  // Finished at the old target, and the target went up: on to the next speed.
  if (reached(d) && next.current_speed < next.to_speed && next.current_speed === d.current_speed) {
    next.current_speed = Math.min(next.to_speed, Math.round((next.current_speed + next.step) * 100) / 100);
  }
  return { ...next, updated_utc: utcNow() };
}

/** From the first speed again. */
export function restarted(d: Drill): Drill {
  return { ...d, current_speed: d.from_speed, passes_at_speed: 0, best_speed: null, updated_utc: utcNow() };
}

/** Carry on from a speed set by hand, which widens the ladder when it is outside it. */
export function continuedFrom(d: Drill, speed: number): Drill {
  return { ...d, from_speed: Math.min(d.from_speed, speed), to_speed: Math.max(d.to_speed, speed), current_speed: speed, passes_at_speed: 0, updated_utc: utcNow() };
}

/** Anything done yet: "Start again" has something to go back from. */
export function started(d: Drill): boolean {
  return d.current_speed !== d.from_speed || d.passes_at_speed > 0 || d.best_speed !== null;
}

/**
 * The list with `drill` in it, in place of the one with its id. When the list is full, ladders
 * whose loop is no longer kept (an older app removed it) make room.
 */
export function putDrill(drills: readonly Drill[], drill: Drill, loops: readonly KeptLoop[]): Drill[] {
  const at = drills.findIndex((d) => d.id === drill.id);
  if (at >= 0) return drills.map((d, i) => (i === at ? drill : d));
  const room = drills.length < MAX_DRILLS ? drills : drills.filter((d) => keptIndex(loops, d.start, d.end) >= 0);
  return room.length < MAX_DRILLS ? [...room, drill] : [...drills];
}
