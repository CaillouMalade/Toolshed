// App state as one pure reducer (React useReducer). Everything the UI shows,
// except the 60 fps playhead, lives here so it can be unit-tested without a
// browser, a Tauri runtime or audio hardware.

import type { AppError, EngineEvent, EngineResult, LibraryEntry, RunOutcome } from "./contract";
import { SUPPORTED_SCHEMA_VERSION } from "./contract";
import { applyPreset, PRESETS, toggleHeard, type PresetId } from "./mixer/backing";
import { isAudible } from "./mixer/gains";
import { ChannelState, clampDb, clampSpeed, SPEED_STEP } from "./mixer/gains";
import { clampSemitones, loopRegion, NO_LOOP, setLoopPoint, snapToBeat, toggleLoop, type LoopState } from "./mixer/practice";
import type { ReworkChange } from "./fixes";
import { applyPractice, keepLoop, keptIndex, removeKeptLoop, runningKept, type KeptLoop, type PracticeFile } from "./practiceMemory";
import { putDrill, sameLoop } from "./drills";
import type { Drill } from "./mixer/drill";

/** The metronome slider's ends (audioEngine.ts METRONOME_MIN_DB, METRONOME_MAX_DB). */
export const METRONOME_DB_RANGE = { min: -30, max: 12 } as const;

export function clampMetronomeDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.round(Math.min(METRONOME_DB_RANGE.max, Math.max(METRONOME_DB_RANGE.min, db)));
}

export type Phase =
  | "idle" // waiting for a file
  | "running" // engine process running
  | "loading_audio" // engine done, decoding stems in the webview
  | "ready" // mixer usable
  | "error";

export interface Progress {
  stage: string;
  percent: number;
  message: string;
  /** Stages seen so far, in order, for the stage list. */
  stages: string[];
  /** The track's length once the engine has decoded it (for the time left); null before. */
  durationS: number | null;
}

/** A change to the loaded track's parts (`rework`): the mixer keeps playing meanwhile. */
export type ReworkState =
  /** `done`: the last change that finished, said until the next one starts; `added`: the parts
   * it added to the run, with their share of the track's energy (a split names what it found). */
  | { status: "idle"; done?: ReworkChange; added?: AddedPart[]; stopped?: boolean }
  | { status: "running"; change: ReworkChange; percent: number; message: string; cancelling: boolean }
  | { status: "error"; change: ReworkChange; error: AppError };

export interface AddedPart {
  name: string;
  /** Share of the track's energy, 0..1. */
  share: number;
}

/** "Build up speed" on the loop. */
export interface ActiveDrill {
  drill: Drill;
  /** Grows with each start, so the player knows a new one from the one it plays. */
  run: number;
  /** Kept with its loop; false when no more loops can be kept. */
  saved: boolean;
  /** The speed was set by hand: the loop plays on at it, and the ladder waits. */
  override: boolean;
}

export interface MixerState {
  channels: ChannelState[];
  speed: number;
  keepPitch: boolean;
  /** The row keyboard shortcuts (M, S) act on; null before a track is loaded. */
  focused: string | null;
  /** Transpose in semitones (-12..12); belongs to the track, so a new track starts at 0. */
  transpose: number;
  /** The A-B loop; belongs to the track. */
  loop: LoopState;
  /** A click on every beat while it plays; a preference kept across tracks. */
  metronome: boolean;
  /** The click's volume in dB from its usual level; a preference kept across tracks (and saved). */
  metronomeDb: number;
  /** What plays: the parts as mixed, or the original track (the A/B). Belongs to the track. */
  listen: "parts" | "original";
  /** Loops kept in "Play a part on repeat" (practice memory, a prototype behind a flag); belongs
   * to the track, absent for a new one. */
  keptLoops?: KeptLoop[];
  /** The speed ladders kept with those loops (drills.json), and the one being climbed. */
  drills?: Drill[];
  drill?: ActiveDrill | null;
  drillRuns?: number;
  /** The kept loop removed last, with its ladder, until it is brought back or forgotten. */
  removedLoop?: { loop: KeptLoop; drill: Drill | null } | null;
}

