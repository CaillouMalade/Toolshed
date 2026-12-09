import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LoopState } from "../mixer/practice";
import { fixedPlayhead } from "../playhead";
import type { KeptLoop } from "../practiceMemory";
import { RepeatCard } from "./RepeatCard";

const NO_LOOP: LoopState = { a: null, b: null, on: false };
const card = (loops: KeptLoop[] | undefined, opts: { sections?: boolean; loop?: LoopState; open?: boolean } = {}) =>
  renderToStaticMarkup(
    <RepeatCard
      sections={opts.sections ? [{ start: 0, end: 4, label: "intro", name: "Intro" } as never] : []}
      playhead={fixedPlayhead(0)}
      onSeek={() => {}}
      loop={opts.loop ?? NO_LOOP}
      onLoop={() => {}}
      open={opts.open ?? true}
      onOpen={() => {}}
      kept={loops && { loops, onLoop: () => {}, onRemove: () => {} }}
    />,
  );

describe("Play a part on repeat with kept loops (practice memory, a prototype)", () => {
  it("shows for a song without sections once a loop is kept; not before, not with the flag off", () => {
    expect(card(undefined)).toBe("");
    expect(card([])).toBe("");
    const html = card([{ start: 72.4, end: 84.1, speed: 1 }]);
    expect(html).toContain("Play a part on repeat");
    expect(html).toContain('data-testid="kept-loops"');
    expect(html).not.toContain('data-testid="sections"');
    expect(html).toContain('<span class="section-name">1:12 to 1:24</span>');
  });

  it("the kept loops come after the sections", () => {
    const html = card([{ start: 72.4, end: 84.1, speed: 1 }], { sections: true });
    expect(html.indexOf('data-testid="sections"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-testid="kept-loops"')).toBeGreaterThan(html.indexOf('data-testid="sections"'));
  });

  it("shows a loop's speed only when it is not 1.00x", () => {
    const html = card([
      { start: 10, end: 20, speed: 1 },
      { start: 72.4, end: 84.1, speed: 0.7 },
    ]);
    expect(html).toContain('<span class="section-name">0:10 to 0:20</span></button>');
    expect(html).toContain('<span class="section-name">1:12 to 1:24</span><span class="seek-time">0.70x</span>');
    expect(html.match(/x<\/span>/g)).toHaveLength(1);
  });

  it("each has its loop button, pressed while it runs, and a remove button for screen readers", () => {
    const html = card([{ start: 72.4, end: 84.1, speed: 0.7 }], { loop: { a: 72.4, b: 84.1, on: true } });
    expect(html).toMatch(/section-loop on" aria-pressed="true" aria-label="Loop 1:12 to 1:24"/);
    expect(html).toContain('aria-label="Remove this loop"');
    expect(card([{ start: 72.4, end: 84.1, speed: 0.7 }])).toContain('aria-pressed="false" aria-label="Loop 1:12 to 1:24"');
  });

  it("adds no caption: no element with the hint or soft classes", () => {
    const html = card([{ start: 72.4, end: 84.1, speed: 0.7 }], { sections: true });
    expect(html).not.toMatch(/class="[^"]*\b(hint|soft)\b/);
  });
});
