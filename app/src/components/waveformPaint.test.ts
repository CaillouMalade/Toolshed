import { describe, expect, it } from "vitest";
import { paintLane, paintPlayed, readWaveStyle, waveGeometry, type PaintTarget, type StyleSource } from "./waveformPaint";

// How a theme's waveform is read from its stylesheet and drawn (themes-polish, 2026-12-12).

const styles = (props: Record<string, string>): StyleSource => ({ getPropertyValue: (name) => props[name] ?? "" });

/** The row's custom properties as describe.ts sets them, and the base's tokens. */
const ROW = { "--wash": "#fde4d2", "--hatch": "#c9a080", "--deep": "#a0522d", "--color-line": "#555555", "--color-ink-muted": "#777777" };

/** A 2D context that records what is drawn. */
function recorder() {
  const calls: { op: string; args: unknown[]; fill?: unknown; stroke?: unknown; dash?: number[] }[] = [];
  let dash: number[] = [];
  const target = {
    fillStyle: "" as unknown,
    strokeStyle: "" as unknown,
    lineWidth: 1,
    lineJoin: "miter" as CanvasLineJoin,
    lineCap: "butt" as CanvasLineCap,
    beginPath: () => calls.push({ op: "beginPath", args: [] }),
    moveTo: (...args: number[]) => calls.push({ op: "moveTo", args }),
    lineTo: (...args: number[]) => calls.push({ op: "lineTo", args }),
    quadraticCurveTo: (...args: number[]) => calls.push({ op: "curve", args }),
    closePath: () => calls.push({ op: "closePath", args: [] }),
    fill: () => calls.push({ op: "fill", args: [], fill: target.fillStyle }),
    stroke: () => calls.push({ op: "stroke", args: [], stroke: target.strokeStyle, dash }),
    clip: () => calls.push({ op: "clip", args: [] }),
    save: () => calls.push({ op: "save", args: [] }),
    restore: () => calls.push({ op: "restore", args: [] }),
    fillRect: (...args: number[]) => calls.push({ op: "fillRect", args, fill: target.fillStyle }),
    setLineDash: (d: number[]) => {
      dash = d;
    },
    createLinearGradient: () => {
      const stops: [number, string][] = [];
      return { stops, addColorStop: (o: number, c: string) => stops.push([o, c]) };
    },
  };
  return { target: target as PaintTarget, calls, ops: (op: string) => calls.filter((c) => c.op === op) };
}

const peaks = Float32Array.from({ length: 400 }, (_, i) => 0.3 + 0.6 * Math.abs(Math.sin(i / 20)));

describe("reading a theme's waveform style", () => {
  it("with nothing set, is the pencil drawing every theme had: the wash off a 1.5 px line, hatching over what played", () => {
    const s = readWaveStyle(styles(ROW));
    expect(s).toMatchObject({
      mode: "contour",
      wobble: 1,
      dx: 3,
      dy: 2,
      fill: "#fde4d2",
      fillEdge: null,
      line: "#555555",
      lineWidth: 1.5,
      sheen: null,
      centre: null,
      played: "hatch",
      hatch: "#c9a080",
      dimmed: "#777777",
      unplayed: "solid",
    });
  });

  it("reads bars, cells, a gradient, no line, the played fill and a wider played bar", () => {
    const s = readWaveStyle(
      styles({
        ...ROW,
        "--wave-mode": "cells",
        "--wave-wobble": "0",
        "--wave-fill": "#111111",
        "--wave-fill-edge": "#222222",
        "--wave-line": "none",
        "--wave-bar": "3",
        "--wave-gap": "1",
        "--wave-cell": "3",
        "--wave-unplayed": "dither",
        "--wave-played": "fill",
        "--wave-played-fill": "#333333",
        "--wave-played-bar": "4",
        "--wash-x-sm": "0px",
        "--wash-y-sm": "0px",
      }),
    );
    expect(s).toMatchObject({ mode: "cells", wobble: 0, fill: "#111111", fillEdge: "#222222", line: null, bar: 3, gap: 1, cell: 3, unplayed: "dither", played: "fill", playedFill: "#333333", playedBar: 4, dx: 0, dy: 0 });
    // Anything it does not know is the default.
    expect(readWaveStyle(styles({ ...ROW, "--wave-mode": "spiral", "--wave-played": "glow" }))).toMatchObject({ mode: "contour", played: "hatch" });
  });

  it("hands every colour to the page to resolve (var(), color-mix()) before the canvas sees it", () => {
    const seen: string[] = [];
    readWaveStyle(styles({ ...ROW, "--wave-fill": "color-mix(in srgb, #a0522d 40%, transparent)" }), (v) => (seen.push(v), v));
    expect(seen).toContain("color-mix(in srgb, #a0522d 40%, transparent)");
    expect(seen).toContain("#c9a080");
  });
});

