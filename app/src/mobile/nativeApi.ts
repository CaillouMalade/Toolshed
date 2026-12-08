// The phone's own Rust commands (src-tauri/src/mobile/mod.rs). The library commands are the
// desktop's names (src/api.ts) and are used from there.

import { Channel, invoke } from "@tauri-apps/api/core";
import { toAppError, type RunMessage, type RunOutcome } from "../contract";

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toAppError(err);
  }
}

export interface ModelStatus {
  ready: boolean;
  url: string;
  download_path: string;
  size: number;
}

export function modelStatus(): Promise<ModelStatus> {
  return call("mobile_model_status");
}

/** Check the finished download and put it in place (rejects when it is damaged). */
export function modelCheck(): Promise<boolean> {
  return call("mobile_model_check");
}

export function startRun(path: string, title: string | null, onMessage: (m: RunMessage) => void): Promise<RunOutcome> {
  const onEvent = new Channel<RunMessage>();
  onEvent.onmessage = onMessage;
  return call("mobile_start_run", { path, title, onEvent });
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
}

export interface NativeStatus {
  playing: boolean;
  ended: boolean;
  position_s: number;
  duration_s: number;
  failed: boolean;
}

export const player = {
  open: (runDir: string, buckets: number) => call<Opened>("player_open", { runDir, buckets }),
  close: () => call<void>("player_close"),
  play: () => call<void>("player_play"),
  pause: () => call<void>("player_pause"),
  seek: (seconds: number) => call<void>("player_seek", { seconds }),
  setGains: (gains: Record<string, number>) => call<void>("player_set_gains", { gains }),
  setSpeed: (speed: number, keepPitch: boolean) => call<void>("player_set_speed", { speed, keepPitch }),
  setSemitones: (semitones: number) => call<void>("player_set_semitones", { semitones }),
  setLoop: (start: number | null, end: number | null) => call<void>("player_set_loop", { start, end }),
  status: () => call<NativeStatus | null>("player_status"),
};
