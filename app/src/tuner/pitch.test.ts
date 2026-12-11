import { describe, expect, it } from "vitest";
import {
  analysisSizes,
  BASS_MIN_HZ,
  detectPitch,
  harmonicFactor,
  HOP_SECONDS,
  HUM_BLOCKS,
  HumWatch,
  hzToMidi,
  mainsNotches,
  mainsOf,
  midiToHz,
  noteName,
  PitchTracker,
  removeMains,
  rms,
  TRACKER_DEFAULTS,
  yin,
  type PitchEstimate,
  type TunerReading,
} from "./pitch";
import { hum, karplusStrong, mix, overlap, pinkNoise, pluck, sine, whiteNoise, withNoise } from "./tones";

const SR = 48000;
const { block: BLOCK, buffer: BUFFER } = analysisSizes(SR);

/** The detector on the recent sound ending at `t` seconds, as the app reads it. */
function at(x: Float32Array, t: number, sr = SR): PitchEstimate | null {
  const { block, buffer } = analysisSizes(sr);
  const end = Math.round(t * sr);
  return detectPitch(x.subarray(end - buffer, end), sr, block);
}

const centsOff = (hz: number, midi: number) => (hzToMidi(hz) - midi) * 100;

/** The app's loop over a whole signal: one reading per hop, with its time. */
function track(x: Float32Array, sr = SR): { t: number; r: TunerReading | null }[] {
  const { block, buffer } = analysisSizes(sr);
  const hop = Math.round(HOP_SECONDS * sr);
  const padded = new Float32Array(buffer + x.length);
  padded.set(x, buffer);
  const tracker = new PitchTracker();
  const out: { t: number; r: TunerReading | null }[] = [];
  for (let end = buffer + hop; end <= padded.length; end += hop) {
    const buf = padded.subarray(end - buffer, end);
    const t = (end - buffer) / sr;
    out.push({ t, r: tracker.push(detectPitch(buf, sr, block), rms(buf.subarray(buffer - block)), t) });
  }
  return out;
}

describe("notes and frequencies (A4 = 440 Hz)", () => {
  it("names the notes of a bass and a guitar, with the octave", () => {
    expect(hzToMidi(440)).toBeCloseTo(69, 10);
    expect(midiToHz(28)).toBeCloseTo(41.2034, 3); // a bass's low E1
    expect(midiToHz(40)).toBeCloseTo(82.4069, 3); // a guitar's low E2
    expect(noteName(28)).toEqual({ name: "E", octave: 1 });
    expect(noteName(64)).toEqual({ name: "E", octave: 4 });
    expect(noteName(61)).toEqual({ name: "C♯", octave: 4 });
    expect(noteName(60)).toEqual({ name: "C", octave: 4 });
    expect(noteName(59)).toEqual({ name: "B", octave: 3 });
  });

  it("reads 85 ms blocks at the usual rates (two periods of E1 need 49 ms)", () => {
    expect(analysisSizes(48000)).toEqual({ block: 4096, buffer: 8192 });
    expect(analysisSizes(44100)).toEqual({ block: 4096, buffer: 8192 });
    expect(analysisSizes(96000)).toEqual({ block: 8192, buffer: 16384 });
    expect((2 * SR) / midiToHz(28)).toBeLessThan(BLOCK);
  });
});

