import { describe, expect, it } from "vitest";
import { drawTab, labelWidth, TAB_PX_PER_S, TAB_ROW_PX, type TabColours, type TabContext } from "./tabCanvas";
import { stripView } from "./timeline";
import type { TabResult } from "./types";

const COLOURS: TabColours = { well: "well", string: "string", beat: "beat", wash: "wash", ink: "ink", inkMuted: "muted", line: "line" };

interface Text {
  text: string;
  x: number;
  y: number;
  fill: unknown;
  font: string;
  /** The fill and stroke of the box drawn just before it. */
  box: unknown;
  outlined: boolean;
}

/** A 2D context that records what is drawn: each fret number, with the box under it. */
function recorder() {
  const texts: Text[] = [];
  const rects: { x: number; y: number; w: number; h: number; fill: unknown }[] = [];
  let lastFill: unknown = null;
  let stroked = false;
  const ctx: TabContext = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    clearRect: () => {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fill: this.fillStyle });
    },
    beginPath: () => {
      stroked = false;
    },
    moveTo: () => {},
    lineTo: () => {},
    arcTo: () => {},
    closePath: () => {},
    stroke: () => {
      stroked = true;
    },
    fill() {
      lastFill = this.fillStyle;
    },
    fillText(text, x, y) {
      texts.push({ text, x, y, fill: this.fillStyle, font: this.font, box: lastFill, outlined: stroked });
    },
    measureText: (text: string) => ({ width: 8 * text.length }) as TextMetrics,
    save: () => {},
    restore: () => {},
  };
  return { ctx, texts, rects };
}

const TAB: TabResult = {
  schema_version: 1, kind: "tab", part: "guitar", stem: "guitar", draft: true,
  instrument: { name: "guitar", tuning: [40, 45, 50, 55, 59, 64], string_names: ["E", "A", "D", "G", "B", "e"], frets: 22, tuning_name: "standard" },
  notes: [
    { start: 3.5, end: 4.2, midi: 45, string: 0, fret: 5, velocity: 0.9 },
    { start: 4.5, end: 5.5, midi: 57, string: 3, fret: 2, velocity: 0.9 },
    // Close after the one before on the same string: its number moves right to stay readable.
    { start: 4.55, end: 5, midi: 59, string: 3, fret: 4, velocity: 0.8 },
    { start: 6, end: 7, midi: 69, string: 5, fret: 12, velocity: 0.8 },
  ],
  beats: [4, 4.5, 5, 5.5, 6], tempo_bpm: 120, duration_s: 16, stats: { notes: 4, dropped: 0, highest_fret: 12 },
};

describe("the tab canvas", () => {
  const draw = (t: number) => {
    const r = recorder();
    const view = stripView(t, TAB_PX_PER_S, 800, 120, false);
    drawTab(r.ctx, TAB, t, view, 800, COLOURS, "Hand");
    return { ...r, view };
  };

  it("draws each fret number in view on its string, at its time", () => {
    const { texts, view } = draw(5);
    expect(texts.map((t) => t.text)).toEqual(["5", "2", "4", "12"]);
    const two = texts[1];
    expect(two.x).toBeCloseTo(4.5 * TAB_PX_PER_S - view.shift + 3);
    // String 3 (G) is the third row from the top of six.
    expect(two.y).toBeCloseTo((6 - 1 - 3) * TAB_ROW_PX + TAB_ROW_PX / 2 + 1);
  });

  it("fills and outlines the note being played, in bold, and mutes the notes already played", () => {
    const { texts } = draw(5.2);
    const [past, on, after, ahead] = texts;
    expect(past.fill).toBe("muted");
    expect(past.box).toBe("well");
    expect(on).toMatchObject({ fill: "ink", box: "wash", outlined: true });
    expect(on.font).toBe("800 15px Hand");
    expect(after.fill).toBe("muted"); // 4.55 to 5: over at 5.2
    expect(ahead).toMatchObject({ fill: "ink", box: "well", outlined: false });
    expect(ahead.font).toBe("600 15px Hand");
  });

  it("moves a number that would overlap the one before it on its string", () => {
    const { texts, view } = draw(5);
    const [, two, four] = texts;
    const trueX = 4.55 * TAB_PX_PER_S - view.shift + 3;
    expect(four.x).toBeGreaterThan(trueX);
    expect(four.x - two.x).toBeCloseTo(labelWidth("2") - 6);
  });

  it("draws one line per string, the beats in view, and the playhead", () => {
    const { rects, view } = draw(5);
    expect(rects.filter((r) => r.fill === "string")).toHaveLength(6);
    expect(rects.filter((r) => r.fill === "beat")).toHaveLength(TAB.beats.length);
    expect(view.playheadX).toBe(120);
  });
});
