// What the Android shell offers the page (src-tauri/gen/android: MainActivity.kt): picking a
// file, and what other apps share to Toolshed (a file, or a link as text). Its answers arrive as
// events. The Rust core reaches the rest of Android itself (ToolshedPlugin.kt).

export interface AndroidBridge {
  /** The page listens from now on; returns the events that came before (a JSON array). */
  ready(): string;
  pickFile(): void;
}

export type AndroidEvent =
  | { type: "file_arriving" }
  | { type: "file"; path: string; name: string }
  | { type: "file_failed"; message: string }
  | { type: "pick_cancelled" }
  /** Text shared to the app: a link (YouTube, Deezer...) or words to search for. */
  | { type: "text"; text: string };

type Listener = (ev: AndroidEvent) => void;

interface AndroidWindow {
  ToolshedAndroid?: AndroidBridge;
  __toolshedAndroid?: (ev: AndroidEvent) => void;
}

const w = (): AndroidWindow => (typeof window === "undefined" ? {} : (window as unknown as AndroidWindow));

/** The shell's bridge, or null outside the Android app (the desktop, the tests). */
export function androidBridge(): AndroidBridge | null {
  return w().ToolshedAndroid ?? null;
}

export function isAndroidApp(): boolean {
  return androidBridge() !== null;
}

/** What the app runs on, in "on this computer" and the like. */
export function thisDevice(): "phone" | "computer" {
  return isAndroidApp() ? "phone" : "computer";
}

const listeners = new Set<Listener>();
let started = false;

/**
 * Hear the shell's events. The first listener also collects what arrived before the page was
 * ready (a file shared to the app while it was closed).
 */
export function onAndroidEvent(listener: Listener): () => void {
  listeners.add(listener);
  const bridge = androidBridge();
  if (bridge && !started) {
    started = true;
    w().__toolshedAndroid = (ev) => listeners.forEach((l) => l(ev));
    let early: AndroidEvent[] = [];
    try {
      early = JSON.parse(bridge.ready()) as AndroidEvent[];
    } catch {
      early = [];
    }
    // After this call returns, so the caller's own state is set up first.
    if (early.length) queueMicrotask(() => early.forEach((ev) => listeners.forEach((l) => l(ev))));
  }
  return () => {
    listeners.delete(listener);
  };
}
