// The interface size (Settings, Interface size): the whole page zoomed like a browser page, by the
// webview itself (src-tauri `set_interface_zoom`), so text, drawings, canvases and clicks stay in
// step. Saved in settings.json and applied before the window shows (lib.rs `setup`).

/** The sizes the - and + buttons and Ctrl/Cmd - and + step through. */
export const ZOOM_STEPS = [0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75] as const;

/** The next size up (+1) or down (-1) from `zoom`, staying on the ends. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((z) => z > zoom + 1e-6) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((z) => z < zoom - 1e-6) ?? ZOOM_STEPS[0];
}

/** "110%" */
export function zoomPercent(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

/** What Ctrl (Cmd on a Mac) with a key does to the interface size, or null. */
export function zoomKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, mac: boolean): "in" | "out" | "reset" | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  if (e.key === "+" || e.key === "=") return "in";
  if (e.key === "-" || e.key === "_") return "out";
  if (e.key === "0") return "reset";
  return null;
}

/** On a Mac the modifier is Cmd. */
export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);
}
