import { describe, expect, it } from "vitest";
import { MAX_DB, MIN_DB, MAX_SPEED, MIN_SPEED, type ChannelState } from "./mixer/gains";
import { MIN_LOOP_S, NO_LOOP, type LoopState } from "./mixer/practice";
import {
  applyPractice,
  canKeep,
  keepLoop,
  loopLabel,
  MAX_KEPT_LOOPS,
  removeKeptLoop,
  restoredPosition,
  runningKept,
  toPractice,
  validPractice,
  type KeptLoop,
  type PracticeFile,
  type PracticeMixer,
} from "./practiceMemory";

const DURATION = 183.42;
const PARTS = ["drums", "bass", "vocals", "guitar", "piano", "other"];
const fresh = (names = PARTS): PracticeMixer => ({
  channels: names.map((name) => ({ name, volumeDb: 0, muted: false, solo: false })),
  speed: 1,
  keepPitch: true,
  transpose: 0,
  loop: NO_LOOP,
});

/** Seeded, so a failure can be replayed (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A mixer state the app can reach: values on the controls' own steps and inside their ranges. */
function generated(r: () => number): { mixer: PracticeMixer; position: number } {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const names = PARTS.filter(() => r() < 0.8);
  const channels: ChannelState[] = names.map((name) => ({
    name,
    volumeDb: r() < 0.5 ? 0 : Math.round((MIN_DB + r() * (MAX_DB - MIN_DB)) * 10) / 10,
    muted: r() < 0.3,
    solo: r() < 0.15,
  }));
  const speed = Math.round((MIN_SPEED + r() * (MAX_SPEED - MIN_SPEED)) * 100) / 100;
  const time = () => Math.round(r() * (DURATION - 1) * 1000) / 1000;
  let loop: LoopState = NO_LOOP;
  const kind = pick(["none", "a", "ab"] as const);
  if (kind !== "none") {
    const a = time();
    const b = Math.min(DURATION, a + MIN_LOOP_S + Math.round(r() * 30 * 1000) / 1000);
    loop = kind === "a" ? { a, b: null, on: false } : { a, b, on: false };
  }
  let keptLoops: KeptLoop[] = [];
  const n = Math.floor(r() * (MAX_KEPT_LOOPS + 1));
  for (let i = 0; i < n; i++) {
    const start = time();
    keptLoops = keepLoop(keptLoops, { start, end: Math.min(DURATION, start + 1 + Math.round(r() * 20 * 1000) / 1000), speed: Math.round((MIN_SPEED + r() * (MAX_SPEED - MIN_SPEED)) * 100) / 100 });
  }
  return {
    mixer: { channels, speed, keepPitch: r() < 0.7, transpose: Math.floor(r() * 25) - 12, loop, keptLoops },
    position: r() < 0.2 ? 0 : time(),
  };
}

describe("practice file round trip", () => {
  it("brings back 1000 seeded mixer states exactly (measurement 2)", () => {
    const r = random(20261209);
    let differ = 0;
    let first = "";
    for (let i = 0; i < 1000; i++) {
      const { mixer, position } = generated(r);
      const text = JSON.stringify(toPractice(mixer, position));
      const read = validPractice(JSON.parse(text));
      // The same parts, at 0 dB, as the track opens; then the file over them.
      const back = read && applyPractice(read, { ...fresh(mixer.channels.map((c) => c.name)), speed: 0.85 }, DURATION);
      const same =
        !!read &&
        !!back &&
        JSON.stringify(back.channels) === JSON.stringify(mixer.channels) &&
        back.speed === mixer.speed &&
        back.keepPitch === mixer.keepPitch &&
        back.transpose === mixer.transpose &&
        back.loop.a === mixer.loop.a &&
        back.loop.b === mixer.loop.b &&
        back.loop.on === false &&
        JSON.stringify(back.keptLoops) === JSON.stringify(mixer.keptLoops) &&
        restoredPosition(read, DURATION) === position;
      if (!same) {
        differ++;
        first ||= text;
      }
    }
    console.log(`round trip: ${differ} of 1000 came back different`);
    expect(first).toBe("");
    expect(differ).toBe(0);
  });

  it("opens paused at the position, A and B set, the loop off", () => {
    const loopOn = { ...fresh(), loop: { a: 72.4, b: 84.1, on: true }, speed: 0.7 };
    const file = toPractice(loopOn, 72.4);
    expect(file.loop).toEqual({ a: 72.4, b: 84.1 });
    const back = applyPractice(file, fresh(), DURATION);
    expect(back.loop).toEqual({ a: 72.4, b: 84.1, on: false });
    expect(back.speed).toBe(0.7);
    expect(restoredPosition(file, DURATION)).toBe(72.4);
  });

  it("keeps what applyPractice does not own (focus, metronome, listen...)", () => {
    const mixer = { ...fresh(), focused: "bass", metronome: true, metronomeDb: 4, listen: "original" as const };
    const back = applyPractice(toPractice({ ...fresh(), speed: 0.6 }, 0), mixer, DURATION);
    expect([back.focused, back.metronome, back.metronomeDb, back.listen]).toEqual(["bass", true, 4, "original"]);
  });
});

