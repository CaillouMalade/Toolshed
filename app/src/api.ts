// Thin wrappers around the Rust commands (src-tauri/src/lib.rs). Every
// rejection is normalised to AppError so the UI has one error shape.

import { Channel, invoke } from "@tauri-apps/api/core";
import type { EngineStatus, RunMessage, RunOutcome } from "./contract";
import { toAppError } from "./contract";

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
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

export function startRun(input: string, onMessage: (m: RunMessage) => void): Promise<RunOutcome> {
  const channel = new Channel<RunMessage>();
  channel.onmessage = onMessage;
  return call("start_run", { input, onEvent: channel });
}

export function cancelRun(): Promise<boolean> {
  return call("cancel_run");
}

/** Raw WAV bytes of a stem (Tauri returns an ArrayBuffer for ipc::Response). */
export function readStem(path: string): Promise<ArrayBuffer> {
  return call("read_stem", { path });
}

/** True when running inside the Tauri webview (false in a plain browser tab). */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
