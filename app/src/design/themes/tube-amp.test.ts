import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, darkTokens, lightTokens, resolver } from "../../test/colour";
import { THEMES } from "../theme";

// Tube Amp (themes/tube-amp.css, redrawn 2026-12-12 as a crisp, warm studio console): every text
// and line pair it uses, measured in both grounds the way sienna.test.ts measures Sienna Grit
// (text 4.5:1, lines and focus 3:1), and what keeps it crisp and apart from Sienna Grit.

const css = readFileSync(fileURLToPath(new URL("./tube-amp.css", import.meta.url)), "utf8");
const source = css.replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|\([^)]*\)|[^;"])+);/g)) tokens.set(m[1], m[2].trim());
  return tokens;
}

/** Every `:root[data-theme="tube-amp"] { ... }` block, at the top level or inside `media`. */
function blocks(media: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(/:root\[data-theme="tube-amp"\]\s*\{([^}]*)\}/g)) {
    const before = source.slice(0, m.index);
    const open = before.lastIndexOf("@media");
    const inside = open >= 0 && (before.slice(open).match(/\{/g)?.length ?? 0) > (before.slice(open).match(/\}/g)?.length ?? 0);
    const query = inside ? /@media\s*([^{]*)\{/.exec(before.slice(open))?.[1].trim() ?? null : null;
    if (query === media) for (const [k, v] of declarations(m[1])) out.set(k, v);
  }
  return out;
}

const light = new Map([...lightTokens(), ...blocks(null)]);
const dark = new Map([...darkTokens(), ...blocks(null), ...blocks("(prefers-color-scheme: dark)")]);
const grounds = { light: resolver(light), dark: resolver(dark) };

const SURFACES = ["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-paper-sunken-hover"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

describe("Tube Amp: in the registry", () => {
  it("is offered after Sienna Grit and Pastel Hand-Drawn, in both grounds, drawn in CSS and crisp", () => {
    const entry = THEMES.find((t) => t.id === "tube-amp");
    expect(entry).toEqual({ id: "tube-amp", label: "Tube Amp", schemes: ["light", "dark"], crisp: true });
    expect(THEMES.findIndex((t) => t.id === "tube-amp")).toBeGreaterThanOrEqual(2);
  });

  it("redefines in the dark ground every colour of the light one", () => {
    const lightOwn = [...blocks(null)].filter(([k, v]) => k.startsWith("--ta-") && /^#[0-9A-F]{6}$/i.test(v)).map(([k]) => k);
    const darkOwn = blocks("(prefers-color-scheme: dark)");
    // The meter face and the LCD are lit from behind, the same in both grounds, on purpose.
    expect(lightOwn.filter((k) => !darkOwn.has(k) && !k.startsWith("--ta-meter-") && !k.startsWith("--ta-lcd"))).toEqual([]);
  });

  it("loads nothing from the network and ships no font: the system's interface face, not Sienna Grit's", () => {
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]{1,12})/g)) expect(/^(data:|#|%23)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|@font-face|fonts\.googleapis|fonts\.gstatic/);
    const own = blocks(null);
    expect(own.get("--font-hand")).toMatch(/^-apple-system, BlinkMacSystemFont, .*system-ui, sans-serif$/);
    expect(own.get("--font-mono")).toMatch(/^ui-monospace, /);
    // Sienna Grit's faces, which made the two look alike.
    expect(source).not.toMatch(/Geologica|Spline Sans Mono|SHRP/);
  });

  it("draws nothing by hand: no texture, no offset wash, straight lines, the lanes crisp", () => {
    const own = blocks(null);
    for (const t of ["--tex-paper", "--tex-tooth", "--tex-loop"]) expect(own.get(t), t).toBe("none");
    for (const t of ["--wash-x", "--wash-y", "--wash-x-sm", "--wash-y-sm", "--overshoot"]) expect(own.get(t), t).toBe("0px");
    for (const t of ["--wash-rotate", "--wash-rotate-alt"]) expect(own.get(t), t).toBe("0deg");
    expect(source).not.toMatch(/rotate\((?!0deg)[^)]*deg\)/);
    expect(source).toMatch(/\[data-theme="tube-amp"\] \.waveform-wrap \{[^}]*--wave-wobble: 0;/);
  });

  it("sets --duration-slow to 0ms under reduced motion", () => {
    expect(blocks("(prefers-reduced-motion: reduce)").get("--duration-slow")).toBe("0ms");
  });
});

describe.each(["light", "dark"] as const)("Tube Amp, %s ground: contrast", (ground) => {
  const r = grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 or more on the panel, the raised panel and the wells", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--ta-primary-text", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the text on each action's plate at 4.8:1, hovered too", () => {
    for (const p of ["primary", "secondary", "danger"])
      for (const v of [p, `${p}-hover`]) expect(c(`--ta-on-${p}`, `--ta-${v}`), `on-${p} on ${v}`).toBeGreaterThanOrEqual(4.8);
  });

  it("keeps ink on the amber tint at 7:1, and ink and each state's colour on its tint at 4.5:1", () => {
    expect(c("--color-ink", "--ta-tint")).toBeGreaterThanOrEqual(7);
    expect(c("--color-ink-muted", "--ta-tint")).toBeGreaterThanOrEqual(4.5);
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the control line and the focus ring at 3:1 on every surface and on the amber tint", () => {
    for (const line of ["--color-line", "--color-focus"])
      for (const bg of [...SURFACES, "--ta-tint"]) expect(c(line, bg), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it("gives the six parts fills that the ink, the pill label and the muted ink read on, with a visible line and focus", () => {
    for (const s of STEMS) {
      const fill = `--stem-${s}`;
      for (const text of ["--color-ink", "--color-pill-label", "--color-ink-muted"]) expect(c(text, fill), `${text} on ${s}`).toBeGreaterThanOrEqual(4.5);
      expect(c("--color-line", fill), `line on ${s}`).toBeGreaterThanOrEqual(3);
      expect(c("--color-focus", fill), `focus on ${s}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives the six parts six different regions, each with its own strong colour for its waveform", () => {
    const fills = Object.fromEntries(STEMS.map((s) => [s, r(`--stem-${s}`)]));
    expect(new Set(Object.values(fills)).size).toBe(6);
    expect(new Set(STEMS.map((s) => r(`--stem-${s}-deep`))).size).toBe(6);
    expect(closestPair(fills, "normal").d).toBeGreaterThan(0.02);
    expect(closestPair(Object.fromEntries(STEMS.map((s) => [s, r(`--stem-${s}-deep`)])), "normal").d).toBeGreaterThan(0.1);
  });

  it("puts the figures on the LCD in lit amber, 7:1 or more", () => {
    for (const ink of ["--ta-lcd-ink", "--ta-lcd-soft"]) expect(c(ink, "--ta-lcd"), ink).toBeGreaterThanOrEqual(ink === "--ta-lcd-ink" ? 7 : 4.5);
  });

  it("keeps the meter face's figures, needle and signs readable (4.5:1)", () => {
    for (const ink of ["--ta-meter-ink", "--ta-meter-soft", "--ta-meter-red", "--ta-meter-ok"])
      for (const face of ["--ta-meter-face", "--ta-meter-glow"]) expect(c(ink, face), `${ink} on ${face}`).toBeGreaterThanOrEqual(4.5);
    expect(c("--ta-meter-edge", "--color-paper-raised") >= 3 || c("--ta-meter-edge", "--ta-meter-face") >= 3).toBe(true);
  });
});