describe("pitch detection on generated tones", () => {
  it("finds sines from a bass's low E1 to the top of a guitar's neck within a cent", () => {
    for (const midi of [28, 33, 40, 45, 52, 64, 76, 88]) {
      const hz = midiToHz(midi + 0.07);
      const est = yin(sine(hz, SR, 0.2).subarray(0, BLOCK), SR)!;
      expect(Math.abs(centsOff(est.hz, midi + 0.07))).toBeLessThan(midi < 80 ? 0.1 : 1);
      expect(est.clarity).toBeGreaterThan(0.99);
    }
  });

  it("reads a stiff bass string's fundamental, where plain YIN reads its sharp upper partials", () => {
    // A bass's wound low E: partials stretched by B = 3e-4. YIN alone lands 3 to 8 cents sharp,
    // drifting as the partials die; the low-passed second pass stays within about a cent.
    const x = pluck(midiToHz(28), SR, 1.6, { inharmonicity: 3e-4 });
    for (const t of [0.3, 0.7, 1.1, 1.5]) {
      const end = Math.round(t * SR);
      const plain = yin(x.subarray(end - BLOCK, end), SR)!;
      expect(centsOff(plain.hz, 28)).toBeGreaterThan(2);
      expect(Math.abs(centsOff(at(x, t)!.hz, 28))).toBeLessThan(1.5);
    }
  });

  it("keeps the octave of a bass with a weak fundamental (a small speaker or a bridge pickup)", () => {
    for (const midi of [28, 33, 38, 43]) {
      const x = withNoise(pluck(midiToHz(midi), SR, 1, { inharmonicity: 2e-4, fundamental: 0.2, pluckAt: 0.12 }), 30);
      for (const t of [0.3, 0.6, 0.9]) expect(Math.abs(centsOff(at(x, t)!.hz, midi))).toBeLessThan(2);
    }
  });

  it("hears Karplus-Strong strings at 44.1 kHz too", () => {
    for (const midi of [28, 40, 55, 64]) {
      const x = karplusStrong(midiToHz(midi - 0.2), 44100, 0.8, midi);
      expect(Math.abs(centsOff(at(x, 0.5, 44100)!.hz, midi - 0.2))).toBeLessThan(1);
    }
  });

  it("names the new string, not the third note two strings make together", () => {
    // D3 still ringing as G3 is plucked: together they repeat at G1, and YIN rightly finds that.
    const d3 = pluck(midiToHz(50), SR, 2.5, { inharmonicity: 5e-5, seed: 1 });
    const g3 = pluck(midiToHz(55), SR, 1.3, { inharmonicity: 4e-5, seed: 2 });
    const x = overlap([d3, g3], SR, 1.2);
    const end = Math.round(1.35 * SR);
    const plain = yin(x.subarray(end - BLOCK, end), SR)!;
    expect(Math.round(hzToMidi(plain.hz))).toBe(31); // G1
    expect(harmonicFactor(x.subarray(end - BUFFER, end), SR, plain.hz)).toBe(4);
    expect(Math.round(hzToMidi(at(x, 1.35)!.hz))).toBe(55);
    // One string alone is left as it is.
    const alone = d3.subarray(Math.round(0.5 * SR) - BUFFER, Math.round(0.5 * SR));
    expect(harmonicFactor(alone, SR, midiToHz(50))).toBe(1);
  });

  it("names the new string when the two repeat below the range", () => {
    // D2 and G2 repeat at G0, under the lowest note, so YIN finds G1; D2 sits at 1.5 times that.
    // Weak fundamentals, as a bass through a small microphone.
    const d2 = pluck(midiToHz(38), SR, 2.5, { inharmonicity: 1e-4, fundamental: 0.1, seed: 1 });
    const g2 = pluck(midiToHz(43), SR, 1.3, { inharmonicity: 1e-4, fundamental: 0.1, seed: 2 });
    const x = overlap([d2, g2], SR, 1.2);
    const end = Math.round(1.5 * SR);
    const plain = yin(x.subarray(end - BLOCK, end), SR)!;
    expect(Math.round(hzToMidi(plain.hz))).toBe(31); // G1
    expect(harmonicFactor(x.subarray(end - BUFFER, end), SR, plain.hz)).toBe(2);
    expect(Math.round(hzToMidi(at(x, 1.5)!.hz))).toBe(43);
  });

  it("leaves a single note with a missing fundamental alone (its 3rd, 5th and 7th are there)", () => {
    const x = pluck(midiToHz(28), SR, 1, { inharmonicity: 1e-4, fundamental: 0.01, pluckAt: 0.12 });
    const end = Math.round(0.5 * SR);
    expect(harmonicFactor(x.subarray(end - BUFFER, end), SR, midiToHz(28))).toBe(1);
    expect(Math.round(hzToMidi(at(x, 0.5)!.hz))).toBe(28);
  });

  it("does not take a decaying note's 2nd and 3rd harmonics for two strings a fifth apart", () => {
    // Late in this string's decay its fundamental is 18 dB under the 3rd harmonic and the
    // 5th and up have died: harmonics 2, 3 and 4 alone, which a 2:3 pair would also give.
    const hz = midiToHz(64 - 0.3);
    const x = karplusStrong(hz, SR, 3, 221);
    const end = Math.round(1.0 * SR);
    expect(harmonicFactor(x.subarray(end - BUFFER, end), SR, hz)).toBe(1);
    expect(Math.round(hzToMidi(at(x, 1.0)!.hz))).toBe(64);
  });

  it("finds nothing clear in silence or noise", () => {
    const quiet = at(new Float32Array(SR), 0.5);
    expect(quiet === null || quiet.clarity < TRACKER_DEFAULTS.minClarity).toBe(true);
    const noise = withNoise(new Float32Array(SR), 0, 3);
    const est = at(noise, 0.5);
    expect(est === null || est.clarity < TRACKER_DEFAULTS.minClarity).toBe(true);
  });
});

