// Toolshed's mark: a wrench crossed with a music note, in the Pastel Hand-Drawn way (pencil lines,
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

// The wrench, drawn upright (open jaw at the top), then turned so its jaw is top left.
const WRENCH = "M43 7.51 L43 24 L57 24 L57 7.51 A17 17 0 0 1 56 38.91 L56 84 A6 6 0 0 1 44 84 L44 38.91 A17 17 0 0 1 43 7.51 Z";
const WRENCH_TURN = "rotate(-45 50 50)";
// An eighth note, upright, then leant the other way so the two cross.
const NOTE_HEAD = "M60.28 65.9 A12 8.5 -20 1 0 37.72 74.1 A12 8.5 -20 1 0 60.28 65.9 Z";
const NOTE_STEM = "M60 66 L60 14";
const NOTE_FLAG = "M60 14 C 61 25, 77 27, 73 43";
const NOTE_TURN = "rotate(25 50 50)";
const WASH = "translate(3 3)"; // washes sit a little off their lines

export const LINE = 6;

/**
 * The drawing, unwobbled. The note is on top: a band of paper under its stem cuts the wrench.
 * Colours go in `style`: an SVG attribute cannot take a var().
 */
export function logoShapes(c: LogoColours): ReactNode {
  const round = { strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const pencil = { style: { fill: "none", stroke: c.line }, strokeWidth: LINE, ...round };
  const wash = (fill: string) => ({ style: { fill, stroke: "none" } });
  return (
    <>
      <path d={WRENCH} transform={`${WASH} ${WRENCH_TURN}`} {...wash(c.wrench)} />
      <path d={WRENCH} transform={WRENCH_TURN} {...pencil} />
      <path d={NOTE_STEM} transform={NOTE_TURN} style={{ fill: "none", stroke: c.paper }} strokeWidth={LINE * 2.6} {...round} />
      <path d={NOTE_HEAD} transform={NOTE_TURN} style={{ fill: c.paper, stroke: c.paper }} strokeWidth={LINE * 1.6} {...round} />
      <path d={NOTE_HEAD} transform={`${WASH} ${NOTE_TURN}`} {...wash(c.note)} />
      <path d={NOTE_HEAD} transform={NOTE_TURN} {...pencil} />
      <path d={NOTE_STEM} transform={NOTE_TURN} {...pencil} />
      <path d={NOTE_FLAG} transform={NOTE_TURN} {...pencil} />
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
    <svg className="logo-mark" viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" focusable="false">
      {body}
    </svg>
  );
}
