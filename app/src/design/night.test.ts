import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, darkTokens, lightTokens, luminance, nightOverrides, resolver, type Vision } from "../test/colour";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const light = lightTokens();
const night = nightOverrides();
const dark = darkTokens();
const resolveLight = resolver(light);
const resolveDark = resolver(dark);
const c = (a: string, b: string) => contrastOf(resolveDark(a), resolveDark(b));

const PAPERS = ["--color-paper", "--color-paper-raised", "--color-paper-sunken", "--color-paper-sunken-hover"];
const PASTELS = ["peach", "butter", "mint", "sky", "lavender", "rose"];
const WASHES = [...PASTELS.map((p) => `--color-${p}`), "--color-peach-deep", "--color-selection"];
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];
const VISIONS: Vision[] = ["normal", "protan", "deutan", "tritan"];

describe("night paper: the tokens", () => {
  it("gives a night value to every token whose light value is a colour written out", () => {
    // A token that refers to others (var()) follows them; one that holds a colour, a shadow or
    // a picture with colours in it must be redefined, or it stays light-paper coloured at night.
    const literal = /#[0-9a-f]{3,8}\b|%23[0-9a-f]{6}|rgba?\(|feColorMatrix/i;
    const missing = [...light].filter(([name, value]) => literal.test(value) && !night.has(name)).map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it("changes colours only: sizes, type, spacing, wobble and motion stay the pack's", () => {
    for (const name of night.keys()) expect(name, name).toMatch(/^--(color|tex|shadow)-/);
    for (const name of night.keys()) expect(light.has(name), `${name} is a token of tokens.css`).toBe(true);
  });

  it("lays the night paper deep and warm, not black, raised lighter and sunken darker", () => {
    const paper = resolveDark("--color-paper");
    expect(paper).not.toMatch(/^#0{6}$/);
    expect(luminance(paper)).toBeGreaterThan(0.005);
    expect(luminance(resolveDark("--color-paper-raised"))).toBeGreaterThan(luminance(paper));
    expect(luminance(resolveDark("--color-paper-sunken"))).toBeLessThan(luminance(paper));
  });

  it("lets the browser's canvas follow the system before the stylesheet arrives (index.html)", () => {
    const html = readFileSync(here("../../index.html"), "utf8");
    expect(html).toContain('<meta name="color-scheme" content="light dark" />');
  });

  it("keeps index.html free of inline style and script, so the textures' stylesheet is not blocked", () => {
    // Tauri adds a nonce or hash to the CSP for each inline <style> or <script> of index.html; a
    // nonce in style-src turns 'unsafe-inline' off, and the rasterised textures' <style> (added
    // by design/sketcher.ts) is then refused in the desktop app.
    const html = readFileSync(here("../../index.html"), "utf8").replace(/<!--[\s\S]*?-->/g, "");
    expect(html).not.toMatch(/<style[\s>]/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  });

  it("lets the desktop app show the rasterised textures (CSP: inline styles and blob: images)", () => {
    const conf = JSON.parse(readFileSync(here("../../src-tauri/tauri.conf.json"), "utf8"));
    const csp: string = conf.app.security.csp;
    const directive = (name: string) => csp.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name) ?? [];
    expect(directive("style-src")).toContain("'unsafe-inline'");
    expect(directive("img-src")).toContain("blob:");
  });
});

describe("night paper: contrast (WCAG 2.2 AA)", () => {
  it("keeps chalk text readable on the papers and on every wash (1.4.3, 4.5:1)", () => {
    for (const bg of [...PAPERS, ...WASHES]) expect(c("--color-ink", bg), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const bg of PAPERS) expect(c("--color-ink-soft", bg), `ink-soft on ${bg}`).toBeGreaterThanOrEqual(4.5);
    for (const bg of PAPERS) expect(c("--color-ink-muted", bg), `ink-muted on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps a pill's quieter half readable on the paper and on every wash it sits on", () => {
    for (const bg of [...PAPERS, ...WASHES]) expect(c("--color-pill-label", bg), `pill label on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the two lighter inks readable on the selection wash, the only wash they sit on", () => {
    expect(c("--color-ink-soft", "--color-selection")).toBeGreaterThanOrEqual(4.5);
    expect(c("--color-ink-muted", "--color-selection")).toBeGreaterThanOrEqual(4.5);
  });

  it("gives every status its own readable text colour on its wash and on a card", () => {
    for (const status of ["success", "warning", "danger", "info"]) {
      expect(c(`--color-${status}-fg`, `--color-${status}-bg`), status).toBeGreaterThanOrEqual(4.5);
      expect(c(`--color-${status}-fg`, "--color-paper-raised"), status).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps chalk lines and the focus ring visible on every background (1.4.11, 3:1)", () => {
    for (const bg of [...PAPERS, ...WASHES]) {
      expect(c("--color-line", bg), `line on ${bg}`).toBeGreaterThanOrEqual(3);
      expect(c("--color-focus", bg), `focus on ${bg}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps the scrollbar thumb visible on the page (1.4.11, 3:1)", () => {
    expect(c("--color-scrollbar", "--color-paper")).toBeGreaterThanOrEqual(3);
  });

  it("hatches each wash with a brighter pencil of its own hue that shows on it", () => {
    for (const p of PASTELS) {
      const hatch = resolveDark(`--color-hatch-${p}`);
      expect(luminance(hatch), p).toBeGreaterThan(luminance(resolveDark(`--color-${p}`)));
      // Decoration (the playhead also shows what has played), but meant to be seen: about 3:1.
      expect(contrastOf(hatch, resolveDark(`--color-${p}`)), p).toBeGreaterThanOrEqual(2.8);
    }
  });

  it("does not make night text harsher than the light theme's: chalk, not white", () => {
    expect(resolveDark("--color-ink")).not.toMatch(/^#F{6}$/i);
    expect(c("--color-ink", "--color-paper")).toBeLessThanOrEqual(15);
  });
});

describe("night paper: the six stems", () => {
  const washes = (resolve: (n: string) => string) => Object.fromEntries(STEMS.map((s) => [s, resolve(`--stem-${s}`)]));

  it("keeps the six stem washes apart for normal vision and for protan, deutan and tritan dichromats", () => {
    // OKLab distance of the closest pair, each colour simulated (Machado et al. 2009, severity 1).
    // 0.05 is well past a just-noticeable difference (about 0.02) for large fills such as a row.
    for (const v of VISIONS) {
      const { a, b, d } = closestPair(washes(resolveDark), v);
      expect(d, `${v}: ${a} and ${b}`).toBeGreaterThanOrEqual(0.05);
    }
  });

  it("keeps them further apart than the light pastels do, whatever the vision", () => {
    for (const v of VISIONS) expect(closestPair(washes(resolveDark), v).d, v).toBeGreaterThan(closestPair(washes(resolveLight), v).d);
  });

  it("still maps each stem to the same pastel as in the light theme", () => {
    for (const s of STEMS) expect(night.has(`--stem-${s}`), s).toBe(false);
  });
});
