import { describe, expect, it } from "vitest";
import { leadingPlayhead, PLAY_ALONG_LEAD_S, PlayheadStore } from "./playhead";

describe("Play along's cue", () => {
  it("runs a little ahead of the sound while playing, and is the playhead itself when paused", () => {
    const store = new PlayheadStore();
    let playing = false;
    const cue = leadingPlayhead(store, () => playing);
    const seen: number[] = [];
    const off = cue.subscribe((t) => seen.push(t));
    store.set(10);
    expect(cue.get()).toBe(10);
    playing = true;
    store.set(12);
    expect(cue.get()).toBeCloseTo(12 + PLAY_ALONG_LEAD_S, 9);
    expect(seen).toEqual([10, 12 + PLAY_ALONG_LEAD_S]);
    off();
    store.set(13);
    expect(seen).toHaveLength(2);
  });

  it("leads by less than a sixteenth note at 200 bpm, so it never lights the next note early", () => {
    expect(PLAY_ALONG_LEAD_S).toBeGreaterThanOrEqual(0.05);
    expect(PLAY_ALONG_LEAD_S).toBeLessThan(60 / 200 / 4);
  });
});

it("wraps the real-time lead within a nonzero loop at the current speed", () => {
  const store = new PlayheadStore();
  const transport = { rate: .5, loopRegion: { start: 1, end: 4 } };
  const cue = leadingPlayhead(store, () => true, .06, () => transport);
  const seen: number[] = [];
  cue.subscribe(t => seen.push(t));
  store.set(3.98);
  expect(seen.at(-1)).toBeCloseTo(1.01);
  transport.rate = 1.5;
  expect(cue.get()).toBeCloseTo(1.07);
});
