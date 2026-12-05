// State of the first-launch engine setup screen (components/EngineSetup.tsx), kept pure so it
// can be tested without Tauri. The Rust side (src-tauri/src/setup.rs) streams SetupEvents.

import type { AppError, SetupChoice, SetupEvent, SetupStatus, SetupStep, TorchBuild } from "./contract";

export type SetupPhase = "choose" | "running" | "failed" | "done";

export interface StepView {
  step: SetupStep;
  state: "todo" | "active" | "done";
}

export interface SetupView {
  phase: SetupPhase;
  torch: TorchBuild | null;
  steps: StepView[];
  /** 0..1 of the step in progress, when it can be measured. */
  fraction: number | null;
  doneBytes: number | null;
  totalBytes: number | null;
  message: string;
  /** Weight of each step in the overall bar (bytes it downloads, a little for the others). */
  weights: Partial<Record<SetupStep, number>>;
  log: string[];
  error: AppError | null;
  /** The last setup was cancelled (shown once on the choice screen). */
  cancelled: boolean;
  startedAt: number | null;
}

export type SetupAction =
  | { type: "start"; choice: SetupChoice; now: number }
  | { type: "event"; event: SetupEvent }
  | { type: "failed"; error: AppError }
  | { type: "done" }
  | { type: "back" };

export const LOG_LINES = 300;

export const initialSetup: SetupView = {
  phase: "choose",
  torch: null,
  steps: [],
  fraction: null,
  doneBytes: null,
  totalBytes: null,
  message: "",
  weights: {},
  log: [],
  error: null,
  cancelled: false,
  startedAt: null,
};

/** The steps that download nothing still take a moment: each counts as 2 % of the whole. */
function weightsFor(choice: SetupChoice): Partial<Record<SetupStep, number>> {
  const weights: Partial<Record<SetupStep, number>> = {};
  for (const p of choice.parts) weights[p.step] = p.bytes;
  const small = Math.max(1, choice.download_bytes * 0.02);
  weights.engine = small;
  weights.check = small;
  return weights;
}

export function setupReducer(state: SetupView, action: SetupAction): SetupView {
  switch (action.type) {
    case "start":
      return {
        ...initialSetup,
        phase: "running",
        torch: action.choice.torch,
        weights: weightsFor(action.choice),
        message: "Starting",
        startedAt: action.now,
      };
    case "event": {
      if (state.phase !== "running") return state;
      const e = action.event;
      switch (e.kind) {
        case "plan":
          return { ...state, steps: e.steps.map((step) => ({ step, state: "todo" })) };
        case "step_started":
          return {
            ...state,
            steps: state.steps.map((s) => (s.step === e.step ? { ...s, state: "active" } : s)),
            fraction: 0,
            doneBytes: null,
            totalBytes: e.total_bytes,
            message: STEP_LABELS[e.step],
          };
        case "progress":
          return {
            ...state,
            fraction: e.fraction ?? state.fraction,
            doneBytes: e.done_bytes,
            message: e.message || state.message,
          };
        case "step_done":
          return {
            ...state,
            steps: state.steps.map((s) => (s.step === e.step ? { ...s, state: "done" } : s)),
            fraction: null,
            doneBytes: null,
          };
        case "log":
          return { ...state, log: [...state.log, e.line].slice(-LOG_LINES) };
      }
      return state;
    }
    case "failed":
      if (action.error.kind === "cancelled") return { ...initialSetup, torch: state.torch, cancelled: true };
      return { ...state, phase: "failed", error: action.error };
    case "done":
      return { ...state, phase: "done", steps: state.steps.map((s) => ({ ...s, state: "done" })), fraction: 1 };
    case "back":
      return { ...initialSetup, torch: state.torch };
  }
}

