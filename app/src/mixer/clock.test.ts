import { describe, expect, it } from "vitest";
import { formatTime, positionAt, stoppedAt, withRate } from "./clock";

describe("transport clock", () => {
  it("holds still when paused", () => {
    expect(positionAt(stoppedAt(12.5), 999, 100)).toBe(12.5);
  });
  it("advances at the playback rate from the anchor", () => {
    const a = { ctxTime: 10, offset: 5, rate: 0.5, playing: true };
    expect(positionAt(a, 14, 100)).toBe(7);
  });
  it("does not move before the scheduled start time", () => {
    const a = { ctxTime: 10.05, offset: 5, rate: 1, playing: true };
    expect(positionAt(a, 10, 100)).toBe(5);
  });
  it("clamps to the track length", () => {
    const a = { ctxTime: 0, offset: 0, rate: 1.5, playing: true };
    expect(positionAt(a, 100, 30)).toBe(30);
  });
  it("re-anchors on a rate change without a jump", () => {
    const a = { ctxTime: 0, offset: 0, rate: 1, playing: true };
    const b = withRate(a, 4, 1.5, 100);
    expect(positionAt(b, 4, 100)).toBe(4);
    expect(positionAt(b, 6, 100)).toBe(7);
  });
  it("formats times", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(183.42)).toBe("3:03");
    expect(formatTime(3725)).toBe("1:02:05");
    expect(formatTime(NaN)).toBe("0:00");
  });
});