describe("clamping and parts", () => {
  const file = (over: Partial<PracticeFile>): PracticeFile => ({ ...toPractice(fresh(), 0), ...over });

  it("goes through the app's own clamps", () => {
    const back = applyPractice(file({ speed: 9, transpose: -40, channels: [{ name: "bass", volume_db: 99, muted: false, solo: false }] }), fresh(), DURATION);
    expect(back.speed).toBe(MAX_SPEED);
    expect(back.transpose).toBe(-12);
    expect(back.channels.find((c) => c.name === "bass")?.volumeDb).toBe(MAX_DB);
    expect(applyPractice(file({ speed: 0.123 }), fresh(), DURATION).speed).toBe(0.5);
    expect(applyPractice(file({ transpose: 2.6 }), fresh(), DURATION).transpose).toBe(3);
  });

  it("matches parts by name: a part gone is dropped, a new part stays at 0 dB", () => {
    const saved = file({
      channels: [
        { name: "guitar", volume_db: -6, muted: true, solo: false },
        { name: "keys", volume_db: -3, muted: false, solo: true },
      ],
    });
    const back = applyPractice(saved, fresh(["drums", "guitar"]), DURATION);
    expect(back.channels).toEqual([
      { name: "drums", volumeDb: 0, muted: false, solo: false },
      { name: "guitar", volumeDb: -6, muted: true, solo: false },
    ]);
  });

  it("drops a loop past the end of the song, and keeps the end of one that runs over", () => {
    const back = applyPractice(
      file({ loop: { a: 300, b: 310 }, loops: [{ start: 300, end: 320, speed: 1 }, { start: 180, end: 200, speed: 0.8 }] }),
      fresh(),
      DURATION,
    );
    expect(back.loop).toEqual(NO_LOOP);
    expect(back.keptLoops).toEqual([{ start: 180, end: DURATION, speed: 0.8 }]);
  });

  it("opens at the start, or a little before the end, when the position does not fit", () => {
    expect(restoredPosition(file({ position_s: 500 }), DURATION)).toBeCloseTo(DURATION - 0.05);
    expect(restoredPosition(file({ position_s: 12 }), 0)).toBe(0);
  });
});