/** 0..1 of the whole setup, each step weighted by what it downloads. */
export function overallFraction(state: SetupView): number {
  if (state.phase === "done") return 1;
  const weight = (s: SetupStep) => state.weights[s] ?? 0;
  const total = state.steps.reduce((sum, s) => sum + weight(s.step), 0);
  if (total <= 0) return 0;
  let done = 0;
  for (const s of state.steps) {
    if (s.state === "done") done += weight(s.step);
    else if (s.state === "active") done += weight(s.step) * Math.min(1, Math.max(0, state.fraction ?? 0));
  }
  return Math.min(1, done / total);
}

export const STEP_LABELS: Record<SetupStep, string> = {
  tools: "Download the installer (uv)",
  ffmpeg: "Download FFmpeg, which reads audio and video files",
  libraries: "Download Python, PyTorch and the other libraries",
  engine: "Install the engine",
  check: "Check that the engine starts",
};

const BYTES = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const WHOLE = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

/** "2.9 GB", "412 MB": decimal units, like download sizes on the web. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${BYTES.format(bytes / 1e9)} GB`;
  if (bytes >= 1e6) return `${WHOLE.format(bytes / 1e6)} MB`;
  return `${WHOLE.format(Math.max(0, bytes) / 1e3)} kB`;
}

/** "45 s", "3 min 05 s", "1 h 02 min". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** The choice to select first: the recommended one, else the first offered. */
export function defaultChoice(status: SetupStatus, previous: TorchBuild | null): SetupChoice | null {
  const pick = (t: TorchBuild | null) => status.choices.find((c) => c.torch === t);
  return pick(previous) ?? pick(status.recommended) ?? status.choices[0] ?? null;
}

/** Name and one-line description of a choice, for the radio buttons. */
export function choiceText(choice: SetupChoice, status: SetupStatus): { title: string; detail: string } {
  const sizes = `Download ${formatBytes(choice.download_bytes)}, about ${formatBytes(choice.disk_bytes)} on disk.`;
  if (status.platform === "macos") {
    return { title: "For Apple Silicon", detail: `Uses the processor and the Apple GPU. ${sizes}` };
  }
  if (choice.torch === "cuda") {
    const card = status.gpu ? ` (${status.gpu.name})` : "";
    return { title: `NVIDIA graphics card${card}`, detail: `Fastest, and uses the best separation model. ${sizes}` };
  }
  return {
    title: "Processor only",
    detail: `Works on any computer, with the faster separation model: a 3-minute song took about a minute on a recent laptop. ${sizes}`,
  };
}

/** The setup asks for the measured size plus 10 % (SPACE_MARGIN in setup.rs). */
export const SPACE_MARGIN = 1.1;

/** True when the free space is known to be too small for this choice. */
export function lacksSpace(choice: SetupChoice, status: SetupStatus): boolean {
  return status.free_bytes !== null && status.free_bytes < choice.disk_bytes * SPACE_MARGIN;
}

/**
 * Whether the start screen shows the setup instead of the drop zone, and in which mode.
 * - The engine was not found and nothing points elsewhere: set it up.
 * - The user asked for it in Settings: set it up (again).
 * - The app was updated since the setup ran: offer the update, which can be put off.
 * Only on the start screen, and only where the app can set its engine up.
 */
export function setupMode(args: {
  setup: SetupStatus | null;
  engineFound: boolean | null;
  /** Where the engine command comes from (EngineStatus.source). */
  engineSource: string | null;
  idle: boolean;
  asked: boolean;
  updateLater: boolean;
}): "setup" | "update" | null {
  const { setup, engineFound, engineSource, idle, asked, updateLater } = args;
  if (!setup || !setup.available || !idle || engineFound === null) return null;
  if (asked) return "setup";
  // A command the user set (Settings or MUSIC_ENCODER_ENGINE) is theirs to fix.
  if (!engineFound && (engineSource === "default" || engineSource === "installed")) return "setup";
  if (engineFound && setup.update_available && !updateLater) return "update";
  return null;
}
