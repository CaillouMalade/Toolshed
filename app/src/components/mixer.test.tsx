import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import { reducer, initialState, type Action, type AppState } from "../state";
import { sampleResult } from "../test/fixtures";
import type { Player } from "../usePlayer";
import { Mixer } from "./Mixer";

const player = (over: Partial<Player> = {}): Player => ({
  playing: false,
  playhead: fixedPlayhead(30),
  duration: 183.42,
  peaks: {},
  pitchCorrectionAvailable: true,
  hasOriginal: true,
  loaded: 3,
  toggle: () => {},
  seek: () => {},
  stop: () => {},
  skip: () => {},
  audioForExport: async () => null,
  ...over,
});

function ready(actions: Action[] = []): AppState {
  const start = [
    { type: "run_requested", inputPath: "x" },
    { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
    { type: "audio_loaded" },
  ] as Action[];
  return [...start, ...actions].reduce(reducer, initialState);
}

const render = (s: AppState, p: Partial<Player> = {}, tempo: number | null = 120) =>
  renderToStaticMarkup(<Mixer stems={s.result!.stems} mixer={s.mixer} player={player(p)} dispatch={() => {}} onExport={() => {}} tempoBpm={tempo} fix={null} onTryAnotherModel={null} />);

/** The opening tag of the first button whose text is `text`. */
function buttonTag(html: string, text: string): string {
  const at = html.indexOf(`>${text}</button>`);
  expect(at).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<button", at), at + 1);
}

describe("mixer: backing track", () => {
  it("offers only the presets whose parts exist (the fixture has drums, bass, piano)", () => {
    const html = render(ready());
    expect(html).toContain(">Everything</button>");
    expect(html).toContain(">No drums</button>");
    expect(html).toContain(">Drums and bass</button>");
    expect(html).not.toContain(">No vocals</button>");
    expect(html).not.toContain(">No guitar</button>");
  });

  it("shows the preset in force as pressed", () => {
    const html = render(ready([{ type: "apply_preset", id: "no_bass" }]));
    expect(buttonTag(html, "No bass")).toContain('aria-pressed="true"');
    expect(buttonTag(html, "Everything")).toContain('aria-pressed="false"');
  });

  it("disables the two actions until a part is selected, and says how to select", () => {
    let html = render(ready());
    expect(buttonTag(html, "Only these")).toContain("disabled");
    expect(buttonTag(html, "All except these")).toContain("disabled");
    expect(html).toMatch(/role="status"[^>]*>Select parts below/);
    html = render(ready([{ type: "select", name: "bass", mode: "only" }, { type: "select", name: "piano", mode: "toggle" }]));
    expect(buttonTag(html, "Only these")).not.toContain("disabled");
    expect(html).toContain("2 parts selected.");
    expect(html).toContain(">Select none</button>");
  });

  it("gives each row a named selection checkbox that reflects the selection", () => {
    const html = render(ready([{ type: "select", name: "bass", mode: "only" }]));
    expect(html).toContain('<input type="checkbox" aria-label="Select Bass" checked=""/>');
    expect(html).toContain('<input type="checkbox" aria-label="Select Drums"/>');
    expect(html).toContain('aria-label="Bass, selected"');
  });
});

describe("mixer: practice", () => {
  it("names the transpose buttons and value, and disables them at the ends or without the shifter", () => {
    let html = render(ready([{ type: "set_transpose", semitones: 12 }]));
    expect(html).toMatch(/aria-label="Up a semitone"[^>]*disabled/);
    expect(html).toContain('<span aria-hidden="true">+12</span><span class="visually-hidden">Up 12 semitones</span></output>');
    expect(render(ready([{ type: "set_transpose", semitones: -3 }]))).toContain(">\u22123</span>");
    html = render(ready(), { pitchCorrectionAvailable: false });
    expect(html).toMatch(/aria-label="Down a semitone"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Down a semitone"[^>]*aria-describedby="shifter-why"/);
    expect(html).toContain('id="shifter-why"');
    expect(html).toContain("transpose is off");
    expect(render(ready())).not.toContain("shifter-why");
    expect(render(ready())).toContain('<span class="visually-hidden">Original key</span>');
  });

  it("shows the loop points with tenths, the loop toggle pressed, and the band on the seek line", () => {
    const s = ready([
      { type: "set_loop_point", which: "a", time: 32.46, duration: 183.42 },
      { type: "set_loop_point", which: "b", time: 48.1, duration: 183.42 },
    ]);
    const html = render(s);
    expect(html).toContain('data-testid="loop-a">0:32.4<');
    expect(html).toContain('data-testid="loop-b">0:48.1<');
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*Loop<\/button>/);
    expect(html).toContain("slider seek seek-looped");
    expect(html).toContain("--loop-a:");
    expect(html).toContain('aria-label="Back to the loop start"');
  });

  it("cannot turn a loop on before both points are set", () => {
    const html = render(ready([{ type: "set_loop_point", which: "a", time: 10, duration: 183.42 }]));
    // Focusable, and described by the two times (one says "not set").
    expect(html).toMatch(/<button[^>]*aria-pressed="false" aria-disabled="true" aria-describedby="loop-a-time loop-b-time"[^>]*>.*Loop<\/button>/);
    expect(html).toContain('data-testid="loop-b"><span aria-hidden="true">–</span><span class="visually-hidden">not set</span><');
  });

  it("describes each loop button by its time, so a screen reader hears where the point is", () => {
    const html = render(ready([{ type: "set_loop_point", which: "a", time: 32.46, duration: 183.42 }]));
    expect(buttonTag(html, "Set A")).toContain('aria-describedby="loop-a-time"');
    expect(buttonTag(html, "Set B")).toContain('aria-describedby="loop-b-time"');
    expect(html).toContain('id="loop-a-time" data-testid="loop-a">0:32.4<');
  });

  it("offers the count-in only when the description found a tempo, and says why not", () => {
    expect(render(ready(), {}, 120)).not.toContain("no tempo found");
    const html = render(ready(), {}, null);
    expect(html).toContain("no tempo found");
    expect(html).toMatch(/<input type="checkbox" disabled="" aria-describedby="count-in-why"/);
  });

  it("says what Keep pitch does in view, not only in a tooltip, and ties it to the box", () => {
    let html = render(ready());
    expect(html).toMatch(/<input type="checkbox" aria-describedby="keep-pitch-why" checked=""\/>/);
    expect(html).toContain('<span id="keep-pitch-why" class="check-sub soft">same key at any speed</span>');
    html = render(ready([{ type: "set_keep_pitch", keepPitch: false }]));
    expect(html).toContain(">pitch follows the speed</span>");
    // Without the corrector the box is off and the reason is given instead.
    html = render(ready(), { pitchCorrectionAvailable: false });
    expect(html).not.toContain("keep-pitch-why");
    expect(html).toContain('aria-describedby="shifter-why"');
  });

  it("keeps the keyboard shortcuts folded under a summary", () => {
    const html = render(ready());
    expect(html).toMatch(/<details class="shortcuts"><summary>Keyboard shortcuts<\/summary>/);
    expect(html).toContain("<kbd>[ ]</kbd> loop start / end");
  });
});