describe("drawing it", () => {
  it("the pencil: the wash, then the line over it; hatching clipped to the wash on the played canvas", () => {
    const s = readWaveStyle(styles(ROW));
    const g = waveGeometry(s, peaks, 300, 68);
    const lane = recorder();
    paintLane(lane.target, s, g, false);
    expect(lane.ops("fill").map((c) => c.fill)).toEqual(["#fde4d2"]);
    expect(lane.ops("stroke").map((c) => [c.stroke, c.dash])).toEqual([["#555555", []]]);
    const played = recorder();
    paintPlayed(played.target, s, g, false);
    expect(played.ops("clip")).toHaveLength(1);
    expect(played.ops("stroke").map((c) => c.stroke)).toEqual(["#c9a080"]);
  });

  it("a part not heard: no colour, the line dashed in the muted ink, nothing on the played canvas", () => {
    const s = readWaveStyle(styles(ROW));
    const g = waveGeometry(s, peaks, 300, 68);
    const lane = recorder();
    paintLane(lane.target, s, g, true);
    expect(lane.ops("fill")).toHaveLength(0);
    expect(lane.ops("stroke").map((c) => [c.stroke, c.dash])).toEqual([["#777777", [5, 4]]]);
    const played = recorder();
    paintPlayed(played.target, s, g, true);
    expect(played.calls).toHaveLength(0);
  });

  it("a crisp contour: a gradient fill, a highlight along the top; once played, filled solid under its line", () => {
    const s = readWaveStyle(styles({ ...ROW, "--wave-wobble": "0", "--wave-fill-edge": "#a0522d", "--wave-sheen": "#ffffff", "--wave-played": "fill", "--wave-played-fill": "#a0522d", "--wave-played-line": "#000000" }));
    const g = waveGeometry(s, peaks, 300, 68);
    const lane = recorder();
    paintLane(lane.target, s, g, false);
    const gradient = lane.ops("fill")[0].fill as { stops: [number, string][] };
    expect(gradient.stops).toEqual([
      [0, "#a0522d"],
      [0.5, "#fde4d2"],
      [1, "#a0522d"],
    ]);
    expect(lane.ops("stroke").map((c) => c.stroke)).toEqual(["#555555", "#ffffff"]);
    const played = recorder();
    paintPlayed(played.target, s, g, false);
    expect(played.ops("clip")).toHaveLength(0);
    expect(played.ops("fill").map((c) => c.fill)).toEqual(["#a0522d"]);
    expect(played.ops("stroke").map((c) => c.stroke)).toEqual(["#000000", "#ffffff"]);
  });

  it("bars: one rectangle per bar, the centre line under them; wider once played; every other one, muted, when not heard", () => {
    const s = readWaveStyle(styles({ ...ROW, "--wave-mode": "bars", "--wave-bar": "1", "--wave-gap": "2", "--wave-fill": "#a0522d", "--wave-centre": "#999999", "--wave-played": "fill", "--wave-played-fill": "#a0522d", "--wave-played-bar": "2" }));
    const g = waveGeometry(s, peaks, 300, 68);
    if (g.mode === "contour") throw new Error("bars expected");
    const lane = recorder();
    paintLane(lane.target, s, g, false);
    const rects = lane.ops("fillRect");
    expect(rects[0]).toMatchObject({ fill: "#999999", args: [0, 33.5, 300, 1] });
    expect(rects.slice(1)).toHaveLength(g.bars.length);
    expect(rects.slice(1).every((r) => r.args[2] === 1 && r.fill === "#a0522d")).toBe(true);
    const played = recorder();
    paintPlayed(played.target, s, g, false);
    expect(played.ops("fillRect").every((r) => r.args[2] === 2)).toBe(true);
    const dim = recorder();
    paintLane(dim.target, s, g, true);
    expect(dim.ops("fillRect").slice(1)).toHaveLength(Math.ceil(g.bars.length / 2));
    expect(dim.ops("fillRect").slice(1).every((r) => r.fill === "#777777")).toBe(true);
  });

  it("LED cells: a checker of lit cells until played, every cell lit once played, all on the cell grid", () => {
    const s = readWaveStyle(styles({ ...ROW, "--wave-mode": "cells", "--wave-bar": "3", "--wave-gap": "1", "--wave-cell": "3", "--wave-unplayed": "dither", "--wave-fill": "#a0522d", "--wave-played": "fill", "--wave-played-fill": "#a0522d" }));
    const g = waveGeometry(s, peaks, 200, 68);
    const lane = recorder();
    paintLane(lane.target, s, g, false);
    const played = recorder();
    paintPlayed(played.target, s, g, false);
    const lit = lane.ops("fillRect").length;
    const all = played.ops("fillRect").length;
    expect(all).toBeGreaterThan(100);
    expect(lit).toBeGreaterThan(all * 0.4);
    expect(lit).toBeLessThan(all * 0.6);
    const mid = g.mid;
    for (const r of played.ops("fillRect")) {
      const [, y, w, h] = r.args as number[];
      expect(w).toBe(3);
      expect(h).toBe(3);
      // Upper cells end a pixel above the centre, lower ones start at it, every 4 px.
      const off = y < mid ? mid - 1 - (y + 3) : y - mid;
      expect(off % 4).toBe(0);
    }
  });
});
