import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, themeBlocks, themeGrounds } from "../../test/colour";
import { THEMES } from "../theme";

// Caldera Glacier (themes/caldera-glacier.css, from Arthur's Caldera Glacier design system): the
// pack's values where the app uses them, every text and line pair measured in both grounds the
// way sienna.test.ts measures Sienna Grit (text 4.5:1, lines and focus 3:1), and the artwork kept
// where the pack allows it (a large field or an edge, never behind text, never a status).

const css = readFileSync(fileURLToPath(new URL("./caldera-glacier.css", import.meta.url)), "utf8");
const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
const FILE = "themes/caldera-glacier.css";
const own = (media: string | null) => themeBlocks("caldera-glacier", FILE, media);
const grounds = themeGrounds("caldera-glacier", FILE);

const SURFACES = ["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-paper-sunken-hover"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

/** The declarations of every rule whose selector list contains `selector`. */
function rule(selector: string): string {
  const out: string[] = [];
  for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1].split(",").some((s) => s.trim() === selector)) out.push(m[2]);
  return out.join("\n");
}

describe("Caldera Glacier: in the registry", () => {
  it("is offered after the themes before it, in both grounds, drawn in CSS and crisp", () => {
    expect(THEMES.find((t) => t.id === "caldera-glacier")).toEqual({ id: "caldera-glacier", label: "Caldera Glacier", schemes: ["light", "dark"], crisp: true });
    expect(THEMES.findIndex((t) => t.id === "caldera-glacier")).toBe(THEMES.findIndex((t) => t.id === "tube-amp") + 1);
    expect(THEMES[0].id).toBe("sienna");
  });

  it("takes the pack's colours: ice white and marine by day, a polar night by dark", () => {
    const day = own(null);
    const night = own("(prefers-color-scheme: dark)");
    expect([day.get("--cg-ground"), day.get("--cg-ink"), day.get("--cg-ink-muted"), day.get("--cg-line"), day.get("--cg-accent")]).toEqual(["#F6FAFF", "#13273A", "#50677C", "#668196", "#00699F"]);
    expect([night.get("--cg-ground"), night.get("--cg-raised"), night.get("--cg-ink"), night.get("--cg-ink-muted"), night.get("--cg-line"), night.get("--cg-accent")]).toEqual(["#0B1624", "#18293B", "#F0F9FF", "#B6CADB", "#7093AC", "#46CFFF"]);
    expect(day.get("--cg-action")).toBe("linear-gradient(110deg, #101D2C, #16445E)");
    expect(day.get("--cg-selected")).toBe("linear-gradient(105deg, #205474, #192F45 88%)");
    expect(day.get("--cg-print-ground")).toBe("#051932");
  });

  it("redefines in the dark ground every colour of the light one, but the pack's inverse pigments", () => {
    const lightOwn = [...own(null)].filter(([k, v]) => k.startsWith("--cg-") && /^#[0-9A-F]{6}$/i.test(v)).map(([k]) => k);
    const darkOwn = own("(prefers-color-scheme: dark)");
    const same = new Set(["--cg-action-hover", "--cg-action-edge", "--cg-action-ink", "--cg-selected-base", "--cg-selected-ink", "--cg-signal", "--cg-glow", "--cg-print-ground"]);
    expect(lightOwn.filter((k) => !darkOwn.has(k) && !same.has(k))).toEqual([]);
  });

  it("loads nothing from the network and ships no font: system faces, the iA Writer faces only where installed", () => {
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]{1,12})/g)) expect(/^(data:|#|%23)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|@font-face|fonts\.googleapis|fonts\.gstatic/);
    const tokens = own(null);
    expect(tokens.get("--font-hand")).toMatch(/^"Avenir Next", .*"Segoe UI", Roboto, system-ui, sans-serif$/);
    expect(tokens.get("--cg-title")).toMatch(/^"DIN Alternate", Bahnschrift, /);
    expect(tokens.get("--font-mono")).toMatch(/^"iA Writer Duo", ui-monospace, .*monospace$/);
    expect(tokens.get("--cg-reading")).toMatch(/^"iA Writer Quattro", .*sans-serif$/);
    // Sienna Grit's faces would make the two look alike.
    expect(source).not.toMatch(/Geologica|Spline Sans Mono|Shantell/);
  });

  it("draws nothing by hand: no paper texture, no offset wash, straight lines, the lanes crisp", () => {
    const tokens = own(null);
    for (const t of ["--tex-paper", "--tex-tooth", "--tex-loop"]) expect(tokens.get(t), t).toBe("none");
    for (const t of ["--wash-x", "--wash-y", "--wash-x-sm", "--wash-y-sm", "--overshoot"]) expect(tokens.get(t), t).toBe("0px");
    for (const t of ["--wash-rotate", "--wash-rotate-alt"]) expect(tokens.get(t), t).toBe("0deg");
    expect(source).not.toMatch(/rotate\((?!0deg)[^)]*deg\)/);
    expect(rule('[data-theme="caldera-glacier"] .waveform-wrap')).toMatch(/--wave-mode: bars;[\s\S]*--wave-wobble: 0;/);
    expect([tokens.get("--radius-pill"), tokens.get("--radius-input"), tokens.get("--radius-box")]).toEqual(["6px", "6px", "10px"]);
  });

  it("keeps the artwork static, pixelated and off the text: a masthead, an edge, a panel's top", () => {
    // The print and the ramps are data URLs of the pack's PNGs.
    const art = own(null);
    expect(art.get("--cg-print")).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/=]{90000,}"\)$/);
    expect(art.get("--cg-wide-dither")).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/=]+"\)$/);
    expect(art.get("--cg-print-join")).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/=]+"\)$/);
    const used = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /var\(--cg-(?:print|wide-dither|print-join)\)/.test(m[2])).map((m) => m[1].trim());
    expect(used.sort()).toEqual(['[data-theme="caldera-glacier"] .dropzone .doodle', '[data-theme="caldera-glacier"] .topbar .divider', '[data-theme="caldera-glacier"] .utilities-panel::before'].sort());
    for (const sel of used) {
      const body = rule(sel);
      expect(body, sel).toMatch(/image-rendering: pixelated;/);
      expect(body, sel).not.toMatch(/animation|transition/);
    }
    // The masthead's drawing is hidden, so the print is all that is there, and it goes in high contrast.
    expect(rule('[data-theme="caldera-glacier"] .dropzone .doodle > *')).toMatch(/display: none;/);
    expect(source).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.dropzone \.doodle,\s*\[data-theme="caldera-glacier"\] \.utilities-panel::before \{\s*display: none;/);
  });

  it("sets --duration-slow to 0ms under reduced motion", () => {
    expect(own("(prefers-reduced-motion: reduce)").get("--duration-slow")).toBe("0ms");
  });
});

