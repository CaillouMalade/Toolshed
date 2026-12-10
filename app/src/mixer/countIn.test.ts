// Prototype PROTO_COUNTIN (docs/ideas/COUNTIN_PROTOTYPE.md): beat-snapped loop points and a
// count-in, measured on generated songs with known beats. Nothing here is a real recording: the
// songs are made below from a seeded random generator, so every run measures the same thing.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ComponentProps } from "react";

vi.mock("./pitchCorrector.worklet.ts?worker&url", () => ({ default: "pitch-corrector.js" }));

import { AudioEngine } from "./audioEngine";
import { buildLoopChannels, countInClicks, loopFrames, loopRegion, NO_LOOP, setLoopPoint, snapToBeat, SNAP_BEAT_FRACTION, type LoopRegion } from "./practice";
import { FakeContext } from "../test/fakeAudio";
import { initialState, reducer, type AppState } from "../state";
import { PROTO_COUNTIN } from "../flags";
import { UtilitiesCard } from "../components/UtilitiesCard";

// ---------- Generated songs ----------

/** Mulberry32: a small seeded generator, so the songs are the same on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Song {
  /** Where the beats really are (the audio is made on these). */
  truth: number[];
  /** What a beat tracker reported: the truth with a little jitter (the app only ever sees these). */
  beats: number[];
  /** Steady songs: one beat, in seconds; null for a song whose tempo drifts. */
  period: number | null;
  duration: number;
}

/**
 * A song's beat grid: 70 to 170 BPM from 0.1 to 0.6 s in, steady for even seeds, drifting up or
 * down by up to 8 % over the song for odd ones; the reported beats carry up to 10 ms of jitter
 * (none on steady songs, so "a whole number of beats" can be checked against the true period).
 */
function makeGrid(seed: number, duration = 24): Song {
  const r = rng(seed);
  const bpm = 70 + r() * 100;
  const steady = seed % 2 === 0;
  const drift = steady ? 0 : (r() * 2 - 1) * 0.08;
  const truth: number[] = [];
  let t = 0.1 + r() * 0.5;
  while (t < duration - 0.05) {
    truth.push(t);
    const tempo = bpm * (1 + drift * (t / duration));
    t += 60 / tempo;
  }
  const beats = steady ? [...truth] : truth.map((b) => b + (r() * 2 - 1) * 0.01);
  return { truth, beats, period: steady ? 60 / bpm : null, duration };
}

/**
 * Mono audio for a song at `sr`: a kick on every true beat, a hi-hat between beats, a bass line
 * (a few harmonics) that changes note every two beats, released over 5 ms as a played note is, and
 * a held pad. Continuous material, so a loop seam has something to click on.
 */
function renderSong(song: Song, seed: number, sr = 44100): Float32Array {
  const r = rng(seed * 7919 + 1);
  const n = Math.round(song.duration * sr);
  const out = new Float32Array(n);
  const pad = [220, 277.18, 329.63].map((f) => f * Math.pow(2, Math.floor(r() * 5) / 12));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = 0;
    for (const f of pad) v += 0.05 * Math.sin(2 * Math.PI * f * t);
    out[i] = v;
  }
  const notes = [41.2, 43.65, 49, 55, 61.74];
  for (let k = 0; k < song.truth.length; k++) {
    const b = song.truth[k];
    const next = song.truth[k + 1] ?? song.duration;
    // Kick: 60 Hz falling to 45 Hz, 120 ms.
    for (let i = Math.round(b * sr), j = 0; i < Math.min(n, Math.round((b + 0.12) * sr)); i++, j++) {
      const u = j / sr;
      out[i] += 0.5 * Math.exp(-u * 30) * Math.sin(2 * Math.PI * (60 - 120 * u) * u);
    }
    // Hi-hat half-way to the next beat: 30 ms of decaying noise.
    const h = (b + next) / 2;
    for (let i = Math.round(h * sr), j = 0; i < Math.min(n, Math.round((h + 0.03) * sr)); i++, j++) {
      out[i] += 0.12 * Math.exp(-(j / sr) * 120) * (r() * 2 - 1);
    }
    // Bass: a new note every two beats, held to the next.
    if (k % 2 === 0) {
      const f = notes[Math.floor(r() * notes.length)];
      const end = Math.min(n, Math.round((song.truth[k + 2] ?? song.duration) * sr));
      for (let i = Math.round(b * sr), j = 0; i < end; i++, j++) {
        const u = j / sr;
        const env = Math.min(1, u / 0.005, (end - i) / (0.005 * sr)) * Math.exp(-u * 1.5);
        out[i] += 0.25 * env * (Math.sin(2 * Math.PI * f * u) + 0.5 * Math.sin(4 * Math.PI * f * u) + 0.25 * Math.sin(6 * Math.PI * f * u));
      }
    }
  }
  return out;
}

