// Where a track's practice file is kept (practiceMemory.ts says what is in it). In the desktop
// app: `practice.json` in the run folder, through the practice_load and practice_save commands
// (playalong.rs), so it goes with the track. In the browser preview, which has no run folders:
// the web view's storage, keyed by the run folder's name as the capo is (playalong/capo.ts).
// With the flag off (prefs.ts) nothing is read and nothing is written.

import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./api";
import { readPracticeMemory } from "./prefs";
import { validPractice, type PracticeFile } from "./practiceMemory";

export type PracticeLoad =
  /** No file: the track opens as in v0.4.1. */
  | { status: "none" }
  | { status: "ok"; file: PracticeFile }
  /** A file this app cannot read (cut off, a newer version...): ignored, and never written over. */
  | { status: "invalid" };

/** The storage key of a track: its run folder's name. */
export function practiceKey(runDir: string): string {
  const id = runDir.split(/[\\/]/).filter(Boolean).pop() ?? runDir;
  return `musicEncoder.practice.${id}`;
}

/** The desktop app's commands, rather than the web view's storage (the browser preview mocks
 * the Tauri internals but has no run folders: it marks itself with `__musicEncoderPreview`). */
export function usesRunFolder(): boolean {
  return inTauri() && !("__musicEncoderPreview" in window);
}

type CommandLoad = { status: "none" } | { status: "ok"; file: unknown } | { status: "invalid" };

export async function loadPractice(runDir: string): Promise<PracticeLoad> {
  if (!readPracticeMemory()) return { status: "none" };
  if (usesRunFolder()) {
    try {
      const got = await invoke<CommandLoad>("practice_load", { runDir });
      if (got.status !== "ok") return got.status === "none" ? { status: "none" } : { status: "invalid" };
      const file = validPractice(got.file);
      return file ? { status: "ok", file } : { status: "invalid" };
    } catch {
      // Not read (the folder is gone, the command refused it): nothing is written this visit.
      return { status: "invalid" };
    }
  }
  let text: string | null;
  try {
    text = window.localStorage.getItem(practiceKey(runDir));
  } catch {
    return { status: "none" };
  }
  if (text === null) return { status: "none" };
  try {
    const file = validPractice(JSON.parse(text));
    return file ? { status: "ok", file } : { status: "invalid" };
  } catch {
    return { status: "invalid" };
  }
}

/** Write the file; false when it could not be kept (storage full or refused). */
export async function savePractice(runDir: string, file: PracticeFile): Promise<boolean> {
  if (!readPracticeMemory()) return false;
  if (usesRunFolder()) {
    try {
      await invoke("practice_save", { runDir, file });
      return true;
    } catch {
      return false;
    }
  }
  try {
    window.localStorage.setItem(practiceKey(runDir), JSON.stringify(file));
    return true;
  } catch {
    return false;
  }
}

/** Half a second after the last change. */
export const SAVE_DELAY_MS = 500;

/**
 * When to save: `change` is called with the file as it would be now, as often as the mixer
 * re-renders; it is written SAVE_DELAY_MS after the last change that made it different from what
 * was written, so a slider drag is one save and a re-render that changed nothing is none.
 * `flush` writes at once what is waiting (the track is left, the window closes).
 */
export class PracticeSaver {
  private runDir: string | null = null;
  private written = "";
  private waiting: PracticeFile | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly save: (runDir: string, file: PracticeFile) => unknown = savePractice,
    private readonly delayMs = SAVE_DELAY_MS,
  ) {}

  /** Start on a track: `loaded` is the file as it was read (nothing to write until it differs). */
  begin(runDir: string, loaded: PracticeFile | null): void {
    this.flush();
    this.runDir = runDir;
    this.written = loaded ? JSON.stringify(loaded) : "";
  }

  change(file: PracticeFile): void {
    if (this.runDir === null) return;
    const text = JSON.stringify(file);
    if (text === this.written) {
      this.cancel();
      this.waiting = null;
      return;
    }
    this.waiting = file;
    this.cancel();
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  /** Write now what is waiting, if anything. */
  flush(): void {
    this.cancel();
    const file = this.waiting;
    this.waiting = null;
    if (!file || this.runDir === null) return;
    const text = JSON.stringify(file);
    if (text === this.written) return;
    this.written = text;
    void this.save(this.runDir, file);
  }

  /** Leave the track: write what is waiting, then nothing more until the next `begin`. */
  end(last?: PracticeFile): void {
    if (last) this.change(last);
    this.flush();
    this.runDir = null;
    this.written = "";
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
