import { describe, expect, it } from "vitest";
import { clampDb, clampSpeed, dbToGain, effectiveGains, formatDb, MIN_DB, type ChannelState } from "./gains";

const ch = (name: string, o: Partial<ChannelState> = {}): ChannelState => ({ name, volumeDb: 0, muted: false, solo: false, ...o });

describe("dbToGain", () => {
  it("maps 0 dB to unity and -6 dB to about half", () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
    expect(dbToGain(6)).toBeCloseTo(1.995, 3);
  });
  it("treats the slider bottom and non-finite values as silence", () => {
    expect(dbToGain(MIN_DB)).toBe(0);
    expect(dbToGain(-Infinity)).toBe(0);
    expect(dbToGain(NaN)).toBe(0);
  });
});

describe("effectiveGains", () => {
  it("passes volumes through when nothing is muted or soloed", () => {
    expect(effectiveGains([ch("a"), ch("b", { volumeDb: -6 })])).toEqual({ a: 1, b: dbToGain(-6) });
  });
  it("silences muted channels", () => {
    expect(effectiveGains([ch("a", { muted: true }), ch("b")])).toEqual({ a: 0, b: 1 });
  });
  it("plays only soloed channels when any solo is on", () => {
    expect(effectiveGains([ch("a", { solo: true }), ch("b"), ch("c", { solo: true, volumeDb: -6 })])).toEqual({
      a: 1,
      b: 0,
      c: dbToGain(-6),
    });
  });
  it("lets mute win over solo", () => {
    expect(effectiveGains([ch("a", { solo: true, muted: true }), ch("b")])).toEqual({ a: 0, b: 0 });
  });
});

describe("clamping and formatting", () => {
  it("clamps speed to 0.5..1.5 and rounds to 0.01", () => {
    expect(clampSpeed(0.1)).toBe(0.5);
    expect(clampSpeed(2)).toBe(1.5);
    expect(clampSpeed(1.234)).toBe(1.23);
    expect(clampSpeed(NaN)).toBe(1);
  });
  it("clamps dB to the slider range", () => {
    expect(clampDb(-100)).toBe(MIN_DB);
    expect(clampDb(20)).toBe(6);
  });
  it("formats dB with sign and -inf at the bottom", () => {
    expect(formatDb(MIN_DB)).toBe("-inf dB");
    expect(formatDb(3)).toBe("+3.0 dB");
    expect(formatDb(-12.34)).toBe("-12.3 dB");
  });
});
