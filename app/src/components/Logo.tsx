// Toolshed's mark: a wrench across a sound wave, in the Pastel Hand-Drawn way (pencil lines,
// pastel washes laid a little off them, the pencil wobble). One drawing, in a 100 x 100 space,
// makes both the mark in the top bar and the app's icons (logoIcon.tsx).

import { useMemo, type ReactNode } from "react";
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

// A wrench laid across a sound wave. The wave is a row of peach bars, tall in the middle; the
// wrench is drawn three times: a pastel wash a little off its line, an ink silhouette, then the
// pastel fill on top, so only the outer pencil line shows where its parts meet.
const TURN = "rotate(-45 50 50) translate(50 50) scale(1.12) translate(-50 -18)";
const WASH = `translate(2.5 2.5) ${TURN}`;
const WRENCH_BAR = { x: 30, y: 14, width: 40, height: 8, rx: 4 };
const WRENCH_JAWS = [
  "M17.65 12.5 L25 12.5 L25 23.5 L17.65 23.5 A10 10 0 1 0 17.65 12.5 Z",
  "M82.35 12.5 L75 12.5 L75 23.5 L82.35 23.5 A10 10 0 1 1 82.35 12.5 Z",
];
/** The wave's bars: [centre x, height], centred on y 50. */
const BARS: [number, number][] = [
  [16, 14], [24.5, 30], [33, 46], [41.5, 34], [50, 68], [58.5, 48], [67, 58], [75.5, 28], [84, 14],
];
const BAR_WIDTH = 5.6;

export const LINE = 5.5;

/** The drawing, unwobbled, tile included. Colours go in `style`: an SVG attribute cannot take a var(). */
export function logoShapes(c: LogoColours): ReactNode {
  const round = { strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const ink = { style: { fill: c.line, stroke: c.line }, strokeWidth: LINE / 1.12, ...round, transform: TURN };
  const fill = { style: { fill: c.note, stroke: "none" }, transform: TURN };
  const wash = { style: { fill: c.note, stroke: "none" }, transform: WASH };
  const bar = { style: { fill: c.wrench, stroke: "none" } };
  return (
    <>
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: c.paper, stroke: "none" }} />
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: "none", stroke: c.line }} strokeWidth={LINE * 0.65} />
      {BARS.map(([x, h]) => (
        <rect key={`b${x}`} x={x - BAR_WIDTH / 2} y={50 - h / 2} width={BAR_WIDTH} height={h} rx={BAR_WIDTH / 2} {...bar} />
      ))}
      <rect {...WRENCH_BAR} {...wash} />
      {WRENCH_JAWS.map((d) => <path key={`w${d}`} d={d} {...wash} />)}
      <rect {...WRENCH_BAR} {...ink} />
      {WRENCH_JAWS.map((d) => <path key={`i${d}`} d={d} {...ink} />)}
      <rect {...WRENCH_BAR} {...fill} />
      {WRENCH_JAWS.map((d) => <path key={`f${d}`} d={d} {...fill} />)}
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
