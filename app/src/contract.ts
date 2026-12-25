// Types for the engine contract (engine/CONTRACT.md, schema version 1) and for
// the messages the Rust core sends to the UI. Field names stay snake_case so
// they match the JSON byte for byte; the Rust structs in
// src-tauri/src/contract.rs mirror these.

export const SUPPORTED_SCHEMA_VERSION = 1;

/** Stages in the order the engine runs them, with the label shown in the UI. */
export const STAGES = [
  { id: "start", label: "Starting" },
  { id: "fetch", label: "Fetching the audio" },
  { id: "decode", label: "Reading the audio" },
  { id: "load_model", label: "Loading the model" },
  { id: "separate", label: "Separating parts" },
  { id: "write", label: "Saving the parts" },
  { id: "describe", label: "Describing the track" },
  { id: "done", label: "Done" },
] as const;

export type StageId = (typeof STAGES)[number]["id"];

/** One line of the engine's `--json` stdout stream. */
export interface EngineEvent {
  event: "progress" | "done" | "error";
  /** Known stages are listed in STAGES; unknown ones are displayed as is. */
  stage: string;
  /** Overall progress of the run, 0 to 100, never decreasing. */
  percent: number;
  message: string;
  result_path?: string;
  error_type?: string;
  /** Link failures only: a finer cause (engine/CONTRACT.md, "Links"). */
  reason?: string;
  /** The track's length, on the event that ends `decode` (engines since 2026-12-05). */
  duration_s?: number;
}

export interface KeyEstimate {
  tonic: string;
  mode: "major" | "minor";
  label: string;
  correlation: number;
  confidence: number;
  runner_up?: { label: string; correlation: number } | null;
}

export interface StemInfo {
  name: string;
  /** Relative to the run folder in result.json; the Rust core rewrites it to an absolute path. */
  path: string;
  present: boolean;
  energy_share: number;
  rms_dbfs: number;
  active_seconds: number;
  active_ranges: [number, number][];
}

export interface Meter {
  beats_per_bar: 3 | 4;
  label: string;
  confidence: number;
  first_downbeat_s: number;
}

export interface TrackDescription {
  duration_s: number;
  sample_rate: number;
  tempo_bpm: number | null;
  beat_count: number;
  /** Beat times in seconds, ascending (engine 0.3.0 on; older results have none). */
  beats?: number[];
  /** The time signature (engine 0.3.2 on): absent in older results, null when the engine could not tell. */
  meter?: Meter | null;
  key: KeyEstimate | null;
  /** What the key was read from (engine 0.3.0 on): the parts without drums and vocals, or the whole mix. */
  key_source?: "pitched_parts" | "mix" | null;
  loudness_lufs: number | null;
  peak_dbfs: number;
  summary: string;
}

export interface EngineResult {
  schema_version: number;
  engine: { name: string; version: string };
  input: {
    path: string;
    container?: string;
    audio_codec?: string;
    original_sample_rate?: number;
    original_channels?: number;
  };
  audio: {
    sample_rate: number;
    channels: number;
    sample_format: string;
    duration_s: number;
    num_samples: number;
  };
  separator: {
    name: string;
    device: string;
    sources: string[];
    /**
     * Model-specific settings, passed through as the engine wrote them: may be null or absent
     * (`segment_s`, `overlap`, `batch_size`, `shifts`, `precision`, `members`...).
     */
    [setting: string]: unknown;
  };
  stems: StemInfo[];
  stem_revision?: string;
  description: TrackDescription;
  timings?: Record<string, number>;
  resources?: { peak_vram_mb: number | null };
  /** The decoded original kept next to the parts (absolute path), for the A/B; absent in older runs. */
  mix?: { path: string } | null;
  /** Changes made to the parts after the separation, oldest first (`rework`). */
  edits?: EditInfo[];
}

/** One change `rework` made to the parts (engine/CONTRACT.md, "rework"). */
export interface EditInfo {
  id: number;
  action: "redo" | "split" | "bleed" | string;
  part: string;
  /** The model that ran (redo, split); null for a bleed change. */
  model?: string | null;
  /** The bleed setting, -1 (less bleed) to 1 (more complete); null otherwise. */
  amount?: number | null;
  /** Safe to display. */
  label: string;
  /** The parts this change wrote. */
  changed: string[];
  seconds?: number | null;
  /** False once the parts from before this change were removed (storage prototype: only the
   * last change can be undone on its own; going back to the first separation always works). */
  undoable?: boolean;
}

/** Messages streamed from the Rust core over the run's Tauri channel. */
export type RunMessage =
  | { kind: "started"; run_dir: string; command: string }
  | { kind: "engine"; event: EngineEvent }
  | { kind: "stderr"; line: string };

/** What `start_run` resolves with once the engine exits successfully. */
export interface RunOutcome {
  run_dir: string;
  result: EngineResult;
}

/** Error categories produced by the Rust core (see src-tauri/src/error.rs). */
export type AppErrorKind =
  | "engine_not_found"
  | "spawn_failed"
  | "engine_failed"
  | "cancelled"
  | "bad_result"
  | "busy"
  | "invalid_input"
  | "io"
  | "setup_failed";