describe("the tracker: steady readings", () => {
  const est = (midi: number, clarity = 0.98): PitchEstimate => ({ hz: midiToHz(midi), clarity });
  const feed = (tracker: PitchTracker, items: (PitchEstimate | null)[], from = 0) =>
    items.map((e, i) => tracker.push(e, 0.1, from + i * HOP_SECONDS));

  it("shows a note after two clear blocks, then holds whole cents through small wobbles", () => {
    const t = new PitchTracker();
    const [first, second] = feed(t, [est(40.123), est(40.12)]);
    expect(first).toBeNull();
    expect(second).toMatchObject({ name: "E", octave: 2, cents: 12, inTune: false, held: false });
    // The frequency heard: the note and its cents before they are rounded (the block that showed it).
    expect(second!.hz).toBeCloseTo(midiToHz(40.12), 2);
    const wobble = feed(t, Array.from({ length: 30 }, (_, i) => est(40.12 + (i % 2 ? 0.004 : -0.004))), 0.1);
    expect(new Set(wobble.map((r) => r!.cents))).toEqual(new Set([12]));
  });

  it("ignores a single block an octave off and a mix that reads as another note for a moment", () => {
    const t = new PitchTracker();
    feed(t, [est(45), est(45), est(45)]);
    expect(feed(t, [est(33)], 0.2)[0]!.name).toBe("A"); // one block an octave down
    expect(feed(t, [est(33, 0.8), est(33, 0.8), est(33, 0.8)], 0.3).every((r) => r!.midi === 45)).toBe(true); // not clear enough to switch
    const [a, b] = feed(t, [est(50), est(50)], 0.5);
    expect(a!.midi).toBe(45);
    expect(b!.midi).toBe(50); // a clear new note, twice
  });

  it("says in tune within 5 cents, and stays in tune until past 7", () => {
    const t = new PitchTracker({ smoothing: 1, medianOf: 1 });
    expect(feed(t, [est(40.05), est(40.05)])[1]!.inTune).toBe(true);
    expect(feed(t, [est(40.068)], 0.1)[0]).toMatchObject({ cents: 7, inTune: true });
    expect(feed(t, [est(40.08)], 0.2)[0]).toMatchObject({ cents: 8, inTune: false });
    expect(feed(t, [est(40.06)], 0.3)[0]).toMatchObject({ cents: 6, inTune: false });
    expect(feed(t, [est(40.03)], 0.4)[0]).toMatchObject({ cents: 3, inTune: true });
  });

  it("holds the last reading for 1.5 s after the sound stops, then clears", () => {
    const t = new PitchTracker();
    feed(t, [est(43), est(43)]);
    expect(t.push(null, 0, 1.0)).toMatchObject({ midi: 43, held: true });
    expect(t.push(est(43), 0.0001, 1.4)).toMatchObject({ held: true }); // too quiet to count
    expect(t.push(null, 0, 1.7)).toBeNull();
  });
});

