// The app icon's source (src-tauri/icons/icon-source.svg): Toolshed's mark (Logo.tsx) on a paper
// tile with a pencil edge. logo.test.tsx keeps the file equal to iconSvg(); with UPDATE_ICON=1 it
// writes it instead, then `npx tauri icon src-tauri/icons/icon-source.svg` makes the PNG, ICO and
// ICNS files. Not imported by the app (react-dom/server stays out of its bundle).

import { renderToStaticMarkup } from "react-dom/server";
import { PENCIL_SM } from "../design/wobble";
import { wobbleDrawing } from "../design/wobbleSvg";
import { ICON_COLOURS, LINE, PX_PER_UNIT, wobbled } from "./Logo";

/** The icon, 1024 px. */
export function iconSvg(): string {
  const c = ICON_COLOURS;
  const tile = (
    <>
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: c.paper, stroke: "none" }} />
      <rect x="1" y="1" width="98" height="98" rx="24" style={{ fill: "none", stroke: c.line }} strokeWidth={LINE * 0.6} />
    </>
  );
  const body = renderToStaticMarkup(
    <svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="-6 -6 112 112">
      {wobbleDrawing(tile, PX_PER_UNIT, PENCIL_SM)}
      {wobbled(c)}
    </svg>,
  );
  return `${body}\n`;
}
