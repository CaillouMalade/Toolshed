// Light or night paper: the system's colour-scheme setting, for the code that draws with colours
// itself. The stylesheet needs none of this: night.css switches every colour token with the
// prefers-color-scheme media query, before the first paint. What the stylesheet cannot reach
// is what was drawn from the tokens once, in code: the pencil outlines (sketcher.ts), the
// rasterised textures, the waveforms and the tab (canvases). Those listen here and draw again
// when the setting changes while the app is open.

import { useSyncExternalStore } from "react";

export type Scheme = "light" | "dark";

/** The app's setting (Settings, Appearance): a scheme, or the system's ("system", the default).
 * The shell gives the window that theme, and the page's prefers-color-scheme follows it, so
 * nothing here changes: the media query below is still the one source of truth (paper.rs). */
export type Appearance = Scheme | "system";

export const APPEARANCES: readonly { value: Appearance; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

export const DARK_QUERY = "(prefers-color-scheme: dark)";

function query(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY) : null;
}

/** The scheme the page is drawn in now. */
export function currentScheme(): Scheme {
  return query()?.matches ? "dark" : "light";
}

/** Call `listener` each time the system switches between light and dark. Returns the unsubscribe. */
export function onSchemeChange(listener: (scheme: Scheme) => void): () => void {
  const mql = query();
  if (!mql) return () => {};
  const handler = (e: MediaQueryListEvent) => listener(e.matches ? "dark" : "light");
  // WebKit before Safari 14 has only the older addListener.
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }
  mql.addListener(handler);
  return () => mql.removeListener(handler);
}

/** The current scheme, re-rendering when it changes: a dependency for drawings made in code. */
export function useScheme(): Scheme {
  return useSyncExternalStore(onSchemeChange, currentScheme, () => "light");
}
