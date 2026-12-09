// Pick up where you left off (prototype, behind readPracticeMemory() in prefs.ts): what a track
// keeps between visits, as one small file per track, `practice.json`, written by the app and
// never by the engine (as chord-edits.json). Pure functions only; where the file is kept is
// practiceStore.ts. The rules are in docs/ideas/NEXT.md, "Prototype plan for idea 1".

import { clampDb, clampSpeed, type ChannelState } from "./mixer/gains";
import { clampSemitones, MIN_LOOP_S, NO_LOOP, setLoopPoint, type LoopState } from "./mixer/practice";
import { formatTime } from "./mixer/clock";

export const PRACTICE_SCHEMA_VERSION = 1;
/** At most this many kept loops per track. */
export const MAX_KEPT_LOOPS = 12;
/** A loop kept this close (seconds, at both ends) to a kept one replaces it. */
export const SAME_LOOP_S = 0.1;

/** A loop kept in "Play a part on repeat", with the speed it is practised at. */
export interface KeptLoop {
  start: number;
  end: number;
  speed: number;
}

export interface PracticeChannel {
  name: string;
  volume_db: number;
  muted: boolean;
  solo: boolean;
}

export interface PracticeFile {
  schema_version: typeof PRACTICE_SCHEMA_VERSION;
  kind: "practice";
  speed: number;
  keep_pitch: boolean;
  transpose: number;
  channels: PracticeChannel[];
  /** A and B as they were (a point may be unset); null when neither was set. */
  loop: { a: number | null; b: number | null } | null;
  position_s: number;
  loops: KeptLoop[];
}

/** What of the mixer a track keeps (MixerState has these and more). */
export interface PracticeMixer {
  channels: ChannelState[];
  speed: number;
  keepPitch: boolean;
  transpose: number;
  loop: LoopState;
  keptLoops?: KeptLoop[];
}

/** The mixer and where the playhead was, as the file. */
export function toPractice(mixer: PracticeMixer, positionS: number): PracticeFile {
  const { a, b } = mixer.loop;
  return {
    schema_version: PRACTICE_SCHEMA_VERSION,
    kind: "practice",
    speed: mixer.speed,
    keep_pitch: mixer.keepPitch,
    transpose: mixer.transpose,
    channels: mixer.channels.map((c) => ({ name: c.name, volume_db: c.volumeDb, muted: c.muted, solo: c.solo })),
    loop: a === null && b === null ? null : { a, b },
    position_s: Number.isFinite(positionS) && positionS > 0 ? positionS : 0,
    loops: mixer.keptLoops ?? [],
  };
}

/**
 * The mixer of the track just opened, with the file applied: parts matched by name (one the
 * track no longer has is dropped, one the file does not know stays as it is, at 0 dB), A and B
 * set and the loop off, the kept loops that still fit in the song. Every value goes through the
 * clamps the app already uses.
 */
export function applyPractice<M extends PracticeMixer>(file: PracticeFile, mixer: M, duration: number): M {
  const channels = mixer.channels.map((c) => {
    const saved = file.channels.find((s) => s.name === c.name);
    return saved ? { ...c, volumeDb: clampDb(saved.volume_db), muted: saved.muted, solo: saved.solo } : c;
  });
  let loop: LoopState = NO_LOOP;
  if (file.loop && file.loop.a !== null) {
    loop = setLoopPoint(NO_LOOP, "a", file.loop.a, duration);
    if (file.loop.b !== null) loop = setLoopPoint(loop, "b", file.loop.b, duration);
    // A point past the end of the song: nothing left to loop.
    if (loop.a !== null && loop.a >= duration) loop = NO_LOOP;
    loop = { ...loop, on: false };
  }
  const keptLoops = file.loops.reduce<KeptLoop[]>((kept, l) => {
    const fit = fitLoop(l.start, l.end, duration);
    return fit ? keepLoop(kept, { ...fit, speed: l.speed }) : kept;
  }, []);
  return {
    ...mixer,
    channels,
    speed: clampSpeed(file.speed),
    keepPitch: file.keep_pitch,
    transpose: clampSemitones(file.transpose),
    loop,
    keptLoops,
  };
}

/** Where the track opens: the saved position, within the song (a little before its end). */
export function restoredPosition(file: PracticeFile, duration: number): number {
  const t = file.position_s;
  if (!Number.isFinite(t) || t <= 0 || !(duration > 0)) return 0;
  return Math.min(t, Math.max(0, duration - 0.05));
}

