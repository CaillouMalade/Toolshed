import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const css = readFileSync(here("./tokens.css"), "utf8");

/** Every `--name: value;` of tokens.css outside the reduced-motion block. */
function readTokens(source: string): Map<string, string> {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const normal = withoutComments.replace(/@media[^{]*\{\s*:root\s*\{[^}]*\}\s*\}/g, "");
  const tokens = new Map<string, string>();
  for (const m of normal.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|[^;"])+);/g)) tokens.set(m[1], m[2].trim());
  return tokens;
}

const tokens = readTokens(css);

/** A token's value with every var() it refers to replaced, down to the literal. */
function resolve(name: string, depth = 0): string {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`no token ${name}`);
  if (depth > 8) throw new Error(`${name} refers to itself`);
  return value.replace(/var\((--[a-z0-9-]+)\)/g, (_, ref: string) => resolve(ref, depth + 1));
}

/** WCAG 2 relative luminance of a #RRGGBB colour. */
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a hex colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(resolve(a)), luminance(resolve(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const PAPERS = ["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-paper-sunken-hover"];
const PASTELS = ["peach", "butter", "mint", "sky", "lavender", "rose"];
const WASHES = [...PASTELS.map((p) => `--color-${p}`), "--color-peach-deep"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];

describe("design tokens", () => {
  it("keeps body text readable on the papers and on every pastel wash (WCAG AA, 4.5:1)", () => {
    for (const bg of [...PAPERS, ...WASHES]) expect(contrast("--color-ink", bg), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const bg of PAPERS) expect(contrast("--color-ink-soft", bg), `ink-soft on ${bg}`).toBeGreaterThanOrEqual(4.5);
    // Muted ink is for hints and captions on the page, a card or a resting input...
    for (const bg of PAPERS.slice(0, 3)) expect(contrast("--color-ink-muted", bg), `ink-muted on ${bg}`).toBeGreaterThanOrEqual(4.5);
    // ...but not on a hovered input (4.3:1), which is why placeholders are ink-soft.
    expect(contrast("--color-ink-muted", "--color-paper-sunken-hover")).toBeLessThan(4.5);
    const placeholder = /\.input::placeholder \{([^}]*)\}/.exec(readFileSync(here("../styles.css"), "utf8"))?.[1] ?? "";
    expect(placeholder).toContain("color: var(--color-ink-soft);");
  });

  it("keeps the two lighter inks readable on the selection wash, the only wash they sit on", () => {
    // The highlighted mixer row: its dB value is ink-soft, its "not detected" note ink-muted.
    expect(resolve("--color-selection")).toBe(resolve("--color-butter"));
    expect(contrast("--color-ink-soft", "--color-selection")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("--color-ink-muted", "--color-selection")).toBeGreaterThanOrEqual(4.5);
  });

  it("does not let the muted ink pass as text on the other washes: the reason text on a wash is ink", () => {
    const failing = PASTELS.filter((p) => p !== "butter").filter((p) => contrast("--color-ink-muted", `--color-${p}`) < 4.5);
    expect(failing).toEqual(["peach", "mint", "sky", "lavender", "rose"]);
  });

  it("gives every status its own readable text colour on its wash and on a white card", () => {
    for (const status of ["success", "warning", "danger", "info"]) {
      expect(contrast(`--color-${status}-fg`, `--color-${status}-bg`), status).toBeGreaterThanOrEqual(4.5);
      expect(contrast(`--color-${status}-fg`, "--color-paper-raised"), status).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps pencil lines and the focus ring visible on every background (3:1 for non-text)", () => {
    for (const bg of [...PAPERS, ...WASHES]) {
      expect(contrast("--color-line", bg), `line on ${bg}`).toBeGreaterThanOrEqual(3);
      expect(contrast("--color-focus", bg), `focus on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives each pastel a deeper pencil for hatching, darker than its wash", () => {
    for (const p of PASTELS) {
      expect(resolve(`--color-hatch-${p}`)).toMatch(/^#[0-9A-F]{6}$/i);
      expect(luminance(resolve(`--color-hatch-${p}`)), p).toBeLessThan(luminance(resolve(`--color-${p}`)));
    }
  });

  it("gives the six parts of the default model six different washes, each with its own hatch", () => {
    const washes = STEMS.map((s) => tokens.get(`--stem-${s}`));
    expect(new Set(washes).size).toBe(6);
    for (const s of STEMS) {
      const wash = tokens.get(`--stem-${s}`) ?? "";
      const pastel = /^var\(--color-([a-z]+)\)$/.exec(wash)?.[1];
      expect(PASTELS, `--stem-${s}`).toContain(pastel);
      expect(tokens.get(`--stem-${s}-hatch`)).toBe(`var(--color-hatch-${pastel})`);
    }
  });

  it("snaps a button's wash on hover and press: only its colour is animated", () => {
    // An animated transform repainted the textured wash for a frame after each click (section 50).
    const css = readFileSync(here("../styles.css"), "utf8");
    const after = /\n\.btn::after \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(after).toMatch(/transition: background-color var\(--duration-fast\);/);
    expect(after).not.toMatch(/transition:[^;]*transform/);
    expect(css).not.toContain("--ease-bounce)");
  });

  it("turns every duration to zero when the system asks for reduced motion", () => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1] ?? "";
    const durations = [...tokens.keys()].filter((k) => k.startsWith("--duration-"));
    expect(durations.length).toBeGreaterThan(0);
    for (const d of durations) expect(block, d).toContain(`${d}: 0ms;`);
  });
});

describe("offline", () => {
  const files = ["./tokens.css", "./fonts.css", "../styles.css", "../../index.html"];

  it("loads nothing from the network: every url() is a data URI or a file of the app", () => {
    for (const file of files) {
      const source = readFileSync(here(file), "utf8");
      // Only the start of each target is read: a data URI holds brackets and quotes of its own,
      // and references inside it to its own filter, written #id or %23id.
      for (const m of source.matchAll(/url\(\s*["']?([^"')\s]{1,12})/g)) {
        expect(/^(data:|\.\/|\.\.\/|#|%23)/.test(m[1]), `${file}: url(${m[1]}...)`).toBe(true);
      }
      expect(source, file).not.toMatch(/@import|fonts\.googleapis|fonts\.gstatic|<link[^>]+href=["']https?:/);
    }
  });

  it("bundles the font and its licence next to the stylesheet that names it", () => {
    const fonts = readFileSync(here("./fonts.css"), "utf8");
    const names = [...fonts.matchAll(/url\("(\.\/fonts\/[^"]+)"\)/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of new Set(names)) expect(existsSync(here(name)), name).toBe(true);
    expect(readFileSync(here("./fonts/OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE Version 1.1");
  });
});
