import { describe, expect, it } from "vitest";
import { drawDrums, drumsAsText, DRUM_ROW_PX, DRUM_ROWS, isBarStart, placeHits, stepTime } from "./drumSheet";
import type { TabColours, TabContext } from "./tabCanvas";
import { stripView } from "./timeline";
import type { DrumHit, DrumsResult } from "./types";

const COLOURS: TabColours = { well: "well", string: "string", beat: "beat", wash: "wash", ink: "ink", inkMuted: "muted", line: "line" };

/** A rock beat at 120 BPM (a beat every 0.5 s), two bars of 4/4 from the grid's first beat. */
function rock(over: Partial<DrumsResult> = {}): DrumsResult {
  const hits: DrumHit[] = [];
  for (let step = 0; step < 32; step++) {
    const t = step * 0.125;
    const inBar = step % 16;
    if (inBar === 0 || inBar === 8) hits.push({ t, drum: "kick", velocity: 0.9, step });
    if (inBar === 4 || inBar === 12) hits.push({ t, drum: "snare", velocity: 0.95, step });
    if (inBar === 14) hits.push({ t, drum: "snare", velocity: 0.3, step }); // a ghost note
    if (inBar % 2 === 0) hits.push({ t, drum: "hihat", velocity: 0.7, step });
  }
  hits.sort((a, b) => a.t - b.t);
  return {
    schema_version: 1, kind: "drums", stem: "drums", draft: true, method: "test", drums: ["kick", "snare", "hihat"], hits,
    grid: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], subdivision: 4, beats_per_bar: 4, downbeat: 0, bars_from: "description",
    tempo_bpm: 120, duration_s: 4, stats: { kick: 4, snare: 6, hihat: 16 }, ...over,
  };
}

describe("drum sheet: where hits go", () => {
  it("puts a sixteenth evenly between its two beats, and past the last beat at the last beat's pace", () => {
    const r = { grid: [0, 0.5, 1.1], subdivision: 4 };
    expect(stepTime(r, 0)).toBe(0);
    expect(stepTime(r, 2)).toBe(0.25);
    expect(stepTime(r, 6)).toBeCloseTo(0.8); // half-way through a 0.6 s beat
    expect(stepTime(r, 10)).toBeCloseTo(1.4);
  });

  it("starts a bar at every downbeat, before the first one too", () => {
    const r = { beats_per_bar: 3, downbeat: 1 };
    expect([0, 1, 2, 3, 4, 5, 6, 7].filter((i) => isBarStart(r, i))).toEqual([1, 4, 7]);
  });

  it("draws a hit on its sixteenth, not where it was heard, and marks quiet hits as ghost notes", () => {
    const r = rock({ hits: [{ t: 0.53, drum: "snare", velocity: 0.3, step: 4 }, { t: 0.2, drum: "kick", velocity: 1, step: null }] });
    const placed = placeHits(r);
    expect(placed.map((h) => [h.drum, h.start, h.ghost])).toEqual([["kick", 0.2, false], ["snare", 0.5, true]]);
  });
});

describe("drum sheet as text", () => {
  it("writes a drum tab, hi-hat on top, a bar per sixteen steps, ghost notes as g", () => {
    const text = drumsAsText(rock());
    const lines = text.trim().split("\n");
    expect(lines[0]).toContain("HH hi-hat, SD snare, BD kick");
    expect(lines.slice(2)).toEqual([
      "HH|x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-|",
      "SD|----o-------o-g-|----o-------o-g-|",
      "BD|o-------o-------|o-------o-------|",
    ]);
  });

  it("starts with the bar the music starts in, blank before the first beat", () => {
    // The bar line is on the second beat: the first bar is a pick-up, written from its own start.
    const text = drumsAsText(rock({ downbeat: 1, hits: [{ t: 0, drum: "kick", velocity: 1, step: 0 }] }));
    expect(text.trim().split("\n").slice(2)).toEqual([
      "HH|            ----|",
      "SD|            ----|",
      "BD|            o---|",
    ]);
  });

  it("has no text without a beat grid", () => {
    expect(drumsAsText(rock({ grid: [] }))).toBe("");
    expect(drumsAsText(rock({ hits: [{ t: 1, drum: "kick", velocity: 1, step: null }] }))).toBe("");
  });
});

describe("drum sheet canvas", () => {
  function recorder() {
    const ops: { op: string; fill?: unknown; stroke?: unknown; alpha?: number; x?: number; w?: number }[] = [];
    const ctx: TabContext = {
      fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textBaseline: "alphabetic", globalAlpha: 1,
      clearRect: () => {},
      fillRect(x, _y, w) {
        ops.push({ op: "rect", fill: this.fillStyle, x, w });
      },
      beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, arcTo: () => {}, closePath: () => {}, save: () => {}, restore: () => {},
      fill() {
        ops.push({ op: "fill", fill: this.fillStyle, alpha: this.globalAlpha });
      },
      stroke() {
        ops.push({ op: "stroke", stroke: this.strokeStyle, alpha: this.globalAlpha });
      },
      fillText: () => {},
      measureText: () => ({ width: 10 }) as TextMetrics,
    };
    return { ctx, ops };
  }

  it("draws a cross per hi-hat and a dot per drum in view, lights the one just struck, bars in pencil", () => {
    const r = rock();
    const { ctx, ops } = recorder();
    const t = 1.01; // just after the kick, the hi-hat and nothing else on beat 3
    const view = stripView(t, 140, 700, 140, false);
    drawDrums(ctx, r, placeHits(r), t, view, 700, COLOURS);
    const strokes = ops.filter((o) => o.op === "stroke");
    const dots = ops.filter((o) => o.op === "fill" && (o.fill === "ink" || o.fill === "muted"));
    const inView = r.hits.filter((h) => h.t >= view.from && h.t <= view.to);
    expect(strokes.length).toBe(inView.filter((h) => h.drum === "hihat").length);
    expect(dots.length).toBe(inView.filter((h) => h.drum !== "hihat").length);
    expect(ops.filter((o) => o.op === "fill" && o.fill === "wash").length).toBe(2); // the kick and the hi-hat at 1.0 s
    const ghost = ops.filter((o) => o.op === "fill" && o.alpha === 0.6);
    expect(ghost.length).toBe(inView.filter((h) => h.velocity < 0.45).length);
    // The bar lines in view (0, 2 and 4 s): 2 px of soft ink; the pencil is the playhead's alone.
    expect(ops.filter((o) => o.op === "rect" && o.fill === "muted" && o.w === 2).length).toBe(3);
    expect(ops.filter((o) => o.op === "rect" && o.fill === "line").length).toBe(0);
    expect(DRUM_ROWS).toEqual(["hihat", "snare", "kick"]);
    expect(DRUM_ROW_PX).toBeGreaterThanOrEqual(24);
  });
});