describe.each(["light", "dark"] as const)("Caldera Glacier, %s ground: contrast", (ground) => {
  const r = grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 or more on the ground, the raised surface and the wells", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--cg-accent-text", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the label on each filled plate at 4.5:1, hovered too", () => {
    for (const face of ["#101D2C", "#16445E", "--cg-action-hover"]) expect(contrastOf(r("--cg-action-ink"), face.startsWith("#") ? face : r(face)), face).toBeGreaterThanOrEqual(4.5);
    expect(c("--cg-signal", "--cg-action-hover"), "the cyan glyph").toBeGreaterThanOrEqual(3);
    for (const face of ["#205474", "#192F45"]) expect(contrastOf(r("--cg-selected-ink"), face), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--cg-accent", "--cg-accent-hover"]) expect(c("--cg-on-accent", face), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--cg-danger", "--cg-danger-hover"]) expect(c("--cg-on-danger", face), face).toBeGreaterThanOrEqual(4.5);
  });

  it("gives the primary plate an edge at 3:1 on the surfaces it sits on", () => {
    for (const bg of ["--color-paper", "--color-paper-raised"]) {
      const edge = Math.max(c("--cg-action-edge", bg), contrastOf("#101D2C", r(bg)));
      expect(edge, bg).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps ink on the tint at 7:1, and ink and each state's colour on its tint at 4.5:1", () => {
    expect(c("--color-ink", "--cg-tint")).toBeGreaterThanOrEqual(7);
    expect(c("--color-ink-muted", "--cg-tint")).toBeGreaterThanOrEqual(4.5);
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the control line and the focus ring at 3:1 on every surface and on the tint", () => {
    for (const line of ["--color-line", "--color-focus"])
      for (const bg of [...SURFACES, "--cg-tint"]) expect(c(line, bg), `${line} on ${bg}`).toBeGreaterThanOrEqual(3);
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
