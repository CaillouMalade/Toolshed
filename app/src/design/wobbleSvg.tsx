// Wobbled SVG drawings (icons, doodles): each <path>, <circle> and <rect> becomes a <path> whose
// points the pencil noise has moved, as the #ph-wobble-sm filter moved their pixels in v0.1.
// Computed once per drawing and size, then drawn like any other path.

import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { ellipse, flattenPath, type Subpath } from "./flatten";
import { field, fitRadii, pathData, rectOutline, roundedRectOutline, type Wobble } from "./wobble";

type Geometry = { d?: string; cx?: number | string; cy?: number | string; r?: number | string; x?: number | string; y?: number | string; width?: number | string; height?: number | string; rx?: number | string; ry?: number | string };

const n = (v: number | string | undefined, fallback = 0) => (v === undefined ? fallback : Number(v));

function subpathsOf(el: ReactElement<Geometry>, step: number): Subpath[] | null {
  const p = el.props;
  switch (el.type) {
    case "path":
      return p.d ? flattenPath(p.d, step) : null;
    case "circle":
      return [ellipse(n(p.cx), n(p.cy), n(p.r), n(p.r), step)];
    case "rect": {
      const x = n(p.x);
      const y = n(p.y);
      const w = n(p.width);
      const h = n(p.height);
      const rx = n(p.rx ?? p.ry);
      const ry = n(p.ry ?? p.rx);
      if (rx > 0 || ry > 0) {
        const r: [number, number] = [rx, ry];
        return [{ points: roundedRectOutline(x, y, w, h, fitRadii(w, h, [r, r, r, r]), step), closed: true }];
      }
      return [{ points: rectOutline(x, y, w, h, step), closed: true }];
    }
    default:
      return null;
  }
}

/**
 * The drawing's shapes with the wobble applied. `pxPerUnit` is how many CSS pixels one user
 * unit takes on screen (the noise is in CSS pixels, as the filter's was).
 */
export function wobbleDrawing(node: ReactNode, pxPerUnit: number, wobble: Wobble, step = 0.5): ReactNode {
  const f = field(wobble);
  const move = (x: number, y: number) => {
    const [wx, wy] = f(x * pxPerUnit, y * pxPerUnit);
    return [wx / pxPerUnit, wy / pxPerUnit] as [number, number];
  };
  const walk = (child: ReactNode): ReactNode => {
    if (!isValidElement<Geometry & { children?: ReactNode }>(child)) return child;
    if (child.type === Fragment) return <Fragment key={child.key ?? undefined}>{Children.map(child.props.children, walk)}</Fragment>;
    const sub = subpathsOf(child, step);
    if (!sub) return child;
    const d = sub.map((s) => pathData(s.points.map(([x, y]) => move(x, y)), s.closed)).join("");
    // Keep everything but the geometry: fill, stroke, style, key.
    const { d: _d, cx: _cx, cy: _cy, r: _r, x: _x, y: _y, width: _w, height: _h, rx: _rx, ry: _ry, ...rest } = child.props;
    return <path key={child.key ?? undefined} {...(rest as object)} d={d} />;
  };
  return Children.map(node, walk);
}
