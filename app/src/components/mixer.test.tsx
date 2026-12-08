import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import { reducer, initialState, type Action, type AppState } from "../state";
import { sampleResult } from "../test/fixtures";
import type { Player } from "../usePlayer";
import { Mixer } from "./Mixer";
import { PracticeCard } from "./PracticeCard";
import { ShortcutsHelp } from "./ShortcutsHelp";

const player = (over: Partial<Player> = {}): Player => ({
  playing: false,
  playhead: fixedPlayhead(30),
  cue: fixedPlayhead(30),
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

const render = (s: AppState, p: Partial<Player> = {}) =>
  renderToStaticMarkup(<Mixer stems={s.result!.stems} mixer={s.mixer} player={player(p)} dispatch={() => {}} onExport={() => {}} fix={null} />);

const practice = (s: AppState, p: Partial<Player> = {}, hasBeats = true) =>
  renderToStaticMarkup(
    <PracticeCard mixer={s.mixer} dispatch={() => {}} pitchCorrectionAvailable={player(p).pitchCorrectionAvailable} hasBeats={hasBeats} />,
  );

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

  it("has a chip per part, pressed while the part is heard, that applies at once", () => {
    let html = render(ready());
    expect(html).not.toContain("Only these");
    expect(html).not.toContain('type="checkbox" aria-label="Select');
    for (const part of ["drums", "bass"]) expect(html).toMatch(new RegExp(`aria-pressed="true"[^>]*data-testid="chip-${part}"`));
    html = render(ready([{ type: "toggle_heard", name: "bass" }]));
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="chip-bass"/);
    // The row of a part not heard is greyed and says so.
    expect(html).toContain('aria-label="Bass, not heard"');
    expect(html).toMatch(/class="channel channel-silent[^"]*" data-stem="bass"/);
    // A solo (a double-click on a chip) shows as the parts it leaves heard.
    html = render(ready([{ type: "hear_alone", name: "bass" }]));
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="chip-drums"/);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="chip-bass"/);
    expect(html).toMatch(/title="[^"]*double-click: hear every part"[^>]*data-testid="chip-bass"/);
    expect(html).toMatch(/title="[^"]*double-click: hear it alone"[^>]*data-testid="chip-drums"/);
  });

  it("has no mute, solo or Fix button on the rows: a name, the volume and the waveform", () => {
    const html = render(ready());
    expect(html).not.toContain('aria-label="Mute ');
    expect(html).not.toContain('aria-label="Solo ');
    expect(html).not.toContain(">Fix</button>");
    expect(html).not.toContain("Clear solo");
    expect(html).toContain('aria-label="Bass volume"');
    expect(html).toContain('aria-label="Bass waveform"');
    // The practice tools and the shortcuts moved to the Practice card in the left column.
    expect(html).not.toContain("Keep pitch");
    expect(html).not.toContain("Keyboard shortcuts");
  });
});

