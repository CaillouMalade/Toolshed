import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ellipse, flattenPath } from "./flatten";
import { fractalNoise } from "./turbulence";
import { boxOutline, field, fitRadii, loopOutline, OUTSET, PENCIL, PENCIL_SM, roundedRectOutline, type Pt } from "./wobble";
import { wobbleDrawing } from "./wobbleSvg";

const close = (a: Pt, b: Pt, eps = 1e-6) => Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;

describe("the noise", () => {
  // Checked against Chromium's own <feTurbulence> (drawn to a canvas, colour-interpolation sRGB):
  // every pixel within 2/255 of these, mean 0.54/255, sampled one pixel down and right of the
  // pixel's corner. Pinned here so the wobble cannot drift.
  it("gives the browser's fractalNoise for the two pencil filters", () => {
    const a = fractalNoise(PENCIL.noise);
    const b = fractalNoise(PENCIL_SM.noise);
    const pinned: [number, number, number, number, number, number][] = [
      [1, 1, 0.538958, 0.505546, 0.52327, 0.487098],
      [40, 7, 0.575973, 0.645148, 0.5032, 0.502754],
      [101, 64, 0.457075, 0.535535, 0.526913, 0.446075],
      [199, 119, 0.494667, 0.620627, 0.694408, 0.33674],
    ];
    for (const [x, y, ar, ag, br, bg] of pinned) {
      expect(a(0, x, y)).toBeCloseTo(ar, 6);
      expect(a(1, x, y)).toBeCloseTo(ag, 6);
      expect(b(0, x, y)).toBeCloseTo(br, 6);
      expect(b(1, x, y)).toBeCloseTo(bg, 6);
    }
  });

  it("moves a point by at most half the filter's scale", () => {
    const f = field(PENCIL);
    let worst = 0;
    for (let x = 0; x < 400; x += 7) for (let y = 0; y < 300; y += 7) {
      const [wx, wy] = f(x, y);
      worst = Math.max(worst, Math.abs(wx - x), Math.abs(wy - y));
    }
    expect(worst).toBeLessThanOrEqual(PENCIL.scale / 2);
    expect(worst).toBeGreaterThan(0.3); // and it does move them
  });
});

describe("flattening path data", () => {
  it("follows lines, implicit line-tos, relative moves and closes", () => {
    const [a, b] = flattenPath("M0 0 10 0 l0 10 Z m5 5 h3 v3", 100);
    expect(a.closed).toBe(true);
    expect(a.points.map((p) => p.map(Math.round))).toEqual([[0, 0], [10, 0], [10, 10]]);
    expect(b.closed).toBe(false);
    expect(close(b.points[0], [5, 5])).toBe(true); // relative to the start the Z went back to
    expect(close(b.points[b.points.length - 1], [8, 8])).toBe(true);
  });

  it("ends curves and arcs exactly where the path data says", () => {
    const [c] = flattenPath("M2 2 C 5 0, 9 0, 12 4 S 20 8, 22 2", 0.5);
    expect(close(c.points[c.points.length - 1], [22, 2])).toBe(true);
    const [arc] = flattenPath("M19 12 a7 7 0 1 1 -2.4 -5.3", 0.5);
    const end = arc.points[arc.points.length - 1];
    expect(close(end, [16.6, 6.7], 1e-9)).toBe(true);
    // A large arc of radius 7 around a centre: every point 7 from it.
    const centre: Pt = [12, 12.03];
    for (const p of arc.points) expect(Math.hypot(p[0] - centre[0], p[1] - centre[1])).toBeCloseTo(7, 0);
    const [q] = flattenPath("M146 12 q 6 7 12 0 t 12 0", 0.5);
    expect(close(q.points[q.points.length - 1], [170, 12])).toBe(true);
  });

  it("draws a circle as a closed ring of points on it", () => {
    const c = ellipse(12, 12, 9, 9, 0.5);
    expect(c.closed).toBe(true);
    for (const p of c.points) expect(Math.hypot(p[0] - 12, p[1] - 12)).toBeCloseTo(9, 9);
  });
});

