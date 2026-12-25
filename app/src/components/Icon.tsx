// The app's icons: pencil strokes in the current text colour, wobbled like the drawn boxes
// (design/wobbleSvg.tsx: once per icon and size, no live filter); in a crisp theme (theme.ts)
// drawn as they are, without the wobble. All decorative: the control or the text next to an
// icon carries the name, so every icon is hidden from assistive technology.

import { useMemo, type ReactNode } from "react";
import { isCrisp, useTheme } from "../design/theme";
import { PENCIL_SM } from "../design/wobble";
import { wobbleDrawing } from "../design/wobbleSvg";

const PATHS = {
  play: <path d="M8.5 5.2 C 12 7.2, 15.5 9.6, 19 12 C 15.5 14.6, 12 16.8, 8.3 18.9 Z" />,
  pause: <path d="M8.6 5.5 C 8.4 10, 8.7 14, 8.5 18.5 M15.6 5.5 C 15.4 10, 15.7 14, 15.5 18.5" />,
  toStart: <path d="M6.5 5.8 C 6.3 10, 6.6 14, 6.4 18.2 M18.5 6 C 15.5 7.8, 12.6 9.8, 9.8 12 C 12.6 14.2, 15.5 16.2, 18.6 18 Z" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  export: <path d="M12 15.5 C 11.8 12, 12.2 8.5, 12 4.5 M7.8 8.6 L12 4.4 l4.3 4.3 M4.8 13.5 C 4.6 15.5, 4.9 17, 4.8 19 h14.5 c -.2 -2, .1 -3.6, -.1 -5.5" />,
  folder: <path d="M3.5 7 C 3.3 11, 3.7 14.5, 3.5 18.5 h17 C 20.7 15.5, 20.3 12.5, 20.5 9.5 h-8 L 10.3 7 Z" />,
  retry: <path d="M19 12 a7 7 0 1 1 -2.4 -5.3 M19.2 4.2 l-.4 4 -4 -.6" />,
  tick: <path d="M4.5 12.5c2 1.5 3.5 3.5 5 6 3-6.5 6.5-11 11-14" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.1" />
    </>
  ),
  warning: (
    <>
      <path d="M12 3.5 21 20H3z" />
      <path d="M12 10v4.5M12 17.2v.1" />
    </>
  ),
  danger: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
  pointer: <path d="M4 12.3 C 8 11.6, 12 12.6, 17.5 12 M13 7.2 l5.2 4.9 -5.4 4.9" />,
  dot: <circle cx="12" cy="12" r="4.2" />,
  link: (
    <path d="M10.2 13.8 C 9 12.6, 9.1 10.9, 10.4 9.7 l 2.8 -2.8 c 1.4 -1.3, 3.4 -1.3, 4.6 0 c 1.3 1.3, 1.2 3.2, -.1 4.5 l -1.4 1.4 M13.8 10.3 c 1.2 1.2, 1.1 2.9, -.2 4.1 l -2.8 2.8 c -1.4 1.3, -3.4 1.3, -4.6 0 c -1.3 -1.3, -1.2 -3.2, .1 -4.5 l 1.4 -1.4" />
  ),
  loop: <path d="M5.2 13.5 C 4.6 9.4, 7.4 6.6, 11.5 6.6 h 6 M15.2 3.8 l 2.9 2.8 -2.9 2.9 M18.8 10.5 C 19.4 14.6, 16.6 17.4, 12.5 17.4 h -6 M8.8 20.2 l -2.9 -2.8 2.9 -2.9" />,
  /* Steps going up: "Build up speed". */
  build: <path d="M3.8 18.8 C 5.4 18.6, 6.8 18.9, 8.4 18.7 C 8.3 17.2, 8.5 15.8, 8.4 14.3 C 10 14.2, 11.4 14.4, 12.9 14.2 C 12.8 12.8, 13 11.4, 12.9 9.9 C 14.4 9.8, 15.9 10, 17.4 9.8 C 17.3 8.3, 17.5 6.9, 17.4 5.4 h 3" />,
  minus: <path d="M5.5 12.3 C 9.5 11.7, 14 12.4, 18.5 11.9" />,
  plus: <path d="M5.5 12.3 C 9.5 11.7, 14 12.4, 18.5 11.9 M12.2 5.5 C 11.7 9.5, 12.4 14, 11.9 18.5" />,
  ring: <path d="M12 6.2 c 3.6 -.3, 6 2.4, 5.8 5.8 c -.2 3.6, -2.6 6, -5.9 5.8 c -3.5 -.2, -5.9 -2.6, -5.7 -5.9 c .2 -3.4, 2.4 -5.5, 5.8 -5.7 Z" />,
  search: <path d="M10.5 4.3 c 3.5 -.2, 6.2 2.5, 6 6 c -.2 3.4, -2.8 5.9, -6.1 5.8 c -3.4 -.1, -5.9 -2.7, -5.8 -6 c .1 -3.2, 2.6 -5.6, 5.9 -5.8 Z M15 15.2 C 16.6 16.8, 18.2 18.3, 19.8 20" />,
  trash: <path d="M4.5 6.8 C 9.5 6.4, 14.5 6.9, 19.5 6.5 M9.5 6.5 C 9.4 5.4, 9.8 4.4, 12 4.4 c 2.2 0, 2.6 1, 2.5 2.1 M6.6 7 C 7 11, 7.3 15.5, 7.6 19.6 h 8.8 C 16.8 15.5, 17.1 11, 17.4 7 M10.2 10.2 v 6.6 M13.8 10.2 v 6.6" />,
  shelf: <path d="M5 4.8 C 4.8 9.5, 5.2 14.5, 5 19.3 M9 4.8 C 8.8 9.5, 9.2 14.5, 9 19.3 M12.6 6 C 14.3 10.5, 15.8 15, 17.4 19.2 M3.5 19.5 C 9 19.2, 15 19.7, 20.5 19.3" />,
  wrench: <path d="M15.2 4.4 c -2.6 -.2 -4.4 1.9 -3.8 4.4 L 4.6 15.6 c -1 1 -.9 2.6 .2 3.5 c 1 .8 2.4 .7 3.3 -.2 l 6.9 -6.9 c 2.5 .6 4.6 -1.3 4.4 -3.9 l -2.6 2.5 -2.3 -.5 -.5 -2.3 Z" />,
  compare: <path d="M12.1 4.2 C 11.8 9.5, 12.2 14.5, 11.9 19.8 M12 4.5 c 4.2 -.1 7.6 3.2 7.5 7.6 c -.1 4.2 -3.3 7.4 -7.5 7.4 c -4.3 .1 -7.6 -3.3 -7.5 -7.6 c .1 -4.1 3.4 -7.5 7.5 -7.4 Z" />,
  undo: <path d="M8.5 9.5 h 7 c 2.6 0, 4.4 1.9, 4.3 4.4 c -.1 2.4, -2 4.2, -4.4 4.1 H 9.5 M11.6 5.6 L 7.6 9.6 l 4 4" />,
  // A metronome: its body narrowing to the top, the pendulum swung to the right (the Utilities panel).
  metronome: <path d="M9.6 4.4 C 11.2 4.3, 12.8 4.5, 14.4 4.4 C 15.6 9.4, 16.9 14.5, 18.2 19.6 C 14 19.4, 10 19.7, 5.8 19.5 C 7.1 14.5, 8.4 9.4, 9.6 4.4 Z M11.9 16.4 C 13.4 12.6, 14.9 8.8, 16.6 5 M7.4 15.8 h 9.2" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

