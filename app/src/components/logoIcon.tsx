// The app icon's source (src-tauri/icons/icon-source.svg): Toolshed's mark (Logo.tsx), tile included. logo.test.tsx keeps the file equal to iconSvg(); with UPDATE_ICON=1 it
// writes it instead, then `npx tauri icon src-tauri/icons/icon-source.svg` makes the PNG, ICO and
// ICNS files. Not imported by the app (react-dom/server stays out of its bundle).

import { renderToStaticMarkup } from "react-dom/server";
import { ICON_COLOURS, wobbled } from "./Logo";

/** The icon, 1024 px. */
export function iconSvg(): string {
  const body = renderToStaticMarkup(
    <svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="-6 -6 112 112">
      {wobbled(ICON_COLOURS)}
    </svg>,
  );
  return `${body}
`;
}