const SONGS = 30;
const LOOPS_PER_SONG = 3;

/** A loop set by ear: a start beat, 2 to 16 beats long (about 1 to 16 s), each press off by up to `spread` of a beat. */
function tappedLoops(song: Song, seed: number, spread: number) {
  const r = rng(seed * 104729 + 3);
  const out: { i: number; j: number; a: number; b: number }[] = [];
  for (let k = 0; k < LOOPS_PER_SONG; k++) {
    const len = 2 + Math.floor(r() * 15);
    const i = 1 + Math.floor(r() * (song.beats.length - len - 3));
    const j = i + len;
    const gapA = song.beats[i + 1] - song.beats[i];
    const gapB = song.beats[j + 1] - song.beats[j];
    out.push({ i, j, a: song.beats[i] + (r() * 2 - 1) * spread * gapA, b: song.beats[j] + (r() * 2 - 1) * spread * gapB });
  }
  return out;
}

/** The loop as the reducer makes it from two presses (A then B), with or without the beats to snap to. */
function loopFromPresses(a: number, b: number, duration: number, beats: readonly number[] | null): LoopRegion | null {
  let state: AppState = initialState;
  const extra = beats ? { beats } : {};
  state = reducer(state, { type: "set_loop_point", which: "a", time: a, duration, ...extra });
  state = reducer(state, { type: "set_loop_point", which: "b", time: b, duration, ...extra });
  return loopRegion(state.mixer.loop);
}

/**
 * The jump at a loop's wrap (last sample to first) over the music's own 99th-percentile step in
 * that stretch (`p99`, the v0.2 measure), and over the larger of that and the step the music itself
 * takes into A (`own`): a loop that starts on a drum hit wraps into the hit, which is in the song
 * every time it is played, loop or not.
 */
function seamRatio(copy: Float32Array, src: Float32Array, region: LoopRegion, sr: number): { p99: number; own: number } {
  const { start, length } = loopFrames(sr, region);
  const steps: number[] = [];
  for (let i = Math.max(1, start); i < Math.min(src.length, start + length); i++) steps.push(Math.abs(src[i] - src[i - 1]));
  steps.sort((x, y) => x - y);
  const p99 = steps[Math.floor(0.99 * (steps.length - 1))] || 1e-9;
  const jump = Math.abs(copy[copy.length - 1] - copy[0]);
  const into = start > 0 ? Math.abs(src[start] - src[start - 1]) : 0;
  return { p99: jump / p99, own: jump / Math.max(p99, into) };
}

function median(xs: number[]): number {
  const s = [...xs].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
}

// ---------- The flag ----------

describe("PROTO_COUNTIN", () => {
  it("is off in a normal build", () => {
    expect(PROTO_COUNTIN).toBe(false);
  });
});

// ---------- Snapping ----------

