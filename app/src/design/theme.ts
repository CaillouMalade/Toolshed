// The theme (Settings, Theme): Sienna Grit, the default since v0.5.0-beta.3, or Pastel Hand-Drawn,
// the app's first look (its value is "default", its name before beta.3). Both follow the light or
// dark setting (scheme.ts).
//
// Sienna Grit is a layer of tokens and component rules (sienna.css) that applies under one
// attribute on the root element, <html data-theme="sienna">. Without the attribute nothing of it
// applies, and the page is Pastel Hand-Drawn. The choice is kept in this
// computer's webview storage, like the other interface preferences (prefs.ts), and read before
// the first render, so the page is never drawn in the other theme first.
//
// What the stylesheet cannot reach listens here, as it does for light and dark: the pencil
// outlines (sketcher.ts, none in Sienna Grit) and the canvases (waveforms, tab, chord shapes).

import { useSyncExternalStore } from "react";

export type Theme = "default" | "sienna";

export const THEMES: readonly { value: Theme; label: string }[] = [
  { value: "sienna", label: "Sienna Grit" },
  { value: "default", label: "Pastel Hand-Drawn" },
];

const KEY = "musicEncoder.theme";

/** The saved theme. Only choosing one in Settings saves it, so a saved "default" is someone who
 *  picked Pastel Hand-Drawn, and keeps it. Nothing saved (a fresh install, or nobody ever chose),
 *  something unknown or storage that cannot be read: Sienna Grit. */
export function readTheme(): Theme {
  try {
    return window.localStorage.getItem(KEY) === "default" ? "default" : "sienna";
  } catch {
    return "sienna";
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
