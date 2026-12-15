import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { closestPair, contrastOf, distance, themeGrounds, type Vision } from "../test/colour";
import { THEMES } from "./theme";

// The stem lanes in every theme (themes-polish, 2026-12-12): each theme draws the mixer's
// waveforms its own way (waveformPaint.ts reads its --wave-* properties), and in each, light and
// dark, the six parts keep colours that stand out from the lane they are drawn on and from each
// other.
//
// What carries the 3:1 a graphic needs (WCAG 1.4.11) differs: Pastel Hand-Drawn and Sienna Grit
// keep their pale washes inside a pencil line (--color-line), the crisp themes draw the waveform
// itself in the part's strong colour (--deep: --stem-<part>-deep, or the hatch where a theme
// gives none).

const FILES: Record<string, string | null> = {
  default: null,
  sienna: "sienna.css",
  glass: "themes/glass.css",
  "analog-digital": "themes/analog-digital.css",
  ultramarine: "themes/ultramarine.css",
  "tube-amp": "themes/tube-amp.css",
  "caldera-glacier": "themes/caldera-glacier.css",
  hearth: "themes/hearth.css",
};
const PENCIL = new Set(["default", "sienna"]);
const STEMS = ["vocals", "drums", "bass", "guitar", "piano", "other"];
const css = (file: string) => readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the theme's `.waveform-wrap` rule. */
function laneRule(id: string, file: string | null): string {
  if (!file) return "";
  const m = new RegExp(`\\[data-theme="${id}"\\] \\.waveform-wrap\\s*\\{([^}]*)\\}`).exec(css(file));
  return m?.[1] ?? "";
}

/** The part's strong colour in a ground: its -deep token, else its hatch (as describe.ts). */
function deep(r: (name: string) => string, stem: string): string {
  try {
    return r(`--stem-${stem}-deep`);
  } catch {
    return r(`--stem-${stem}-hatch`);
  }
}

it("covers every theme of the registry", () => {
  expect(THEMES.map((t) => t.id).sort()).toEqual(Object.keys(FILES).sort());
});

describe.each(Object.entries(FILES))("%s: the stem lanes", (id, file) => {
  const grounds = themeGrounds(id, file);
  const lane = laneRule(id, file);

  if (PENCIL.has(id)) {
    it("keeps the pencil: the default contour, wobble and hatching (no --wave-* of its own)", () => {
      expect(lane).not.toMatch(/--wave-/);
      expect(THEMES.find((t) => t.id === id)).not.toHaveProperty("crisp");
    });
  } else {
    it("draws crisp: no pencil wobble (an even contour, bars or cells), icons exact", () => {
      expect(lane).toMatch(/--wave-wobble:\s*0;|--wave-mode:\s*(bars|cells);/);
      expect(lane).toMatch(/--wave-played:\s*fill;/);
      expect(THEMES.find((t) => t.id === id)).toHaveProperty("crisp", true);
    });
  }

  describe.each(["light", "dark"] as const)("%s ground", (ground) => {
    const r = grounds[ground];
    const lanes = ["--color-paper-raised", "--color-paper-sunken"];

    if (PENCIL.has(id)) {
      it("outlines each wash in a line at 3:1 on the card, which the ink reads on", () => {
        for (const bg of lanes) expect(contrastOf(r("--color-line"), r(bg)), `line on ${bg}`).toBeGreaterThanOrEqual(3);
        for (const s of STEMS) expect(contrastOf(r("--color-ink"), r(`--stem-${s}`)), s).toBeGreaterThanOrEqual(4.5);
      });
    } else {
      it("draws each part's waveform at 3:1 or more on the card and the well", () => {
        for (const s of STEMS)
          for (const bg of lanes) expect(contrastOf(deep(r, s), r(bg)), `${s} on ${bg}`).toBeGreaterThanOrEqual(3);
      });
    }

    if (["tube-amp", "caldera-glacier", "hearth"].includes(id)) {
      it("draws each waveform at 3:1 on its own region (the part's wash)", () => {
        for (const s of STEMS) expect(contrastOf(deep(r, s), r(`--stem-${s}`)), s).toBeGreaterThanOrEqual(3);
      });
    }

    it("keeps the six parts apart: six different colours, none close to another", () => {
      const colours = Object.fromEntries(STEMS.map((s) => [s, PENCIL.has(id) ? r(`--stem-${s}`) : deep(r, s)]));
      expect(new Set(Object.values(colours)).size).toBe(6);
      // OKLab distance of the closest pair. 0.02 is the most Pastel's own washes allow; the
      // strong colours of the crisp themes are set well apart.
      expect(closestPair(colours, "normal").d).toBeGreaterThan(PENCIL.has(id) ? 0.02 : 0.07);
    });

    if (!PENCIL.has(id)) {
      it("keeps most pairs apart for red-green and blue-yellow colour blindness too", () => {
        const colours = STEMS.map((s) => deep(r, s));
        for (const vision of ["protan", "deutan", "tritan"] as Vision[]) {
          let close = 0;
          for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) if (distance(colours[i], colours[j], vision) < 0.04) close++;
          // The rows also have their names and their own shapes; at most two of the fifteen pairs
          // may come close in one kind of colour blindness.
          expect(close, vision).toBeLessThanOrEqual(2);
        }
      });
    }
  });
});