export interface AppState {
  phase: Phase;
  /** The file path or the link being processed. */
  inputPath: string | null;
  /** What to call it ("Artist - Title" for a link); null = the file's name. */
  inputLabel: string | null;
  /** The input is a link (the engine fetches it first). */
  inputIsLink: boolean;
  runDir: string | null;
  progress: Progress;
  result: EngineResult | null;
  error: AppError | null;
  mixer: MixerState;
  /** Non-fatal notices (for example an unexpected schema version). */
  warnings: string[];
  /** The track was opened from the library instead of being separated now. */
  fromLibrary: LibraryEntry | null;
  rework: ReworkState;
}

export type Action =
  | { type: "run_requested"; inputPath: string; label?: string | null; isLink?: boolean }
  | { type: "run_started"; runDir: string }
  | { type: "engine_event"; event: EngineEvent }
  | { type: "run_succeeded"; outcome: RunOutcome }
  | { type: "run_failed"; error: AppError }
  /** A finished run read back from the library; `inputPath` is the file or link as given now. */
  | { type: "library_opened"; outcome: RunOutcome; entry: LibraryEntry; inputPath: string; label: string | null }
  | { type: "audio_loaded" }
  | { type: "audio_failed"; error: AppError }
  | { type: "reset" }
  | { type: "set_volume"; name: string; db: number }
  | { type: "toggle_mute"; name: string }
  | { type: "toggle_solo"; name: string }
  | { type: "clear_solo" }
  | { type: "focus_channel"; name: string }
  | { type: "focus_step"; delta: number }
  /** A part chip: hear that part or not, at once. */
  | { type: "toggle_heard"; name: string }
  | { type: "apply_preset"; id: PresetId }
  | { type: "set_transpose"; semitones: number }
  /** `beats` (prototype PROTO_COUNTIN only): the point snaps to a beat within a fifth of a beat of it. */
  | { type: "set_loop_point"; which: "a" | "b"; time: number; duration: number; beats?: readonly number[] | null }
  | { type: "toggle_loop" }
  /** Loop a whole region (a section of the song); the same region again turns the loop off. */
  | { type: "loop_region"; start: number; end: number; duration: number }
  | { type: "loop_off" }
  | { type: "clear_loop" }
  | { type: "set_metronome"; on: boolean }
  | { type: "set_metronome_volume"; db: number }
  | { type: "toggle_focused"; what: "mute" | "solo" }
  | { type: "set_speed"; speed: number }
  /** Slower or faster by one step (the player bar, the - and + keys). */
  | { type: "step_speed"; delta: -1 | 1 }
  | { type: "set_keep_pitch"; keepPitch: boolean }
  | { type: "set_listen"; listen: "parts" | "original" }
  /** Hear one part alone: solo it and nothing else, and switch from the original to the parts. */
  | { type: "hear_alone"; name: string }
  | { type: "rework_started"; change: ReworkChange }
  | { type: "rework_event"; event: EngineEvent }
  | { type: "rework_cancelling" }
  | { type: "rework_succeeded"; outcome: RunOutcome }
  | { type: "rework_failed"; error: AppError }
  | { type: "rework_dismissed" }
  /** A part the engine did not find, shown and heard anyway (this session only; Fix menu). */
  | { type: "show_missing_part"; name: string }
  /** The track's practice file, read when it opened (practiceMemory.ts). */
  | { type: "practice_restored"; practice: PracticeFile; duration: number }
  /** Keep the loop from A to B, at the speed now. */
  | { type: "keep_loop" }
  | { type: "remove_kept_loop"; index: number }
  | { type: "undo_remove_loop" }
  | { type: "forget_removed_loop" }
  /** The track's drills file, read when it opened (drills.ts). */
  | { type: "drills_restored"; drills: Drill[] }
  /** Play the loop as this ladder, keeping the loop first. */
  | { type: "drill_start"; drill: Drill }
  /** A pass of start number `run` was heard from A to B: the ladder as it stands now. */
  | { type: "drill_pass_done"; run: number; drill: Drill }
  | { type: "drill_stop" }
  /** The speed set by hand while a ladder is climbed. */
  | { type: "drill_override"; speed: number }
  /** A ladder's settings, while it is not being climbed. */
  | { type: "drill_settings"; drill: Drill };

const emptyProgress: Progress = { stage: "start", percent: 0, message: "", stages: [], durationS: null };

export const initialState: AppState = {
  phase: "idle",
  inputPath: null,
  inputLabel: null,
  inputIsLink: false,
  runDir: null,
  progress: emptyProgress,
  result: null,
  error: null,
  mixer: { channels: [], speed: 1, keepPitch: true, focused: null, transpose: 0, loop: NO_LOOP, metronome: false, metronomeDb: 0, listen: "parts" },
  warnings: [],
  fromLibrary: null,
  rework: { status: "idle" },
};

