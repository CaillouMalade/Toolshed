// The theme (Settings, Theme). Since v0.5.0-beta.3 the default is Sienna Grit; Pastel Hand-Drawn
// is the app's first look (stored as "default", its name before beta.3). Every theme follows the
// light or dark setting (scheme.ts) unless its entry says it has only one.
//
// A registry (utilities-v2, 2026-12-11): a theme is one entry in THEMES and one stylesheet whose
// every rule sits under <html data-theme="<id>"> (docs/THEMES.md says how to add one). Pastel
// Hand-Drawn is the base layer (tokens.css, night.css, styles.css): it has no attribute, so
// without one nothing of any other theme applies. The choice is kept in this computer's webview
// storage, like the other interface preferences (prefs.ts), and read before the first render, so
// the page is never drawn in another theme first.
//
// What the stylesheet cannot reach listens here, as it does for light and dark: the pencil
// outlines and paper textures (sketcher.ts, only in a theme marked `sketched`) and the canvases
// (waveforms, tab, chord shapes), which read the tokens again when the theme changes.

import { useSyncExternalStore } from "react";
import type { Scheme } from "./scheme";

export interface ThemeInfo {
  /** The value kept in storage and put in data-theme (lowercase letters, digits and dashes). */
  readonly id: string;
  /** What Settings shows. */
  readonly label: string;
  /** The grounds it draws: both follow Appearance; one alone is drawn whatever Appearance says. */
  readonly schemes: readonly Scheme[];
  /** Hand-drawn: the sketcher draws pencil outlines on .sketch and .btn and rasterises the paper
   *  textures. Only Pastel Hand-Drawn; every other theme draws its outlines in CSS. */
  readonly sketched?: boolean;
  /** Crisp: the icons and the start screen's drawing are drawn exact, without the pencil's
   *  wobble that Pastel Hand-Drawn and Sienna Grit keep (themes-polish, 2026-12-12). */
  readonly crisp?: boolean;
}

/** Every theme, in the order Settings offers them. To add one: docs/THEMES.md. */
export const THEMES = [
  { id: "sienna", label: "Sienna Grit", schemes: ["light", "dark"] },
  { id: "default", label: "Pastel Hand-Drawn", schemes: ["light", "dark"], sketched: true },
  { id: "glass", label: "Super Glass", schemes: ["light", "dark"], crisp: true },
  { id: "analog-digital", label: "Analog-Digital", schemes: ["light", "dark"], crisp: true },
  { id: "ultramarine", label: "Ultramarine", schemes: ["light", "dark"], crisp: true },
  { id: "tube-amp", label: "Tube Amp", schemes: ["light", "dark"], crisp: true },
  { id: "caldera-glacier", label: "Caldera Glacier", schemes: ["light", "dark"], crisp: true },
  { id: "hearth", label: "Hearth", schemes: ["light", "dark"], crisp: true },
] as const satisfies readonly ThemeInfo[];

export type Theme = (typeof THEMES)[number]["id"];

/** With nothing saved (a fresh install), something unknown, or storage that cannot be read. */
export const DEFAULT_THEME: Theme = "sienna";
/** The base layer: drawn with no data-theme attribute. */
export const BASE_THEME: Theme = "default";

const KEY = "musicEncoder.theme";

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && THEMES.some((t) => t.id === value);
}

/** The registry's entry for `theme`. */
export function themeInfo(theme: Theme): ThemeInfo {
  return THEMES.find((t) => t.id === theme) ?? THEMES[0];
}

/** The saved theme. Only choosing one in Settings saves it, so a saved "default" is someone who
 *  picked Pastel Hand-Drawn, and keeps it. Anything else falls back to DEFAULT_THEME. */
export function readTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(KEY);
    return isTheme(saved) ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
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

/** The theme the page is drawn in now (the attribute on the root element; none is the base). */
export function currentTheme(): Theme {
  const attr = typeof document !== "undefined" ? document.documentElement?.dataset?.theme : undefined;
  return isTheme(attr) && attr !== BASE_THEME ? attr : BASE_THEME;
}

/** The current theme draws pencil outlines and paper textures in code (sketcher.ts). */
export function isSketched(theme: Theme = currentTheme()): boolean {
  return themeInfo(theme).sketched === true;
}

/** The current theme draws its icons and drawings exact, without the pencil's wobble. */
export function isCrisp(theme: Theme = currentTheme()): boolean {
  return themeInfo(theme).crisp === true;
}

/** Draw the page in `theme`: the attribute on the root element, then everything listening. */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === currentTheme()) return;
  if (theme === BASE_THEME) delete root.dataset.theme;
  else root.dataset.theme = theme;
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
  return useSyncExternalStore(onThemeChange, currentTheme, () => BASE_THEME);
}
