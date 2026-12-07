import { describe, expect, it } from "vitest";
import { positionAt, withRate } from "./clock";
import {
  buildLoopChannels,
  clampSemitones,
  countInBeatSeconds,
  countInSchedule,
  formatLoopTime,
  displaySemitones,
  formatSemitones,
  loopRegion,
  METRONOME_LOOKAHEAD_S,
  metronomeTimes,
  NO_LOOP,
  pitchRatio,
  semitoneWords,
  setLoopPoint,
  startInLoop,
  toggleLoop,
} from "./practice";

const SR = 44100;

function sine(freq: number, frames: number, amp = 0.5, phase = 0): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR + phase);
  return out;
}

/** Largest jump between neighbouring samples, the loop's wrap (last frame to first) included. */
function largestStep(x: Float32Array, cyclic: boolean): number {
  let m = 0;
  for (let i = 1; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  if (cyclic) m = Math.max(m, Math.abs(x[0] - x[x.length - 1]));
  return m;
}

describe("transpose", () => {
  it("multiplies the speed correction by equal-tempered semitones", () => {
    expect(pitchRatio(1, true, 0)).toBe(1);
    expect(pitchRatio(1, false, 12)).toBeCloseTo(2, 12);
    expect(pitchRatio(1, true, -12)).toBeCloseTo(0.5, 12);
    expect(pitchRatio(0.5, true, 0)).toBeCloseTo(2, 12); // keep pitch at half speed
    expect(pitchRatio(0.5, false, 0)).toBe(1); // tape mode: no correction
    expect(pitchRatio(0.75, true, 2)).toBeCloseTo((1 / 0.75) * Math.pow(2, 2 / 12), 12);
    // The worklet's ratio parameter runs from 0.25 to 4: the extremes stay inside.
    expect(pitchRatio(0.5, true, 12)).toBeCloseTo(4, 12);
    expect(pitchRatio(1.5, true, -12)).toBeGreaterThan(0.25);
  });

  it("clamps, rounds and words the value", () => {
    expect(clampSemitones(13)).toBe(12);
    expect(clampSemitones(-1.6)).toBe(-2);
    expect(clampSemitones(NaN)).toBe(0);
    expect([formatSemitones(2), formatSemitones(-3), formatSemitones(0)]).toEqual(["+2", "-3", "0"]);
    // On screen a true minus sign; file names keep the ASCII hyphen.
    expect([displaySemitones(2), displaySemitones(-3), displaySemitones(0)]).toEqual(["+2", "\u22123", "0"]);
    expect([semitoneWords(1), semitoneWords(-1), semitoneWords(5)]).toEqual(["1 semitone", "1 semitone", "5 semitones"]);
  });
});

describe("loop points", () => {
  it("A then B makes a loop and turns it on", () => {
    const l = setLoopPoint(setLoopPoint(NO_LOOP, "a", 12, 180), "b", 20, 180);
    expect(l).toEqual({ a: 12, b: 20, on: true });
    expect(loopRegion(l)).toEqual({ start: 12, end: 20 });
    expect(loopRegion(toggleLoop(l))).toBeNull();
  });

  it("B before A swaps them; B alone loops from the start", () => {
    expect(setLoopPoint(setLoopPoint(NO_LOOP, "a", 30, 180), "b", 10, 180)).toEqual({ a: 10, b: 30, on: true });
    expect(setLoopPoint(NO_LOOP, "b", 8, 180)).toEqual({ a: 0, b: 8, on: true });
  });

  it("moving A past B clears B; a too-short loop is refused", () => {
    const l = setLoopPoint(setLoopPoint(NO_LOOP, "a", 10, 180), "b", 20, 180);
    expect(setLoopPoint(l, "a", 15, 180)).toEqual({ a: 15, b: 20, on: true });
    expect(setLoopPoint(l, "a", 25, 180)).toEqual({ a: 25, b: null, on: false });
    expect(setLoopPoint(l, "a", 19.9, 180)).toEqual({ a: 19.9, b: null, on: false });
    const a = setLoopPoint(NO_LOOP, "a", 10, 180);
    expect(setLoopPoint(a, "b", 10.1, 180)).toBe(a);
  });

  it("clamps points to the track and cannot turn on without both", () => {
    expect(setLoopPoint(NO_LOOP, "a", -3, 180).a).toBe(0);
    expect(setLoopPoint(setLoopPoint(NO_LOOP, "a", 170, 180), "b", 999, 180)).toEqual({ a: 170, b: 180, on: true });
    expect(toggleLoop(setLoopPoint(NO_LOOP, "a", 5, 180)).on).toBe(false);
  });

  it("starts playing inside the loop", () => {
    const r = { start: 10, end: 20 };
    expect(startInLoop(15, r)).toBe(15);
    expect(startInLoop(20, r)).toBe(10);
    expect(startInLoop(3, r)).toBe(10);
  });

  it("shows tenths", () => {
    expect(formatLoopTime(32.46)).toBe("0:32.4");
    expect(formatLoopTime(61)).toBe("1:01.0");
    expect(formatLoopTime(-1)).toBe("0:00.0");
  });
});

describe("the loop's seam", () => {
  // A 440 Hz tone, cut at points that are not whole periods: a plain loop jumps.
  const tone = sine(440, SR * 4);
  const region = { start: 1.00123, end: 2.33377 };
  const natural = largestStep(tone, false);

  it("a plain jump from B to A clicks (the problem being solved)", () => {
    const a = Math.round(region.start * SR);
    const plain = tone.slice(a, a + Math.round((region.end - region.start) * SR));
    expect(largestStep(plain, true)).toBeGreaterThan(5 * natural); // 9 times, measured
  });

  it("the crossfaded copy wraps with no step larger than the music's own", () => {
    const [out] = buildLoopChannels([tone], SR, region);
    expect(out.length).toBe(Math.round((region.end - region.start) * SR));
    expect(largestStep(out, true)).toBeLessThan(1.5 * natural);
  });

  it("leaves the audio before the seam untouched", () => {
    const [out] = buildLoopChannels([tone], SR, region);
    const a = Math.round(region.start * SR);
    const fade = Math.round(0.02 * SR);
    expect(Array.from(out.subarray(0, out.length - fade))).toEqual(Array.from(tone.subarray(a, a + out.length - fade)));
  });

  it("a loop from the very start fades in from after B instead, still without a click", () => {
    const from0 = { start: 0, end: 1.33377 };
    const [out] = buildLoopChannels([tone], SR, from0);
    expect(largestStep(out, true)).toBeLessThan(1.5 * natural);
    const fade = Math.round(0.02 * SR);
    expect(Array.from(out.subarray(fade))).toEqual(Array.from(tone.subarray(fade, out.length)));
  });

  it("gives every stem and channel the same length, so the stems wrap together", () => {
    const stems = [[tone, sine(220, SR * 4)], [sine(330, SR * 3)]];
    const lengths = stems.flatMap((chs) => buildLoopChannels(chs, SR, region).map((c) => c.length));
    expect(new Set(lengths).size).toBe(1);
  });

  it("a loop at the end of a short stem pads with silence", () => {
    const short = sine(440, SR); // 1 s
    const [out] = buildLoopChannels([short], SR, { start: 0.5, end: 2 });
    expect(out.length).toBe(Math.round(1.5 * SR));
    expect(out[out.length - Math.round(0.02 * SR) - 1]).toBe(0);
  });
});

describe("the playhead while looping", () => {
  const loop = { start: 10, end: 14 };

  it("wraps from the end back to the start", () => {
    const anchor = { ctxTime: 0, offset: 12, rate: 1, playing: true, loop };
    expect(positionAt(anchor, 1, 100)).toBe(13);
    expect(positionAt(anchor, 3, 100)).toBe(11); // 15 -> 11
    expect(positionAt(anchor, 2 + 4 * 25, 100)).toBeCloseTo(10, 9); // 25 loops later
  });

  it("wraps at the playback rate and keeps wrapping across a rate change", () => {
    const anchor = { ctxTime: 0, offset: 10, rate: 0.5, playing: true, loop };
    expect(positionAt(anchor, 10, 100)).toBe(11); // 15 at half speed -> 11
    const faster = withRate(anchor, 10, 1, 100);
    expect(positionAt(faster, 14, 100)).toBe(11);
  });

  it("does not move during a count-in, even if the speed changes", () => {
    const anchor = { ctxTime: 5, offset: 10, rate: 1, playing: true, loop };
    const changed = withRate(anchor, 2, 0.5, 100);
    expect(changed.ctxTime).toBe(5);
    expect(positionAt(changed, 4, 100)).toBe(10);
    expect(positionAt(changed, 7, 100)).toBe(11);
  });
});

describe("count-in", () => {
  it("clicks one bar at the track's tempo, scaled by the speed", () => {
    expect(countInBeatSeconds(120, 1)).toBe(0.5);
    expect(countInBeatSeconds(120, 0.5)).toBe(1);
    expect(countInBeatSeconds(null, 1)).toBeNull();
    expect(countInBeatSeconds(0, 1)).toBeNull();
    expect(countInSchedule(0.5)).toEqual({ clicks: [0, 0.5, 1, 1.5], musicAt: 2 });
  });
});

describe("the metronome's clicks", () => {
  const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
  const anchor = (over: Partial<Parameters<typeof metronomeTimes>[0]> = {}) => ({ ctxTime: 10, offset: 0, rate: 1, playing: true, loop: null, ...over });

  it("clicks on the track's beats, on the audio clock, in the window asked for", () => {
    expect(metronomeTimes(anchor(), beats, 10, 11.2)).toEqual([10, 10.5, 11]);
    // The next window starts where the last ended: no beat twice, none missed.
    expect(metronomeTimes(anchor(), beats, 11.2, 12)).toEqual([11.5]);
    expect(metronomeTimes(anchor(), beats, 12, 12.1)).toEqual([12]);
  });

  it("follows the speed and the pitch corrector's delay", () => {
    expect(metronomeTimes(anchor({ rate: 0.5, offset: 1 }), beats, 10, 12.1)).toEqual([10, 11, 12]);
    expect(metronomeTimes(anchor(), beats, 10, 11.1, 0.05)).toEqual([10.05, 10.55, 11.05]);
  });

  it("clicks every time round an A-B loop, and from before the loop straight into it", () => {
    const loop = { start: 1, end: 2 };
    // From 1.0 in the loop: 1, 1.5, then 1 and 1.5 again after 1 s.
    expect(metronomeTimes(anchor({ offset: 1, loop }), beats, 10, 12.9)).toEqual([10, 10.5, 11, 11.5, 12, 12.5]);
    // From 0.4: 0.5 and the loop's first pass, then the wrap.
    expect(metronomeTimes(anchor({ offset: 0.4, loop }), beats, 10, 12.2)).toEqual([10.1, 10.6, 11.1, 11.6, 12.1].map((t) => expect.closeTo(t, 9)));
  });

  it("is silent when paused, before the music starts, or with no beats", () => {
    expect(metronomeTimes(anchor({ playing: false }), beats, 10, 11)).toEqual([]);
    expect(metronomeTimes(anchor({ ctxTime: 12 }), beats, 10, 11)).toEqual([]); // a count-in: the music starts at 12
    expect(metronomeTimes(anchor(), [], 10, 11)).toEqual([]);
    expect(METRONOME_LOOKAHEAD_S).toBeLessThanOrEqual(0.25);
  });
});