function schemaWarnings(result: EngineResult): string[] {
  return result.schema_version !== SUPPORTED_SCHEMA_VERSION
    ? [
        `The engine wrote schema version ${result.schema_version}; this app understands version ${SUPPORTED_SCHEMA_VERSION}. Some details may be missing.`,
      ]
    : [];
}

/** Default mixer: every stem at 0 dB, nothing muted or soloed. */
/**
 * The parts the engine did not find in the track (`present` false: engine/CONTRACT.md, under its
 * activity threshold). The mixer scribbles them out (v0.3.2): they cannot be highlighted, taken
 * out or heard alone, and they keep playing as they are (near silence), so "Everything" is still
 * the whole track.
 */
export function missingParts(result: EngineResult | null): Set<string> {
  return new Set((result?.stems ?? []).filter((s) => s.present === false).map((s) => s.name));
}

/** The first part the engine found, the row highlighted when a track opens. */
function firstFound(result: EngineResult): string | null {
  return (result.stems.find((s) => s.present !== false) ?? result.stems[0])?.name ?? null;
}

export function channelsFor(result: EngineResult): ChannelState[] {
  return result.stems.map((s) => ({ name: s.name, volumeDb: 0, muted: false, solo: false }));
}

/**
 * The mixer after the parts changed (`rework`): each part that is still there keeps its volume,
 * mute and solo; a new part comes in at 0 dB.
 */
export function channelsAfterChange(old: ChannelState[], result: EngineResult): ChannelState[] {
  return result.stems.map((s) => old.find((c) => c.name === s.name) ?? { name: s.name, volumeDb: 0, muted: false, solo: false });
}

/** What a new track keeps from the last one: the listener's preferences, not the track's settings. */
function keptPreferences(mixer: MixerState): MixerState {
  return { ...initialState.mixer, speed: mixer.speed, keepPitch: mixer.keepPitch, metronome: mixer.metronome, metronomeDb: mixer.metronomeDb };
}

function withMixer(state: AppState, patch: Partial<MixerState>): AppState {
  return { ...state, mixer: { ...state.mixer, ...patch } };
}

function updateChannel(
  state: AppState,
  name: string,
  fn: (c: ChannelState) => ChannelState,
): AppState {
  return {
    ...state,
    mixer: {
      ...state.mixer,
      channels: state.mixer.channels.map((c) => (c.name === name ? fn(c) : c)),
    },
  };
}

export function reducer(state: AppState, action: Action): AppState {
  return drillWithLoop(state, reduce(state, action));
}

/** A ladder lasts as long as its loop: gone when the loop is off or moved, started again from A when it was only nudged. */
function drillWithLoop(before: AppState, state: AppState): AppState {
  const { drill, loop } = state.mixer;
  if (!drill || loop === before.mixer.loop || drill !== before.mixer.drill) return state;
  const region = loopRegion(loop);
  if (!region || !sameLoop(drill.drill, region.start, region.end)) return withMixer(state, { drill: null });
  if (region.start === drill.drill.start && region.end === drill.drill.end) return state;
  return withDrill(state, { ...drill, drill: { ...drill.drill, start: region.start, end: region.end }, run: nextRun(state) });
}

function nextRun(state: AppState): number {
  return (state.mixer.drillRuns ?? 0) + 1;
}

/** `drill` as the one being climbed, and as kept. */
function withDrill(state: AppState, drill: ActiveDrill): AppState {
  const { drills = [], keptLoops = [] } = state.mixer;
  return withMixer(state, { drill, drillRuns: drill.run, drills: drill.saved ? putDrill(drills, drill.drill, keptLoops) : state.mixer.drills });
}