describe("snapToBeat", () => {
  const grid = [1, 1.5, 2, 2.5, 3, 3.6, 4.2];

  it("moves a point within a fifth of a beat onto the beat, and leaves one further out alone", () => {
    expect(snapToBeat(2.09, grid)).toBe(2);
    expect(snapToBeat(1.91, grid)).toBe(2);
    expect(snapToBeat(2.11, grid)).toBe(2.11); // 0.22 of a 0.5 s beat
    expect(snapToBeat(2.25, grid)).toBe(2.25); // half-way: never
  });

  it("measures the fifth in the beat the point is in, so it follows the tempo", () => {
    // Between 3 and 3.6 the beat is 0.6 s: 0.11 off is under a fifth (0.12).
    expect(snapToBeat(3.11, grid)).toBe(3);
    expect(snapToBeat(3.49, grid)).toBe(3.6);
  });

  it("snaps before the first beat and after the last by the gap at that end, and needs two beats", () => {
    expect(snapToBeat(0.95, grid)).toBe(1);
    expect(snapToBeat(0.8, grid)).toBe(0.8);
    expect(snapToBeat(4.3, grid)).toBe(4.2);
    expect(snapToBeat(2.05, [2])).toBe(2.05);
    expect(snapToBeat(2.05, [])).toBe(2.05);
  });
});

describe("Snapped loops on generated songs", () => {
  it("are a whole number of beats long, within 1 ms, at 44.1 and 48 kHz, as the engine plays them", async () => {
    vi.stubGlobal("AudioContext", FakeContext);
    let snappedLoops = 0;
    let worst = 0;
    for (let seed = 0; seed < SONGS; seed++) {
      const song = makeGrid(seed);
      const engine = await AudioEngine.create();
      engine.addStem("x", { channels: [new Float32Array(Math.round(song.duration * 44100))], sampleRate: 44100 });
      for (const { i, j, a, b } of tappedLoops(song, seed, SNAP_BEAT_FRACTION * 0.95)) {
        const region = loopFromPresses(a, b, song.duration, song.beats);
        expect(region).not.toBeNull();
        expect(region!.start).toBe(song.beats[i]);
        expect(region!.end).toBe(song.beats[j]);
        snappedLoops++;
        const beatsLong = song.beats[j] - song.beats[i];
        // What the engine really loops: its copy is a whole number of samples.
        for (const sr of [44100, 48000]) {
          const played = loopFrames(sr, region!).length / sr;
          worst = Math.max(worst, Math.abs(played - beatsLong));
          if (song.period !== null) worst = Math.max(worst, Math.abs(played - (j - i) * song.period));
        }
        // And through the engine itself (44.1 kHz fake context).
        engine.setLoop(region);
        const r = engine.loopRegion!;
        worst = Math.max(worst, Math.abs(r.end - r.start - beatsLong));
      }
      engine.dispose();
    }
    vi.unstubAllGlobals();
    console.log(`[countin] snapped loops: ${snappedLoops}, worst length error ${(worst * 1000).toFixed(4)} ms`);
    expect(snappedLoops).toBe(SONGS * LOOPS_PER_SONG);
    expect(worst).toBeLessThan(0.001);
  }, 120_000);

  it("only snap presses that were within a fifth of a beat (presses anywhere in the beat: some move, not all)", () => {
    let points = 0;
    let moved = 0;
    for (let seed = 0; seed < SONGS; seed++) {
      const song = makeGrid(seed);
      for (const { a, b } of tappedLoops(song, seed, 0.5)) {
        for (const t of [a, b]) {
          points++;
          const s = snapToBeat(t, song.beats);
          if (s !== t) {
            moved++;
            const k = song.beats.indexOf(s);
            const gap = t >= s ? song.beats[k + 1] - s : s - song.beats[k - 1];
            expect(Math.abs(t - s)).toBeLessThanOrEqual(SNAP_BEAT_FRACTION * gap + 1e-12);
          }
        }
      }
    }
    console.log(`[countin] presses anywhere in the beat: ${moved} of ${points} points snapped`);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(points);
  });

  it("do not make the loop seam click more often (the v0.2 crossfade, sample-step measure)", () => {
    const sr = 22050;
    const plain: { p99: number; own: number }[] = [];
    const asSet: { p99: number; own: number }[] = [];
    const snapped: { p99: number; own: number }[] = [];
    for (let seed = 0; seed < SONGS; seed++) {
      const song = makeGrid(seed);
      const audio = renderSong(song, seed, sr);
      for (const { a, b } of tappedLoops(song, seed, SNAP_BEAT_FRACTION * 0.95)) {
        const byEar = loopFromPresses(a, b, song.duration, null)!;
        const onBeat = loopFromPresses(a, b, song.duration, song.beats)!;
        plain.push(seamRatio(buildLoopChannels([audio], sr, byEar, 0)[0], audio, byEar, sr));
        asSet.push(seamRatio(buildLoopChannels([audio], sr, byEar)[0], audio, byEar, sr));
        snapped.push(seamRatio(buildLoopChannels([audio], sr, onBeat)[0], audio, onBeat, sr));
      }
    }
    const over = (xs: number[]) => xs.filter((x) => x > 1).length;
    const line = (name: string, xs: { p99: number; own: number }[]) => {
      const p = xs.map((x) => x.p99);
      const o = xs.map((x) => x.own);
      return `${name}: over p99 ${over(p)} of ${xs.length} (median ${median(p).toFixed(3)}), over the music's own step into A ${over(o)} (median ${median(o).toFixed(3)})`;
    };
    console.log(`[countin] seams. ${line("plain, as set", plain)}; ${line("crossfaded, as set", asSet)}; ${line("crossfaded, snapped", snapped)}`);
    expect(over(snapped.map((x) => x.own))).toBeLessThanOrEqual(over(asSet.map((x) => x.own)));
  }, 120_000);

  it("with no beats, set the loop exactly as v0.4.1 did", () => {
    for (let seed = 0; seed < SONGS; seed++) {
      const song = makeGrid(seed);
      for (const { a, b } of tappedLoops(song, seed, 0.5)) {
        const released = loopRegion(setLoopPoint(setLoopPoint(NO_LOOP, "a", a, song.duration), "b", b, song.duration));
        expect(loopFromPresses(a, b, song.duration, null)).toEqual(released);
      }
    }
  });
});

