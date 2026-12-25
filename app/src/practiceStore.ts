// Where a track's practice files are kept (practiceMemory.ts and drills.ts say what is in them).
// In the desktop app: `practice.json` and `drills.json` in the run folder, through the
// practice_load and practice_save, drills_load and drills_save commands (playalong.rs), so they
// go with the track. In the browser preview, which has no run folders:
// the web view's storage, keyed by the run folder's name as the capo is (playalong/capo.ts).
// With the flag off (prefs.ts) nothing is read and nothing is written.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "./api";
import { readPracticeMemory } from "./prefs";
import { validPractice, type PracticeFile } from "./practiceMemory";
import { validDrills, type DrillsFile } from "./drills";

export type FileLoad<T> =
  /** No file: the track opens as in v0.4.1. */
  | { status: "none" }
  | { status: "ok"; file: T }
  /** A file this app cannot read (cut off, a newer version...): ignored, and never written over. */
  | { status: "invalid" };
export type PracticeLoad = FileLoad<PracticeFile>;
export type DrillsLoad = FileLoad<DrillsFile>;

/** One of the track's files: its commands (`<name>_load`, `<name>_save`), its storage key and its check. */
interface FileKind<T> {
  name: "practice" | "drills";
  valid: (raw: unknown) => T | null;
}
const PRACTICE: FileKind<PracticeFile> = { name: "practice", valid: validPractice };
const DRILLS: FileKind<DrillsFile> = { name: "drills", valid: validDrills };

function storageKey(kind: FileKind<unknown>, runDir: string): string {
  const id = runDir.split(/[\\/]/).filter(Boolean).pop() ?? runDir;
  return `musicEncoder.${kind.name}.${id}`;
}

/** The storage key of a track: its run folder's name. */
export function practiceKey(runDir: string): string {
  return storageKey(PRACTICE, runDir);
}

export function drillsKey(runDir: string): string {
  return storageKey(DRILLS, runDir);
}

/** The desktop app's commands, rather than the web view's storage (the browser preview mocks
 * the Tauri internals but has no run folders: it marks itself with `__musicEncoderPreview`). */
export function usesRunFolder(): boolean {
  return inTauri() && !("__musicEncoderPreview" in window);
}

type CommandLoad = { status: "none" } | { status: "ok"; file: unknown } | { status: "invalid" };

export const loadPractice = (runDir: string): Promise<PracticeLoad> => loadFile(PRACTICE, runDir);
export const loadDrills = (runDir: string): Promise<DrillsLoad> => loadFile(DRILLS, runDir);

async function loadFile<T>(kind: FileKind<T>, runDir: string): Promise<FileLoad<T>> {
  if (!readPracticeMemory()) return { status: "none" };
  if (usesRunFolder()) {
    try {
      const got = await invoke<CommandLoad>(`${kind.name}_load`, { runDir });
      if (got.status !== "ok") return got.status === "none" ? { status: "none" } : { status: "invalid" };
      const file = kind.valid(got.file);
      return file ? { status: "ok", file } : { status: "invalid" };
    } catch {
      // Not read (the folder is gone, the command refused it): nothing is written this visit.
      return { status: "invalid" };
    }
  }
  let text: string | null;
  try {
    text = window.localStorage.getItem(storageKey(kind, runDir));
  } catch {
    return { status: "invalid" };
  }
  if (text === null) return { status: "none" };
  try {
    const file = kind.valid(JSON.parse(text));
    return file ? { status: "ok", file } : { status: "invalid" };
  } catch {
    return { status: "invalid" };
  }
}

/** Write the file; false when it could not be kept (storage full or refused). */
export const savePractice = (runDir: string, file: PracticeFile): Promise<boolean> => saveFile(PRACTICE, runDir, file);
export const saveDrills = (runDir: string, file: DrillsFile): Promise<boolean> => saveFile(DRILLS, runDir, file);

async function saveFile<T>(kind: FileKind<T>, runDir: string, file: T): Promise<boolean> {
  if (!readPracticeMemory()) return false;
  if (usesRunFolder()) {
    try {
      await invoke(`${kind.name}_save`, { runDir, file });
      return true;
    } catch {
      return false;
    }
  }
  try {
    const old = window.localStorage.getItem(storageKey(kind, runDir));
    if (old !== null && !kind.valid(JSON.parse(old))) return false;
    window.localStorage.setItem(storageKey(kind, runDir), JSON.stringify(file));
    return true;
  } catch {
    return false;
  }
}

/** The event the desktop app sends before its window closes (playalong.rs, FLUSH_EVENT). */
export const FLUSH_EVENT = "practice-flush";

/**
 * Run `write` when the window is about to close. In the desktop app the write is a command,
 * which the page cannot finish once the window is gone: the app is asked to wait for it
 * (`practice_watch_close`), says when (FLUSH_EVENT) and is told when it is done
 * (`practice_flushed`). In the browser preview the storage write is immediate, on the page's own
 * events. Returns the clean-up.
 */