function reduce(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "run_requested":
      return {
        ...initialState,
        // Keep the listener's speed preference across tracks.
        mixer: keptPreferences(state.mixer),
        phase: "running",
        inputPath: action.inputPath,
        inputLabel: action.label ?? null,
        inputIsLink: action.isLink ?? false,
      };

    case "run_started":
      if (state.phase !== "running") return state;
      return { ...state, runDir: action.runDir };

    case "engine_event": {
      if (state.phase !== "running") return state;
      const ev = action.event;
      const percent = Math.min(100, Math.max(state.progress.percent, Number(ev.percent) || 0));
      const stages = state.progress.stages.includes(ev.stage)
        ? state.progress.stages
        : [...state.progress.stages, ev.stage];
      const durationS = typeof ev.duration_s === "number" && ev.duration_s > 0 ? ev.duration_s : state.progress.durationS;
      return { ...state, progress: { stage: ev.stage, percent, message: ev.message, stages, durationS } };
    }

    case "run_succeeded": {
      if (state.phase !== "running") return state;
      const { result, run_dir } = action.outcome;
      const warnings = schemaWarnings(result);
      return {
        ...state,
        phase: "loading_audio",
        runDir: run_dir,
        result,
        progress: { ...state.progress, percent: 100, stage: "done" },
        mixer: { ...state.mixer, channels: channelsFor(result), focused: firstFound(result) },
        warnings,
      };
    }

    case "run_failed":
      if (state.phase !== "running") return state;
      if (action.error.kind === "cancelled") return { ...initialState, mixer: state.mixer };
      return { ...state, phase: "error", error: action.error };

    case "library_opened": {
      // Not over a run in progress: the engine's answer would have nowhere to go.
      if (state.phase === "running" || state.phase === "loading_audio") return state;
      const { result, run_dir } = action.outcome;
      return {
        ...initialState,
        mixer: { ...keptPreferences(state.mixer), channels: channelsFor(result), focused: firstFound(result) },
        phase: "loading_audio",
        inputPath: action.inputPath,
        inputLabel: action.label,
        inputIsLink: action.entry.is_link,
        runDir: run_dir,
        result,
        progress: { ...initialState.progress, percent: 100, stage: "done" },
        warnings: schemaWarnings(result),
        fromLibrary: action.entry,
      };
    }

    case "audio_loaded":
      return state.phase === "loading_audio" ? { ...state, phase: "ready" } : state;

    case "audio_failed":
      if (state.phase === "loading_audio") return { ...state, phase: "error", error: action.error };
      // In the mixer (changed parts that could not be read): the track plays on; say so.
      if (state.phase === "ready" && !state.warnings.includes(action.error.message)) return { ...state, warnings: [...state.warnings, action.error.message] };
      return state;

    case "reset":
      return { ...initialState, mixer: keptPreferences(state.mixer) };

    case "set_volume":
      return updateChannel(state, action.name, (c) => ({ ...c, volumeDb: clampDb(action.db) }));

    case "toggle_mute":
      return updateChannel(state, action.name, (c) => ({ ...c, muted: !c.muted }));

    case "toggle_solo":
      return updateChannel(state, action.name, (c) => ({ ...c, solo: !c.solo }));

    case "clear_solo":
      return {
        ...state,
        mixer: { ...state.mixer, channels: state.mixer.channels.map((c) => ({ ...c, solo: false })) },
      };

    case "focus_channel":
      if (state.mixer.focused === action.name || !state.mixer.channels.some((c) => c.name === action.name) || missingParts(state.result).has(action.name)) return state;
      return { ...state, mixer: { ...state.mixer, focused: action.name } };

    case "focus_step": {
      const missing = missingParts(state.result);
      const names = state.mixer.channels.map((c) => c.name).filter((n) => !missing.has(n));
      if (names.length === 0) return state;
      const at = state.mixer.focused === null ? -1 : names.indexOf(state.mixer.focused);
      // From "no row" the first press lands on the first (down) or last (up) row; no wrap-around after that.
      const next = at < 0 ? (action.delta > 0 ? 0 : names.length - 1) : Math.min(names.length - 1, Math.max(0, at + action.delta));
      return next === at ? state : withMixer(state, { focused: names[next] });
    }

    case "toggle_heard":
      if (missingParts(state.result).has(action.name)) return state;
      return withMixer(state, { channels: toggleHeard(state.mixer.channels, action.name) });

    case "apply_preset": {
      const preset = PRESETS.find((p) => p.id === action.id);
      if (!preset) return state;
      return withMixer(state, { channels: applyPreset(state.mixer.channels, preset) });
    }

    case "set_transpose":
      return withMixer(state, { transpose: clampSemitones(action.semitones) });

    case "set_loop_point":
      return withMixer(state, {
        loop: setLoopPoint(state.mixer.loop, action.which, action.beats ? snapToBeat(action.time, action.beats) : action.time, action.duration),
      });

    case "toggle_loop":
      return withMixer(state, { loop: toggleLoop(state.mixer.loop) });

    case "loop_region": {
      const { loop } = state.mixer;
      if (loop.on && loop.a !== null && loop.b !== null && Math.abs(loop.a - action.start) < 0.01 && Math.abs(loop.b - action.end) < 0.01) {
        return withMixer(state, { loop: { ...loop, on: false } });
      }
      const set = setLoopPoint(setLoopPoint(NO_LOOP, "a", action.start, action.duration), "b", action.end, action.duration);
      return withMixer(state, { loop: set.a !== null && set.b !== null ? { ...set, on: true } : set });
    }

    case "loop_off":
      return state.mixer.loop.on ? withMixer(state, { loop: { ...state.mixer.loop, on: false } }) : state;

    case "clear_loop":
      return withMixer(state, { loop: NO_LOOP });

    case "set_metronome":
      return withMixer(state, { metronome: action.on });

    case "set_metronome_volume":
      return withMixer(state, { metronomeDb: clampMetronomeDb(action.db) });

    case "toggle_focused": {
      const name = state.mixer.focused;
      if (state.phase !== "ready" || name === null) return state;
      // M is the part's chip ("Parts heard"); S is a double-click on it: that part alone, or,
      // when it already plays alone, every part again.
      if (action.what === "mute") return withMixer(state, { channels: toggleHeard(state.mixer.channels, name) });
      const anySolo = state.mixer.channels.some((c) => c.solo);
      const heard = state.mixer.channels.filter((c) => isAudible(c, anySolo));
      if (heard.length === 1 && heard[0].name === name && state.mixer.channels.length > 1) return reducer(state, { type: "apply_preset", id: "all" });
      return reducer(state, { type: "hear_alone", name });
    }

    case "set_speed":
      if (state.mixer.drill) return reduce(state, { type: "drill_override", speed: action.speed });
      return withSpeed({ ...state, mixer: { ...state.mixer, speed: clampSpeed(action.speed) } });

    case "step_speed": {
      const speed = clampSpeed(Math.round((state.mixer.speed + action.delta * SPEED_STEP) / SPEED_STEP) * SPEED_STEP);
      if (state.mixer.drill) return reduce(state, { type: "drill_override", speed });
      return speed === state.mixer.speed ? state : withSpeed(withMixer(state, { speed }));
    }

    case "set_keep_pitch":
      return { ...state, mixer: { ...state.mixer, keepPitch: action.keepPitch } };

    case "set_listen":
      return state.mixer.listen === action.listen ? state : withMixer(state, { listen: action.listen });

    case "hear_alone": {
      if (!state.mixer.channels.some((c) => c.name === action.name) || missingParts(state.result).has(action.name)) return state;
      const channels = state.mixer.channels.map((c) => ({ ...c, solo: c.name === action.name, muted: c.name === action.name ? false : c.muted }));
      return withMixer(state, { channels, listen: "parts", focused: action.name });
    }

    case "rework_started":
      if (state.phase !== "ready" || state.rework.status === "running") return state;
      return { ...state, rework: { status: "running", change: action.change, percent: 0, message: "", cancelling: false } };

    case "rework_event": {
      if (state.rework.status !== "running") return state;
      const percent = Math.min(100, Math.max(state.rework.percent, Number(action.event.percent) || 0));
      return { ...state, rework: { ...state.rework, percent, message: action.event.message } };
    }

    case "rework_cancelling":
      return state.rework.status === "running" ? { ...state, rework: { ...state.rework, cancelling: true } } : state;

    case "rework_succeeded": {
      if (state.rework.status !== "running" || state.phase !== "ready") return state;
      const { result } = action.outcome;
      const channels = channelsAfterChange(state.mixer.channels, result);
      const names = channels.map((c) => c.name);
      return {
        ...state,
        result,
        rework: {
          status: "idle",
          done: state.rework.change,
          added: result.stems
            .filter((s) => !state.result?.stems.some((o) => o.name === s.name))
            .map((s) => ({ name: s.name, share: s.energy_share })),
        },
        mixer: {
          ...state.mixer,
          channels,
          focused: state.mixer.focused && names.includes(state.mixer.focused) && !missingParts(result).has(state.mixer.focused) ? state.mixer.focused : firstFound(result),
        },
      };
    }

    case "rework_failed":
      if (state.rework.status !== "running") return state;
      // Stopped by the user: nothing changed; the status region says "Stopped.", as a stopped
      // separation does.
      if (action.error.kind === "cancelled") return { ...state, rework: { status: "idle", stopped: true } };
      return { ...state, rework: { status: "error", change: state.rework.change, error: action.error } };

    case "rework_dismissed":
      return state.rework.status === "error" ? { ...state, rework: { status: "idle" } } : state;

    case "show_missing_part": {
      // The engine counted it as missing (too little sound for too short a time), but its file is
      // there: the row comes back with what little it holds. Not saved: the next separation or
      // change of the parts says again what the engine finds.
      if (state.phase !== "ready" || !state.result || !missingParts(state.result).has(action.name)) return state;
      const stems = state.result.stems.map((st) => (st.name === action.name ? { ...st, present: true } : st));
      return { ...state, result: { ...state.result, stems }, mixer: { ...state.mixer, focused: action.name } };
    }

    case "practice_restored":
      if (state.phase !== "ready") return state;
      return { ...state, mixer: applyPractice(action.practice, state.mixer, action.duration) };

    case "keep_loop": {
      const { loop, speed } = state.mixer;
      if (loop.a === null || loop.b === null) return state;
      return withMixer(state, { keptLoops: keepLoop(state.mixer.keptLoops ?? [], { start: loop.a, end: loop.b, speed }) });
    }

    case "remove_kept_loop": {
      const kept = state.mixer.keptLoops ?? [];
      if (action.index < 0 || action.index >= kept.length) return state;
      const loop = kept[action.index];
      const { drills = [], drill } = state.mixer;
      const own = drills.find((d) => sameLoop(d, loop.start, loop.end)) ?? null;
      return withMixer(state, {
        keptLoops: removeKeptLoop(kept, action.index),
        removedLoop: { loop, drill: own },
        ...(own ? { drills: drills.filter((d) => d !== own) } : {}),
        ...(drill && sameLoop(drill.drill, loop.start, loop.end) ? { drill: null } : {}),
      });
    }

    case "undo_remove_loop": {
      const removed = state.mixer.removedLoop;
      if (!removed) return state;
      const keptLoops = keepLoop(state.mixer.keptLoops ?? [], removed.loop);
      const back = removed.drill && keptIndex(keptLoops, removed.loop.start, removed.loop.end) >= 0 ? removed.drill : null;
      return withMixer(state, { keptLoops, removedLoop: null, ...(back ? { drills: putDrill(state.mixer.drills ?? [], back, keptLoops) } : {}) });
    }

    case "forget_removed_loop":
      return state.mixer.removedLoop ? withMixer(state, { removedLoop: null }) : state;

    case "drills_restored":
      return state.phase === "ready" ? withMixer(state, { drills: action.drills }) : state;

    case "drill_start": {
      if (state.phase !== "ready") return state;
      const { drill } = action;
      const speed = drill.current_speed;
      const keptLoops = keepLoop(state.mixer.keptLoops ?? [], { start: drill.start, end: drill.end, speed });
      const saved = keptIndex(keptLoops, drill.start, drill.end) >= 0;
      const next = withMixer(state, { loop: { a: drill.start, b: drill.end, on: true }, speed, keptLoops });
      return withDrill(next, { drill, run: nextRun(state), saved, override: false });
    }

    case "drill_pass_done": {
      const { drill } = state.mixer;
      if (!drill || drill.run !== action.run || drill.override) return state;
      return withSpeed(withDrill(withMixer(state, { speed: action.drill.current_speed }), { ...drill, drill: action.drill }));
    }

    case "drill_stop":
      return state.mixer.drill ? withMixer(state, { drill: null }) : state;

    case "drill_override": {
      const { drill } = state.mixer;
      const speed = clampSpeed(action.speed);
      if (!drill || (!drill.override && speed === drill.drill.current_speed)) return state;
      return withSpeed(withMixer(state, { speed, drill: { ...drill, override: true } }));
    }

    case "drill_settings":
      return withMixer(state, { drills: putDrill(state.mixer.drills ?? [], action.drill, state.mixer.keptLoops ?? []) });
  }
}

/** A speed change while a kept loop is the one playing is that loop's speed from now on. */
function withSpeed(state: AppState): AppState {
  const kept = state.mixer.keptLoops;
  const at = runningKept(kept, state.mixer.loop);
  if (!kept || at < 0 || kept[at].speed === state.mixer.speed) return state;
  return withMixer(state, { keptLoops: kept.map((l, i) => (i === at ? { ...l, speed: state.mixer.speed } : l)) });
}
