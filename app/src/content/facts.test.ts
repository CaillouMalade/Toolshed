import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { SeparationFact } from "../components/ProgressPanel";
import { FACT_SECONDS, parseFacts, SEPARATION_FACTS } from "./facts";

describe("the facts shown while a track separates", () => {
  it("reads one per line, without comments or blank lines", () => {
    expect(parseFacts("# a comment\n\nOne.\r\n  Two.  \n#another\n")).toEqual(["One.", "Two."]);
  });

  it("has 20 to 30 short, distinct lines, changed every 10 to 15 s", () => {
    expect(SEPARATION_FACTS.length).toBeGreaterThanOrEqual(20);
    expect(SEPARATION_FACTS.length).toBeLessThanOrEqual(30);
    expect(new Set(SEPARATION_FACTS).size).toBe(SEPARATION_FACTS.length);
    for (const f of SEPARATION_FACTS) expect(f.length, f).toBeLessThanOrEqual(110);
    expect(FACT_SECONDS).toBeGreaterThanOrEqual(10);
    expect(FACT_SECONDS).toBeLessThanOrEqual(15);
  });

  it("shows one at a time, quietly (not announced)", () => {
    const html = renderToStaticMarkup(createElement(SeparationFact, { facts: ["First.", "Second."], start: 1 }));
    expect(html).toContain("Second.");
    expect(html).not.toContain("First.");
    expect(html).not.toMatch(/role="status"|aria-live/);
    expect(renderToStaticMarkup(createElement(SeparationFact, { facts: [] }))).toBe("");
  });
});
