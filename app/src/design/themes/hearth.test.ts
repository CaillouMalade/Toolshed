import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, themeBlocks, themeGrounds } from "../../test/colour";
import { THEMES } from "../theme";

// Hearth (themes/hearth.css, from the last Hearth prototype, "hearth-woven", and Arthur's notes on
// it, December 2026): every text and line pair measured in both grounds the way sienna.test.ts
// measures Sienna Grit (text 4.5:1, lines and focus 3:1); Fraunces for titles; the textile only on
// the page's ground, with every panel's face plain; no wood rings, contour lines or grain.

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

  it("takes its colours from parchment, espresso, burnt orange and honey", () => {
    const day = own(null);
    const night = own("(prefers-color-scheme: dark)");
    expect([day.get("--ht-ground"), day.get("--ht-raised"), day.get("--ht-ink"), day.get("--ht-accent"), day.get("--ht-tint")]).toEqual(["#FAE8C9", "#FFF8E9", "#39251C", "#A53515", "#F7D9A0"]);
    expect([night.get("--ht-ground"), night.get("--ht-raised"), night.get("--ht-ink"), night.get("--ht-ink-muted"), night.get("--ht-accent")]).toEqual(["#20120F", "#33201A", "#FFEBC9", "#D0AD8E", "#FFAD59"]);
    expect(day.get("--ht-selected")).toBe("linear-gradient(105deg, #72402B, #502C23 88%)");
    expect(day.get("--ht-plate-base")).toBe("#FB9A47");
  });

  it("redefines in the dark ground every colour of the light one, but those both grounds share", () => {
    const lightOwn = [...own(null)].filter(([k, v]) => k.startsWith("--ht-") && /^#[0-9A-F]{6}$/i.test(v)).map(([k]) => k);
    const darkOwn = own("(prefers-color-scheme: dark)");
    const same = new Set(["--ht-selected-base", "--ht-selected-ink", "--ht-ember"]);
    expect(lightOwn.filter((k) => !darkOwn.has(k) && !same.has(k))).toEqual([]);
  });

  it("bundles nothing of its own and loads nothing from the network: Fraunces from fonts.css, a book serif, the system's sans", () => {
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]{1,12})/g)) expect(/^(data:|#|%23)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|@font-face|fonts\.googleapis|fonts\.gstatic/);
    const fonts = readFileSync(fileURLToPath(new URL("../fonts.css", import.meta.url)), "utf8");
    expect(fonts).toMatch(/font-family: "Fraunces";\s*src: url\("\.\/fonts\/Fraunces-Latin\.woff2"\)/);
    const tokens = own(null);
    expect(tokens.get("--ht-title")).toMatch(/^Fraunces, /);
    expect(tokens.get("--font-hand")).toMatch(/^Charter, .*Cambria, Georgia, .*serif$/);
    expect(tokens.get("--ht-label")).toMatch(/^"Avenir Next", .*sans-serif$/);
    expect(tokens.get("--vary-display")).toBe('"opsz" 144, "SOFT" 100, "WONK" 1');
    expect(source).not.toMatch(/Anthropic|iA Writer|Geologica|Spline Sans Mono|Shantell/);
  });

  it("sets the titles large in Fraunces, the open track's name, links and small headings in its italic", () => {
    expect(rule('[data-theme="hearth"] h2')).toMatch(/font-family: var\(--ht-title\);/);
    expect(rule('[data-theme="hearth"] .dropzone h2')).toMatch(/font-size: clamp\(2rem, [^;]*3\.25rem\);/);
    for (const sel of ['[data-theme="hearth"] h3', '[data-theme="hearth"] .current-file', '[data-theme="hearth"] .link']) expect(rule(sel), sel).toMatch(/font-style: italic;/);
  });

  it("draws nothing by hand: no paper texture, no offset wash, straight lines, the lanes crisp", () => {
    const tokens = own(null);
    for (const t of ["--tex-paper", "--tex-tooth", "--tex-loop"]) expect(tokens.get(t), t).toBe("none");
    for (const t of ["--wash-x", "--wash-y", "--wash-x-sm", "--wash-y-sm", "--overshoot"]) expect(tokens.get(t), t).toBe("0px");
    for (const t of ["--wash-rotate", "--wash-rotate-alt"]) expect(tokens.get(t), t).toBe("0deg");
    expect(rule('[data-theme="hearth"] .waveform-wrap')).toMatch(/--wave-wobble: 0;/);
    expect([tokens.get("--radius-pill"), tokens.get("--radius-input"), tokens.get("--radius-box")]).toEqual(["7px", "6px", "10px"]);
  });

  it("keeps the main action a honey plate with an espresso label, and the others quiet", () => {
    expect(rule('[data-theme="hearth"] .btn-primary::after')).toMatch(/background-image: var\(--ht-plate\);/);
    expect(rule('[data-theme="hearth"] .btn-primary')).toMatch(/color: var\(--ht-plate-ink\);/);
    expect(rule('[data-theme="hearth"] .btn-ghost')).toMatch(/--edge: transparent;/);
  });

  it("puts the textile on the page's ground only, faint, and every panel's face plain: no rings, contours or grain", () => {
    expect(rule('[data-theme="hearth"] body')).toMatch(/var\(--ht-textile\);[\s\S]*background-attachment: fixed;/);
    const used = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /var\(--ht-textile(?:-art)?\)/.test(m[2])).map((m) => m[1].trim());
    expect(used.sort()).toEqual(['[data-theme="hearth"] .dropzone .doodle', '[data-theme="hearth"] body'].sort());
    expect(rule('[data-theme="hearth"] .sketch::before')).toMatch(/background: var\(--wash\);/);
    // Faint: the repeat is drawn at a low opacity in each ground.
    for (const media of [null, "(prefers-color-scheme: dark)"]) {
      const url = own(media).get("--ht-textile") ?? "";
      const opacity = Number(/opacity='([.0-9]+)'/.exec(decodeURIComponent(url))?.[1]);
      expect(opacity, String(media)).toBeGreaterThan(0);
      expect(opacity, String(media)).toBeLessThanOrEqual(0.12);
    }
    // No raster print at all: no end grain, no contour map, no grain or dither.
    expect(source).not.toMatch(/data:image\/png|dither|feTurbulence|grain/i);
  });

  it("deals the start card a hand of three cards, static and gone in high contrast", () => {
    const hand = decodeURIComponent(own(null).get("--ht-hand") ?? "");
    expect(hand).toMatch(/^url\("data:image\/svg\+xml,<svg xmlns='http:\/\/www\.w3\.org\/2000\/svg' viewBox='0 0 600 300'>/);
    expect(hand.match(/<rect width='128' height='178' rx='12'/g)?.length).toBe(3);
    const body = rule('[data-theme="hearth"] .dropzone .doodle');
    expect(body).toMatch(/var\(--ht-hand\) center \/ contain no-repeat/);
    expect(body).not.toMatch(/animation|transition/);
    expect(rule('[data-theme="hearth"] .dropzone .doodle > *')).toMatch(/display: none;/);
    expect(source).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.dropzone \.doodle,\s*\[data-theme="hearth"\] \.utilities-panel::before,/);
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
    for (const face of ["--ht-plate-base", "--ht-plate-hover", "#FCA757", "#F48D3A"]) expect(contrastOf(r("--ht-plate-ink"), face.startsWith("#") ? face : r(face)), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--ht-danger", "--ht-danger-hover"]) expect(c("--ht-on-danger", face), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["#72402B", "#502C23", "--ht-selected-base"]) expect(contrastOf(r("--ht-selected-ink"), face.startsWith("#") ? face : r(face)), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--ht-accent", "--ht-accent-hover"]) expect(c("--ht-on-accent", face), face).toBeGreaterThanOrEqual(4.5);
  });

  it("sets the honey plate apart from the surfaces it sits on at 3:1", () => {
    for (const bg of ["--color-paper", "--color-paper-raised", "--color-paper-sunken"]) expect(c("--ht-plate-edge", bg), bg).toBeGreaterThanOrEqual(3);
  });

  it("keeps ink on the tint at 7:1, and ink and each state's colour on its tint at 4.5:1", () => {
    expect(c("--color-ink", "--ht-tint")).toBeGreaterThanOrEqual(7);
    expect(c("--color-ink-muted", "--ht-tint")).toBeGreaterThanOrEqual(4.5);
    for (const s of ["success", "warning", "danger", "info"]) {
      expect(c("--color-ink", `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${s}-fg`, `--color-${s}-bg`), s).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the control line, the focus ring and the accent at 3:1 on every surface and on the tint", () => {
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
