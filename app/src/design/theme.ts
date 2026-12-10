// The theme (Settings, Theme): the app's own look ("default", Pastel Hand-Drawn) or Sienna Grit,
// Arthur's second design pack. Both follow the light or dark setting (scheme.ts).
//
// Sienna Grit is a layer of tokens and component rules (sienna.css) that applies under one
// attribute on the root element, <html data-theme="sienna">. Without the attribute nothing of it
// applies, so the default theme is the page as it always was. The choice is kept in this
// computer's webview storage, like the other interface preferences (prefs.ts), and read before
// the first render, so the page is never drawn in the other theme first.
//
// What the stylesheet cannot reach listens here, as it does for light and dark: the pencil
// outlines (sketcher.ts, none in Sienna Grit) and the canvases (waveforms, tab, chord shapes).

import { useSyncExternalStore } from "react";

export type Theme = "default" | "sienna";

export const THEMES: readonly { value: Theme; label: string }[] = [
  { value: "default", label: "Pastel Hand-Drawn" },
  { value: "sienna", label: "Sienna Grit" },
];

const KEY = "musicEncoder.theme";

/** The saved theme ("default" when nothing, or something unknown, was saved). */
export function readTheme(): Theme {
  try {
    return window.localStorage.getItem(KEY) === "sienna" ? "sienna" : "default";
  } catch {
    return "default";
  }
}

function writeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(KEY, theme);
  } catch {
    // Not kept: the theme lasts until the app is closed.
  }
}

const listeners = new Set<(theme: Theme) => void>();

/** The theme the page is drawn in now (the attribute on the root element). */
export function currentTheme(): Theme {
  return typeof document !== "undefined" && document.documentElement?.dataset?.theme === "sienna" ? "sienna" : "default";
}

/** Draw the page in `theme`: the attribute on the root element, then everything listening. */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === currentTheme()) return;
  if (theme === "sienna") root.dataset.theme = "sienna";
  else delete root.dataset.theme;
  for (const l of [...listeners]) l(theme);
}

/** Choose a theme in Settings: drawn at once and kept for the next start. */
export function chooseTheme(theme: Theme): void {
  writeTheme(theme);
  applyTheme(theme);
}

/** Call `listener` each time the theme changes. Returns the unsubscribe. */
export function onThemeChange(listener: (theme: Theme) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current theme, re-rendering when it changes: a dependency for drawings made in code. */
export function useTheme(): Theme {
  return useSyncExternalStore(onThemeChange, currentTheme, () => "default");
}
