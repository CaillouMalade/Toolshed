// Toolshed's mark: a little shed with a wrench on its roof, in the Pastel Hand-Drawn way (pencil
// lines, pastel washes laid a little off them, the pencil wobble). One drawing, in a 100 x 100 space,
// makes both the mark in the top bar and the app's icons (logoIcon.tsx).

import { Fragment, useMemo, type ReactNode } from "react";
import { PENCIL_SM } from "../design/wobble";
import { wobbleDrawing } from "../design/wobbleSvg";

export interface LogoColours {
  line: string;
  paper: string;
  wrench: string;
  note: string;
}

/** The app's colours, as the stylesheet sets them. */
const CSS_COLOURS: LogoColours = {
  line: "var(--color-line)",
  paper: "var(--color-paper)",
  wrench: "var(--color-peach)",
  note: "var(--color-lavender)",
};

/** The same, as values: an icon file has no stylesheet (design/tokens.css). */
export const ICON_COLOURS: LogoColours = { line: "#4A4358", paper: "#FFFBF3", wrench: "#FFD3BF", note: "#DED5F8" };

// A little shed with a wrench on its roof, like a weathervane: the toolshed. Each shape is drawn
// three times: a pastel wash a little off its line, an ink silhouette, then the pastel fill on top,
// so only the outer pencil line shows where shapes meet.
const FIT = "translate(50 52) scale(0.92) translate(-52 -52)";
const WASH = `translate(2.5 2.5) ${FIT}`;
const WRENCH_BAR = { x: 30, y: 14.5, width: 40, height: 7, rx: 3.5 };
const WRENCH_JAWS = [
  "M17.65 12.5 L25 12.5 L25 23.5 L17.65 23.5 A10 10 0 1 0 17.65 12.5 Z",
  "M82.35 12.5 L75 12.5 L75 23.5 L82.35 23.5 A10 10 0 1 1 82.35 12.5 Z",
];
const SIDE = "M21 55 L48 59 L48 87 L23 82 Z";
const FRONT = "M48 59 L66 39 L84 59 L84 87 L48 87 Z";
const ROOF = "M38 34 L66 39 L46 62 L17 57 Z";
const EAVE = "M66 39 L88.5 62.5";
const POLE = "M50 36 L50 22";

export const LINE = 5.5;

/** The drawing, unwobbled, tile included. Colours go in `style`: an SVG attribute cannot take a var(). */
export function logoShapes(c: LogoColours): ReactNode {
  const round = { strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const ink = { style: { fill: c.line, stroke: c.line }, strokeWidth: LINE, ...round, transform: FIT };
  const fill = (colour: string) => ({ style: { fill: colour, stroke: "none" }, transform: FIT });
  const wash = (colour: string) => ({ style: { fill: colour, stroke: "none" }, transform: WASH });
  const line = { style: { fill: "none", stroke: c.line }, strokeWidth: LINE, ...round, transform: FIT };
  const parts: [string, string][] = [
    [SIDE, c.wrench],
    [FRONT, c.note],
    [ROOF, c.wrench],
  ];
  return (
    <>
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: c.paper, stroke: "none" }} />
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: "none", stroke: c.line }} strokeWidth={LINE * 0.65} />
      {/* washes */}
      <rect {...WRENCH_BAR} {...wash(c.note)} />
      {WRENCH_JAWS.map((d) => <path key={`w${d}`} d={d} {...wash(c.note)} />)}
      {parts.map(([d, colour]) => <path key={`w${d}`} d={d} {...wash(colour)} />)}
      {/* the wrench on its pole */}
      <path d={POLE} {...line} />
      <rect {...WRENCH_BAR} {...ink} />
      {WRENCH_JAWS.map((d) => <path key={`i${d}`} d={d} {...ink} />)}
      <rect {...WRENCH_BAR} {...fill(c.note)} />
      {WRENCH_JAWS.map((d) => <path key={`f${d}`} d={d} {...fill(c.note)} />)}
      {/* the shed */}
      {parts.map(([d, colour]) => (
        <Fragment key={d}>
          <path d={d} {...ink} />
          <path d={d} {...fill(colour)} />
        </Fragment>
      ))}
      <path d={EAVE} {...line} />
      <circle cx="68" cy="66" r="7" style={{ fill: c.line, stroke: "none" }} transform={FIT} />
    </>
  );
}

/**
 * The wobble is the one a mark of 60 px gets, whatever the size the mark is shown at, so the
 * top bar and the app icon are the same drawing.
 */
export const PX_PER_UNIT = 60 / 100;
export const wobbled = (c: LogoColours) => wobbleDrawing(logoShapes(c), PX_PER_UNIT, PENCIL_SM);

/** The mark in the top bar. Decoration: the name beside it says what it is. */
export function LogoMark({ size = 32 }: { size?: number }) {
  const body = useMemo(() => wobbled(CSS_COLOURS), []);
  return (
    <svg className="logo-mark" viewBox="-3 -3 106 106" width={size} height={size} aria-hidden="true" focusable="false">
      {body}
    </svg>
  );
}
