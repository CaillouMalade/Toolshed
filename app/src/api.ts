// Thin wrappers around the Rust commands (src-tauri/src/lib.rs). Every
// rejection is normalised to AppError so the UI has one error shape.

import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  EngineStatus,
  ExportDone,
  ExportTarget,
  Library,
  LibraryEntry,
  ModelList,
  Resolved,
  RunMessage,
  RunMeta,
  RunOutcome,
  SearchResults,
  SetupEvent,
  SetupRecord,
  SetupStatus,
  StemsExported,
  TorchBuild,
} from "./contract";
import { toAppError } from "./contract";
import type { ReworkChange } from "./fixes";
import type { Appearance } from "./design/scheme";

async function call<T>(cmd: string, args?: Record<string, unknown> | Uint8Array): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toAppError(err);
  }
}

export function engineStatus(): Promise<EngineStatus> {
  return call("engine_status");
}

export function setEngineCommand(command: string | null, extraArgs: string | null): Promise<EngineStatus> {
  return call("set_engine_command", { command, extraArgs });
}

/** Save the separation model (null = the engine's default). */
export function setEngineModel(model: string | null): Promise<EngineStatus> {
  return call("set_engine_model", { model });
}

/** The separators the configured engine offers (takes a few seconds: the engine starts Python). */
export function engineModels(): Promise<ModelList> {
  return call("engine_models");
}

/**
 * Run the engine on a file path or an http(s) link. `title` names a link's run folder; `meta`
 * (a link's title, artist, picture) is kept with the run for the library.
 */
export function startRun(
  input: string,
  onMessage: (m: RunMessage) => void,
  title?: string | null,
  meta?: RunMeta | null,
  model?: string | null,
): Promise<RunOutcome> {
  const channel = new Channel<RunMessage>();
  channel.onmessage = onMessage;
  return call("start_run", { input, title: title ?? null, meta: meta ?? null, model: model ?? null, onEvent: channel });
}

/**
 * Separate a library track again with `model` (null = the one chosen in Settings), from the
 * original it kept: nothing is fetched again. The first separation stays in the library.
 */
export function separateAgain(id: string, model: string | null, onMessage: (m: RunMessage) => void): Promise<RunOutcome> {
  const channel = new Channel<RunMessage>();
  channel.onmessage = onMessage;
  return call("separate_again", { id, model, onEvent: channel });
}

/** Change the parts of a library track (redo, split, bleed, undo, reset); resolves with its new result. */
export function reworkTrack(id: string, change: ReworkChange, onMessage: (m: RunMessage) => void): Promise<RunOutcome> {
  const channel = new Channel<RunMessage>();
  channel.onmessage = onMessage;
  return call("rework_track", { id, change, onEvent: channel });
}

/** Songs by artist or title (`<engine> search`; Deezer, about a second, needs the network). */
export function searchTracks(query: string): Promise<SearchResults> {
  return call("search_tracks", { query });
}

/** Every track already separated, newest first. */
export function libraryList(): Promise<Library> {
  return call("library_list");
}

/** The newest finished run of a file path or a link (any of `inputs`), or null. */
export function libraryFind(inputs: string[]): Promise<LibraryEntry | null> {
  return call("library_find", { inputs });
}

/** A finished run, read from disk: the same answer as a run that just ended. */
export function libraryOpen(id: string): Promise<RunOutcome> {
  return call("library_open", { id });
}

/** Delete a run's folder; resolves with the library as it is now. With `unfinishedOnly` (the bulk
 *  clean-up), a run that has a result by now is a finished track and is kept. */
export function libraryDelete(id: string, unfinishedOnly = false): Promise<Library> {
  return call("library_delete", { id, unfinishedOnly });
}

/** What a link would fetch (`<engine> resolve <link> --json`; a few seconds, needs the network). */
export function resolveLink(url: string): Promise<Resolved> {
  return call("resolve_link", { url });
}

/** The link inside a dropped `.url` / `.webloc` shortcut, or null for any other file. */
export function linkFromShortcut(path: string): Promise<string | null> {
  return call("link_from_shortcut", { path });
}

