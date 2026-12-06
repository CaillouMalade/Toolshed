// SVG path data to points, so a drawing can be wobbled once (wobble.ts) instead of filtered
// live. Covers every command (M L H V C S Q T A Z, absolute and relative); curves become short
// straight pieces, `step` user units long at most.

import type { Pt } from "./wobble";

export interface Subpath {
  points: Pt[];
  closed: boolean;
}

const tokenRe = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function cubicAt(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}

const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The arc's points (SVG implementation notes, "Conversion from endpoint to center"). */
function arcPoints(p0: Pt, rxIn: number, ryIn: number, angle: number, large: boolean, sweep: boolean, p1: Pt, step: number): Pt[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0 || (p0[0] === p1[0] && p0[1] === p1[1])) return [p1];
  const phi = (angle * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2;
  const dy = (p0[1] - p1[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = (k * rx * y1) / ry;
  const cy1 = (-k * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (p0[0] + p1[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(2, Math.ceil((Math.abs(dt) * Math.max(rx, ry)) / step));
  const out: Pt[] = [];
  for (let i = 1; i <= n; i++) {
    const t = t1 + (dt * i) / n;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    out.push([cos * ex - sin * ey + cx, sin * ex + cos * ey + cy]);
  }
  return out;
}

/** Path data as subpaths of points. */
export function flattenPath(d: string, step = 0.5): Subpath[] {
  const tokens = d.match(tokenRe) ?? [];
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let i = 0;
  let cmd = "";
  let p: Pt = [0, 0];
  let start: Pt = [0, 0];
  let lastCtrl: Pt | null = null; // for S and T
  let lastCmd = "";
  const num = () => Number(tokens[i++]);
  const isNum = () => i < tokens.length && !/^[A-Za-z]$/.test(tokens[i]);
  const lineTo = (q: Pt) => {
    if (!current) {
      current = { points: [p], closed: false };
      subpaths.push(current);
    }
    const n = Math.max(1, Math.ceil(dist(p, q) / step));
    for (let k = 1; k <= n; k++) current.points.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]);
    p = q;
  };
  const curveTo = (c1: Pt, c2: Pt, q: Pt) => {
    if (!current) {
      current = { points: [p], closed: false };
      subpaths.push(current);
    }
    const n = Math.max(2, Math.ceil((dist(p, c1) + dist(c1, c2) + dist(c2, q)) / step));
    const p0 = p;
    for (let k = 1; k <= n; k++) current.points.push(cubicAt(p0, c1, c2, q, k / n));
    p = q;
  };
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const at = (x: number, y: number): Pt => (rel ? [p[0] + x, p[1] + y] : [x, y]);
    switch (cmd.toUpperCase()) {
      case "M": {
        p = at(num(), num());
        start = p;
        current = { points: [p], closed: false };
        subpaths.push(current);
        cmd = rel ? "l" : "L"; // further pairs are line-tos
        lastCtrl = null;
        break;
      }
      case "L":
        lineTo(at(num(), num()));
        lastCtrl = null;
        break;
      case "H": {
        const x = num();
        lineTo([rel ? p[0] + x : x, p[1]]);
        lastCtrl = null;
        break;
      }
      case "V": {
        const y = num();
        lineTo([p[0], rel ? p[1] + y : y]);
        lastCtrl = null;
        break;
      }
      case "C": {
        const c1 = at(num(), num());
        const c2 = at(num(), num());
        const q = at(num(), num());
        curveTo(c1, c2, q);
        lastCtrl = c2;
        break;
      }
      case "S": {
        const c1: Pt = lastCtrl && /[CcSs]/.test(lastCmd) ? [2 * p[0] - lastCtrl[0], 2 * p[1] - lastCtrl[1]] : p;
        const c2 = at(num(), num());
        const q = at(num(), num());
        curveTo(c1, c2, q);
        lastCtrl = c2;
        break;
      }
      case "Q": {
        const c = at(num(), num());
        const q = at(num(), num());
        curveTo([p[0] + (2 / 3) * (c[0] - p[0]), p[1] + (2 / 3) * (c[1] - p[1])], [q[0] + (2 / 3) * (c[0] - q[0]), q[1] + (2 / 3) * (c[1] - q[1])], q);
        lastCtrl = c;
        break;
      }
      case "T": {
        const c: Pt = lastCtrl && /[QqTt]/.test(lastCmd) ? [2 * p[0] - lastCtrl[0], 2 * p[1] - lastCtrl[1]] : p;
        const q = at(num(), num());
        curveTo([p[0] + (2 / 3) * (c[0] - p[0]), p[1] + (2 / 3) * (c[1] - p[1])], [q[0] + (2 / 3) * (c[0] - q[0]), q[1] + (2 / 3) * (c[1] - q[1])], q);
        lastCtrl = c;
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        const angle = num();
        const large = num() !== 0;
        const sweep = num() !== 0;
        const q = at(num(), num());
        if (!current) {
          current = { points: [p], closed: false };
          subpaths.push(current);
        }
        current.points.push(...arcPoints(p, rx, ry, angle, large, sweep, q, step));
        p = q;
        lastCtrl = null;
        break;
      }
      case "Z": {
        if (current) current.closed = true;
        p = start;
        current = null;
        lastCtrl = null;
        break;
      }
      default:
        i++;
    }
    lastCmd = cmd;
    // A command letter is followed by one or more argument groups; Z by none.
    if (cmd.toUpperCase() === "Z") cmd = "";
    else if (!isNum()) cmd = "";
  }
  return subpaths.filter((s) => s.points.length > 1);
}

/** A circle or an ellipse as one closed subpath. */
export function ellipse(cx: number, cy: number, rx: number, ry: number, step = 0.5): Subpath {
  const n = Math.max(8, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / step));
  const points: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n;
    points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return { points, closed: true };
}
