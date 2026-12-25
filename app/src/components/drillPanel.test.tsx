import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { newDrill } from "../drills";
import type { Drill } from "../mixer/drill";
import { fixedPlayhead } from "../playhead";
import type { ActiveDrill } from "../state";
import { DrillBar, DrillPanel, drillProgress, drillWords } from "./DrillPanel";
import { RepeatCard, type KeptControl } from "./RepeatCard";

const drill = (over: Partial<Drill> = {}): Drill => ({ ...newDrill(72.4, 84.1, 1), ...over });
const no = () => {};
const panel = (d: Drill, over: Partial<Parameters<typeof DrillPanel>[0]> = {}) =>
  renderToStaticMarkup(<DrillPanel id="p" label="1:12 to 1:24" drill={d} running={false} hasBeats clicksOff={false} onStart={no} onStop={no} onChange={no} {...over} />);
const bar = (active: ActiveDrill | null, over: Partial<Parameters<typeof DrillBar>[0]> = {}) =>
  renderToStaticMarkup(<DrillBar active={active} ready speed={0.75} clicksOff={false} onStart={no} onStop={no} onContinue={no} onBack={no} {...over} />);
const climbing = (over: Partial<ActiveDrill> = {}): ActiveDrill => ({ drill: drill({ current_speed: 0.75, passes_at_speed: 1, best_speed: 0.7 }), run: 1, saved: true, override: false, ...over });

describe("where the ladder is, in words", () => {
  it("the speed and the pass, then only that the speed was reached", () => {
    expect(drillWords(drill({ current_speed: 0.75, passes_at_speed: 1 }))).toBe("0.75x · pass 2 of 4");
    expect(drillWords(drill({ current_speed: 1, best_speed: 1 }))).toBe("Reached 1.00x");
    expect(drillProgress(drill())).toBe(0);
    expect(drillProgress(drill({ current_speed: 0.85 }))).toBeCloseTo(3 / 7, 9);
    expect(drillProgress(drill({ current_speed: 1, best_speed: 1 }))).toBe(1);
  });
});

describe("the ladder's settings in the card", () => {
  it("offers Start; Start again only once there is something to go back from", () => {
    const fresh = panel(drill());
    expect(fresh).toContain('data-testid="drill-start"');
    expect(fresh).not.toContain("Start again");
    expect(panel(drill({ current_speed: 0.8 }))).toContain("Start again from 0.70x");
    const done = panel(drill({ current_speed: 1, best_speed: 1 }));
    expect(done).not.toContain('data-testid="drill-start"');
    expect(done).toContain("Start again from 0.70x");
  });

  it("while it climbs: Stop, and the settings wait", () => {
    const html = panel(drill(), { running: true });
    expect(html).toContain("Stop building up");
    expect(html.match(/<select[^>]*disabled/g)).toHaveLength(4);
  });

  it("without beats there is no count-in to choose; with the clicks off it says what is heard", () => {
    expect(panel(drill(), { hasBeats: false, clicksOff: true })).not.toMatch(/Count-in|count-in/);
    expect(panel(drill(), { clicksOff: true })).toContain("The count-in plays at its usual level.");
    expect(panel(drill())).not.toContain("usual level");
  });

  it("a speed that is no usual step is in the list, and picked", () => {
    expect(panel(drill({ from_speed: 0.72, current_speed: 0.72 }))).toContain('<option value="0.72" selected="">0.72x</option>');
  });
});

describe("in the player bar", () => {
  it("the way in keeps its place without a loop", () => {
    expect(bar(null)).toMatch(/data-testid="pb-drill-start">Build up speed/);
    expect(bar(null, { ready: false })).toMatch(/visibility:hidden[^>]*>Build up speed/);
  });

  it("the pass, the way out, and nothing said on each pass", () => {
    const html = bar(climbing());
    expect(html).toContain(">0.75x · pass 2 of 4</span>");
    expect(html).toContain("Stop building up");
    expect(html).toContain('<span class="visually-hidden" role="status" data-testid="pb-drill-said"></span>');
    expect(html.match(/role="status"/g)).toHaveLength(1);
  });

  it("a speed set by hand: carry on from it, or go back", () => {
    const html = bar(climbing({ override: true }), { speed: 0.8 });
    expect(html).toContain("Continue from 0.80x");
    expect(html).toContain("Back to 0.75x");
    expect(html).not.toContain("pass 2");
    expect(bar(climbing({ override: true }), { speed: 0.75 })).not.toContain("Back to");
  });

  it("says when it is not saved", () => {
    expect(bar(climbing({ saved: false }))).toContain("Not saved: 12 loops are kept already.");
    expect(bar(climbing())).not.toContain("Not saved");
  });
});

describe("in Play a part on repeat", () => {
  const card = (kept: Partial<KeptControl>) =>
    renderToStaticMarkup(
      <RepeatCard sections={[]} playhead={fixedPlayhead(0)} onSeek={no} loop={{ a: null, b: null, on: false }} onLoop={no} open onOpen={no} kept={{ loops: [{ start: 72.4, end: 84.1, speed: 0.75 }], onLoop: no, onRemove: no, ...kept }} />,
    );
  const control = { drills: [], active: null, hasBeats: true, clicksOff: false, onStart: no, onStop: no, onChange: no };

  it("a button on each kept loop, between loop and remove; none on a phone", () => {
    const html = card({ drill: control });
    const at = html.indexOf('aria-label="Build up speed, 1:12 to 1:24"');
    expect(at).toBeGreaterThan(html.indexOf('aria-label="Loop 1:12 to 1:24"'));
    expect(at).toBeLessThan(html.indexOf('aria-label="Remove this loop"'));
    expect(card({})).not.toContain("Build up speed");
  });

  it("the last loop removed: the card stays, with its Undo", () => {
    const html = card({ loops: [], removed: { start: 72.4, end: 84.1, speed: 0.75 } });
    expect(html).toMatch(/role="status"[^>]*><span class="repeat-removed">1:12 to 1:24 removed<button[^>]*>Undo<\/button>/);
    expect(card({ loops: [] })).toBe("");
  });
});
