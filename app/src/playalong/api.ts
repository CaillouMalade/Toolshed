// Thin wrappers around the play-along commands (src-tauri/src/playalong.rs).

import { Channel, invoke } from "@tauri-apps/api/core";
import type { RunMessage } from "../contract";
import { toAppError } from "../contract";
import type { ChordEdits, Job, LyricsQuery, SavedPlayAlong } from "./types";

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toAppError(err);
  }
}

/** What was already made for the track in `runDir` (instant: files read from disk). */
export function loadPlayAlong(runDir: string): Promise<SavedPlayAlong> {
  return call("playalong_load", { runDir });
}

/** Make the chords, a tab or the lyrics; resolves with the file the engine wrote. */
export function runPlayAlong(runDir: string, job: Job, onMessage: (m: RunMessage) => void, lyrics?: LyricsQuery): Promise<unknown> {
  const channel = new Channel<RunMessage>();
  channel.onmessage = onMessage;
  return call("playalong_run", { runDir, job, lyrics: lyrics ?? null, onEvent: channel });
}

/** Keep a pasted chord sheet next to the track; then run the `chord_sheet` job to line it up. */
export function saveChordSheet(runDir: string, text: string): Promise<void> {
  return call("chord_sheet_save", { runDir, text });
}

/** Keep the chords fixed by hand (and which line is used); the engine never overwrites them. */
export function saveChordEdits(runDir: string, edits: ChordEdits): Promise<void> {
  return call("chord_edits_save", { runDir, edits });
}

/** The optional chord model's download, in MB (engine: chordmodel.WEIGHTS). */
export const CHORD_MODEL_MB = 28;

export function cancelPlayAlong(): Promise<boolean> {
  return call("playalong_cancel");
}

/** Whether transcribing the singing can start without the speech model's first download. */
export function speechModelReady(): Promise<boolean> {
  return call("speech_model_ready");
}

/** The speech model's download, in MB (engine: WHISPER_DOWNLOAD_MB). */
export const SPEECH_MODEL_MB = 486;