/** --size-icon (design/tokens.css): an icon's size when none is given. */
const ICON_PX = 22;
const wobbled = new Map<string, ReactNode>();

/** An icon's shapes wobbled for its size on screen, computed once per icon and size; as drawn
 *  in a crisp theme. */
export function wobbledIcon(name: IconName, px: number, crisp = false): ReactNode {
  if (crisp) return PATHS[name];
  const key = `${name}@${px}`;
  let body = wobbled.get(key);
  if (body === undefined) {
    body = wobbleDrawing(PATHS[name], px / 24, PENCIL_SM);
    wobbled.set(key, body);
  }
  return body;
}

export function Icon({ name, size, className }: { name: IconName; size?: number; className?: string }) {
  const crisp = isCrisp(useTheme());
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      style={size ? { width: size, height: size } : undefined}
    >
      {wobbledIcon(name, size ?? ICON_PX, crisp)}
    </svg>
  );
}

/** Drop-zone drawing: a film frame on the left, an arrow, and one drawn line per part with its
 *  wash; in a crisp theme the same drawing made exact (straight frame, even waves). */
export function FileToPartsDoodle() {
  const crisp = isCrisp(useTheme());
  const body = useMemo(() => (crisp ? crispDoodleShapes() : wobbleDrawing(doodleShapes(), 1, PENCIL_SM, 1)), [crisp]);
  return (
    <svg className="doodle" viewBox="0 0 236 112" width="236" height="112" aria-hidden="true" focusable="false">
      {body}
    </svg>
  );
}

