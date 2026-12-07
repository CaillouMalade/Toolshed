import { describe, expect, it } from "vitest";
import { SCRIBBLE_BOX, SCRIBBLE_PATH, scribblePath } from "./scribble";

/** The end points of the path's curves. */
function points(d: string): [number, number][] {
  const nums = d.replace(/[MQ]/g, " ").trim().split(/\s+/).map(Number);
  const out: [number, number][] = [[nums[0], nums[1]]];
  for (let i = 2; i + 3 < nums.length + 1; i += 4) out.push([nums[i + 2], nums[i + 3]]);
  return out;
}

describe("the pencil scribble over a missing part", () => {
  it("is the same path at every start, computed once", () => {
    expect(scribblePath()).toBe(SCRIBBLE_PATH);
    expect(scribblePath(12)).not.toBe(SCRIBBLE_PATH);
  });

  it("covers the word across and back, within the box's height", () => {
    const pts = points(SCRIBBLE_PATH);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    expect(Math.min(...xs)).toBeLessThanOrEqual(0);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(SCRIBBLE_BOX.width);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(SCRIBBLE_BOX.height);
    // There and back: the x turns around once.
    const peak = xs.indexOf(Math.max(...xs));
    expect(peak).toBeGreaterThan(5);
    expect(peak).toBeLessThan(xs.length - 5);
    // Dense enough to read as scribbled, not struck through: a stroke every few units.
    expect(pts.length).toBeGreaterThan(14);
    // Small: one short path shared by every label.
    expect(SCRIBBLE_PATH.length).toBeLessThan(1200);
  });
});
