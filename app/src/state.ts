// App state as one pure reducer (React useReducer). Everything the UI shows,
// except the 60 fps playhead, lives here so it can be unit-tested without a
// browser, a Tauri runtime or audio hardware.

import type { AppError, EngineEvent, EngineResult, RunOutcome } from "./contract";
import { SUPPORTED_SCHEMA_VERSION } from "./contract";
import { ChannelState, clampDb, clampSpeed } from "./mixer/gains";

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
}

export interface MixerState {
  channels: ChannelState[];
  speed: number;
  keepPitch: boolean;
  /** The row keyboard shortcuts (M, S) act on; null before a track is loaded. */
  focused: string | null;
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
  /** Last stderr lines of the current run (bounded). */
  stderrTail: string[];
  mixer: MixerState;
  /** Non-fatal notices (for example an unexpected schema version). */
  warnings: string[];
}

export type Action =
  | { type: "run_requested"; inputPath: string; label?: string | null; isLink?: boolean }
  | { type: "run_started"; runDir: string }
  | { type: "engine_event"; event: EngineEvent }
  | { type: "stderr"; line: string }
  | { type: "run_succeeded"; outcome: RunOutcome }
  | { type: "run_failed"; error: AppError }
  | { type: "audio_loaded" }
  | { type: "audio_failed"; error: AppError }
  | { type: "reset" }
  | { type: "set_volume"; name: string; db: number }
  | { type: "toggle_mute"; name: string }
  | { type: "toggle_solo"; name: string }
  | { type: "clear_solo" }
  | { type: "focus_channel"; name: string }
  | { type: "focus_step"; delta: number }
  | { type: "toggle_focused"; what: "mute" | "solo" }
  | { type: "set_speed"; speed: number }
  | { type: "set_keep_pitch"; keepPitch: boolean };

export const STDERR_TAIL_LINES = 40;

const emptyProgress: Progress = { stage: "start", percent: 0, message: "", stages: [] };

export const initialState: AppState = {
  phase: "idle",
  inputPath: null,
  inputLabel: null,
  inputIsLink: false,
  runDir: null,
  progress: emptyProgress,
  result: null,
  error: null,
  stderrTail: [],
  mixer: { channels: [], speed: 1, keepPitch: true, focused: null },
  warnings: [],
};

/** Default mixer: every stem at 0 dB, nothing muted or soloed. */
export function channelsFor(result: EngineResult): ChannelState[] {
  return result.stems.map((s) => ({ name: s.name, volumeDb: 0, muted: false, solo: false }));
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
        mixer: { ...initialState.mixer, speed: state.mixer.speed, keepPitch: state.mixer.keepPitch },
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
      return { ...state, progress: { stage: ev.stage, percent, message: ev.message, stages } };
    }

    case "stderr": {
      if (state.phase !== "running") return state;
      const tail = [...state.stderrTail, action.line];
      return { ...state, stderrTail: tail.slice(-STDERR_TAIL_LINES) };
    }

    case "run_succeeded": {
      if (state.phase !== "running") return state;
      const { result, run_dir } = action.outcome;
      const warnings =
        result.schema_version !== SUPPORTED_SCHEMA_VERSION
          ? [
              `The engine wrote schema version ${result.schema_version}; this app understands version ${SUPPORTED_SCHEMA_VERSION}. Some details may be missing.`,
            ]
          : [];
      return {
        ...state,
        phase: "loading_audio",
        runDir: run_dir,
        result,
        progress: { ...state.progress, percent: 100, stage: "done" },
        mixer: { ...state.mixer, channels: channelsFor(result), focused: result.stems[0]?.name ?? null },
        warnings,
      };
    }

    case "run_failed":
      if (state.phase !== "running") return state;
      if (action.error.kind === "cancelled") return { ...initialState, mixer: state.mixer };
      return { ...state, phase: "error", error: action.error };

    case "audio_loaded":
      return state.phase === "loading_audio" ? { ...state, phase: "ready" } : state;

    case "audio_failed":
      return state.phase === "loading_audio" ? { ...state, phase: "error", error: action.error } : state;

    case "reset":
      return { ...initialState, mixer: { ...initialState.mixer, speed: state.mixer.speed, keepPitch: state.mixer.keepPitch } };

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
      if (state.mixer.focused === action.name || !state.mixer.channels.some((c) => c.name === action.name)) return state;
      return { ...state, mixer: { ...state.mixer, focused: action.name } };

    case "focus_step": {
      const names = state.mixer.channels.map((c) => c.name);
      if (names.length === 0) return state;
      const at = state.mixer.focused === null ? -1 : names.indexOf(state.mixer.focused);
      // From "no row" the first press lands on the first (down) or last (up) row; no wrap-around after that.
      const next = at < 0 ? (action.delta > 0 ? 0 : names.length - 1) : Math.min(names.length - 1, Math.max(0, at + action.delta));
      return next === at ? state : { ...state, mixer: { ...state.mixer, focused: names[next] } };
    }

    case "toggle_focused": {
      const name = state.mixer.focused;
      if (state.phase !== "ready" || name === null) return state;
      return updateChannel(state, name, (c) => (action.what === "mute" ? { ...c, muted: !c.muted } : { ...c, solo: !c.solo }));
    }

    case "set_speed":
      return { ...state, mixer: { ...state.mixer, speed: clampSpeed(action.speed) } };

    case "set_keep_pitch":
      return { ...state, mixer: { ...state.mixer, keepPitch: action.keepPitch } };
  }
}