function doodleShapes() {
  const washes = ["rose", "peach", "sky", "mint", "lavender", "butter"];
  return (
    <>
      {/* washes first, a few pixels off their lines */}
      <path d="M17 27 h60 c 5 0, 8 3, 8 8 v40 c 0 6, -3 9, -9 9 H19 c -6 0, -8 -4, -8 -9 V36 c 0 -6, 2 -9, 6 -9 Z" style={{ fill: "var(--color-peach)" }} stroke="none" />
      {washes.map((w, i) => (
        <rect key={w} x={i % 2 ? 147 : 151} y={7 + i * 17} width={i % 2 ? 76 : 70} height="11" rx="5.5" style={{ fill: `var(--color-${w})` }} stroke="none" />
      ))}
      {/* the film frame: four lines that run past the corners, sprocket marks, a play triangle */}
      <path d="M5 22 C 30 21, 55 23, 82 21.5 M80 18 C 81 40, 79.5 62, 80.5 86 M83 82.5 C 58 83.5, 32 82, 4 83 M7.5 86 C 6.5 64, 8 42, 7 18" />
      <path d="M14 30v5M14 44v5M14 58v5M14 72v5M73.5 30v5M73.5 44v5M73.5 58v5M73.5 72v5" />
      <path d="M36 39 C 42 43, 48 47, 55 52 C 48 57, 42 61, 35.5 65.5 Z" />
      {/* the arrow */}
      <path d="M94 53 C 104 48, 114 57, 128 52 M121 45.5 l8 6.5 -8.5 6" />
      {/* six parts */}
      {washes.map((w, i) => {
        const y = 12 + i * 17;
        return <path key={w} d={`M146 ${y} q 6 ${i % 2 ? -7 : 7} 12 0 t 12 0 t 12 0 t 12 0 t 12 0 t 12 0`} />;
      })}
    </>
  );
}

/** The drawing for a crisp theme: a rounded frame with its sprockets and a play triangle, a
 *  straight arrow, and six even waves on their washes. */
function crispDoodleShapes() {
  const washes = ["rose", "peach", "sky", "mint", "lavender", "butter"];
  return (
    <>
      <rect x="8" y="21" width="74" height="62" rx="7" style={{ fill: "var(--color-peach)" }} />
      <path d="M17 30v5M17 44v5M17 58v5M17 72v5M73 30v5M73 44v5M73 58v5M73 72v5" />
      <path d="M38 41 L54 52 L38 63 Z" style={{ strokeLinejoin: "round" }} />
      <path d="M96 52 H127 M120 45.5 L127 52 L120 58.5" />
      {washes.map((w, i) => {
        const y = 12 + i * 17;
        return (
          <g key={w}>
            <rect x="146" y={y - 5.5} width="76" height="11" rx="5.5" style={{ fill: `var(--color-${w})` }} stroke="none" />
            <path d={`M150 ${y} q 5.5 ${i % 2 ? -5 : 5} 11 0 t 11 0 t 11 0 t 11 0 t 11 0 t 11 0`} />
          </g>
        );
      })}
    </>
  );
}