// ---------- Count-in ----------

describe("countInClicks", () => {
  it("is null without two beats, a count or a moving clock", () => {
    expect(countInClicks([1], 0, 1, 4)).toBeNull();
    expect(countInClicks([1, 2], 0, 1, 0)).toBeNull();
    expect(countInClicks([1, 2], 0, 0, 4)).toBeNull();
  });

  it("from a beat: four clicks a beat apart, the last one beat before the music", () => {
    const c = countInClicks([0, 0.5, 1, 1.5, 2, 2.5], 1, 1, 4)!;
    expect(c.clicks.map((x) => +x.toFixed(6))).toEqual([-2, -1.5, -1, -0.5]);
    expect(c.lead).toBeCloseTo(2, 9);
    expect(c.firstBeat).toBe(0);
  });

  it("from between two beats: the grid carries on, and the music comes in part-way through the last beat", () => {
    const c = countInClicks([0, 0.5, 1, 1.5, 2, 2.5], 1.2, 1, 4)!;
    expect(c.firstBeat).toBeCloseTo(0.3, 9);
    expect(c.clicks[3] + 0.5).toBeCloseTo(c.firstBeat, 9);
    expect(c.clicks.every((x) => x < 0)).toBe(true);
  });

  it("at half speed the beats are twice as far apart; past the last beat the grid goes on", () => {
    const half = countInClicks([0, 0.5, 1, 1.5, 2], 1, 0.5, 3)!;
    expect(half.clicks.map((x) => +x.toFixed(6))).toEqual([-3, -2, -1]);
    const past = countInClicks([0, 0.5, 1, 1.5, 2], 2.7, 1, 4)!;
    expect(past.firstBeat).toBeCloseTo(0.3, 9);
  });

  it("where the tracker missed beats, no click falls after the music has started", () => {
    const c = countInClicks([0, 0.5, 1, 2.5, 3], 1.05, 1, 4)!;
    expect(Math.max(...c.clicks)).toBeLessThan(0);
  });
});

