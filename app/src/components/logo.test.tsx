import { readFileSync, writeFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LogoMark } from "./Logo";
import { iconSvg } from "./logoIcon";

const ICON = new URL("../../src-tauri/icons/icon-source.svg", import.meta.url);

describe("the logo", () => {
  it("is decoration in the top bar, drawn in the app's colours", () => {
    const html = renderToStaticMarkup(<LogoMark size={30} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('width="30"');
    expect(html.match(/<path /g)!.length).toBeGreaterThan(15); // tile, wrench, shed: every shape wobbled
    expect(html).toContain("fill:var(--color-peach)");
    expect(html).toContain("stroke:var(--color-line)");
    expect(html).not.toMatch(/(fill|stroke)="var\(/); // an attribute cannot take a var()
  });

  it("makes the app icon's source, the same drawing", () => {
    const svg = iconSvg();
    expect(svg).toContain('width="1024" height="1024"');
    expect(svg).not.toContain("var(");
    expect(svg).toContain("fill:#FFD3BF"); // the peach roof and wall
    expect(svg).toContain("fill:#DED5F8"); // the lavender front and wrench
    if (process.env.UPDATE_ICON) writeFileSync(ICON, svg);
    // Remake it with UPDATE_ICON=1, then `npx tauri icon src-tauri/icons/icon-source.svg`.
    expect(readFileSync(ICON, "utf8").replace(/\r\n/g, "\n")).toBe(svg);
  });
});
