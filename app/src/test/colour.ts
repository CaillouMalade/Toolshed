// Colour arithmetic for the design tests: the tokens of tokens.css and night.css read and
// resolved, WCAG 2 contrast, OKLab distance and colour-vision-deficiency simulation.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const designFile = (name: string) => readFileSync(fileURLToPath(new URL(`../design/${name}`, import.meta.url)), "utf8");

const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*((?:"[^"]*"|[^;"])+);/g)) tokens.set(m[1], m[2].trim());
  return tokens;
}

/** The body of `@media <query> { :root { ... } }` in a stylesheet. */
function mediaRoot(source: string, query: string): string {
  const start = source.indexOf(`@media ${query}`);
  if (start < 0) return "";
  const open = source.indexOf(":root", start);
  const from = source.indexOf("{", open) + 1;
  return source.slice(from, source.indexOf("}", from));
}

/** The light tokens: every `--name: value;` of tokens.css outside its @media blocks. */
export function lightTokens(): Map<string, string> {
  const css = withoutComments(designFile("tokens.css"));
  return declarations(css.replace(/@media[^{]*\{\s*:root\s*\{[^}]*\}\s*\}/g, ""));
}

/** What night.css sets under prefers-color-scheme: dark, and nothing else. */
export function nightOverrides(): Map<string, string> {
  return declarations(mediaRoot(withoutComments(designFile("night.css")), "(prefers-color-scheme: dark)"));
}

/** The tokens in force with the system set to dark: the light ones, with night.css over them. */
export function darkTokens(): Map<string, string> {
  return new Map([...lightTokens(), ...nightOverrides()]);
}

/** A token's value with every var() it refers to replaced, down to the literal. */
export function resolver(tokens: Map<string, string>) {
  const resolve = (name: string, depth = 0): string => {
    const value = tokens.get(name);
    if (value === undefined) throw new Error(`no token ${name}`);
    if (depth > 8) throw new Error(`${name} refers to itself`);
    return value.replace(/var\((--[a-z0-9-]+)\)/g, (_, ref: string) => resolve(ref, depth + 1));
  };
  return resolve;
}

/** #RRGGBB as linear-light RGB, 0..1. */
export function linear(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a hex colour: ${hex}`);
  return [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
}

/** WCAG 2 relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two #RRGGBB colours. */
export function contrastOf(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Linear RGB to OKLab (Björn Ottosson, 2020). */
export function oklab([r, g, b]: [number, number, number]): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export type Vision = "normal" | "protan" | "deutan" | "tritan";

/**
 * Machado, Oliveira and Fernandes (2009), "A Physiologically-based Model for Simulation of Color
 * Vision Deficiency", severity 1.0 (dichromacy): matrices on linear RGB.
 */
const MACHADO: Record<Exclude<Vision, "normal">, number[][]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};

export function simulate(hex: string, vision: Vision): [number, number, number] {
  const v = linear(hex);
  if (vision === "normal") return v;
  return MACHADO[vision].map((row) => Math.min(1, Math.max(0, row[0] * v[0] + row[1] * v[1] + row[2] * v[2]))) as [number, number, number];
}

/** Euclidean distance in OKLab between two colours as seen with a given vision. */
export function distance(a: string, b: string, vision: Vision = "normal"): number {
  const [x, y] = [oklab(simulate(a, vision)), oklab(simulate(b, vision))];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** The closest pair among some colours, for one vision. */
export function closestPair(colours: Record<string, string>, vision: Vision): { a: string; b: string; d: number } {
  const names = Object.keys(colours);
  let best = { a: "", b: "", d: Infinity };
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      const d = distance(colours[names[i]], colours[names[j]], vision);
      if (d < best.d) best = { a: names[i], b: names[j], d };
    }
  return best;
}

/**
 * Every `:root[data-theme="<id>"] { ... }` block of a theme's stylesheet (`design/<file>`), at the
 * top level (`media` null) or inside `@media <media>`, merged in order.
 */
export function themeBlocks(id: string, file: string, media: string | null): Map<string, string> {
  const source = withoutComments(designFile(file));
  const out = new Map<string, string>();
  const root = new RegExp(`:root\\[data-theme="${id}"\\]\\s*\\{([^}]*)\\}`, "g");
  for (const m of source.matchAll(root)) {
    const before = source.slice(0, m.index);
    const open = before.lastIndexOf("@media");
    const inside = open >= 0 && (before.slice(open).match(/\{/g)?.length ?? 0) > (before.slice(open).match(/\}/g)?.length ?? 0);
    const query = inside ? (/@media\s*([^{]*)\{/.exec(before.slice(open))?.[1].trim() ?? null) : null;
    if (query === media) for (const [k, v] of declarations(m[1])) out.set(k, v);
  }
  return out;
}

/** A theme's tokens resolved in each ground: the base's, then the theme's own over them (Pastel
 *  Hand-Drawn, the base, has no file: pass null). */
export function themeGrounds(id: string, file: string | null) {
  const own = (media: string | null) => (file ? themeBlocks(id, file, media) : new Map<string, string>());
  return {
    light: resolver(new Map([...lightTokens(), ...own(null)])),
    dark: resolver(new Map([...darkTokens(), ...own(null), ...own("(prefers-color-scheme: dark)")])),
  };
}
