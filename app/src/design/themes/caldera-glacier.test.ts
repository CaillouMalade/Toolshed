import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, darkTokens, resolver, themeBlocks, themeGrounds } from "../../test/colour";
import { THEMES } from "../theme";

// Caldera Glacier (themes/caldera-glacier.css, from Arthur's approved "glacier-fraunces"
// prototype, December 2026): every text and line pair measured in both grounds and on the
// station (the start card, dark in both) the way sienna.test.ts measures Sienna Grit (text 4.5:1,
// lines and focus 3:1); Fraunces for titles, dot-matrix readouts, pixel avatars for the parts; the
// print kept to the station's scene, static and pixelated.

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

/** `--name: value;` pairs of a block. */
function declarations(block: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|[^;"])+);/g)) out.set(m[1], m[2].trim());
  return out;
}

/** The station (the start card): the dark ground with the station's own block over it. */
const stationBlock = /\[data-theme="caldera-glacier"\] \.dropzone \{([^}]*)\}/.exec(source)?.[1] ?? "";
const station = resolver(new Map([...darkTokens(), ...own(null), ...own("(prefers-color-scheme: dark)"), ...declarations(stationBlock)]));

describe("Caldera Glacier: in the registry", () => {
  it("is offered after the themes before it, in both grounds, drawn in CSS and crisp", () => {
    expect(THEMES.find((t) => t.id === "caldera-glacier")).toEqual({ id: "caldera-glacier", label: "Caldera Glacier", schemes: ["light", "dark"], crisp: true });
    expect(THEMES.findIndex((t) => t.id === "caldera-glacier")).toBe(THEMES.findIndex((t) => t.id === "tube-amp") + 1);
    expect(THEMES[0].id).toBe("sienna");
  });

  it("takes the prototype's colours: an ice-blue ground by day (never white), a polar night by dark", () => {
    const day = own(null);
    const night = own("(prefers-color-scheme: dark)");
    expect([day.get("--cg-ground"), day.get("--cg-raised"), day.get("--cg-ink"), day.get("--cg-accent")]).toEqual(["#DFEDF5", "#F3FAFF", "#13273A", "#005D91"]);
    expect([night.get("--cg-ground"), night.get("--cg-raised"), night.get("--cg-ink"), night.get("--cg-ink-muted"), night.get("--cg-accent")]).toEqual(["#060E1B", "#101E31", "#EEF7FF", "#9BB2CB", "#65E5FF"]);
    for (const name of SURFACES) expect(grounds.light(name), name).not.toMatch(/^#F{6}$/i);
    expect(day.get("--cg-selected")).toBe("linear-gradient(110deg, #124268, #103351)");
    expect(night.get("--cg-primary-base")).toBe("#6CE8FF");
  });

  it("redefines in the dark ground every colour of the light one, but those both grounds share", () => {
    const lightOwn = [...own(null)].filter(([k, v]) => k.startsWith("--cg-") && /^#[0-9A-F]{6}$/i.test(v)).map(([k]) => k);
    const darkOwn = own("(prefers-color-scheme: dark)");
    const same = new Set(["--cg-selected-base", "--cg-selected-ink", "--cg-signal", "--cg-glow", "--cg-print-ground", "--cg-station", "--cg-station-strip", "--cg-tile"]);
    expect(lightOwn.filter((k) => !darkOwn.has(k) && !same.has(k) && !k.startsWith("--cg-lit-"))).toEqual([]);
  });

  it("keeps the station on the dark ground's values, its own face aside", () => {
    const night = own("(prefers-color-scheme: dark)");
    const mine = declarations(stationBlock);
    const own_ = new Set(["--cg-raised", "--cg-sunken", "--cg-sunken-hover", "--cg-rule", "--cg-card-face"]);
    for (const [k, v] of mine) if (!own_.has(k) && night.has(k)) expect(v, k).toBe(night.get(k));
    expect(stationBlock).toMatch(/color-scheme: dark;/);
    // The app's tokens are pointed at the theme's again on the station, so it reads its own night.
    expect(source).toMatch(/\[data-theme="caldera-glacier"\] \.dropzone,\s*:root\[data-theme="caldera-glacier"\] \{[^}]*--color-paper: var\(--cg-ground\);/);
  });

  it("bundles nothing new and loads nothing from the network: Fraunces from fonts.css, the dot-matrix from Doto, no iA Writer", () => {
    for (const m of css.matchAll(/url\(\s*["']?([^"')\s]{1,16})/g)) expect(/^(data:|#|%23|\.\.\/fonts\/Doto)/.test(m[1]), m[1]).toBe(true);
    expect(css).not.toMatch(/@import|fonts\.googleapis|fonts\.gstatic/);
    expect(source).not.toMatch(/iA Writer/);
    expect([...source.matchAll(/@font-face\s*\{[^}]*font-family:\s*"([^"]+)"[^}]*\}/g)].map((m) => m[1])).toEqual(["Glacier Matrix"]);
    expect(source).toMatch(/@font-face\s*\{[^}]*src: url\("\.\.\/fonts\/Doto-Variable\.woff2"\) format\("woff2"\);/);
    const fonts = readFileSync(fileURLToPath(new URL("../fonts.css", import.meta.url)), "utf8");
    expect(fonts).toMatch(/font-family: "Fraunces";\s*src: url\("\.\/fonts\/Fraunces-Latin\.woff2"\)/);
    expect(fonts).toMatch(/font-family: "Fraunces";\s*src: url\("\.\/fonts\/Fraunces-Italic-Latin\.woff2"\)[^}]*font-style: italic;/);
    const tokens = own(null);
    expect(tokens.get("--font-hand")).toMatch(/^"Avenir Next", .*"Segoe UI", Roboto, system-ui, sans-serif$/);
    expect(tokens.get("--cg-title")).toMatch(/^Fraunces, /);
    expect(tokens.get("--cg-matrix")).toMatch(/^"Glacier Matrix", .*monospace$/);
    expect(tokens.get("--font-mono")).toMatch(/^ui-monospace, .*monospace$/);
    // Sienna Grit's faces would make the two look alike.
    expect(source).not.toMatch(/Geologica|Spline Sans Mono|Shantell/);
  });

  it("sets every title in Fraunces, the small headings and the open track's name in its italic", () => {
    expect(rule('[data-theme="caldera-glacier"] h2')).toMatch(/font-family: var\(--cg-title\);/);
    expect(rule('[data-theme="caldera-glacier"] h3')).toMatch(/font-style: italic;/);
    expect(rule('[data-theme="caldera-glacier"] .current-file')).toMatch(/font-family: var\(--cg-title\);[\s\S]*font-style: italic;/);
    expect(own(null).get("--vary-display")).toBe('"opsz" 74, "SOFT" 25, "WONK" 1');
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

  it("draws no pixel-stepped or grainy edge: no dither ramp, the rules under the bar and on the panel smooth", () => {
    expect(source).not.toMatch(/dither|print-join/);
    for (const sel of ['[data-theme="caldera-glacier"] .topbar .divider', '[data-theme="caldera-glacier"] .utilities-panel::before']) {
      const body = rule(sel);
      expect(body, sel).toMatch(/linear-gradient\(90deg/);
      expect(body, sel).not.toMatch(/url\(|var\(--cg-print\)|pixelated/);
    }
  });

  it("keeps the print to the station's scene: static, pixelated, cropped, gone in high contrast", () => {
    const art = own(null);
    expect(art.get("--cg-print")).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/=]{90000,}"\)$/);
    const used = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /var\(--cg-print\)/.test(m[2])).map((m) => m[1].trim());
    expect(used).toEqual(['[data-theme="caldera-glacier"] .dropzone .doodle']);
    const body = rule(used[0]);
    expect(body).toMatch(/image-rendering: pixelated;/);
    expect(body).toMatch(/var\(--cg-print\) [^;]*\/ cover no-repeat/);
    expect(body).not.toMatch(/animation|transition/);
    // The scene's foot falls into the station's navy, where its name is set.
    expect(body).toMatch(/linear-gradient\(0deg, var\(--cg-station\)/);
    expect(rule('[data-theme="caldera-glacier"] .dropzone .doodle > *')).toMatch(/display: none;/);
    expect(source).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.dropzone \.doodle,\s*\[data-theme="caldera-glacier"\] \.utilities-panel::before,/);
  });

  it("gives each of the six parts a pixel avatar: a 7 x 7 mirrored creature, lit on a dark tile", () => {
    const art = own(null);
    for (const s of STEMS) {
      const url = art.get(`--cg-sprite-${s}`) ?? "";
      expect(url, s).toMatch(/^url\("data:image\/svg\+xml,%3Csvg xmlns='http:\/\/www\.w3\.org\/2000\/svg' viewBox='0 0 6\.86 6\.86'%3E%3Cpath d='(M\d \dh\.86v\.86h-\.86z)+'\/%3E%3C\/svg%3E"\)$/);
      // Mirrored: a lit cell at x has its twin at 6 - x.
      const cells = new Set([...url.matchAll(/M(\d) (\d)h/g)].map((m) => `${m[1]},${m[2]}`));
      for (const c of cells) {
        const [x, y] = c.split(",").map(Number);
        expect(cells.has(`${6 - x},${y}`), `${s} ${c}`).toBe(true);
      }
      expect(rule(`[data-theme="caldera-glacier"] .channel[data-stem="${s}"]`)).toMatch(new RegExp(`--cg-sprite: var\\(--cg-sprite-${s}\\);`));
    }
    expect(new Set(STEMS.map((s) => art.get(`--cg-sprite-${s}`))).size).toBe(6);
    // Lit at 4.5:1 on the tile, each its own colour.
    for (const s of STEMS) expect(contrastOf(art.get(`--cg-lit-${s}`)!, art.get("--cg-tile")!), s).toBeGreaterThanOrEqual(4.5);
    expect(rule('[data-theme="caldera-glacier"] .channel .swatch::before')).toMatch(/mask: var\(--cg-sprite, none\)/);
  });

  it("sets the dot-matrix readouts in Glacier Matrix with round dots: the station's name, the time, the tuner's note", () => {
    for (const sel of ['[data-theme="caldera-glacier"] .dropzone h2', '[data-theme="caldera-glacier"] .player-bar .time', '[data-theme="caldera-glacier"] .tuner-note'])
      expect(rule(sel), sel).toMatch(/font-family: var\(--cg-matrix\);[\s\S]*font-variation-settings: "ROND" 100;/);
    // In high contrast the lettering is drawn in the system's text colour again.
    expect(source).toMatch(/@media \(forced-colors: active\) \{[\s\S]*\.dropzone h2 \{\s*-webkit-text-fill-color: currentColor;/);
  });

  it("sets --duration-slow to 0ms under reduced motion", () => {
    expect(own("(prefers-reduced-motion: reduce)").get("--duration-slow")).toBe("0ms");
  });
});

describe.each(["light", "dark", "station"] as const)("Caldera Glacier, %s: contrast", (ground) => {
  const r = ground === "station" ? station : grounds[ground];
  const c = (a: string, b: string) => contrastOf(r(a), r(b));

  it("keeps every text colour at 4.5:1 or more on the ground, the raised surface and the wells", () => {
    for (const text of ["--color-ink", "--color-ink-soft", "--color-ink-muted", "--cg-accent-text", "--color-success-fg", "--color-warning-fg", "--color-danger-fg", "--color-info-fg"])
      for (const bg of SURFACES) expect(c(text, bg), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the label on each filled plate at 4.5:1, hovered too", () => {
    for (const face of ["--cg-primary-base", "--cg-primary-hover"]) expect(c("--cg-primary-ink", face), face).toBeGreaterThanOrEqual(4.5);
    if (ground === "light") for (const face of ["#0E2C47", "#124268"]) expect(contrastOf(r("--cg-primary-ink"), face), face).toBeGreaterThanOrEqual(4.5);
    expect(c("--cg-primary-glyph", "--cg-primary-hover"), "the glyph").toBeGreaterThanOrEqual(3);
    for (const face of ["#124268", "#103351", "--cg-selected-base"]) expect(contrastOf(r("--cg-selected-ink"), face.startsWith("#") ? face : r(face)), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--cg-accent", "--cg-accent-hover"]) expect(c("--cg-on-accent", face), face).toBeGreaterThanOrEqual(4.5);
    for (const face of ["--cg-danger", "--cg-danger-hover"]) expect(c("--cg-on-danger", face), face).toBeGreaterThanOrEqual(4.5);
  });

  it("sets the primary plate apart from the surfaces it sits on at 3:1", () => {
    for (const bg of ["--color-paper", "--color-paper-raised", "--color-paper-sunken"]) expect(c("--cg-primary-edge", bg), bg).toBeGreaterThanOrEqual(3);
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

  if (ground !== "station") {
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
  }
});
