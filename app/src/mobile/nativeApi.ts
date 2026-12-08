// The phone's own Rust commands (src-tauri/src/mobile/mod.rs): the native player, and carrying
// on with a separation Android stopped. Everything else is the desktop's (src/api.ts).

import { Channel, invoke } from "@tauri-apps/api/core";
import { toAppError, type RunMessage, type RunOutcome } from "../contract";

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toAppError(err);
  }
}

export interface Resumable {
  id: string;
  title: string;
}

/** Separations the system stopped half way, which can carry on. */
export function resumable(): Promise<Resumable[]> {
  return call("mobile_resumable");
}

export function resumeRun(id: string, onMessage: (m: RunMessage) => void): Promise<RunOutcome> {
  const onEvent = new Channel<RunMessage>();
  onEvent.onmessage = onMessage;
  return call("mobile_resume_run", { id, onEvent });
}

export interface Opened {
  duration_s: number;
  peaks: Record<string, number[]>;
  /** The run kept its original (mix.flac), for the A/B. */
  original: boolean;
}

/** The mix saved through Android's save dialog (mobile/export.rs `MixSaved`). */
export interface MixSaved {
  path: string;
  bytes: number;
  seconds: number;
  peak: number;
  gain: number;
}

export interface ExportProgress {
  step: "rendering" | "writing";
  fraction: number;
}

export interface NativeStatus {
  playing: boolean;
  ended: boolean;
  position_s: number;
  duration_s: number;
  failed: boolean;
}

export const player = {
  open: (runDir: string, buckets: number, title: string) => call<Opened>("player_open", { runDir, buckets, title }),
  close: () => call<void>("player_close"),
  play: () => call<void>("player_play"),
  pause: () => call<void>("player_pause"),
  seek: (seconds: number) => call<void>("player_seek", { seconds }),
  setGains: (gains: Record<string, number>) => call<void>("player_set_gains", { gains }),
  setSpeed: (speed: number, keepPitch: boolean) => call<void>("player_set_speed", { speed, keepPitch }),
  setSemitones: (semitones: number) => call<void>("player_set_semitones", { semitones }),
  setLoop: (start: number | null, end: number | null) => call<void>("player_set_loop", { start, end }),
  setMetronome: (beats: readonly number[], on: boolean, db: number) => call<void>("player_set_metronome", { beats, on, db }),
  setListen: (original: boolean) => call<boolean>("player_set_listen", { original }),
  exportMix: (
    req: { gains: Record<string, number>; speed: number; keepPitch: boolean; semitones: number; format: string; suggestedName: string },
    onProgress: (p: ExportProgress) => void,
  ) => {
    const channel = new Channel<ExportProgress>();
    channel.onmessage = onProgress;
    return call<MixSaved | null>("export_mix_native", { ...req, onProgress: channel });
  },
  cancelExport: () => call<void>("export_mix_cancel"),
  status: () => call<NativeStatus | null>("player_status"),
};