export interface AppError {
  kind: AppErrorKind;
  message: string;
  /** Engine `error_type` when the engine reported one. */
  engine_error_type?: string | null;
  /** Last stderr lines, for the "details" disclosure. */
  details?: string | null;
  /**
   * Link failures: why the link could not be read or fetched (private, age_restricted, network...).
   * Setup failures: network, disk, permission, damaged, unsupported, failed or cancelled.
   */
  reason?: string | null;
}

export interface EngineStatus {
  /** The command line as configured (program + arguments). */
  command: string[];
  /** Engine options appended after `--json` (e.g. ["--device", "cpu"]). */
  extra_args: string[];
  /** Separation model chosen in Settings; null = the engine's default. */
  model: string | null;
  /**
   * Where the command came from: "dev_venv" is engine/.venv of this checkout (development builds
   * only), "installed" the engine installed for the app by engine/scripts/install-for-app.
   */
  source: "env" | "settings" | "dev_venv" | "installed" | "default";
  /** The command line and extra options exactly as saved in Settings (null = not set). */
  saved_command: string | null;
  saved_extra_args: string | null;
  /** Absolute path of the program if it was found. */
  resolved_program: string | null;
  found: boolean;
  runs_dir: string;
  /** Where install-for-app puts the engine's program; the app looks there by itself. */
  installed_engine?: string;
}

/** One separator offered by the engine (`music-encoder-engine models --json`). */
export interface EngineModel {
  name: string;
  default: boolean;
  /** Stems the model outputs, or null if the engine could not inspect it. */
  sources: string[] | null;
  uses_accelerator: boolean | null;
  /** Test helpers that must not be offered to users. */
  development_only: boolean;
  description: string;
  problem?: string | null;
  /** Optional display fields (absent on engines that do not know them). */
  label?: string | null;
  /** Approximate size of the weights downloaded the first time the model is used. */
  download_mb?: number | null;
  /** Whether the weights are already on this machine; absent (unknown) from older engines. */
  downloaded?: boolean | null;
  /** Short note on what the weights may be used for. */
  licence?: string | null;
}

export interface ModelList {
  /** The model the engine uses on this machine when none is chosen (without CUDA, a faster one). */
  default: string | null;
  /** The model used when none is chosen and the run is forced onto the processor (`--device cpu`). */
  default_cpu?: string | null;
  /** Why the default is what it is, when the engine has something to say (e.g. no CUDA graphics card). */
  note?: string | null;
  /** The graphics accelerator `process --device auto` would use: "cuda", "mps" (Apple GPU) or null. */
  accelerator?: "cuda" | "mps" | null;
  models: EngineModel[];
}

/** One YouTube upload proposed for a Deezer track (`resolve`, `match.best` / `match.alternatives`). */
export interface MatchCandidate {
  url: string;
  title: string;
  channel: string;
  duration_s: number | null;
  thumbnail_url?: string | null;
  /** The thumbnail as a data: URI (the window never loads images from the network itself). */
  thumbnail_data?: string | null;
  score: number;
  confidence: "high" | "medium" | "low";
  duration_diff_s: number | null;
  /** What speaks for it, in plain words ("same length", "official audio"). */
  reasons: string[];
  /** What speaks against it ("live version", "17 s longer"). */
  warnings: string[];
}

export interface LinkSource {
  /** deezer, youtube, youtube_music, soundcloud, bandcamp or other. */
  site: string;
  /** Safe to display ("Deezer", "YouTube Music"...). */
  name: string;
}

/** `resolve` found one track: what will be fetched. */
export interface ResolvedTrack {
  schema_version: number;
  ok: true;
  kind: "track";
  input_url: string;
  source: LinkSource;
  title: string;
  artist?: string | null;
  duration_s?: number | null;
  thumbnail_url?: string | null;
  thumbnail_data?: string | null;
  /** The page whose audio `process` fetches (for Deezer: the best YouTube match). */
  page_url: string;
  uploader?: string | null;
  deezer?: { id: number; title: string; artist: string; album?: string | null; duration_s?: number | null; isrc?: string | null; link: string };
  match?: { site: string; query: string; best: MatchCandidate; alternatives: MatchCandidate[] };
  fetcher?: { name: string; version: string | null };
}

/** `resolve` found an album or a playlist: the user picks one track, which is resolved in turn. */
export interface ResolvedCollection {
  schema_version: number;
  ok: true;
  kind: "choose_track";
  input_url: string;
  source: LinkSource;
  collection: {
    type: "album" | "playlist" | string;
    title: string;
    artist?: string | null;
    page_url: string;
    thumbnail_url?: string | null;
    thumbnail_data?: string | null;
    total: number;
    tracks: { index: number; title: string; artist?: string | null; duration_s?: number | null; url: string }[];
  };
  fetcher?: { name: string; version: string | null };
}

export type Resolved = ResolvedTrack | ResolvedCollection;

/** One song found by `search` (Deezer): picking it resolves its `url` like a pasted Deezer link. */
export interface SearchResult {
  index: number;
  title: string;
  artist?: string | null;
  album?: string | null;
  duration_s?: number | null;
  /** The Deezer track page. */
  url: string;
  thumbnail_url?: string | null;
  thumbnail_data?: string | null;
}