/** A region as setLoopPoint would make it in this song, or null when nothing is left of it. */
function fitLoop(start: number, end: number, duration: number): { start: number; end: number } | null {
  const l = setLoopPoint(setLoopPoint(NO_LOOP, "a", start, duration), "b", end, duration);
  return l.a !== null && l.b !== null && l.b - l.a >= MIN_LOOP_S ? { start: l.a, end: l.b } : null;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isTime = (v: unknown): v is number => isNum(v) && v >= 0;

/**
 * The file as read (parsed JSON), checked: null when it is not a practice file this app can read
 * (another kind, a newer schema version, a field of the wrong type). Values out of range are not
 * refused here; applyPractice clamps them.
 */
export function validPractice(raw: unknown): PracticeFile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  if (f.schema_version !== PRACTICE_SCHEMA_VERSION || f.kind !== "practice") return null;
  if (!isNum(f.speed) || typeof f.keep_pitch !== "boolean" || !isNum(f.transpose) || !isTime(f.position_s)) return null;
  if (!Array.isArray(f.channels) || !Array.isArray(f.loops)) return null;
  const channels: PracticeChannel[] = [];
  for (const c of f.channels as unknown[]) {
    const ch = c as Record<string, unknown> | null;
    if (!ch || typeof ch.name !== "string" || !isNum(ch.volume_db) || typeof ch.muted !== "boolean" || typeof ch.solo !== "boolean") return null;
    channels.push({ name: ch.name, volume_db: ch.volume_db, muted: ch.muted, solo: ch.solo });
  }
  let loop: PracticeFile["loop"] = null;
  if (f.loop !== null) {
    const l = f.loop as Record<string, unknown> | undefined;
    if (!l || typeof l !== "object" || !(l.a === null || isTime(l.a)) || !(l.b === null || isTime(l.b))) return null;
    loop = { a: l.a as number | null, b: l.b as number | null };
  }
  const loops: KeptLoop[] = [];
  for (const k of f.loops as unknown[]) {
    const kl = k as Record<string, unknown> | null;
    if (!kl || !isTime(kl.start) || !isTime(kl.end) || !isNum(kl.speed)) return null;
    loops.push({ start: kl.start, end: kl.end, speed: clampSpeed(kl.speed) });
  }
  return { schema_version: PRACTICE_SCHEMA_VERSION, kind: "practice", speed: f.speed, keep_pitch: f.keep_pitch, transpose: f.transpose, channels, loop, position_s: f.position_s, loops };
}

const near = (x: KeptLoop, start: number, end: number) => Math.abs(x.start - start) <= SAME_LOOP_S && Math.abs(x.end - end) <= SAME_LOOP_S;

/** The kept loop matching A and B (within a tenth of a second), or -1. */
export function keptIndex(loops: readonly KeptLoop[] | undefined, a: number | null, b: number | null): number {
  if (!loops || a === null || b === null) return -1;
  return loops.findIndex((l) => near(l, a, b));
}

/** Whether A and B can be kept: both set, not kept already, and room for one more. */
export function canKeep(loops: readonly KeptLoop[] | undefined, loop: LoopState): boolean {
  if (loop.a === null || loop.b === null) return false;
  return keptIndex(loops, loop.a, loop.b) < 0 && (loops?.length ?? 0) < MAX_KEPT_LOOPS;
}

/**
 * Keep a loop: in order of its start; one within a tenth of a second of a kept one replaces it;
 * past MAX_KEPT_LOOPS, the list is left as it is.
 */
export function keepLoop(loops: readonly KeptLoop[], loop: KeptLoop): KeptLoop[] {
  const at = keptIndex(loops, loop.start, loop.end);
  if (at < 0 && loops.length >= MAX_KEPT_LOOPS) return [...loops];
  const rest = at < 0 ? [...loops] : loops.filter((_, i) => i !== at);
  return [...rest, { ...loop, speed: clampSpeed(loop.speed) }].sort((x, y) => x.start - y.start || x.end - y.end);
}

export function removeKeptLoop(loops: readonly KeptLoop[], index: number): KeptLoop[] {
  return loops.filter((_, i) => i !== index);
}

/** The kept loop being played now (the loop is on, on its A and B), or -1. */
export function runningKept(loops: readonly KeptLoop[] | undefined, loop: LoopState): number {
  return loop.on ? keptIndex(loops, loop.a, loop.b) : -1;
}

/** "1:12 to 1:24". */
export function loopLabel(loop: Pick<KeptLoop, "start" | "end">): string {
  return `${formatTime(loop.start)} to ${formatTime(loop.end)}`;
}
