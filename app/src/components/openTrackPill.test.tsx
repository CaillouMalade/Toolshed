import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OpenTrackPill } from "./OpenTrackPill";

describe("the top bar's split pill", () => {
  it("is one group of two buttons, Library on the left and New track on the right, split by a drawn line", () => {
    const html = renderToStaticMarkup(<OpenTrackPill disabled={false} onLibrary={() => {}} onNew={() => {}} />);
    expect(html).toMatch(/^<div class="split-pill" role="group" aria-label="Tracks"/);
    const library = html.indexOf(">Library</button>");
    const line = html.indexOf('<span class="split-line" aria-hidden="true"></span>');
    const fresh = html.indexOf(">New track</button>");
    expect(library).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(library);
    expect(fresh).toBeGreaterThan(line);
    // Each half has its icon: the shelf, the plus.
    expect(html.match(/<svg/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<OpenTrackPill disabled onLibrary={() => {}} onNew={() => {}} />).match(/disabled=""/g)).toHaveLength(2);
  });
});
