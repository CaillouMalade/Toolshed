import { describe, expect, it } from "vitest";
import { traceTopEdge, traceWaveform, WAVEFORM_MARGIN, waveformBars, waveformShape, type PathTarget } from "./waveformShape";

const peaksOf = (values: number[]) => Float32Array.from(values);

describe("waveform outline", () => {
  it("spans the whole width with one point about every `step` pixels", () => {
    const shape = waveformShape(peaksOf(new Array(600).fill(0.5)), 300, 44, 3);
    expect(shape.xs.length).toBe(101);
    expect(shape.xs[0]).toBe(0);
    expect(shape.xs[shape.xs.length - 1]).toBe(300);
    expect(shape.top.length).toBe(shape.xs.length);
    expect(shape.bottom.length).toBe(shape.xs.length);
  });

  it("stays inside the row, leaving the margin for the line and the wash", () => {
    const loud = waveformShape(peaksOf(new Array(400).fill(1)), 400, 44);
    const reach = 44 / 2 - WAVEFORM_MARGIN;
    for (let i = 0; i < loud.xs.length; i++) {
      expect(loud.top[i]).toBeLessThanOrEqual(reach);
      expect(loud.bottom[i]).toBeLessThanOrEqual(reach);
      expect(loud.top[i]).toBeGreaterThan(reach - 2);
    }
  });

  it("draws silence, missing peaks and bad values as a thin calm pair of lines", () => {
    for (const peaks of [undefined, new Float32Array(0), peaksOf(new Array(50).fill(0)), peaksOf([NaN, -3, NaN])]) {
      const shape = waveformShape(peaks, 120, 44);
      const heights = new Set([...shape.top, ...shape.bottom].map((v) => v.toFixed(3)));
      expect(heights.size).toBe(1);
      expect(shape.top[0]).toBeGreaterThan(0);
      expect(shape.top[0]).toBeLessThan(1.5);
    }
  });

  it("keeps a short loud moment visible after reducing many buckets to few points", () => {
    const peaks = new Float32Array(3000);
    peaks[1500] = 1;
    const shape = waveformShape(peaks, 300, 44);
    expect(Math.max(...shape.top)).toBeGreaterThan(5);
    // ...and it stays where it was: in the middle, not smeared over the row.
    const loudest = shape.top.indexOf(Math.max(...shape.top));
    expect(shape.xs[loudest]).toBeGreaterThan(140);
    expect(shape.xs[loudest]).toBeLessThan(160);
    expect(shape.top[5]).toBeLessThan(1.5);
  });

  it("follows the loudness: a louder part is drawn taller", () => {
    const quiet = waveformShape(peaksOf(new Array(200).fill(0.2)), 200, 44);
    const loud = waveformShape(peaksOf(new Array(200).fill(0.8)), 200, 44);
    const mean = (a: Float32Array) => a.reduce((s, v) => s + v, 0) / a.length;
    expect(mean(loud.top)).toBeGreaterThan(mean(quiet.top) * 3);
  });

  it("is uneven like a hand but identical on every redraw", () => {
    const peaks = peaksOf(new Array(200).fill(0.6));
    const a = waveformShape(peaks, 200, 44);
    const b = waveformShape(peaks, 200, 44);
    expect([...a.top]).toEqual([...b.top]);
    expect([...a.bottom]).toEqual([...b.bottom]);
    expect(new Set([...a.top].map((v) => v.toFixed(2))).size).toBeGreaterThan(10);
    // The two pencil lines are not mirror images of each other.
    expect([...a.top]).not.toEqual([...a.bottom]);
    // The hand strays less than a pixel from the true height.
    const reach = 44 / 2 - WAVEFORM_MARGIN;
    for (const v of a.top.slice(1, -1)) expect(Math.abs(v - 0.6 * reach)).toBeLessThanOrEqual(0.71);
  });

  it("never fails on a row that has no width yet", () => {
    const shape = waveformShape(peaksOf([0.5, 0.5]), 0, 0);
    expect(shape.xs.length).toBe(2);
    expect([...shape.xs]).toEqual([0, 0]);
  });
});