describe("outlines", () => {
  it("fits radii as CSS does: a pill's 999px corners become half its height", () => {
    const pill = fitRadii(120, 36, [[999, 999], [999, 999], [999, 999], [999, 999]]);
    for (const [a, b] of pill) {
      expect(a).toBeCloseTo(18);
      expect(b).toBeCloseTo(18);
    }
    expect(fitRadii(100, 40, [[6, 6], [6, 6], [6, 6], [6, 6]])[0]).toEqual([6, 6]);
  });

  it("goes round a rounded rectangle without a repeated point", () => {
    const pts = roundedRectOutline(0, 0, 100, 40, [[20, 20], [20, 20], [20, 20], [20, 20]], 2);
    for (let i = 1; i < pts.length; i++) expect(close(pts[i], pts[i - 1])).toBe(false);
    expect(close(pts[0], pts[pts.length - 1])).toBe(false);
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(-1e-9);
      expect(x).toBeLessThanOrEqual(100 + 1e-9);
      expect(y).toBeGreaterThanOrEqual(-1e-9);
      expect(y).toBeLessThanOrEqual(40 + 1e-9);
    }
  });

  it("draws the pencil box as four filled lines inside its image", () => {
    const svg = boxOutline(412, 300, { overshoot: 6, line: 2, color: "#2E2A3B" });
    expect(svg).toContain(`viewBox="-${OUTSET} -${OUTSET} ${412 + 2 * OUTSET} ${300 + 2 * OUTSET}"`);
    expect(svg.match(/M/g)).toHaveLength(4);
    expect(svg).toContain('fill="#2E2A3B"');
    const nums = [...svg.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    for (const [x, y] of nums) {
      expect(x).toBeGreaterThan(-OUTSET);
      expect(x).toBeLessThan(412 + OUTSET);
      expect(y).toBeGreaterThan(-OUTSET);
      expect(y).toBeLessThan(300 + OUTSET);
    }
  });

  it("draws a button's loop with its width, colour and dashes", () => {
    const radii: [number, number][] = [[999, 999], [999, 999], [999, 999], [999, 999]];
    const solid = loopOutline(125, 39, { width: 2, dashed: false, color: "rgb(46, 42, 59)", radii: radii as never });
    expect(solid).toContain('stroke="rgb(46, 42, 59)" stroke-width="2"');
    expect(solid).not.toContain("dasharray");
    const dashed = loopOutline(125, 39, { width: 3, dashed: true, color: "red", radii: radii as never });
    expect(dashed).toContain('stroke-width="3"');
    expect(dashed).toContain('stroke-dasharray="9 6"');
  });

  it("is the same for the same size, and different for another (as the filter was)", () => {
    const o = { overshoot: 6, line: 2, color: "#000" };
    expect(boxOutline(300, 200, o)).toBe(boxOutline(300, 200, o));
    expect(boxOutline(300, 200, o)).not.toBe(boxOutline(301, 200, o));
  });
});

describe("wobbled drawings", () => {
  it("turns paths, circles and rects into wobbled paths and keeps their other attributes", () => {
    const drawing = (
      <>
        <path d="M2 2 L 22 22" />
        <circle cx="12" cy="12" r="9" />
        <rect x="2" y="2" width="20" height="10" rx="5" style={{ fill: "red" }} stroke="none" />
      </>
    );
    const html = renderToStaticMarkup(<svg>{wobbleDrawing(drawing, 22 / 24, PENCIL_SM)}</svg>);
    expect(html).not.toContain("<circle");
    expect(html).not.toContain("<rect");
    expect(html.match(/<path /g)).toHaveLength(3);
    expect(html).toContain('style="fill:red" stroke="none"');
    // Moved, but by under a pixel's worth of the drawing: still the same drawing.
    const first = /d="M([\d.]+) ([\d.]+)/.exec(html)!;
    expect(Math.abs(Number(first[1]) - 2)).toBeLessThan(1);
    expect(Math.abs(Number(first[2]) - 2)).toBeLessThan(1);
    expect(renderToStaticMarkup(<svg>{wobbleDrawing(drawing, 22 / 24, PENCIL_SM)}</svg>)).toBe(html);
  });
});
