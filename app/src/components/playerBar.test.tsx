import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fixedPlayhead } from "../playhead";
import { initialState, reducer, type Action, type AppState } from "../state";
import { sampleResult } from "../test/fixtures";
import { LoopWords, PlayerBar } from "./PlayerBar";

function ready(actions: Action[] = []): AppState {
  const start = [
    { type: "run_requested", inputPath: "x" },
    { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
    { type: "audio_loaded" },
  ] as Action[];
  return [...start, ...actions].reduce(reducer, initialState);
}

const player = { playing: false, playhead: fixedPlayhead(75.4), duration: 183.42, toggle: () => {}, seek: () => {}, skip: () => {}, stop: () => {} };
const render = (s: AppState, over: Partial<typeof player> = {}) => renderToStaticMarkup(<PlayerBar player={{ ...player, ...over }} mixer={s.mixer} dispatch={() => {}} />);

function buttonTag(html: string, text: string): string {
  const at = html.indexOf(`>${text}</button>`);
  expect(at, `button "${text}"`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<button", at), at + 1);
}

describe("player bar", () => {
  it("has play, back and forward 10 s, the time, the seek line, speed and loop, in one region; no Original", () => {
    const html = render(ready());
    expect(html).toMatch(/^<div class="player-bar" role="region" aria-label="Player"/);
    expect(html).toContain('aria-label="Play"');
    expect(render(ready(), { playing: true })).toContain('aria-label="Pause"');
    // Each name starts with what the button shows (said aloud by speech input users).
    expect(html).toContain('aria-label="−10 s, back 10 seconds"');
    expect(html).toContain('aria-label="+10 s, forward 10 seconds"');
    expect(html).toContain('aria-label="Set A, loop start here"');
    expect(html).toContain('aria-label="Set B, loop end here"');
    // The speed is said when it changes; nothing is said when the bar first shows.
    expect(html).toContain('<span class="visually-hidden" role="status" data-testid="pb-speed-said"></span>');
    expect(html).toContain('data-testid="pb-time">1:15 / 3:03</span>');
    expect(html).toContain('aria-label="Seek"');
    // The speed is plain text, not a button styled as text.
    expect(html).toContain('<span class="pb-speed-value" data-testid="pb-speed">1.00x</span>');
    expect(html).toContain(">Set A</button>");
    expect(html).toContain(">Set B</button>");
    // Comparing with the original is the O key (v0.3.2: no longer in the Fix menu).
    expect(html).not.toContain("Original");
    expect(html).not.toContain("You hear");
  });

  it("shows the loop as a band on the seek line, pressed when on, and where its points are", () => {
    const s = ready([
      { type: "set_loop_point", which: "a", time: 32.46, duration: 183.42 },
      { type: "set_loop_point", which: "b", time: 48.1, duration: 183.42 },
    ]);
    const html = render(s);
    expect(html).toContain("slider seek seek-looped");
    expect(html).toContain("--loop-a:");
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*Loop<\/button>/);
    expect(html).toContain('data-testid="pb-loop">A 0:32.4 · B 0:48.1</span>');
    expect(html).toContain('aria-label="Back to the loop start"');
    expect(render(reducer(s, { type: "toggle_loop" }))).toContain("seek-looped seek-loop-off");
  });

  it("cannot turn a loop on before both points are set, and says what to do", () => {
    let html = render(ready());
    expect(html).toMatch(/<button[^>]*aria-pressed="false" aria-disabled="true" aria-describedby="pb-loop-words"[^>]*>.*Loop<\/button>/);
    expect(html).toContain(">Set A, then B</span>");
    html = render(ready([{ type: "set_loop_point", which: "a", time: 10, duration: 183.42 }]));
    // A point not set: a dash on screen, "not set" to a screen reader.
    expect(html).toContain('>A 0:10.0 · B <span aria-hidden="true">–</span><span class="visually-hidden">not set</span></span>');
  });

  it("stops the speed steps at the range's ends, focusable, and offers 1x only off 1.00x", () => {
    expect(render(ready())).toMatch(/aria-label="Back to 1.00x" title="Back to 1.00x" style="visibility:hidden"/);
    let html = render(ready([{ type: "set_speed", speed: 0.5 }]));
    expect(html).toMatch(/aria-label="Slower"[^>]*aria-disabled="true"/);
    expect(html).not.toMatch(/aria-label="Faster"[^>]*aria-disabled/);
    expect(html).toContain('>0.50x</span>');
    expect(buttonTag(html, "1x")).toBe('<button type="button" class="btn btn-sm btn-ghost pb-speed-reset" aria-label="Back to 1.00x" title="Back to 1.00x">');
    html = render(ready([{ type: "set_speed", speed: 1.5 }]));
    expect(html).toMatch(/aria-label="Faster"[^>]*aria-disabled="true"/);
  });

  it("puts the loop points in short words, and offers Clear only once a point is set", () => {
    expect(renderToStaticMarkup(<LoopWords a={null} b={null} />)).toBe("Set A, then B");
    expect(renderToStaticMarkup(<LoopWords a={12.34} b={20} />)).toBe("A 0:12.3 · B 0:20.0");
    expect(render(ready())).toMatch(/aria-label="Clear the loop" title="Clear the loop" style="visibility:hidden"/);
    const set = render(ready([{ type: "set_loop_point", which: "b", time: 20, duration: 183.42 }]));
    expect(set).toMatch(/aria-label="Clear the loop" title="Clear the loop">/);
    expect(set).toContain(">A 0:00.0 · B 0:20.0</span>"); // B alone loops from the start
  });
});
