// The pencil wobble, computed once per shape instead of filtered live.
//
// v0.1 drew every outline (cards, buttons, icons) straight and bent it with an SVG filter
// (feTurbulence + feDisplacementMap) on every repaint. On a Mac, WebKit runs such a filter on
// the CPU over the whole outlined area each time anything inside it repaints: a tall card with
// a moving playhead re-filtered several megapixels per frame. Here the same noise (turbulence.ts,
// the same seeds and frequencies) moves the points of the outline itself, once; the result is a
// plain path, as cheap to draw as a straight one. The wobble looks the same: the filter moved
// each pixel by `scale * (noise - 0.5)`, and a line drawn there appears moved the other way.

import { fractalNoise, type NoiseSpec } from "./turbulence";

export interface Wobble {
  noise: NoiseSpec;
  /** feDisplacementMap's scale, in CSS pixels. */
  scale: number;
}

/** v0.1's #ph-wobble filter: boxes and button loops. */
export const PENCIL: Wobble = { noise: { baseFrequency: 0.03, numOctaves: 2, seed: 7 }, scale: 2.5 };
/** v0.1's #ph-wobble-sm filter: icons and doodles. */
export const PENCIL_SM: Wobble = { noise: { baseFrequency: 0.08, numOctaves: 1, seed: 3 }, scale: 1.5 };

export type Pt = [number, number];
export type Field = (x: number, y: number) => Pt;

const fields = new Map<Wobble, Field>();

/** Where a point drawn at (x, y) appears once wobbled (CSS pixels, in the outlined box). */
export function field(w: Wobble): Field {
  let f = fields.get(w);
  if (!f) {
    const n = fractalNoise(w.noise);
    // The browser's filter samples the noise one pixel down and right of the pixel's corner
    // (measured against Chromium: within 2/255), so half a pixel past a point's position.
    f = (x, y) => [x - w.scale * (n(0, x + 0.5, y + 0.5) - 0.5), y - w.scale * (n(1, x + 0.5, y + 0.5) - 0.5)];
    fields.set(w, f);
  }
  return f;
}

const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** Points as path data, closed or not. */
export function pathData(points: readonly Pt[], closed: boolean): string {
  if (points.length === 0) return "";
  let d = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 1; i < points.length; i++) d += `L${fmt(points[i][0])} ${fmt(points[i][1])}`;
  return closed ? `${d}Z` : d;
}

/** Points along a straight segment, `step` apart at most, both ends included. */
export function segment(a: Pt, b: Pt, step: number, out: Pt[] = [], skipFirst = false): Pt[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length < 1e-9) {
    if (!skipFirst) out.push([a[0], a[1]]);
    return out; // nothing between a point and itself
  }
  const n = Math.max(1, Math.ceil(length / step));
  for (let i = skipFirst ? 1 : 0; i <= n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  return out;
}

/** The outline of a rectangle, clockwise from its top-left corner. */
export function rectOutline(x: number, y: number, w: number, h: number, step: number): Pt[] {
  const out: Pt[] = [];
  segment([x, y], [x + w, y], step, out);
  segment([x + w, y], [x + w, y + h], step, out, true);
  segment([x + w, y + h], [x, y + h], step, out, true);
  segment([x, y + h], [x, y], step, out, true);
  out.pop(); // the start again
  return out;
}

/** A corner's radii: horizontal, vertical. */
export type Radius = [number, number];

/**
 * Corner radii as CSS draws them: when two radii on one side add up to more than the side, all
 * of them shrink by the same factor (CSS Backgrounds 3, "Overlapping Curves").
 */
export function fitRadii(w: number, h: number, r: [Radius, Radius, Radius, Radius]): [Radius, Radius, Radius, Radius] {
  const [tl, tr, br, bl] = r;
  const f = Math.min(1, w / (tl[0] + tr[0] || 1), w / (bl[0] + br[0] || 1), h / (tl[1] + bl[1] || 1), h / (tr[1] + br[1] || 1));
  return r.map(([a, b]) => [a * f, b * f]) as [Radius, Radius, Radius, Radius];
}