describe("kept loops", () => {
  const l = (start: number, end: number, speed = 1): KeptLoop => ({ start, end, speed });

  it("are kept in order of their start", () => {
    expect(keepLoop(keepLoop([], l(60, 70)), l(10, 20))).toEqual([l(10, 20), l(60, 70)]);
  });

  it("a loop within a tenth of a second of a kept one replaces it", () => {
    const kept = keepLoop([l(10, 20, 0.7)], l(10.05, 19.95, 0.8));
    expect(kept).toEqual([l(10.05, 19.95, 0.8)]);
    expect(keepLoop([l(10, 20)], l(10.2, 20))).toHaveLength(2);
  });

  it("are at most twelve; Keep is offered only when there is room and the loop is new", () => {
    let kept: KeptLoop[] = [];
    for (let i = 0; i < 14; i++) kept = keepLoop(kept, l(i * 10, i * 10 + 5));
    expect(kept).toHaveLength(MAX_KEPT_LOOPS);
    expect(kept.at(-1)).toEqual(l(110, 115));
    expect(canKeep(kept, { a: 200, b: 205, on: true })).toBe(false);
    expect(canKeep([l(10, 20)], { a: 10, b: 20, on: true })).toBe(false);
    expect(canKeep([l(10, 20)], { a: 30, b: 40, on: false })).toBe(true);
    expect(canKeep([], { a: 30, b: null, on: false })).toBe(false);
  });

  it("are removed by their place", () => {
    expect(removeKeptLoop([l(1, 2), l(3, 4), l(5, 6)], 1)).toEqual([l(1, 2), l(5, 6)]);
  });

  it("know which one is running: the loop on, on its A and B", () => {
    const kept = [l(10, 20), l(30, 40)];
    expect(runningKept(kept, { a: 30, b: 40, on: true })).toBe(1);
    expect(runningKept(kept, { a: 30, b: 40, on: false })).toBe(-1);
    expect(runningKept(kept, { a: 31, b: 40, on: true })).toBe(-1);
  });

  it("are labelled by their times", () => {
    expect(loopLabel(l(72.4, 84.1))).toBe("1:12 to 1:24");
    expect(loopLabel(l(5, 9.9))).toBe("0:05 to 0:09");
  });
});

describe("size (measurement 4)", () => {
  it("is under 2 KB with twelve kept loops and six parts", () => {
    let keptLoops: KeptLoop[] = [];
    for (let i = 0; i < 12; i++) keptLoops = keepLoop(keptLoops, { start: 12.345 + i * 13.37, end: 24.567 + i * 13.37, speed: 0.75 });
    const mixer: PracticeMixer = {
      ...fresh(),
      channels: PARTS.map((name, i) => ({ name, volumeDb: -12.3 + i, muted: i % 2 === 0, solo: false })),
      speed: 0.7,
      transpose: -2,
      loop: { a: 72.412, b: 84.123, on: true },
      keptLoops,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(toPractice(mixer, 72.412))).length;
    console.log(`practice.json with 12 loops and 6 parts: ${bytes} bytes`);
    expect(bytes).toBeLessThan(2048);
  });
});

describe("bad files (measurement 5)", () => {
  const good = JSON.stringify(toPractice({ ...fresh(), speed: 0.7, loop: { a: 72.4, b: 84.1, on: false }, keptLoops: [{ start: 72.4, end: 84.1, speed: 0.7 }] }, 72.4));
  const parse = (text: string) => {
    try {
      return validPractice(JSON.parse(text));
    } catch {
      return "not JSON" as const;
    }
  };
  const cases: [string, string][] = [
    ["empty", ""],
    ["cut off mid-way", good.slice(0, Math.floor(good.length / 2))],
    ["a newer schema_version", good.replace('"schema_version":1', '"schema_version":2')],
    ["another kind", good.replace('"kind":"practice"', '"kind":"chord-edits"')],
    ["a speed that is not a number", good.replace('"speed":0.7,"keep_pitch"', '"speed":"fast","keep_pitch"')],
    ["null", "null"],
    ["an array", "[]"],
  ];

  it.each(cases)("%s: ignored, never thrown", (_, text) => {
    expect(() => parse(text)).not.toThrow();
    const got = parse(text);
    expect(got === null || got === "not JSON").toBe(true);
  });

  it("a part that no longer exists, a loop past the end, a speed of 9: read, then fitted to the track", () => {
    const f = parse(
      good
        .replace('"name":"guitar"', '"name":"banjo"')
        .replace('"loops":[{"start":72.4,"end":84.1', '"loops":[{"start":400,"end":410')
        .replace('"speed":0.7,"keep_pitch"', '"speed":9,"keep_pitch"'),
    );
    expect(f).not.toBeNull();
    const back = applyPractice(f as PracticeFile, fresh(), DURATION);
    expect(back.channels.map((c) => c.name)).toEqual(PARTS);
    expect(back.speed).toBe(MAX_SPEED);
    expect(back.keptLoops).toEqual([]);
  });
});
