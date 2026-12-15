import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, themeBlocks, themeGrounds } from "../../test/colour";
import { THEMES } from "../theme";

// Hearth (themes/hearth.css, from Arthur's Hearth design system): the pack's values where the app
// uses them, every text and line pair measured in both grounds the way sienna.test.ts measures
// Sienna Grit (text 4.5:1, lines and focus 3:1), and the artwork kept where the pack allows it (a
// large field or an edge, never behind text, never a status).

const css = readFileSync(fileURLToPath(new URL("./hearth.css", import.meta.url)), "utf8");
const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
const FILE = "themes/hearth.css";
const own = (media: string | null) => themeBlocks("hearth", FILE, media);
const grounds = themeGrounds("hearth", FILE);

const SURFACES = ["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-paper-sunken-hover"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

/** The declarations of every rule whose selector list contains `selector`. */
function rule(selector: string): string {
  const out: string[] = [];
  for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1].split(",").some((s) => s.trim() === selector)) out.push(m[2]);
  return out.join("\n");
}

describe("Hearth: in the registry", () => {
  it("is offered last, after Caldera Glacier, in both grounds, drawn in CSS and crisp", () => {
    expect(THEMES.find((t) => t.id === "hearth")).toEqual({ id: "hearth", label: "Hearth", schemes: ["light", "dark"], crisp: true });
    expect(THEMES.findIndex((t) => t.id === "hearth")).toBe(THEMES.findIndex((t) => t.id === "caldera-glacier") + 1);
    expect(THEMES[0].id).toBe("sienna");
  });

  it("takes the pack's colours: cream and walnut by day, espresso by dark", () => {
    const day = own(null);
    const night = own("(prefers-color-scheme: dark)");
    expect([day.get("--ht-ground"), day.get("--ht-raised"), day.get("--ht-ink"), day.get("--ht-ink-muted"), day.get("--ht-line"), day.get("--ht-accent")]).toEqual(["#FAF1DC", "#FFF8E9", "#39251C", "#755844", "#907559", "#A03F20"]);
    expect([night.get("--ht-ground"), night.get("--ht-raised"), night.get("--ht-ink"), night.get("--ht-ink-muted"), night.get("--ht-line"), night.get("--ht-accent")]).toEqual(["#241A16", "#35261E", "#F8E6C6", "#CFB696", "#AB8C76", "#F2AC65"]);
    expect(day.get("--ht-selected")).toBe("linear-gradient(105deg, #72402B, #502C23 88%)");
    expect(day.get("--ht-print-ground")).toBe("#301813");
  });

  it("redefines in the dark ground every colour of the light one, but the pack's inverse pigments", () => {
    const lightOwn = [...own(null)].filter(([k, v]) => k.startsWith("--ht-") && /^#[0-9A-F]{6}$/i.test(v)).map(([k]) => k);
    const darkOwn = own("(prefers-color-scheme: dark)");
    const same = new Set(["--ht-selected-base", "--ht-selected-ink", "--ht-signal", "--ht-glow", "--ht-print-ground"]);
    expect(lightOwn.filter((k) => !darkOwn.has(k) && !same.has(k))).toEqual([]);
  });

  it("loads nothing from the network and ships no font: Charter, Georgia, the system's serif", () => {
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]{1,12})/g)) expect(/^(data:|#|%23)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|@font-face|fonts\.googleapis|fonts\.gstatic/);
    const tokens = own(null);
    expect(tokens.get("--font-hand")).toMatch(/^Charter, .*Cambria, Georgia, .*serif$/);
    expect(tokens.get("--ht-label")).toMatch(/^"Avenir Next", .*sans-serif$/);
    // The pack's first choice is a proprietary face, neither named nor bundled; nor Sienna Grit's.
    expect(css).not.toMatch(/Anthropic/);
    expect(source).not.toMatch(/Geologica|Spline Sans Mono|Shantell/);
  });

  it("draws nothing by hand: no paper texture, no offset wash, straight lines, the lanes crisp", () => {
    const tokens = own(null);
    for (const t of ["--tex-paper", "--tex-tooth", "--tex-loop"]) expect(tokens.get(t), t).toBe("none");
    for (const t of ["--wash-x", "--wash-y", "--wash-x-sm", "--wash-y-sm", "--overshoot"]) expect(tokens.get(t), t).toBe("0px");
    for (const t of ["--wash-rotate", "--wash-rotate-alt"]) expect(tokens.get(t), t).toBe("0deg");
    expect(rule('[data-theme="hearth"] .waveform-wrap')).toMatch(/--wave-wobble: 0;/);
    expect([tokens.get("--radius-pill"), tokens.get("--radius-input"), tokens.get("--radius-box")]).toEqual(["0px", "0px", "5px"]);
  });

  it("makes its actions serif words on a fine baseline, quiet ones in italics", () => {
    expect(rule('[data-theme="hearth"] .btn-primary::before')).toMatch(/border-width: 0 0 1px;/);
    expect(rule('[data-theme="hearth"] .btn-primary')).toMatch(/color: var\(--ht-accent-text\);/);
    expect(rule('[data-theme="hearth"] .btn-ghost')).toMatch(/font-style: italic;/);
  });

  it("keeps the artwork static, pixelated and off the text: a masthead, an edge, a panel's top", () => {
    const art = own(null);
    expect(art.get("--ht-print")).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/=]{120000,}"\)$/);
    expect(art.get("--ht-wide-dither")).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/=]+"\)$/);
    const used = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /var\(--ht-(?:print|wide-dither)\)/.test(m[2])).map((m) => m[1].trim());
    expect(used.sort()).toEqual(['[data-theme="hearth"] .dropzone .doodle', '[data-theme="hearth"] .topbar .divider', '[data-theme="hearth"] .utilities-panel::before'].sort());
    for (const sel of used) {
      const body = rule(sel);
      expect(body, sel).toMatch(/image-rendering: pixelated;/);
      expect(body, sel).not.toMatch(/animation|transition/);
    }
    expect(rule('[data-theme="hearth"] .dropzone .doodle > *')).toMatch(/display: none;/);
    expect(source).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.dropzone \.doodle,\s*\[data-theme="hearth"\] \.utilities-panel::before \{\s*display: none;/);
  });

  it("sets --duration-slow to 0ms under reduced motion", () => {
    expect(own("(prefers-reduced-motion: reduce)").get("--duration-slow")).toBe("0ms");
  });
});

describe.each(["light", "dark"] as const)("Hearth, %s ground: contrast", (ground) => {
  const r = grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 or more on the ground, the raised surface and the wells", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--ht-accent-text", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the label on each filled face at 4.5:1, hovered too", () => {
    for (const face of ["#72402B", "#502C23", "--ht-selected-base"]) expect(contrastOf(r("--ht-selected-ink"), face.startsWith("#") ? face : r(face)), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--ht-accent", "--ht-accent-hover"]) expect(c("--ht-on-accent", face), face).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps ink on the tint at 7:1, and ink and each state's colour on its tint at 4.5:1", () => {
    expect(c("--color-ink", "--ht-tint")).toBeGreaterThanOrEqual(7);
    expect(c("--color-ink-muted", "--ht-tint")).toBeGreaterThanOrEqual(4.5);
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the control line, the focus ring and the accent baseline at 3:1 on every surface and on the tint", () => {
    for (const line of ["--color-line", "--color-focus", "--ht-accent"])
      for (const bg of [...SURFACES, "--ht-tint"]) expect(c(line, bg), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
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
});