describe("the Practice card", () => {
  it("has a metronome volume slider under the box, Off at its bottom, gone without beats", () => {
    let html = practice(ready([{ type: "set_metronome_volume", db: 3 }]));
    expect(html).toContain('data-testid="metronome-volume"');
    expect(html).toContain('aria-valuetext="+3.0 dB"');
    expect(html).toContain('aria-label="Metronome volume"');
    html = practice(ready([{ type: "set_metronome_volume", db: -30 }]));
    expect(html).toContain('aria-valuetext="Off"');
    expect(practice(ready(), {}, false)).not.toContain("metronome-volume");
  });

  it("names the transpose buttons and value, and disables them at the ends or without the shifter", () => {
    let html = practice(ready([{ type: "set_transpose", semitones: 12 }]));
    expect(html).toMatch(/aria-label="Up a semitone"[^>]*disabled/);
    expect(html).toContain('<span aria-hidden="true">+12</span><span class="visually-hidden">Up 12 semitones</span></output>');
    expect(practice(ready([{ type: "set_transpose", semitones: -3 }]))).toContain(">\u22123</span>");
    html = practice(ready(), { pitchCorrectionAvailable: false });
    expect(html).toMatch(/aria-label="Down a semitone"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Down a semitone"[^>]*aria-describedby="shifter-why"/);
    expect(html).toContain('id="shifter-why"');
    expect(html).toContain("transpose is off");
    expect(practice(ready())).not.toContain("shifter-why");
    expect(practice(ready())).toContain('<span class="visually-hidden">Original key</span>');
  });

  it("leaves play, the seek line, the speed and the loop to the player bar", () => {
    const html = practice(ready([{ type: "set_loop_point", which: "a", time: 32.46, duration: 183.42 }]));
    expect(html).toContain('<h2 id="practice-title">Practice</h2>');
    expect(html).not.toContain('id="speed"'); // one speed control, the bar's
    expect(html).toContain("Keep pitch"); // how a speed other than 1.00x sounds stays here
    expect(html).not.toContain('aria-label="Play"');
    expect(html).not.toContain("slider seek");
    expect(html).not.toContain("Clear loop");
    expect(html).not.toContain("You hear the parts");
  });

  it("marks the Metronome Beta with the same pill as the Tab tab, inside its label", () => {
    const html = practice(ready());
    expect(html).toMatch(/Metronome<span class="badge-beta" title="Beta: [^"]+">Beta<\/span><\/label>/);
  });

  it("has no count-in any more (v0.3.2): Keep pitch, Transpose and the Metronome only", () => {
    const html = practice(ready());
    expect(html).not.toMatch(/count-in/i);
    expect(html).toContain("Keep pitch");
    expect(html).toContain("Transpose");
    expect(html).toContain("Metronome");
  });

  it("says what Keep pitch does in view, not only in a tooltip, and ties it to the box", () => {
    let html = practice(ready());
    expect(html).toMatch(/<input type="checkbox" aria-describedby="keep-pitch-why" checked=""\/>/);
    expect(html).toContain('<span id="keep-pitch-why" class="check-sub soft">same key at any speed</span>');
    html = practice(ready([{ type: "set_keep_pitch", keepPitch: false }]));
    expect(html).toContain(">pitch follows the speed</span>");
    // Without the corrector the box is off and the reason is given instead.
    html = practice(ready(), { pitchCorrectionAvailable: false });
    expect(html).not.toContain("keep-pitch-why");
    expect(html).toContain('aria-describedby="shifter-why"');
  });

  it("keeps the keyboard shortcuts behind a small round ? that says what it opens, no longer in the card", () => {
    expect(practice(ready())).not.toContain("help-toggle");
    const html = renderToStaticMarkup(<ShortcutsHelp />);
    expect(html).toMatch(/<button type="button" class="btn btn-icon btn-sm help-toggle" aria-expanded="false" aria-controls="[^"]+" aria-label="Keyboard shortcuts"/);
    expect(html).toMatch(/class="sketch shortcuts-pop" hidden=""/);
    expect(html).toContain("<dt><kbd>[ ]</kbd></dt><dd>loop start / end</dd>");
  });

  it("offers the metronome when the track has beat times, and says why not", () => {
    let html = practice(ready([{ type: "set_metronome", on: true }]));
    expect(html).toMatch(/<input type="checkbox" aria-describedby="metronome-why" checked=""\/>Metronome/);
    expect(html).toContain("clicks on the track&#x27;s beats");
    html = practice(ready([{ type: "set_metronome", on: true }]), {}, false);
    expect(html).toMatch(/<input type="checkbox" disabled="" aria-describedby="metronome-why"\/>Metronome/);
    expect(html).toContain("no beat times for this track");
  });
});

describe("mixer: a part the engine did not find", () => {
  // The fixture's piano is not detected (present: false); drums and bass are.
  it("is scribbled out in a short row at the end, with nothing to set", () => {
    const html = render(ready());
    const row = html.slice(html.indexOf('data-testid="missing-piano"') - 80);
    expect(html).toMatch(/<li class="channel channel-missing" data-stem="piano"/);
    expect(row).toContain('<span class="scribbled">Piano<svg class="scribble" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="M');
    expect(row).toContain("Not detected in this track");
    // No volume, no waveform, not focusable: nothing on it can be changed.
    expect(html).not.toContain('aria-label="Piano volume"');
    expect(html).not.toContain('aria-label="Piano waveform"');
    expect(row.slice(0, row.indexOf("</li>"))).not.toContain("tabindex");
    // After the parts that are there.
    expect(html.indexOf('data-stem="bass"')).toBeLessThan(html.indexOf('data-stem="piano"'));
  });

  it("has a chip that is not a button, says so in words, and drawn with no live filter", () => {
    const html = render(ready());
    expect(html).toMatch(/<span class="part-missing"[^>]*data-testid="chip-piano" title="Not detected in this track">/);
    expect(html).not.toMatch(/<button[^>]*data-testid="chip-piano"/);
    expect(html).toContain('<span class="visually-hidden">, not detected</span>');
    expect(html).not.toContain("filter=");
  });

  it("looks unlike a part taken out: that one is struck through once and keeps its controls", () => {
    const html = render(ready([{ type: "toggle_heard", name: "bass" }]));
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="chip-bass"><span class="swatch" aria-hidden="true"><\/span><span class="strike">Bass<\/span>/);
    expect(html).toContain('aria-label="Bass volume"');
    expect(html.match(/class="scribbled"/g)).toHaveLength(2); // the piano's row and chip only
  });

  it("offers no preset about a part that is not there", () => {
    const r = sampleResult();
    r.stems = [...r.stems, { ...r.stems[0], name: "guitar", present: false }];
    const s = [
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: r } },
      { type: "audio_loaded" },
    ].reduce((st, a) => reducer(st, a as Action), initialState);
    expect(render(s)).not.toContain(">No guitar</button>");
    // "Everything" stays pressed: a missing part's state does not count.
    expect(buttonTag(render(reducer(reducer(s, { type: "hear_alone", name: "bass" }), { type: "apply_preset", id: "all" })), "Everything")).toContain('aria-pressed="true"');
  });

  it("cannot be taken out, heard alone or highlighted", () => {
    const s = ready();
    expect(reducer(s, { type: "toggle_heard", name: "piano" })).toBe(s);
    expect(reducer(s, { type: "hear_alone", name: "piano" })).toBe(s);
    expect(reducer(s, { type: "focus_channel", name: "piano" })).toBe(s);
    // A track whose first part was not found opens on the first one that was.
    const r = sampleResult();
    r.stems = [{ ...r.stems[0], present: false }, ...r.stems.slice(1)];
    const first = [
      { type: "run_requested", inputPath: "x" },
      { type: "run_succeeded", outcome: { run_dir: "d", result: r } },
    ].reduce((st, a) => reducer(st, a as Action), initialState);
    expect(first.mixer.focused).toBe("bass");
  });
});
