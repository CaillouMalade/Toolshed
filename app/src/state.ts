// App state as one pure reducer (React useReducer). Everything the UI shows,
// except the 60 fps playhead, lives here so it can be unit-tested without a
// browser, a Tauri runtime or audio hardware.

import type { AppError, EngineEvent, EngineResult, LibraryEntry, RunOutcome } from "./contract";
import { SUPPORTED_SCHEMA_VERSION } from "./contract";
import { applyPreset, EMPTY_SELECTION, playAllExcept, playOnly, PRESETS, rangeBetween, select, selectAll, type PresetId, type Selection, type SelectMode } from "./mixer/backing";
import { ChannelState, clampDb, clampSpeed } from "./mixer/gains";
import { clampSemitones, NO_LOOP, setLoopPoint, toggleLoop, type LoopState } from "./mixer/practice";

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
  /** Parts selected for "play only these" / "play all but these". */
  selection: Selection;
  /** Transpose in semitones (-12..12); belongs to the track, so a new track starts at 0. */
  transpose: number;
  /** The A-B loop; belongs to the track. */
  loop: LoopState;
  /** Count in one bar before the music when play is pressed; a preference kept across tracks. */
  countIn: boolean;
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
  /** The track was opened from the library instead of being separated now. */
  fromLibrary: LibraryEntry | null;
}

export type Action =
  | { type: "run_requested"; inputPath: string; label?: string | null; isLink?: boolean }
  | { type: "run_started"; runDir: string }
  | { type: "engine_event"; event: EngineEvent }
  | { type: "stderr"; line: string }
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
  | { type: "focus_step"; delta: number; extend?: boolean }
  | { type: "select"; name: string; mode: SelectMode }
  | { type: "select_focused" }
  | { type: "select_all" }
  | { type: "select_none" }
  | { type: "play_selection"; mode: "only" | "except" }
  | { type: "apply_preset"; id: PresetId }
  | { type: "set_transpose"; semitones: number }
  | { type: "set_loop_point"; which: "a" | "b"; time: number; duration: number }
  | { type: "toggle_loop" }
  | { type: "loop_off" }
  | { type: "clear_loop" }
  | { type: "set_count_in"; on: boolean }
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
  mixer: { channels: [], speed: 1, keepPitch: true, focused: null, selection: EMPTY_SELECTION, transpose: 0, loop: NO_LOOP, countIn: false },
  warnings: [],
  fromLibrary: null,
};

function schemaWarnings(result: EngineResult): string[] {
  return result.schema_version !== SUPPORTED_SCHEMA_VERSION
    ? [
        `The engine wrote schema version ${result.schema_version}; this app understands version ${SUPPORTED_SCHEMA_VERSION}. Some details may be missing.`,
      ]
    : [];
}

/** Default mixer: every stem at 0 dB, nothing muted or soloed. */
export function channelsFor(result: EngineResult): ChannelState[] {
  return result.stems.map((s) => ({ name: s.name, volumeDb: 0, muted: false, solo: false }));
}

/** What a new track keeps from the last one: the listener's preferences, not the track's settings. */
function keptPreferences(mixer: MixerState): MixerState {
  return { ...initialState.mixer, speed: mixer.speed, keepPitch: mixer.keepPitch, countIn: mixer.countIn };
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
      const warnings = schemaWarnings(result);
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

    case "library_opened": {
      // Not over a run in progress: the engine's answer would have nowhere to go.
      if (state.phase === "running" || state.phase === "loading_audio") return state;
      const { result, run_dir } = action.outcome;
      return {
        ...initialState,
        mixer: { ...keptPreferences(state.mixer), channels: channelsFor(result), focused: result.stems[0]?.name ?? null },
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
      return state.phase === "loading_audio" ? { ...state, phase: "error", error: action.error } : state;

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
      if (state.mixer.focused === action.name || !state.mixer.channels.some((c) => c.name === action.name)) return state;
      return { ...state, mixer: { ...state.mixer, focused: action.name } };

    case "focus_step": {
      const names = state.mixer.channels.map((c) => c.name);
      if (names.length === 0) return state;
      const at = state.mixer.focused === null ? -1 : names.indexOf(state.mixer.focused);
      // From "no row" the first press lands on the first (down) or last (up) row; no wrap-around after that.
      const next = at < 0 ? (action.delta > 0 ? 0 : names.length - 1) : Math.min(names.length - 1, Math.max(0, at + action.delta));
      if (!action.extend) return next === at ? state : withMixer(state, { focused: names[next] });
      // Shift+arrow: the selection runs from the anchor (or the row the highlight left) to the new row.
      const anchor = state.mixer.selection.anchor ?? (at >= 0 ? names[at] : names[next]);
      return withMixer(state, { focused: names[next], selection: { selected: rangeBetween(names, anchor, names[next]), anchor } });
    }

    case "select": {
      const names = state.mixer.channels.map((c) => c.name);
      const selection = select(names, state.mixer.selection, action.name, action.mode);
      return selection === state.mixer.selection ? state : withMixer(state, { selection, focused: action.name });
    }

    case "select_focused": {
      const name = state.mixer.focused;
      if (name === null) return state;
      const names = state.mixer.channels.map((c) => c.name);
      return withMixer(state, { selection: select(names, state.mixer.selection, name, "toggle") });
    }

    case "select_all":
      return withMixer(state, { selection: selectAll(state.mixer.channels.map((c) => c.name)) });

    case "select_none":
      return state.mixer.selection.selected.length === 0 ? state : withMixer(state, { selection: EMPTY_SELECTION });

    case "play_selection": {
      const parts = state.mixer.selection.selected;
      if (parts.length === 0) return state;
      const channels = action.mode === "only" ? playOnly(state.mixer.channels, parts) : playAllExcept(state.mixer.channels, parts);
      return withMixer(state, { channels });
    }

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

    case "loop_off":
      return state.mixer.loop.on ? withMixer(state, { loop: { ...state.mixer.loop, on: false } }) : state;

    case "clear_loop":
      return withMixer(state, { loop: NO_LOOP });

    case "set_count_in":
      return withMixer(state, { countIn: action.on });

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