/** The outline of a rounded rectangle (radii already fitted), clockwise from the top edge. */
export function roundedRectOutline(x: number, y: number, w: number, h: number, radii: [Radius, Radius, Radius, Radius], step: number): Pt[] {
  const [tl, tr, br, bl] = radii;
  const out: Pt[] = [];
  // A quarter ellipse from angle `from`, its first point already on the edge before it.
  const arc = (cx: number, cy: number, rx: number, ry: number, from: number) => {
    const n = Math.max(2, Math.ceil(((Math.PI / 2) * Math.max(rx, ry)) / step));
    for (let i = 1; i <= n; i++) {
      const a = from + ((Math.PI / 2) * i) / n;
      out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  };
  const edge = (a: Pt, b: Pt) => segment(a, b, step, out, true);
  // Top edge, then each corner and the edge after it.
  segment([x + tl[0], y], [x + w - tr[0], y], step, out);
  if (tr[0] > 0 && tr[1] > 0) arc(x + w - tr[0], y + tr[1], tr[0], tr[1], -Math.PI / 2);
  edge([x + w, y + tr[1]], [x + w, y + h - br[1]]);
  if (br[0] > 0 && br[1] > 0) arc(x + w - br[0], y + h - br[1], br[0], br[1], 0);
  edge([x + w - br[0], y + h], [x + bl[0], y + h]);
  if (bl[0] > 0 && bl[1] > 0) arc(x + bl[0], y + h - bl[1], bl[0], bl[1], Math.PI / 2);
  edge([x, y + h - bl[1]], [x, y + tl[1]]);
  if (tl[0] > 0 && tl[1] > 0) arc(x + tl[0], y + tl[1], tl[0], tl[1], Math.PI);
  out.pop(); // the start again
  return out;
}

export const wobblePoints = (points: readonly Pt[], f: Field): Pt[] => points.map(([x, y]) => f(x, y));

const svgImage = (body: string, x: number, y: number, w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(w)}" height="${fmt(h)}" viewBox="${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)}">${body}</svg>`;

/** An SVG document as a CSS url() value. */
export function cssUrl(svg: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29")}")`;
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** How far past its box an outline image is drawn (border-image-outset), in CSS px. */
export const OUTSET = 4;

/**
 * The pencil box (.sketch::before): four separate lines that run a little past the corners, in
 * a W x H box (the card plus its overshoot on every side). The geometry is the four background
 * layers of the old rule, so the box sits exactly where it did.
 */
export function boxOutline(W: number, H: number, opts: { overshoot: number; line: number; color: string }): string {
  const { overshoot: o, line: t, color } = opts;
  const f = field(PENCIL);
  const rects: [number, number, number, number][] = [
    [1, o, W - 4, t], // top: 1px from the left, overshoot down, 4px shorter than the box
    [4, H - o - t, W - 6, t], // bottom
    [o, 3, t, H - 5], // left
    [W - t - o, 0, t, H - 3], // right
  ];
  const d = rects.map(([x, y, w, h]) => pathData(wobblePoints(rectOutline(x, y, w, h, 3), f), true)).join("");
  return svgImage(`<path d="${d}" fill="${escapeAttr(color)}"/>`, -OUTSET, -OUTSET, W + 2 * OUTSET, H + 2 * OUTSET);
}

/**
 * A button's pencil loop (.btn::before): its border, `width` thick inside a W x H box with
 * rounded corners, solid or dashed, wobbled.
 */
export function loopOutline(
  W: number,
  H: number,
  opts: { width: number; dashed: boolean; color: string; radii: [Radius, Radius, Radius, Radius] },
): string {
  const { width: bw, dashed, color } = opts;
  const radii = fitRadii(W, H, opts.radii);
  // The middle of the border: half its width in from the box, radii smaller by as much.
  const inner = radii.map(([a, b]) => [Math.max(0, a - bw / 2), Math.max(0, b - bw / 2)]) as [Radius, Radius, Radius, Radius];
  const points = wobblePoints(roundedRectOutline(bw / 2, bw / 2, W - bw, H - bw, inner, 2), field(PENCIL));
  const dash = dashed ? ` stroke-dasharray="${fmt(bw * 3)} ${fmt(bw * 2)}"` : "";
  const body = `<path d="${pathData(points, true)}" fill="none" stroke="${escapeAttr(color)}" stroke-width="${fmt(bw)}" stroke-linejoin="round"${dash}/>`;
  return svgImage(body, -OUTSET, -OUTSET, W + 2 * OUTSET, H + 2 * OUTSET);
}
