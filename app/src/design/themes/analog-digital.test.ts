import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, darkTokens, lightTokens, resolver } from "../../test/colour";
import { THEMES } from "../theme";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const css = readFileSync(here("./analog-digital.css"), "utf8");
const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
const ID = '[data-theme="analog-digital"]';

function declarations(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|\([^)]*\)|[^;"])+);/g)) tokens.set(m[1], m[2].trim());
  return tokens;
}

/** Every `:root[data-theme="analog-digital"] { ... }` block at the top level, or inside `@media <media>`. */
function blocks(media: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(/:root\[data-theme="analog-digital"\]\s*\{([^}]*)\}/g)) {
    const before = source.slice(0, m.index);
    const open = before.lastIndexOf("@media");
    const inside = open >= 0 && (before.slice(open).match(/\{/g)?.length ?? 0) > (before.slice(open).match(/\}/g)?.length ?? 0);
    const query = inside ? (/@media\s*([^{]*)\{/.exec(before.slice(open))?.[1].trim() ?? null) : null;
    if (query === media) for (const [k, v] of declarations(m[1])) out.set(k, v);
  }
  return out;
}

const DARK = "(prefers-color-scheme: dark)";
const grounds = {
  light: resolver(new Map([...lightTokens(), ...blocks(null)])),
  dark: resolver(new Map([...darkTokens(), ...blocks(null), ...blocks(DARK)])),
};
const SURFACES = ["--color-paper", "--color-paper-raised", "--color-paper-sunken"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

describe("Analog-Digital: the pack's values", () => {
  it("is in the registry, following Appearance", () => {
    expect(THEMES.find((t) => t.id === "analog-digital")).toEqual({ id: "analog-digital", label: "Analog-Digital", schemes: ["light", "dark"], crisp: true });
  });

  it("mirrors the Signal palette's base, surface, sunken, ink, line and accent in both grounds", () => {
    const l = grounds.light;
    const d = grounds.dark;
    expect(["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-ink", "--color-ink-soft", "--color-ink-muted", "--color-line", "--color-line-faint", "--ad-accent", "--color-focus"].map((n) => l(n))).toEqual(["#F1F0EC", "#FAFAF7", "#E5E4DF", "#121212", "#46453F", "#5E5D57", "#7A7973", "#D2D1CA", "#E8480C", "#121212"]);
    expect(["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-ink", "--color-ink-soft", "--color-ink-muted", "--color-line", "--color-line-faint", "--ad-accent", "--color-focus"].map((n) => d(n))).toEqual(["#0D0D0C", "#171716", "#20201E", "#F1F0EC", "#B9B8B1", "#94938C", "#6F6E68", "#2E2E2B", "#FF6326", "#F1F0EC"]);
  });

  it("redefines in the dark ground every colour it sets in the light one", () => {
    const light = blocks(null);
    const dark = blocks(DARK);
    const colours = [...light.keys()].filter((k) => k.startsWith("--ad-") && /^#[0-9A-F]{6}$/i.test(light.get(k) ?? ""));
    expect(colours.length).toBeGreaterThan(30);
    expect(colours.filter((k) => !dark.has(k))).toEqual([]);
  });
});

describe.each(["light", "dark"] as const)("Analog-Digital, %s ground: contrast at the pack's targets", (ground) => {
  const r = grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 or more on the base, the surface and the wells", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the primary button's words, and the status colours on their washes, at 4.5:1", () => {
    expect(c("--color-paper", "--color-primary")).toBeGreaterThanOrEqual(4.5);
    expect(c("--color-paper", "--color-primary-hover")).toBeGreaterThanOrEqual(4.5);
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c("--color-ink-muted", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every text on the selection wash at 4.5:1 and the focus ring on it at 3:1", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted"]) expect(c(text, "--color-selection"), text).toBeGreaterThanOrEqual(4.5);
    expect(c("--color-focus", "--color-selection")).toBeGreaterThanOrEqual(3);
  });

  it("keeps the control line, the focus ring and the accent graphics at 3:1 on every surface", () => {
    for (const line of ["--color-line", "--color-focus", "--ad-accent"])
      for (const bg of SURFACES) expect(c(line, bg), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it("gives the six parts fills that ink, the pill label and the muted ink read on, with a visible line", () => {
    for (const s of STEMS) {
      const fill = `--stem-${s}`;
      for (const text of ["--color-ink", "--color-pill-label", "--color-ink-muted"]) expect(c(text, fill), `${text} on ${s}`).toBeGreaterThanOrEqual(4.5);
      expect(c("--color-line", fill), `line on ${s}`).toBeGreaterThanOrEqual(3);
      expect(c("--color-focus", fill), `focus on ${s}`).toBeGreaterThanOrEqual(3);
      // The hatch over what has played shows on its fill.
      expect(c(`--stem-${s}-hatch`, fill), `hatch on ${s}`).toBeGreaterThanOrEqual(2.5);
    }
  });

  it("gives the six parts six different fills, each with its own hatch", () => {
    const fills = Object.fromEntries(STEMS.map((s) => [s, r(`--stem-${s}`)]));
    expect(new Set(Object.values(fills)).size).toBe(6);
    expect(new Set(STEMS.map((s) => r(`--stem-${s}-hatch`))).size).toBe(6);
    expect(closestPair(fills, "normal").d).toBeGreaterThan(0.025);
  });
});

describe("Analog-Digital: scoped, bundled, and drawn by code", () => {
  it("names its attribute in every rule", () => {
    const selectors: string[] = [];
    for (const m of source.matchAll(/([^{};]+)\{/g)) {
      const sel = m[1].trim();
      if (!sel || sel.startsWith("@") || /^(from|to|\d+%)$/.test(sel)) continue;
      selectors.push(...sel.split(",").map((s) => s.trim()));
    }
    expect(selectors.length).toBeGreaterThan(80);
    expect(selectors.filter((s) => !s.includes(ID))).toEqual([]);
  });

  it("loads nothing from the network: data URIs and the bundled fonts only", () => {
    const urls = [...css.matchAll(/url\(\s*["']?([^"')\s]+)/g)].map((m) => m[1]);
    for (const u of urls) expect(/^(data:|#|%23|\.\.\/fonts\/[A-Za-z]+-Variable\.ttf$)/.test(u), u).toBe(true);
    expect(css).not.toMatch(/@import|fonts\.googleapis|fonts\.gstatic/);
    const fonts = [...css.matchAll(/url\("\.\.\/fonts\/([^"]+)"\)/g)].map((m) => m[1]);
    expect(fonts).toEqual(["HostGrotesk-Variable.ttf", "AzeretMono-Variable.ttf", "BitcountGridSingle-Variable.ttf"]);
  });

  it("sets every token the canvases and waveforms read, in both grounds", () => {
    for (const g of [grounds.light, grounds.dark])
      for (const t of ["--color-ink", "--color-ink-muted", "--color-line", "--color-line-faint", "--color-rule", "--color-paper-sunken", "--font-hand", "--waveform-line", "--wash-x-sm", "--wash-y-sm"]) expect(g(t), t).not.toBe("");
    expect(grounds.light("--font-hand")).toMatch(/^"Host Grotesk"/);
  });

  it("stops its motion under reduced motion", () => {
    const reduced = blocks("(prefers-reduced-motion: reduce)");
    expect(reduced.get("--duration-slow")).toBe("0ms");
    expect(reduced.get("--ad-duration-decay")).toBe("0ms");
  });
});
