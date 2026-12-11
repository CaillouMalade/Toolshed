import { describe, expect, it } from "vitest";
import { hzToMidi } from "./pitch";
import { ATTACK_SECONDS, chromaticOctave, GUARD_MS, readOctave, ReferencePlayer, referenceHz, referencePartials, RELEASE_SECONDS, scheduleTone, TONE_LEVEL, TONE_SECONDS } from "./reference";

/** A fake Web Audio graph that records what is scheduled. */
function fakeAudio() {
  const made: { oscillators: FakeOsc[]; gains: FakeGain[] } = { oscillators: [], gains: [] };
  const ctx = {
    currentTime: 10,
    state: "running" as AudioContextState,
    destination: { name: "speakers" },
    resumed: 0,
    suspended: 0,
    resume() {
      this.resumed++;
      this.state = "running";
      return Promise.resolve();
    },
    suspend() {
      this.suspended++;
      this.state = "suspended";
      return Promise.resolve();
    },
    createOscillator() {
      const o = new FakeOsc();
      made.oscillators.push(o);
      return o;
    },
    createGain() {
      const g = new FakeGain();
      made.gains.push(g);
      return g;
    },
  };
  return { ctx, made };
}

class FakeParam {
  value = 0;
  events: [string, number, number][] = [];
  setValueAtTime(v: number, t: number) {
    this.events.push(["set", v, t]);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.events.push(["linear", v, t]);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.events.push(["exp", v, t]);
  }
  cancelScheduledValues(t: number) {
    this.events.push(["cancel", 0, t]);
  }
}
class FakeGain {
  gain = new FakeParam();
  to: unknown[] = [];
  connect(n: unknown) {
    this.to.push(n);
  }
}
class FakeOsc {
  type = "";
  frequency = new FakeParam();
  started: number | null = null;
  stops: number[] = [];
  onended: (() => void) | null = null;
  connect() {}
  start(t: number) {
    this.started = t;
  }
  stop(t: number) {
    this.stops.push(t);
  }
}

describe("reference pitches", () => {
  it("are A = 440 Hz and equal temperament, the tuner's own reference", () => {
    expect(referenceHz(69)).toBe(440);
    expect(referenceHz(40)).toBeCloseTo(82.407, 3); // E2
    expect(referenceHz(28)).toBeCloseTo(41.203, 3); // E1
    expect(referenceHz(36)).toBeCloseTo(65.406, 3); // C2, open C's low string
    expect(hzToMidi(referenceHz(62))).toBeCloseTo(62, 9);
  });

  it("are whole harmonics of the note, more of them for a low note, quieter as they go up, adding up to the tone's level", () => {
    const e1 = referencePartials(28);
    const e4 = referencePartials(64);
    expect(e1.length).toBeGreaterThan(e4.length);
    for (const set of [e1, e4, referencePartials(84)]) {
      const f = set[0].hz;
      set.forEach((p, i) => expect(p.hz / f).toBeCloseTo(i + 1, 9)); // exact, unstretched
      set.forEach((p, i) => i > 0 && expect(p.level).toBeLessThan(set[i - 1].level));
      set.forEach((p, i) => i > 0 && expect(p.end).toBeLessThan(set[i - 1].end)); // higher die sooner
      expect(set.reduce((s, p) => s + p.level, 0)).toBeCloseTo(1, 9);
      expect(set.every((p) => p.hz <= 6000)).toBe(true);
    }
  });

  it("gives an octave's twelve notes, C first", () => {
    expect(chromaticOctave(4)).toEqual([60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71]);
    expect(chromaticOctave(2)[4]).toBe(40); // E2
    expect(readOctave()).toBe(4); // no storage in the tests: the default
  });
});

describe("a scheduled tone", () => {
  it("rises in a few ms, falls away over about two seconds and ends at silence: no jump anywhere", () => {
    const { ctx, made } = fakeAudio();
    const t0 = 1;
    const { oscillators, out } = scheduleTone(ctx as unknown as AudioContext, ctx.destination as unknown as AudioNode, 40, t0);
    expect(oscillators).toHaveLength(referencePartials(40).length);
    expect(oscillators.map((o) => (o as unknown as FakeOsc).frequency.value)).toEqual(referencePartials(40).map((p) => p.hz));
    expect(oscillators.every((o) => (o as unknown as FakeOsc).type === "sine" && (o as unknown as FakeOsc).started === t0)).toBe(true);
    expect(oscillators.every((o) => (o as unknown as FakeOsc).stops[0] > t0 + TONE_SECONDS)).toBe(true); // after the gain is at 0
    const env = made.gains[1].gain.events;
    expect(env[0]).toEqual(["set", 0, t0]);
    expect(env[1]).toEqual(["linear", TONE_LEVEL, t0 + ATTACK_SECONDS]);
    expect(env[2][0]).toBe("exp");
    expect(env.at(-1)).toEqual(["linear", 0, t0 + TONE_SECONDS]);
    expect(TONE_LEVEL).toBeLessThanOrEqual(0.3);
    expect((out as unknown as FakeGain).to).toEqual([ctx.destination]);
  });
});

