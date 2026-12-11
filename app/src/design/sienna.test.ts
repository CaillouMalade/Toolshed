import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closestPair, contrastOf, darkTokens, lightTokens, resolver } from "../test/colour";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const css = readFileSync(here("./sienna.css"), "utf8");
const source = css.replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|\([^)]*\)|[^;"])+);/g)) tokens.set(m[1], m[2].trim());
  return tokens;
}

/** Every `:root[data-theme="sienna"] { ... }` block at the top level, and the ones inside a media query. */
function siennaBlocks(media: string | null): Map<string, string> {
  const out = new Map<string, string>();
  const re = /:root\[data-theme="sienna"\]\s*\{([^}]*)\}/g;
  for (const m of source.matchAll(re)) {
    const before = source.slice(0, m.index);
    const open = before.lastIndexOf("@media");
    // Inside a media query when the last "@media" before it is not closed yet.
    const inside = open >= 0 && (before.slice(open).match(/\{/g)?.length ?? 0) > (before.slice(open).match(/\}/g)?.length ?? 0);
    const query = inside ? /@media\s*([^{]*)\{/.exec(before.slice(open))?.[1].trim() ?? null : null;
    if (query === media) for (const [k, v] of declarations(m[1])) out.set(k, v);
  }
  return out;
}

// The tokens in force: the default theme's (tokens.css, night.css), Sienna Grit's over them.
const lightSienna = new Map([...lightTokens(), ...siennaBlocks(null)]);
const darkSienna = new Map([...darkTokens(), ...siennaBlocks(null), ...siennaBlocks("(prefers-color-scheme: dark)")]);
const grounds = { light: resolver(lightSienna), dark: resolver(darkSienna) };

const SURFACES = ["--color-paper", "--color-paper-raised", "--color-paper-sunken"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

describe("Sienna Grit: the pack's values", () => {
  it("mirrors the pack's ground, ink, pigments and focus in both grounds", () => {
    const l = grounds.light;
    const d = grounds.dark;
    expect([l("--color-paper"), l("--color-paper-raised"), l("--color-paper-sunken"), l("--color-ink"), l("--color-primary"), l("--color-focus")]).toEqual(["#EFE2CE", "#FAF2E7", "#E3D5BF", "#2D1F05", "#E88B23", "#305EB7"]);
    expect([d("--color-paper"), d("--color-paper-raised"), d("--color-paper-sunken"), d("--color-ink"), d("--color-primary"), d("--color-focus")]).toEqual(["#231705", "#2C2110", "#1A0F01", "#F0E8DE", "#FFA753", "#7CAAFE"]);
  });

  it("redefines in the dark ground every pack colour of the light one", () => {
    const light = [...siennaBlocks(null).keys()].filter((k) => k.startsWith("--sg-") && /^#[0-9A-F]{6}$/i.test(siennaBlocks(null).get(k) ?? ""));
    const dark = siennaBlocks("(prefers-color-scheme: dark)");
    expect(light.filter((k) => !dark.has(k))).toEqual([]);
  });
});

describe.each(["light", "dark"] as const)("Sienna Grit, %s ground: contrast at the pack's targets", (ground) => {
  const r = grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 or more on the ground, the slip and the wells", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--sg-primary-text", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the text on each pigment at 4.5:1, hovered too (the pack fits them to 4.8)", () => {
    for (const p of ["primary", "secondary", "danger"])
      for (const v of [p, `${p}-hover`]) expect(c(`--sg-on-${p}`, `--sg-${v}`), `on-${p} on ${v}`).toBeGreaterThanOrEqual(4.8);
  });

  it("keeps ink on the pale tints at 7:1 and on the status tints at 4.5:1", () => {
    for (const t of ["--sg-tint-primary", "--sg-tint-secondary", "--sg-tint-accent"]) expect(c("--color-ink", t), t).toBeGreaterThanOrEqual(7);
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the control line, the ink outline and the focus ring at 3:1 on every surface", () => {
    for (const line of ["--sg-line", "--color-line", "--color-focus"])
      for (const bg of SURFACES) expect(c(line, bg), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it("gives the six parts fills that ink, the soft and the muted ink read on, with a visible line", () => {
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
    // The pack's earth palette is narrow: the closest two fills are measured, not wished away.
    expect(closestPair(fills, "normal").d).toBeGreaterThan(0.015);
  });
});

describe("Sienna Grit: scoped to its attribute", () => {
  it("applies nothing without <html data-theme=\"sienna\">: every rule names the attribute", () => {
    const selectors: string[] = [];
    // Each rule's selector list: what comes before a "{" that is not an at-rule or a keyframe step.
    for (const m of source.matchAll(/([^{};]+)\{/g)) {
      const sel = m[1].trim();
      if (!sel || sel.startsWith("@") || /^(from|to|\d+%)$/.test(sel)) continue;
      selectors.push(...sel.split(",").map((s) => s.trim()));
    }
    expect(selectors.length).toBeGreaterThan(50);
    expect(selectors.filter((s) => !s.includes('[data-theme="sienna"]'))).toEqual([]);
  });

  it("loads after the default theme's stylesheets, so its rules win at equal weight", () => {
    const main = readFileSync(here("../main.tsx"), "utf8");
    const order = ["./design/tokens.css", "./design/night.css", "./styles.css", "./design/sienna.css"].map((f) => main.indexOf(`import "${f}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("loads nothing from the network and names only bundled fonts", () => {
    // A data URI holds references to its own filter (url(%23w)) inside it.
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]{1,12})/g)) expect(/^(data:|#|%23)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|fonts\.googleapis|fonts\.gstatic/);
    const fonts = readFileSync(here("./fonts.css"), "utf8");
    expect(fonts).toContain('font-family: "Geologica"');
    expect(fonts).toContain('font-family: "Spline Sans Mono"');
  });
});

describe("the theme setting", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function fakePage(saved: string | null) {
    const store = new Map<string, string>(saved === null ? [] : [["musicEncoder.theme", saved]]);
    const dataset: Record<string, string> = {};
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
    vi.stubGlobal("document", { documentElement: { dataset } });
    return { store, dataset };
  }

  it("starts in Sienna Grit, the default, when nothing was chosen", async () => {
    const { dataset } = fakePage(null);
    const t = await import("./theme");
    expect(t.readTheme()).toBe("sienna");
    t.applyTheme(t.readTheme());
    expect(dataset.theme).toBe("sienna");
  });

  it("keeps Pastel Hand-Drawn for whoever chose it, with no attribute", async () => {
    const { dataset } = fakePage("default");
    const t = await import("./theme");
    expect(t.readTheme()).toBe("default");
    t.applyTheme(t.readTheme());
    expect(dataset.theme).toBeUndefined();
  });

  it("offers Sienna Grit first in Settings", async () => {
    fakePage(null);
    const t = await import("./theme");
    expect(t.THEMES.slice(0, 2).map((x) => x.label)).toEqual(["Sienna Grit", "Pastel Hand-Drawn"]);
  });

  it("keeps Sienna Grit on this computer, sets the attribute and tells what draws in code", async () => {
    const { store, dataset } = fakePage(null);
    const t = await import("./theme");
    const heard: string[] = [];
    const stop = t.onThemeChange((x) => heard.push(x));
    t.chooseTheme("sienna");
    expect(store.get("musicEncoder.theme")).toBe("sienna");
    expect(dataset.theme).toBe("sienna");
    t.chooseTheme("default");
    expect(dataset.theme).toBeUndefined();
    stop();
    t.chooseTheme("sienna");
    expect(heard).toEqual(["sienna", "default"]);
  });

  it("reads an unknown or unreadable saved value as the default theme, Sienna Grit", async () => {
    fakePage("neon");
    let t = await import("./theme");
    expect(t.readTheme()).toBe("sienna");
    vi.resetModules();
    vi.stubGlobal("window", { localStorage: { getItem: () => { throw new Error("denied"); } } });
    t = await import("./theme");
    expect(t.readTheme()).toBe("sienna");
  });
});