describe("the app's loop on generated playing", () => {
  it("tunes a guitar string by string: each note in order, none in between, each within 200 ms", () => {
    const strings = [40, 45, 50, 55, 59, 64];
    const detune = [-22, 9, -4, 17, -13, 3];
    const gap = 1.2;
    const parts = strings.map((m, k) => {
      const p = pluck(midiToHz(m + detune[k] / 100), SR, gap + 1, { inharmonicity: 5e-5, seed: k + 1 });
      if (k < strings.length - 1) for (let i = Math.round(gap * SR); i < p.length; i++) p[i] = 0; // muted as the next is plucked
      return p;
    });
    const readings = track(overlap([new Float32Array(1), ...parts], SR, gap));
    const shown: number[] = [];
    for (const { r } of readings) if (r && shown[shown.length - 1] !== r.midi) shown.push(r.midi);
    expect(shown).toEqual(strings);
    strings.forEach((m, k) => {
      const onset = gap * (k + 1);
      const first = readings.find(({ t, r }) => t >= onset && r?.midi === m)!;
      expect(first.t - onset).toBeLessThanOrEqual(0.2);
      // A second later: within a cent of the detune.
      const later = readings.find(({ t }) => t >= onset + 0.8)!;
      expect(Math.abs(later.r!.cents - detune[k])).toBeLessThanOrEqual(1);
    });
  });

  it("reads a bass's low E1, 30 cents flat, within 2 cents in 200 ms and 1 cent in 300 ms, and keeps it steady", () => {
    const x = new Float32Array(Math.round(3 * SR));
    x.set(pluck(midiToHz(28 - 0.3), SR, 2.5, { inharmonicity: 3e-4, fundamental: 0.3 }), Math.round(0.5 * SR));
    const readings = track(withNoise(x, 40));
    const within = (c: number) => readings.find(({ t, r }) => t >= 0.5 && r?.midi === 28 && Math.abs(r.cents + 30) <= c)!.t - 0.5;
    expect(within(2)).toBeLessThanOrEqual(0.2);
    expect(within(1)).toBeLessThanOrEqual(0.3);
    const sustain = readings.filter(({ t }) => t >= 1 && t <= 2.5);
    expect(sustain.every(({ r }) => r?.midi === 28 && Math.abs(r.cents + 30) <= 1)).toBe(true);
    expect(readings.every(({ r }) => r === null || r.midi === 28)).toBe(true);
  });
});

// ---------- proto-tuner (2026-12-09): the harder cases of scripts/tuner-stress.mjs ----------