describe("the reference player", () => {
  const setup = () => {
    const audio = fakeAudio();
    let now = 1000;
    let made = 0;
    const player = new ReferencePlayer({
      createContext: () => {
        made++;
        return audio.ctx as unknown as AudioContext;
      },
      now: () => now,
    });
    const heard: (number | null)[] = [];
    player.subscribe(() => heard.push(player.playing()));
    return { player, audio, heard, made: () => made, advance: (ms: number) => (now += ms) };
  };
  const outGain = (audio: ReturnType<typeof fakeAudio>, voice: number) => audio.made.gains[voice * (2 + referencePartials(40).length)];

  it("plays a note on a click and stops it on a second click, fading out, never cut", () => {
    const { player, audio, heard } = setup();
    player.toggle(40);
    expect(player.playing()).toBe(40);
    player.toggle(40);
    expect(player.playing()).toBeNull();
    expect(heard).toEqual([40, null]);
    const out = outGain(audio, 0).gain.events;
    // From where it is (1), down to 0 over the release: a ramp, not a jump.
    expect(out.slice(-3)).toEqual([
      ["cancel", 0, 10],
      ["set", 1, 10],
      ["linear", 0, 10 + RELEASE_SECONDS],
    ]);
    // Every oscillator is stopped after the fade.
    expect(audio.made.oscillators.every((o) => o.stops.at(-1)! >= 10 + RELEASE_SECONDS)).toBe(true);
  });

  it("replaces one note with another, one at a time, in one audio context", () => {
    const { player, heard, made } = setup();
    player.toggle(40);
    player.toggle(45);
    expect(player.playing()).toBe(45);
    expect(heard).toEqual([40, 45]);
    expect(made()).toBe(1);
  });

  it("forgets the note when it has died away, and only the current one", () => {
    const { player, audio, heard } = setup();
    player.toggle(40);
    const first = audio.made.oscillators[0];
    player.toggle(45);
    first.onended?.(); // the first tone's end, after it was replaced: nothing changes
    expect(first.onended).toBeNull();
    expect(player.playing()).toBe(45);
    const second = audio.made.oscillators.find((o) => o.frequency.value === referenceHz(45))!;
    second.onended?.();
    expect(player.playing()).toBeNull();
    expect(heard).toEqual([40, 45, null]);
  });

  it("is 'sounding' while a tone plays and for a moment after, so the tuner ignores the microphone", () => {
    const { player, audio, advance } = setup();
    expect(player.sounding()).toBe(false);
    player.toggle(40);
    expect(player.sounding()).toBe(true);
    advance(5000);
    expect(player.sounding()).toBe(true); // still playing until the tone says it ended
    audio.made.oscillators[0].onended?.();
    expect(player.sounding()).toBe(true);
    advance(GUARD_MS - 1);
    expect(player.sounding()).toBe(true);
    advance(2);
    expect(player.sounding()).toBe(false);
    // Stopped early: the fade, then the guard.
    player.toggle(45);
    player.stop();
    advance(RELEASE_SECONDS * 1000 + GUARD_MS - 1);
    expect(player.sounding()).toBe(true);
    advance(2);
    expect(player.sounding()).toBe(false);
  });

  it("resumes a suspended context on a click, and suspends it when the app goes out of sight", () => {
    const { player, audio } = setup();
    player.toggle(40);
    player.sleep();
    expect(player.playing()).toBeNull();
    expect(audio.ctx.suspended).toBe(1);
    player.toggle(45);
    expect(audio.ctx.resumed).toBe(1);
  });

  it("does nothing, and breaks nothing, without Web Audio", () => {
    const player = new ReferencePlayer({
      createContext: () => {
        throw new Error("no AudioContext");
      },
      now: () => 0,
    });
    expect(() => player.toggle(40)).not.toThrow();
    expect(player.playing()).toBeNull();
    expect(() => player.stop()).not.toThrow();
  });
});