describe("The count-in in the audio engine, on generated songs", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioContext", FakeContext);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function engineFor(song: Song) {
    const engine = await AudioEngine.create();
    const n = Math.round(song.duration * 44100);
    engine.addStem("drums", { channels: [new Float32Array(n)], sampleRate: 44100 });
    engine.addStem("bass", { channels: [new Float32Array(n)], sampleRate: 44100 });
    const ctx = engine.ctx as unknown as FakeContext;
    ctx.state = "running";
    ctx.currentTime = 3.21;
    engine.setBeats(song.beats);
    return { engine, ctx };
  }

  it("puts the last click one beat before the first beat of the music, every speed, on or between beats", async () => {
    let cases = 0;
    let worstOwn = 0;
    let worstGrid = 0;
    for (let seed = 0; seed < SONGS; seed++) {
      const song = makeGrid(seed);
      const r = rng(seed + 99);
      const { engine, ctx } = await engineFor(song);
      for (const rate of [0.5, 0.75, 1, 1.25, 1.5]) {
        for (const count of [3, 4]) {
          for (const between of [false, true]) {
            engine.pause();
            ctx.currentTime += 60;
            const heard = ctx.clicks.length;
            engine.setRate(rate);
            engine.setCountIn(count);
            const k = 2 + Math.floor(r() * (song.beats.length - 6));
            const from = between ? song.beats[k] + r() * 0.9 * (song.beats[k + 1] - song.beats[k]) : song.beats[k];
            await engine.seek(from);
            const start = Math.round(engine.position * 44100) / 44100;
            const pressed = ctx.currentTime;
            await engine.play();
            const music = ctx.sources[ctx.sources.length - 1].startedWith!;
            const clicks = ctx.clicks.slice(heard).map((c) => c.at);
            expect(clicks).toHaveLength(count);
            expect(clicks[0]).toBeGreaterThanOrEqual(pressed);
            expect(Math.max(...clicks)).toBeLessThan(music.when);
            // Where the first beat of the music sounds: the first reported beat at or after where it starts.
            const first = song.beats.find((b) => b >= start - 0.001)!;
            const firstAt = music.when + (first - start) / rate;
            const spacing = (clicks[count - 1] - clicks[0]) / (count - 1);
            worstOwn = Math.max(worstOwn, Math.abs(firstAt - clicks[count - 1] - spacing));
            // Against the song's own beat just before that one (the reported grid, with its jitter).
            const prev = song.beats[song.beats.indexOf(first) - 1];
            worstGrid = Math.max(worstGrid, Math.abs(firstAt - clicks[count - 1] - (first - prev) / rate));
            // The playhead waits during the count-in.
            ctx.currentTime = (clicks[0] + music.when) / 2;
            expect(Math.abs(engine.position - start)).toBeLessThan(1e-9);
            cases++;
          }
        }
      }
      engine.dispose();
    }
    console.log(
      `[countin] ${cases} count-ins: last click to first beat vs the count-in's own beat, worst ${(worstOwn * 1000).toFixed(4)} ms; ` +
        `vs the song's beat before it (jittered grid), worst ${(worstGrid * 1000).toFixed(2)} ms`,
    );
    expect(worstOwn).toBeLessThan(0.001);
    expect(worstGrid).toBeLessThan(0.001);
  }, 120_000);

  it("hands over to the metronome without a doubled or missing click", async () => {
    const song = makeGrid(4);
    const { engine, ctx } = await engineFor(song);
    engine.setCountIn(4);
    engine.setMetronome(true);
    await engine.seek(song.beats[10]);
    await engine.play();
    const music = ctx.sources[ctx.sources.length - 1].startedWith!.when;
    for (let t = ctx.currentTime; t < music + 2; t += 0.05) {
      ctx.currentTime = t;
      engine.pumpMetronome();
    }
    const at = ctx.clicks.map((c) => c.at).sort((x, y) => x - y);
    const gaps = at.slice(1).map((x, i) => x - at[i]);
    for (const g of gaps) expect(Math.abs(g - song.period!)).toBeLessThan(0.001);
    engine.dispose();
  });

  it("counts in only when play is pressed: not on a seek, a loop change or the loop going round", async () => {
    const song = makeGrid(6);
    const { engine, ctx } = await engineFor(song);
    engine.setCountIn(4);
    await engine.seek(song.beats[8]);
    await engine.play();
    const n = ctx.clicks.length;
    const t0 = ctx.currentTime;
    await engine.seek(song.beats[12]);
    engine.setLoop({ start: song.beats[12], end: song.beats[16] });
    // Each later start is at once: the seek and the loop change start the music a few ms ahead.
    expect(ctx.sources[ctx.sources.length - 1].startedWith!.when - t0).toBeLessThan(0.03);
    ctx.currentTime += 10;
    engine.pumpMetronome();
    expect(ctx.clicks).toHaveLength(n);
    engine.dispose();
  });

  it("silences the clicks still to come on pause, and skips the count-in at the volume's Off", async () => {
    const song = makeGrid(8);
    const { engine, ctx } = await engineFor(song);
    const stopped: number[] = [];
    const make = ctx.createOscillator.bind(ctx);
    ctx.createOscillator = () => {
      const osc = make();
      osc.stop = () => void stopped.push(1);
      return osc;
    };
    engine.setCountIn(4);
    await engine.play();
    const scheduled = stopped.length; // each click is made with its own stop time
    engine.pause();
    expect(stopped.length - scheduled).toBe(4);
    engine.setMetronomeVolume(-30);
    const before = ctx.clicks.length;
    ctx.currentTime += 1;
    const pressed = ctx.currentTime;
    await engine.play();
    expect(ctx.clicks).toHaveLength(before);
    expect(ctx.sources[ctx.sources.length - 1].startedWith!.when - pressed).toBeLessThan(0.03);
    engine.dispose();
  });

  it("off (never set, or 0): play starts at once with no clicks, as in v0.4.1", async () => {
    for (const set of [null, 0]) {
      const song = makeGrid(2);
      const { engine, ctx } = await engineFor(song);
      if (set !== null) engine.setCountIn(set);
      await engine.seek(song.beats[5] + 0.1);
      const pressed = ctx.currentTime;
      await engine.play();
      expect(ctx.clicks).toHaveLength(0);
      const started = ctx.sources[ctx.sources.length - 1].startedWith!;
      expect(started.when).toBeCloseTo(Math.ceil((pressed + 0.025) * 44100 - 1e-6) / 44100, 9);
      engine.dispose();
    }
  });
});

describe("The Count-in box", () => {
  const mixer = { keepPitch: true, transpose: 0, metronome: false, metronomeDb: 0 };
  const card = (props: Partial<ComponentProps<typeof UtilitiesCard>>) =>
    renderToStaticMarkup(createElement(UtilitiesCard, { mixer, dispatch: () => {}, pitchCorrectionAvailable: true, hasBeats: true, playing: false, onListen: () => {}, ...props }));

  it("is there, with no caption, when the prototype passes it and the track has beats", () => {
    const html = card({ countIn: { on: false, set: () => {} } });
    expect(html).toMatch(/<input type="checkbox"\/>Count-in<\/label>/);
  });

  it("is not there without beats, or without the prototype", () => {
    expect(card({ countIn: { on: true, set: () => {} }, hasBeats: false })).not.toMatch(/count-in/i);
    expect(card({})).not.toMatch(/count-in/i);
  });
});