describe("harder sound (proto-tuner)", () => {
  /** A tone placed after `lead` seconds of nothing. */
  const after = (x: Float32Array, lead: number, total: number) => {
    const out = new Float32Array(Math.round(total * SR));
    out.set(x.subarray(0, out.length - Math.round(lead * SR)), Math.round(lead * SR));
    return out;
  };

  it("reads a 5-string bass's low B0 (30.9 Hz), stiff, within 3 cents, with the Bass tuning's floor", () => {
    const bass = (x: Float32Array, t: number) => {
      const end = Math.round(t * SR);
      return detectPitch(x.subarray(end - BUFFER, end), SR, BLOCK, undefined, undefined, BASS_MIN_HZ);
    };
    for (const cents of [-40, 0, 25]) {
      const x = pluck(midiToHz(23 + cents / 100), SR, 2, { inharmonicity: 6e-4, pluckAt: 0.15 });
      for (const t of [0.4, 0.9, 1.5]) expect(Math.abs(centsOff(bass(x, t)!.hz, 23 + cents / 100))).toBeLessThan(3);
      // Chromatic and the guitar tunings stop at 38 Hz: B0 is not read there.
      const plain = at(x, 0.9);
      expect(plain === null || Math.round(hzToMidi(plain.hz)) !== 23).toBe(true);
    }
  });

  it("is not pulled sharp by room noise (E1 read 27 cents sharp at 20 dB before)", () => {
    const x = pluck(midiToHz(28 + 0.15), SR, 3, { inharmonicity: 3e-4, seed: 5 });
    const noisy = mix(x, whiteNoise(SR, 3, rms(x.subarray(0, SR)) * 0.1, 9));
    for (const t of [1, 1.5, 2, 2.5]) expect(Math.abs(centsOff(at(noisy, t)!.hz, 28.15))).toBeLessThan(3);
  });

  it("does not drop an octave in bass-heavy room noise (E2 showed E1 in pink noise at 6 dB)", () => {
    // Two plucks that showed the octave below for 53 and 8 frames before the fallback's check.
    for (const [midi, seed] of [
      [40, 6],
      [50, 9],
    ]) {
      const x = after(pluck(midiToHz(midi + 0.15), SR, 3, { inharmonicity: 1e-4, seed }), 0.5, 3.5);
      const level = rms(x.subarray(Math.round(0.5 * SR), Math.round(1.5 * SR))) * 10 ** (-6 / 20);
      const readings = track(mix(x, pinkNoise(SR, 3.5, level, seed + 50)));
      expect(readings.some(({ r }) => r?.midi === midi)).toBe(true);
      expect(readings.filter(({ r }) => r && r.midi !== midi)).toEqual([]);
    }
  });

  it("shows a bass picked hard by the bridge in 200 ms, within 3 cents", () => {
    for (const midi of [28, 38]) {
      const readings = track(after(pluck(midiToHz(midi), SR, 2, { inharmonicity: 2e-4, pluckAt: 0.05, rolloff: 0.5 }), 0.5, 2.5));
      const first = readings.find(({ t, r }) => t >= 0.5 && r?.midi === midi)!;
      expect(first.t - 0.5).toBeLessThanOrEqual(0.2);
      expect(readings.filter(({ t }) => t >= 1).every(({ r }) => r?.midi === midi && Math.abs(r.cents) <= 3)).toBe(true);
    }
  });

  it("takes 50 and 60 Hz for hum, not a note: nothing shown in a humming room", () => {
    expect([mainsOf(50), mainsOf(50.3), mainsOf(59.7), mainsOf(midiToHz(31)), mainsOf(midiToHz(33)), mainsOf(midiToHz(35))]).toEqual([50, 50, 60, null, null, null]);
    for (const mains of [50, 60]) {
      const h = hum(mains, SR, 2, 0.05);
      expect(track(h).every(({ r }) => r === null)).toBe(true);
    }
  });

  it("names the hum after a third of a second of it alone, and never for a note", () => {
    const watch = new HumWatch();
    const est = (hz: number) => ({ hz, clarity: 0.97 });
    for (let i = 1; i < HUM_BLOCKS; i++) expect(watch.push(est(60.02), 0.01)).toBeNull();
    expect(watch.push(est(60.02), 0.01)).toBe(60);
    expect(watch.heard).toBe(60);
    expect(watch.push(est(50), 0.01)).toBeNull(); // once, for the session
    const notes = new HumWatch();
    for (let i = 0; i < 60; i++) notes.push(est(midiToHz(28 + (i % 3) * 5)), 0.01);
    expect(notes.heard).toBeNull();
    const quiet = new HumWatch();
    for (let i = 0; i < 60; i++) quiet.push(est(50), 0.0005); // under the tracker's level
    expect(quiet.heard).toBeNull();
    expect(mainsNotches(50).map((n) => n.hz)).toEqual([50, 100, 150, 200]);
  });

  it("reads E1 through the notches under hum 12 dB below it", () => {
    const x = after(pluck(midiToHz(28 - 0.2), SR, 3, { inharmonicity: 3e-4 }), 0.5, 3.5);
    const h = hum(50, SR, 3.5, 1);
    const k = (rms(x.subarray(Math.round(0.5 * SR), Math.round(1.5 * SR))) * 10 ** (-12 / 20)) / rms(h);
    const noisy = mix(x, h.map((v) => v * k));
    const notched = Float32Array.from(noisy);
    removeMains(notched, SR, 50);
    const plain = track(noisy).filter(({ t }) => t >= 1 && t <= 2.5);
    const clean = track(notched).filter(({ t }) => t >= 1 && t <= 2.5);
    expect(plain.some(({ r }) => r?.midi !== 28 || Math.abs(r.cents + 20) > 3)).toBe(true); // what the notches are for
    expect(clean.every(({ r }) => r?.midi === 28 && Math.abs(r.cents + 20) <= 3)).toBe(true);
  });
});
