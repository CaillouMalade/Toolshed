// Toolshed's mark: a wrench crossed with a music note like the two tools on a flag, solid ink on a
// peach tile, with the Pastel Hand-Drawn pencil wobble. One drawing, in a 100 x 100 space,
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

// A proper cross, flag style: the wrench and the note at 45 degrees either way, equal in length,
// crossing at the centre, drawn solid in ink on a peach tile. Both are drawn upright, then turned.
const SHRINK = "translate(50 50) scale(0.9) translate(-50 -50)";
const WRENCH = "M42 8 L42 23 L58 23 L58 8 A17 17 0 0 1 56.5 37.5 L56.5 86 A6.5 6.5 0 0 1 43.5 86 L43.5 37.5 A17 17 0 0 1 42 8 Z";
const WRENCH_TURN = `rotate(-45 50 50) ${SHRINK}`;
const NOTE_HEAD = "M51.05 74.13 A13 9.5 -22 1 0 26.95 83.87 A13 9.5 -22 1 0 51.05 74.13 Z";
const NOTE_STEM = "M51 77 L51 11";
const NOTE_FLAG = "M51 11 C 52 19, 66 21, 65 33";
const NOTE_TURN = `rotate(45 50 50) ${SHRINK}`;

export const LINE = 6;

/**
 * The drawing, unwobbled: the tile, the wrench, then the note on top with a band of tile colour
 * under it so the crossing reads cleanly. Colours go in `style`: an SVG attribute cannot take a var().
 */
export function logoShapes(c: LogoColours): ReactNode {
  const round = { strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const solid = { style: { fill: c.line, stroke: c.line }, strokeWidth: LINE / 2, ...round };
  const ink = (w: number) => ({ style: { fill: "none", stroke: c.line }, strokeWidth: w, ...round });
  const gap = (w: number, fill = false) => ({ style: { fill: fill ? c.wrench : "none", stroke: c.wrench }, strokeWidth: w, ...round });
  return (
    <>
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: c.wrench, stroke: "none" }} />
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: "none", stroke: c.line }} strokeWidth={LINE * 0.6} />
      <path d={WRENCH} transform={WRENCH_TURN} {...solid} />
      <path d={NOTE_STEM} transform={NOTE_TURN} {...gap(LINE * 2.5)} />
      <path d={NOTE_HEAD} transform={NOTE_TURN} {...gap(LINE * 1.5, true)} />
      <path d={NOTE_HEAD} transform={NOTE_TURN} {...solid} />
      <path d={NOTE_STEM} transform={NOTE_TURN} {...ink(LINE * 1.35)} />
      <path d={NOTE_FLAG} transform={NOTE_TURN} {...ink(LINE * 1.35)} />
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