/** `search --json -- <words>`: songs by artist or title (engine/CONTRACT.md, "Links"). */
export interface SearchResults {
  schema_version: number;
  ok: true;
  kind: "search";
  query: string;
  source: LinkSource;
  /** How many Deezer found in all (more than `results` when it found many). */
  total: number;
  results: SearchResult[];
}

/** What the app knows about a link when it starts a run on it (kept in the run's track.json). */
export interface RunMeta {
  title?: string | null;
  artist?: string | null;
  /** The link the user looked up, when it differs from what is fetched (a Deezer track). */
  source_url?: string | null;
  /** Safe to display ("Deezer", "YouTube"). */
  site?: string | null;
  thumbnail_data?: string | null;
}

/** One finished track in the library (src-tauri/src/library.rs `LibraryEntry`). */
export interface LibraryEntry {
  /** The run folder's name: what opening and deleting take. */
  id: string;
  run_dir: string;
  /** When the run started, "YYYY-MM-DDTHH:MM:SSZ". */
  created_utc: string;
  title: string;
  artist: string | null;
  /** The file path or the link that was separated. */
  input: string;
  is_link: boolean;
  /** The link the user looked up, when it differs from `input` (a Deezer track). */
  source_url: string | null;
  site: string | null;
  thumbnail_data: string | null;
  duration_s: number;
  tempo_bpm: number | null;
  key: string | null;
  /** The separator that made the parts. */
  model: string;
  /** Where it ran: "cuda" or "cpu". */
  device: string;
  /** Seconds per stage (decode_s, separate_s, total_s...): what time estimates learn from. */
  timings: Record<string, number>;
  /** The model was downloaded during this run: its load time is mostly the download. Absent from older apps. */
  first_download?: boolean;
  /** Changes made to the parts since the separation. */
  edits: number;
  parts: string[];
  /** Size of its folder on disk. */
  bytes: number;
}

/** Every finished track, newest first, and the folders of runs that never finished. */
export interface Library {
  entries: LibraryEntry[];
  unfinished: { id: string; bytes: number }[];
  /** Finished tracks that cannot be opened: a part is missing, or result.json does not read. */
  damaged?: { id: string; title: string; bytes: number }[];
  total_bytes: number;
  dir: string;
}

/** Where the mix will be written (chosen in the native save dialog). */
export interface ExportTarget {
  path: string;
}

export interface ExportDone {
  path: string;
  bytes: number;
}

export interface StemsExported {
  folder: string;
  files: string[];
}

export function isAppError(value: unknown): value is AppError {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "message" in value &&
    typeof (value as AppError).message === "string"
  );
}

/** Turn anything thrown by `invoke` into an AppError. */
export function toAppError(value: unknown): AppError {
  if (isAppError(value)) return value;
  const message = value instanceof Error ? value.message : String(value);
  return { kind: "io", message };
}

// ---------- the first-launch engine setup (src-tauri/src/setup.rs) ----------

/** Which PyTorch build the setup installs: with an NVIDIA graphics card, or for the processor. */
export type TorchBuild = "cuda" | "cpu";

export type SetupStep = "tools" | "ffmpeg" | "libraries" | "engine" | "check";

export interface NvidiaGpu {
  name: string;
  driver: string;
  memory_mb: number | null;
}

export interface SetupChoice {
  torch: TorchBuild;
  /** Everything the setup downloads for this choice. */
  download_bytes: number;
  /** Room the install takes (an estimate with a margin, measured on Windows). */
  disk_bytes: number;
  packages: number;
  /** What each downloading step fetches, to weigh the steps in one progress bar. */
  parts: { step: SetupStep; bytes: number }[];
}

/** `setup.json`: what the setup installed. */
export interface SetupRecord {
  fingerprint: string;
  engine_version: string;
  torch: TorchBuild;
  uv: string;
  ffmpeg: string | null;
  python: string | null;
  /** "cuda", "mps" or null (processor only), as the engine reported it. */
  accelerator: string | null;
  finished_utc: string;
}

export interface SetupStatus {
  /** The app can set its engine up on this system. */
  available: boolean;
  unavailable_reason: string | null;
  installed: SetupRecord | null;
  /** The app was updated since the setup ran: its engine needs the update too. */
  update_available: boolean;
  gpu: NvidiaGpu | null;
  recommended: TorchBuild | null;
  /** Why the graphics card is not recommended although there is one (an old driver). */
  recommendation_note: string | null;
  choices: SetupChoice[];
  install_dir: string;
  free_bytes: number | null;
  running: boolean;
  /** "windows", "macos"... */
  platform: string;
}

/** Streamed over the setup's channel. */
export type SetupEvent =
  | { kind: "plan"; steps: SetupStep[] }
  | { kind: "step_started"; step: SetupStep; total_bytes: number | null }
  | { kind: "progress"; step: SetupStep; fraction: number | null; done_bytes: number | null; message: string }
  | { kind: "step_done"; step: SetupStep }
  | { kind: "log"; line: string };