export function onWindowClosing(write: () => Promise<unknown>): () => void {
  if (usesRunFolder()) {
    let gone = false;
    let stop: (() => void) | null = null;
    listen<number>(FLUSH_EVENT, async ({ payload: attempt }) => {
      let failed = true;
      try {
        failed = (await write()) === false;
      } finally {
        await invoke("practice_flushed", { attempt, failed }).catch(() => {});
      }
    }).then(
      (unlisten) => {
        if (gone) return unlisten();
        stop = unlisten;
        void invoke("practice_watch_close").catch(() => {});
      },
      () => {},
    );
    return () => {
      gone = true;
      stop?.();
    };
  }
  const now = () => void write();
  window.addEventListener("pagehide", now);
  window.addEventListener("beforeunload", now);
  return () => {
    window.removeEventListener("pagehide", now);
    window.removeEventListener("beforeunload", now);
  };
}

/** Half a second after the last change. */
export const SAVE_DELAY_MS = 500;

/**
 * When to save: `change` is called with the file as it would be now, as often as the mixer
 * re-renders; it is written SAVE_DELAY_MS after the last change that made it different from what
 * was written, so a slider drag is one save and a re-render that changed nothing is none.
 * `flush` writes at once what is waiting (the track is left, the window closes).
 */
class FileSaver<T> {
  private runDir: string | null = null;
  private written = "";
  private waiting: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private pending = new Map<string, T>();
  private failed = new Set<string>();

  constructor(
    private readonly read: (runDir: string) => Promise<FileLoad<T>>,
    private readonly save: (runDir: string, file: T) => unknown,
    private readonly delayMs: number,
    private readonly onFailure?: (failed: boolean) => void,
    /** Write this long after the first change waiting, whatever follows, rather than after the last. */
    private readonly steady = false,
  ) {}

  /** Read after earlier writes. A failed write stays recoverable on a same-session reopen. */
  async load(dir: string): Promise<FileLoad<T>> {
    await this.flush();
    const got = await this.read(dir);
    const pending = this.pending.get(dir);
    return pending && got.status !== "invalid" ? { status: "ok", file: pending } : got;
  }

  begin(runDir: string, loaded: T | null): void {
    if (this.runDir) this.end();
    this.runDir = runDir;
    this.written = loaded && !this.pending.has(runDir) ? JSON.stringify(loaded) : "";
  }

  change(file: T): void {
    if (!this.runDir) return;
    if (!this.steady) this.cancel();
    const last = this.pending.get(this.runDir);
    this.waiting = JSON.stringify(file) === (last ? JSON.stringify(last) : this.written) ? null : file;
    if (!this.waiting) this.cancel();
    else this.timer ??= setTimeout(() => void this.flush(), this.delayMs);
  }

  /** One writer. If a change arrives during a write it always follows that write, even
   * when it restores the original value. Never mark a rejected snapshot as committed. */
  async flush(): Promise<void> {
    this.cancel();
    if (this.waiting && this.runDir) this.pending.set(this.runDir, this.waiting);
    this.waiting = null;
    if (this.writing) return this.writing;
    if (!this.pending.size) return;
    const drain = async () => {
      const attempted = new Map<string, T>();
      for (;;) {
        const next = [...this.pending].find(([dir, file]) => attempted.get(dir) !== file);
        if (!next) break;
        const [dir, file] = next;
        attempted.set(dir, file);
        let ok = false;
        try {
          ok = (await this.save(dir, file)) !== false;
        } catch {
          await Promise.resolve(); // also yield when save threw synchronously
          // Leave the snapshot pending for Retry, the next edit, track change or close.
        }
        if (ok) {
          if (dir === this.runDir) this.written = JSON.stringify(file);
          if (this.pending.get(dir) === file) this.pending.delete(dir);
          this.failed.delete(dir);
        } else this.failed.add(dir);
        this.onFailure?.(this.failed.size > 0);
      }
      this.writing = null;
    };
    this.writing = drain();
    return this.writing;
  }

  async close(last?: T): Promise<boolean> {
    if (last) this.change(last);
    await this.flush();
    return this.pending.size === 0;
  }

  end(last?: T): void {
    if (last) this.change(last);
    void this.flush();
    this.runDir = null;
    this.written = "";
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

export class PracticeSaver extends FileSaver<PracticeFile> {
  constructor(save: (runDir: string, file: PracticeFile) => unknown = savePractice, delayMs = SAVE_DELAY_MS, onFailure?: (failed: boolean) => void) {
    super(loadPractice, save, delayMs, onFailure);
  }
}

/** The drills change with each pass, and a short loop's passes come faster than the delay: a
 * write that waited for them to stop would never come. */
export class DrillsSaver extends FileSaver<DrillsFile> {
  constructor(save: (runDir: string, file: DrillsFile) => unknown = saveDrills, delayMs = SAVE_DELAY_MS, onFailure?: (failed: boolean) => void) {
    super(loadDrills, save, delayMs, onFailure, true);
  }
}