export function cancelRun(): Promise<boolean> {
  return call("cancel_run");
}

/**
 * A stem ready to play (src/mixer/pcm.ts): decoded, its waveform measured in `buckets` peaks,
 * and converted to `targetRate` (the audio device's rate; null keeps the file's).
 */
export function readStemPcm(path: string, targetRate: number | null, buckets = 0): Promise<ArrayBuffer> {
  return call("read_stem_pcm", { path, targetRate, buckets });
}

/** Bytes sent per `export_chunk` call. */
export const EXPORT_CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * Ask where to save (native dialog on the Rust side) and open the file.
 * Resolves with null if the user closed the dialog.
 */
export function exportBegin(suggestedName: string): Promise<ExportTarget | null> {
  return call("export_begin", { suggestedName });
}

/** Append raw bytes to the export in progress; resolves with the total written so far. */
export function exportChunk(bytes: Uint8Array): Promise<number> {
  return call("export_chunk", bytes);
}

export function exportFinish(): Promise<ExportDone> {
  return call("export_finish");
}

export function exportAbort(): Promise<boolean> {
  return call("export_abort");
}

/** Copy stem files into a folder the user picks. Resolves with null if the dialog was closed. */
export function exportStems(stems: { name: string; path: string }[], baseName: string): Promise<StemsExported | null> {
  return call("export_stems", { stems, baseName });
}

/** Send a finished file to the Rust side in chunks. Aborts the export if a chunk fails. */
export async function writeExport(bytes: Uint8Array, onProgress?: (fraction: number) => void, cancelled?: () => boolean): Promise<ExportDone> {
  try {
    for (let offset = 0; offset < bytes.length; offset += EXPORT_CHUNK_BYTES) {
      if (cancelled?.()) throw new Error("Export cancelled");
      await exportChunk(bytes.subarray(offset, Math.min(bytes.length, offset + EXPORT_CHUNK_BYTES)));
      onProgress?.(Math.min(1, (offset + EXPORT_CHUNK_BYTES) / bytes.length));
    }
    if (cancelled?.()) throw new Error("Export cancelled");
    return await exportFinish();
  } catch (err) {
    await exportAbort().catch(() => false);
    throw err;
  }
}

/** What the first-launch engine setup would download here, and whether it already ran. */
export function setupStatus(): Promise<SetupStatus> {
  return call("setup_status");
}

/** Download and install the engine; resolves once the engine has started, rejects with the reason. */
export function setupStart(torch: TorchBuild, onEvent: (e: SetupEvent) => void): Promise<SetupRecord> {
  const channel = new Channel<SetupEvent>();
  channel.onmessage = onEvent;
  return call("setup_start", { torch, onEvent: channel });
}

export function setupCancel(): Promise<boolean> {
  return call("setup_cancel");
}

/** The saved appearance (Settings): "light", "dark" or "system". */
export function getAppearance(): Promise<Appearance> {
  return call("get_appearance");
}

/** Save the appearance; the window and the page switch at once (the window's theme). */
export function setAppearance(appearance: Appearance): Promise<Appearance> {
  return call("set_appearance", { appearance });
}

/** The saved interface size as a zoom factor (1 = 100%). */
export function getInterfaceZoom(): Promise<number> {
  return call("get_interface_zoom");
}

/** Save the interface size; the window zooms at once. Returns the size applied. */
export function setInterfaceZoom(zoom: number): Promise<number> {
  return call("set_interface_zoom", { zoom });
}

/** Save the activity log where the user picks (home folder and user name hidden). Null if the dialog was closed. */
export function activitySave(): Promise<string | null> {
  return call("activity_save");
}

/** One line in the activity log: an app event worth having in a bug report. Never fails. */
export function activityNote(kind: string, message: string): void {
  if (!inTauri()) return;
  call("activity_note", { kind, message }).catch(() => undefined);
}

/** True when running inside the Tauri webview (false in a plain browser tab). */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
