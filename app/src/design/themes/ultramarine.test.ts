import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, darkTokens, lightTokens, resolver } from "../../test/colour";

// Ultramarine (themes/ultramarine.css): the pack's values, and its targets measured in both grounds
// (text 4.5:1, every edge and the focus ring 3:1), as sienna.test.ts does for Sienna Grit.

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const css = readFileSync(here("./ultramarine.css"), "utf8");
const source = css.replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|\([^)]*\)|[^;"])+);/g)) tokens.set(m[1], m[2].trim());
  return tokens;
}

/** Every `:root[data-theme="ultramarine"] { ... }` block at the top level, or inside `@media <media>`. */
function blocks(media: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(/:root\[data-theme="ultramarine"\]\s*\{([^}]*)\}/g)) {
    const before = source.slice(0, m.index);
    const open = before.lastIndexOf("@media");
    const inside = open >= 0 && (before.slice(open).match(/\{/g)?.length ?? 0) > (before.slice(open).match(/\}/g)?.length ?? 0);
    const query = inside ? (/@media\s*([^{]*)\{/.exec(before.slice(open))?.[1].trim() ?? null) : null;
    if (query === media) for (const [k, v] of declarations(m[1])) out.set(k, v);
  }
  return out;
}

const light = new Map([...lightTokens(), ...blocks(null)]);
const dark = new Map([...darkTokens(), ...blocks(null), ...blocks("(prefers-color-scheme: dark)")]);
const grounds = { light: resolver(light), dark: resolver(dark) };

const SURFACES = ["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--um-tint"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

describe("Ultramarine: the pack's values", () => {
  it("mirrors the pack's Ultramarine palette in the light ground, value for value", () => {
    const l = grounds.light;
    const pack: Record<string, string> = {
      "--color-paper": "#F2F1EC", "--color-paper-raised": "#FFFFFF", "--color-paper-sunken": "#E6E5DF", "--um-tint": "#E2E3FA",
      "--color-ink": "#15161C", "--color-ink-soft": "#43465A", "--color-ink-muted": "#5C5F70", "--color-line": "#3A3D4C",
      "--color-line-faint": "#C8C7BF", "--color-primary": "#3437D9", "--um-on-primary": "#FFFFFF", "--color-primary-hover": "#2326B0",
      "--um-accent": "#D4F25A", "--um-on-accent": "#15161C", "--um-shadow": "#3437D9", "--color-focus": "#D0115B",
      "--color-success-fg": "#1E6B3A", "--color-warning-fg": "#7F4C00", "--color-danger-fg": "#B3261E", "--color-info-fg": "#2943A6",
    };
    for (const [token, hex] of Object.entries(pack)) expect(l(token), token).toBe(hex);
  });

  it("gives the status backgrounds the pack's mix: 13 % of the colour over paper", () => {
    const l = grounds.light;
    const mix = (a: string, b: string, p: number) =>
      "#" + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p)).toString(16).padStart(2, "0")).join("").toUpperCase();
    for (const s of ["success", "warning", "danger", "info"]) expect(l(`--color-${s}-bg`), s).toBe(mix(l(`--color-${s}-fg`), l("--color-paper"), 0.13));
  });

  it("redefines in the dark ground every colour of the light one", () => {
    const top = blocks(null);
    const colours = [...top.keys()].filter((k) => k.startsWith("--um-") && /^#[0-9A-F]{6,8}$/i.test(top.get(k) ?? ""));
    const night = blocks("(prefers-color-scheme: dark)");
    expect(colours.length).toBeGreaterThan(30);
    expect(colours.filter((k) => !night.has(k))).toEqual([]);
  });
});

describe.each(["light", "dark"] as const)("Ultramarine, %s ground: contrast at the pack's targets", (ground) => {
  const r = grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 on the paper, the surface, the wells and the tint", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--color-primary", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the text on primary and on the lime at 4.5:1, hovered too", () => {
    expect(c("--um-on-primary", "--color-primary")).toBeGreaterThanOrEqual(4.5);
    expect(c("--um-on-primary", "--color-primary-hover")).toBeGreaterThanOrEqual(4.5);
    expect(c("--um-on-accent", "--um-accent")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps ink and each status colour at 4.5:1 on that status's background", () => {
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
    expect(c("--color-ink", "--color-butter")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps every edge and the focus ring at 3:1 on every surface", () => {
    for (const line of ["--color-line", "--color-focus", "--color-primary"])
      for (const bg of SURFACES) expect(c(line, bg), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
    for (const s of ["success", "warning", "danger", "info"]) expect(c(`--color-${s}-fg`, "--color-paper"), s).toBeGreaterThanOrEqual(3);
  });

  it("gives the six parts fills that ink, the soft and the muted ink read on, with a visible line and ring", () => {
    for (const s of STEMS) {
      const fill = `--stem-${s}`;
      for (const text of ["--color-ink", "--color-pill-label", "--color-ink-muted"]) expect(c(text, fill), `${text} on ${s}`).toBeGreaterThanOrEqual(4.5);
      expect(c("--color-line", fill), `line on ${s}`).toBeGreaterThanOrEqual(3);
      expect(c("--color-focus", fill), `focus on ${s}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives the six parts six different fills, each with its own hatch", () => {
    const fills = Object.fromEntries(STEMS.map((s) => [s, r(`--stem-${s}`)]));
    expect(new Set(Object.values(fills)).size).toBe(6);
    expect(new Set(STEMS.map((s) => r(`--stem-${s}-hatch`))).size).toBe(6);
    expect(closestPair(fills, "normal").d).toBeGreaterThan(0.015);
  });
});

describe("Ultramarine: fonts and scope", () => {
  it("loads nothing from the network: only data URIs and its own bundled fonts", () => {
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]+)/g)) expect(/^(data:|%23|\.\.\/fonts\/[A-Za-z]+-Variable\.woff2$)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|fonts\.googleapis|fonts\.gstatic/);
  });

  it("uses the dot-matrix face only for headings and the tuner's note, never for the tab, chords or fields", () => {
    const uses = [...source.matchAll(/([^{}]+)\{[^}]*font-family:\s*var\(--um-font-pixel\)/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()));
    expect(uses.sort()).toEqual(['[data-theme="ultramarine"] .tuner-note', '[data-theme="ultramarine"] h1', '[data-theme="ultramarine"] h2'].sort());
    // What the tab and chord canvases read.
    expect(grounds.light("--font-hand")).toMatch(/^"Atkinson Hyperlegible Next"/);
  });
});
