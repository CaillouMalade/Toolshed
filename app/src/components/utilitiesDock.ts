// Where the Utilities panel goes and how wide it is (utilities-v2, 2026-12-11). No React and no
// DOM, so the tests run it as it is.
//
// On the desktop the panel is docked: a column on the right edge of the window, full height, and
// the app beside it narrows to make room (its layout rules are container queries on `.app`,
// styles.css), so nothing of the app is hidden. Its inner edge can be dragged, or moved with
// the arrow keys, between MIN_WIDTH and half the window, never leaving the app narrower than
// MIN_MAIN. A window too narrow for both (a browser preview under 620 px), the Android app, or a
// webview without container queries (WebKit before Safari 16) keeps the drawer over the page.

/** The panel's narrowest: the tuner's gauge and six string buttons still fit. */
export const MIN_WIDTH = 260;
/** As first opened, and after a double-click on its edge. */
export const DEFAULT_WIDTH = 336;
/** The app's narrowest beside it: the desktop layout's narrowest rules (styles.css, 420 px and
 *  under) take the page down to this. */
export const MIN_MAIN = 360;
/** One arrow key press; with Shift, four. */
export const KEY_STEP = 16;

/** Docked beside the app, or the drawer over it. */
export type DockMode = "docked" | "over";

export function dockMode(windowWidth: number, { phone = false, containerQueries = true } = {}): DockMode {
  if (phone || !containerQueries) return "over";
  return windowWidth - MIN_WIDTH >= MIN_MAIN ? "docked" : "over";
}

/** The widest the panel may be in this window: half of it, and never leaving the app under MIN_MAIN. */
export function maxWidth(windowWidth: number): number {
  return Math.max(MIN_WIDTH, Math.min(Math.floor(windowWidth / 2), windowWidth - MIN_MAIN));
}

/** The width shown for the one wanted (saved, dragged or keyed; null for the default). */
export function clampWidth(wanted: number | null, windowWidth: number): number {
  const w = wanted ?? DEFAULT_WIDTH;
  return Math.round(Math.min(maxWidth(windowWidth), Math.max(MIN_WIDTH, w)));
}

/** A key on the edge: the new width wanted, or null for a key it does not take. The edge is the
 *  panel's left: ← widens it, → narrows it; Home and End go to the narrowest and the widest. */
export function keyWidth(key: string, shift: boolean, width: number, windowWidth: number): number | null {
  const step = shift ? KEY_STEP * 4 : KEY_STEP;
  if (key === "ArrowLeft") return clampWidth(width + step, windowWidth);
  if (key === "ArrowRight") return clampWidth(width - step, windowWidth);
  if (key === "Home") return MIN_WIDTH;
  if (key === "End") return maxWidth(windowWidth);
  return null;
}

/** The width for a drag that started at `startX` with the panel `startWidth` wide, now at `x`. */
export function dragWidth(startWidth: number, startX: number, x: number, windowWidth: number): number {
  return clampWidth(startWidth + (startX - x), windowWidth);
}
