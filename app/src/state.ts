// App state as one pure reducer (React useReducer). Everything the UI shows,
// except the 60 fps playhead, lives here so it can be unit-tested without a
// browser, a Tauri runtime or audio hardware.

import type { AppError, EngineEvent, EngineResult, LibraryEntry, RunOutcome } from "./contract";
import { SUPPORTED_SCHEMA_VERSION } from "./contract";
import { applyPreset, PRESETS, toggleHeard, type PresetId } from "./mixer/backing";
import { isAudible } from "./mixer/gains";
import { ChannelState, clampDb, clampSpeed, SPEED_STEP } from "./mixer/gains";
import { clampSemitones, NO_LOOP, setLoopPoint, toggleLoop, type LoopState } from "./mixer/practice";
import type { ReworkChange } from "./fixes";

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
  /** A/B with the other model's version of this track (mixer/compare.ts), or null. */
  compare: CompareState | null;
}

/**
 * The library's version of the track in the mixer made with the other model. `forRun`: the run
 * it belongs to; a compare left from another track is ignored (`compareOf`). `heard`: "a" is the
 * track in the mixer, "b" the other version.
 */
export interface CompareState {
  forRun: string;
  id: string;
  model: string;
  status: "loading" | "ready" | "failed";
  heard: "a" | "b";
  message?: string;
}

/** The A/B of the track in the mixer, or null (none, or one left from another track). */
export function compareOf(state: AppState): CompareState | null {
  return state.compare && state.phase === "ready" && state.compare.forRun === state.runDir ? state.compare : null;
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
  | { type: "set_loop_point"; which: "a" | "b"; time: number; duration: number }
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
  /** A/B: the other model's version found (its parts start loading), loaded, failed, switched. */
  | { type: "compare_found"; forRun: string; id: string; model: string }
  | { type: "compare_loaded"; forRun: string; id: string }
  | { type: "compare_failed"; forRun: string; id: string; message: string }
  | { type: "compare_hear"; heard: "a" | "b" };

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
  compare: null,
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
      return withMixer(state, { loop: setLoopPoint(state.mixer.loop, action.which, action.time, action.duration) });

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
      return { ...state, mixer: { ...state.mixer, speed: clampSpeed(action.speed) } };

    case "step_speed": {
      const speed = clampSpeed(Math.round((state.mixer.speed + action.delta * SPEED_STEP) / SPEED_STEP) * SPEED_STEP);
      return speed === state.mixer.speed ? state : withMixer(state, { speed });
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

    case "compare_found":
      if (state.phase !== "ready" || state.runDir !== action.forRun) return state;
      if (state.compare?.forRun === action.forRun && state.compare.id === action.id) return state;
      return { ...state, compare: { forRun: action.forRun, id: action.id, model: action.model, status: "loading", heard: "a" } };

    case "compare_loaded":
    case "compare_failed": {
      const c = state.compare;
      if (!c || c.forRun !== action.forRun || c.id !== action.id) return state;
      return action.type === "compare_loaded"
        ? { ...state, compare: { ...c, status: "ready" } }
        : { ...state, compare: { ...c, status: "failed", heard: "a", message: action.message } };
    }

    case "compare_hear": {
      const c = compareOf(state);
      if (!c || c.status !== "ready" || c.heard === action.heard) return state;
      return { ...state, compare: { ...c, heard: action.heard } };
    }

    case "show_missing_part": {
      // The engine counted it as missing (too little sound for too short a time), but its file is
      // there: the row comes back with what little it holds. Not saved: the next separation or
      // change of the parts says again what the engine finds.
      if (state.phase !== "ready" || !state.result || !missingParts(state.result).has(action.name)) return state;
      const stems = state.result.stems.map((st) => (st.name === action.name ? { ...st, present: true } : st));
      return { ...state, result: { ...state.result, stems }, mixer: { ...state.mixer, focused: action.name } };
    }
  }
}