describe("tracing the outline", () => {
  function record() {
    const calls: [string, ...number[]][] = [];
    const target: PathTarget = {
      moveTo: (x, y) => calls.push(["moveTo", x, y]),
      lineTo: (x, y) => calls.push(["lineTo", x, y]),
      quadraticCurveTo: (cx, cy, x, y) => calls.push(["quadraticCurveTo", cx, cy, x, y]),
      closePath: () => calls.push(["closePath"]),
    };
    return { calls, target };
  }

  it("goes along the upper line, back along the lower one, and closes", () => {
    const shape = waveformShape(peaksOf(new Array(60).fill(0.5)), 60, 44);
    const { calls, target } = record();
    traceWaveform(target, shape, 22);
    expect(calls[0][0]).toBe("moveTo");
    expect(calls[0][1]).toBe(0);
    expect(calls[0][2]).toBeLessThan(22);
    expect(calls[calls.length - 1]).toEqual(["closePath"]);
    const rightEdge = calls.filter((c) => c[0] === "lineTo" && c[1] === 60);
    expect(rightEdge).toHaveLength(2);
    expect(rightEdge[0][2]).toBeLessThan(22);
    expect(rightEdge[1][2]).toBeGreaterThan(22);
    // Everything stays inside the 44px row.
    for (const c of calls) for (let i = 2; i < c.length; i += 2) {
      expect(c[i] as number).toBeGreaterThanOrEqual(0);
      expect(c[i] as number).toBeLessThanOrEqual(44);
    }
  });

  it("moves the whole shape for the wash that sits off the lines", () => {
    const shape = waveformShape(peaksOf(new Array(60).fill(0.5)), 60, 44);
    const a = record();
    const b = record();
    traceWaveform(a.target, shape, 22);
    traceWaveform(b.target, shape, 22, 3, 2);
    expect(b.calls.length).toBe(a.calls.length);
    expect(b.calls[0][1]).toBeCloseTo((a.calls[0][1] as number) + 3, 4);
    expect(b.calls[0][2]).toBeCloseTo((a.calls[0][2] as number) + 2, 4);
  });
});

describe("crisp outlines, bars and LED cells (themes-polish)", () => {
  it("draws an even line with no wobble: the true height, the two lines mirror images", () => {
    const peaks = peaksOf(new Array(200).fill(0.6));
    const even = waveformShape(peaks, 200, 44, 3, 0);
    const reach = 44 / 2 - WAVEFORM_MARGIN;
    for (const v of even.top.slice(1, -1)) expect(v).toBeCloseTo(0.6 * reach, 5);
    expect([...even.top]).toEqual([...even.bottom]);
    // The default is the pencil's wobble, as before.
    expect([...waveformShape(peaks, 200, 44).top]).toEqual([...waveformShape(peaks, 200, 44, 3, 1).top]);
  });

  it("lays bars on whole pixels, one every bar + gap, centred in the width", () => {
    const bars = waveformBars(peaksOf(new Array(300).fill(0.5)), 100, 44, { bar: 2, gap: 1 });
    expect(bars.length).toBe(33);
    for (const b of bars) {
      expect(Number.isInteger(b.x)).toBe(true);
      expect(b.width).toBe(2);
    }
    expect(bars[1].x - bars[0].x).toBe(3);
    const left = bars[0].x;
    const right = 100 - (bars.at(-1)!.x + 2);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  });

  it("makes a bar as tall as the loudest moment under it, a silent one a sliver", () => {
    const peaks = new Float32Array(1000);
    peaks[500] = 1;
    const bars = waveformBars(peaks, 100, 44, { bar: 2, gap: 1 });
    const tallest = bars.reduce((a, b) => (b.reach > a.reach ? b : a));
    expect(tallest.reach).toBe(Math.round(44 / 2 - WAVEFORM_MARGIN / 2));
    expect(tallest.x).toBeGreaterThan(40);
    expect(tallest.x).toBeLessThan(60);
    expect(bars[0].reach).toBe(1);
    expect(waveformBars(undefined, 60, 44, { bar: 2, gap: 1 }).every((b) => b.reach === 1)).toBe(true);
  });

  it("quantises LED cells: whole cells with their gaps, at least one lit, never past the row", () => {
    const cell = 3;
    const gap = 1;
    const quiet = waveformBars(peaksOf(new Array(100).fill(0)), 80, 44, { bar: 3, gap, cell });
    const loud = waveformBars(peaksOf(new Array(100).fill(1)), 80, 44, { bar: 3, gap, cell });
    for (const b of [...quiet, ...loud]) expect((b.reach + gap) % (cell + gap)).toBe(0);
    expect(quiet.every((b) => b.reach === cell)).toBe(true);
    for (const b of loud) expect(b.reach).toBeLessThanOrEqual(44 / 2 - WAVEFORM_MARGIN / 2);
    expect(loud[0].reach).toBeGreaterThan(cell * 3);
  });

  it("never fails on a row with no width yet, or odd settings", () => {
    expect(waveformBars(peaksOf([1]), 0, 44, { bar: 2, gap: 1 })).toEqual([]);
    expect(waveformBars(peaksOf([1]), 10, 0, { bar: 2, gap: 1 }).length).toBeGreaterThan(0);
    expect(waveformBars(peaksOf([1]), 10, 44, { bar: Number.NaN, gap: -3 }).every((b) => b.width >= 1)).toBe(true);
  });

  it("traces the top line alone, inside the outline, for a highlight", () => {
    const shape = waveformShape(peaksOf(new Array(60).fill(0.8)), 60, 44, 3, 0);
    const ys: number[] = [];
    const target: PathTarget = {
      moveTo: (_x, y) => ys.push(y),
      lineTo: (_x, y) => ys.push(y),
      quadraticCurveTo: (_cx, _cy, _x, y) => ys.push(y),
      closePath: () => ys.push(Number.NaN),
    };
    traceTopEdge(target, shape, 22, 1.5);
    expect(ys.some(Number.isNaN)).toBe(false);
    for (const y of ys.slice(1, -1)) expect(y).toBeCloseTo(22 - (shape.top[5] - 1.5), 3);
  });
});
