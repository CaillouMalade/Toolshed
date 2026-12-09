#!/usr/bin/env node
// Measures the tuner on generated tones, the way the app runs it: one block every HOP_SECONDS
// through the detector and the PitchTracker, at 44.1 and 48 kHz. No audio files, no browser.
//
//   node scripts/tuner-measure.mjs [--detector yin2|yin|mpm] [--quick] [--json out.json] [--min-hz 29]
//
// Reports, per kind of tone and register: how long after the pluck the reading is right and
// stays right (the note, and within 2 cents), its bias and worst error over the next 1.5 s, how
// much the shown whole cents move (jitter), how often the in-tune state flips, frames showing a
// wrong note, and string-by-string tuning runs (one string after another, the last one still
// ringing) for notes that flicker between strings. One process, small memory.

import { writeFileSync } from "node:fs";
import { analysisSizes, detectPitch, harmonicFactor, HOP_SECONDS, hzToMidi, midiToHz, mpm, PitchTracker, rms, yin } from "../src/tuner/pitch.ts";
import { karplusStrong, overlap, pluck, sine, withNoise } from "../src/tuner/tones.ts";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const detectorName = flag("--detector") ?? "yin2";
const quick = args.includes("--quick");
const jsonOut = flag("--json");
const only = flag("--only"); // "plucks" or "strings": one part of the report
const timbreOnly = flag("--timbre"); // one kind of tone, e.g. karplus-strong
const threshold = flag("--threshold") ? Number(flag("--threshold")) : undefined;
const trackerOptions = flag("--tracker") ? JSON.parse(flag("--tracker")) : {};
const minHz = flag("--min-hz") ? Number(flag("--min-hz")) : undefined; // 29: the Bass tuning's floor

const DETECTORS = {
  yin2: (buf, sr, block) => detectPitch(buf, sr, block, undefined, threshold, minHz),
  yin: (buf, sr, block) => yin(buf.subarray(buf.length - block), sr, threshold, minHz),
  mpm: (buf, sr, block) => mpm(buf.subarray(buf.length - block), sr),
};
const detect = DETECTORS[detectorName];
if (!detect) throw new Error(`unknown detector ${detectorName}`);

// Strings with a stiffness (inharmonicity B) in the range worked out for them from gauge and
// tension: a bass's wound low strings are the stiffest.
const BASS = [
  { midi: 28, B: 3e-4, label: "bass E1" },
  { midi: 33, B: 2e-4, label: "bass A1" },
  { midi: 38, B: 1.5e-4, label: "bass D2" },
  { midi: 43, B: 1e-4, label: "bass G2" },
];
const GUITAR = [
  { midi: 40, B: 1e-4, label: "guitar E2" },
  { midi: 45, B: 8e-5, label: "guitar A2" },
  { midi: 50, B: 5e-5, label: "guitar D3" },
  { midi: 55, B: 4e-5, label: "guitar G3" },
  { midi: 59, B: 2e-5, label: "guitar B3" },
  { midi: 64, B: 1.5e-5, label: "guitar E4" },
];
const HIGH = [
  { midi: 76, B: 1.5e-5, label: "12th fret E5" },
  { midi: 81, B: 1.5e-5, label: "17th fret A5" },
];
const STRINGS = [...BASS, ...GUITAR, ...HIGH];

const TIMBRES = {
  sine: (hz, sr, s) => sine(hz, sr, s, 0.3),
  pluck: (hz, sr, s, str, seed) => pluck(hz, sr, s, { inharmonicity: str.B, seed }),
  // A bass through a small speaker or a bridge pickup: little fundamental.
  "pluck, weak fundamental": (hz, sr, s, str, seed) => pluck(hz, sr, s, { inharmonicity: str.B, fundamental: 0.2, pluckAt: 0.12, seed }),
  "karplus-strong": (hz, sr, s, _str, seed) => karplusStrong(hz, sr, s, seed),
};

const DETUNES = quick ? [-30, 0, 7] : [-45, -30, -8, -3, 0, 4, 15, 35];
const NOISES = quick ? [null] : [null, 30, 20];
const RATES = quick ? [48000] : [48000, 44100];

const ONSET = 0.5;
const SOUND = 3.0;
const TAIL = 2.0;

/** Runs the app's loop over a signal; returns one row per block: { t, reading, ms }. */
function run(signal, sr) {
  const { block, buffer } = analysisSizes(sr);
  const hop = Math.round(HOP_SECONDS * sr);
  const tracker = new PitchTracker(trackerOptions);
  const frames = [];
  const padded = new Float32Array(buffer + signal.length);
  padded.set(signal, buffer);
  for (let end = buffer + hop; end <= padded.length; end += hop) {
    const buf = padded.subarray(end - buffer, end);
    const t0 = performance.now();
    const est = detect(buf, sr, block);
    const level = rms(buf.subarray(buffer - block));
    const reading = tracker.push(est, level, (end - buffer) / sr);
    const frame = { t: (end - buffer) / sr, reading, ms: performance.now() - t0, raw: est };
    if (args.includes("--debug")) {
      const blk = buf.subarray(buffer - block);
      frame.first = yin(blk, sr);
      frame.factor = frame.first ? harmonicFactor(buf, sr, frame.first.hz) : null;
      frame.level = level;
    }
    frames.push(frame);
  }
  return frames;
}

function stats(xs) {
  if (xs.length === 0) return { mean: NaN, sd: NaN };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return { mean, sd };
}

function onePluck(str, timbre, detune, noise, sr, seed) {
  const truthMidi = str.midi; // detunes stay within half a semitone
  const hz = midiToHz(str.midi + detune / 100);
  const tone = TIMBRES[timbre](hz, sr, SOUND, str, seed);
  let signal = new Float32Array(Math.round((ONSET + SOUND + TAIL) * sr));
  signal.set(tone, Math.round(ONSET * sr));
  if (noise !== null) {
    // Noise at `noise` dB under the tone's level, everywhere (also before and after it).
    const noisy = withNoise(tone, noise, seed + 99);
    let s = 0;
    for (let i = 0; i < tone.length; i++) s += (noisy[i] - tone[i]) ** 2;
    const level = Math.sqrt(s / tone.length);
    const floor = withNoise(new Float32Array(signal.length).fill(0), 0, seed + 7); // unit-free; rescaled below
    let f2 = 0;
    for (let i = 0; i < floor.length; i++) f2 += floor[i] ** 2;
    const k = f2 > 0 ? level / Math.sqrt(f2 / floor.length) : 0;
    signal = signal.map((v, i) => v + k * floor[i]);
  }
  const frames = run(signal, sr);
  const end = ONSET + 2.0;
  // Settled: from this frame to `end`, the right note within 2 cents.
  let settle = null;
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    if (f.t < ONSET || f.t > end) continue;
    const ok = f.reading && f.reading.midi === truthMidi && Math.abs(f.reading.cents - detune) <= 2;
    if (!ok) break;
    settle = f.t - ONSET;
  }
  const sustain = frames.filter((f) => f.t >= ONSET + 0.5 && f.t <= end && f.reading && f.reading.midi === truthMidi);
  const errs = sustain.map((f) => f.reading.cents - detune);
  const shown = sustain.map((f) => Math.round(f.reading.cents));
  let changes = 0;
  for (let i = 1; i < shown.length; i++) if (shown[i] !== shown[i - 1]) changes++;
  let flips = 0;
  const tuneFrames = frames.filter((f) => f.t >= ONSET + 0.3 && f.t <= ONSET + SOUND && f.reading);
  for (let i = 1; i < tuneFrames.length; i++) if (tuneFrames[i].reading.inTune !== tuneFrames[i - 1].reading.inTune) flips++;
  const wrongFrames = frames.filter((f) => f.reading && f.reading.midi !== truthMidi);
  const wrong = wrongFrames.length;
  if (args.includes("--debug") && wrong)
    console.log(
      `   wrong: midi ${str.midi} ${detune}c noise ${noise ?? "none"} ${sr} Hz seed ${seed}: ${wrong} frames, ` +
        wrongFrames.slice(0, 6).map((f) => `${f.t.toFixed(2)}s ${f.reading.midi}${f.reading.held ? "h" : ""} raw ${f.raw ? hzToMidi(f.raw.hz).toFixed(2) + "/" + f.raw.clarity.toFixed(2) : "-"}`).join(", "),
    );
  const beforeOnset = frames.filter((f) => f.t < ONSET && f.reading).length;
  const last = frames[frames.length - 1];
  const rawErrs = frames
    .filter((f) => f.t >= ONSET + 0.5 && f.t <= end && f.raw)
    .map((f) => (hzToMidi(f.raw.hz) - (str.midi + detune / 100)) * 100);
  const rawOctave = rawErrs.filter((e) => Math.abs(e) > 600).length;
  return {
    settle,
    bias: stats(errs).mean,
    maxErr: errs.length ? Math.max(...errs.map(Math.abs)) : NaN,
    jitter: stats(shown).sd,
    changesPerS: changes / 1.5,
    flips,
    wrong,
    falseStart: beforeOnset,
    cleared: last.reading === null,
    rawMed: median(rawErrs.filter((e) => Math.abs(e) < 600).map(Math.abs)),
    rawOctave,
    ms: stats(frames.map((f) => f.ms)).mean,
  };
}

function median(xs) {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function percentile(xs, p) {
  const s = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

const groups = new Map();
let n = 0;
let seed = 1;
const t0 = Date.now();
for (const sr of only === "strings" ? [] : RATES)
  for (const timbre of Object.keys(TIMBRES).filter((t) => !timbreOnly || t === timbreOnly))
    for (const str of STRINGS)
      for (const detune of DETUNES)
        for (const noise of NOISES) {
          if (timbre === "pluck, weak fundamental" && str.midi > 60) continue; // a bass thing
          const r = onePluck(str, timbre, detune, noise, sr, seed++);
          const register = str.midi < 40 ? "bass" : str.midi < 70 ? "guitar" : "high frets";
          const key = `${timbre} | ${register}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ ...r, str: str.label, detune, noise, sr });
          n++;
        }

const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "-");
console.log(`detector ${detectorName}, ${n} plucks, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log("group | runs | settled | settle ms median / p95 / max | |bias| p95 c | max err c | jitter sd c | shown changes/s | in-tune flips max | wrong-note frames | false starts | cleared | raw median c | raw octave frames | ms/block");
const summary = {};
for (const [key, rows] of groups) {
  const settled = rows.filter((r) => r.settle !== null);
  const settles = settled.map((r) => r.settle * 1000);
  const line = {
    runs: rows.length,
    settled: settled.length,
    settleMedian: median(settles),
    settleP95: percentile(settles, 95),
    settleMax: Math.max(...settles),
    biasP95: percentile(rows.map((r) => Math.abs(r.bias)), 95),
    maxErr: Math.max(...rows.map((r) => r.maxErr).filter(Number.isFinite)),
    jitter: percentile(rows.map((r) => r.jitter), 95),
    changes: percentile(rows.map((r) => r.changesPerS), 95),
    flips: Math.max(...rows.map((r) => r.flips)),
    wrong: rows.reduce((a, r) => a + r.wrong, 0),
    falseStarts: rows.reduce((a, r) => a + r.falseStart, 0),
    cleared: rows.filter((r) => r.cleared).length,
    rawMedian: median(rows.map((r) => r.rawMed)),
    rawOctave: rows.reduce((a, r) => a + r.rawOctave, 0),
    ms: stats(rows.map((r) => r.ms)).mean,
  };
  summary[key] = line;
  console.log(
    [
      key,
      line.runs,
      line.settled,
      `${fmt(line.settleMedian, 0)} / ${fmt(line.settleP95, 0)} / ${fmt(line.settleMax, 0)}`,
      fmt(line.biasP95, 2),
      fmt(line.maxErr, 2),
      fmt(line.jitter, 2),
      fmt(line.changes, 2),
      line.flips,
      line.wrong,
      line.falseStarts,
      `${line.cleared}/${line.runs}`,
      fmt(line.rawMedian, 2),
      line.rawOctave,
      fmt(line.ms, 2),
    ].join(" | "),
  );
  const unsettled = rows.filter((r) => r.settle === null);
  for (const r of unsettled.slice(0, 4)) console.log(`   not settled: ${r.str} ${r.detune}c noise ${r.noise ?? "none"} ${r.sr} Hz`);
}

// ---------- String by string: one after another, the last one still ringing ----------
/**
 * One string after another, `gap` seconds apart, each damped `damp` seconds after the next one
 * starts (0: muted as the next is plucked; null: left to ring).
 */
function tuningRun(strings, timbre, sr, seedBase, gap, damp) {
  const detunes = strings.map((_, k) => [-22, 9, -4, 17, -13, 3][k % 6]);
  const parts = strings.map((s, k) => TIMBRES[timbre](midiToHz(s.midi + detunes[k] / 100), sr, gap + 2, s, seedBase + k));
  if (damp !== null)
    parts.forEach((p, k) => {
      if (k === parts.length - 1) return;
      const from = Math.round((gap + damp) * sr);
      for (let i = from; i < p.length; i++) p[i] *= Math.exp(-(i - from) / (0.05 * sr));
    });
  // Silence first: string k starts at gap * (k + 1).
  const total = overlap([new Float32Array(1), ...parts], sr, gap);
  const frames = run(total, sr);
  const shown = [];
  for (const f of frames) if (f.reading && shown[shown.length - 1] !== f.reading.midi) shown.push(f.reading.midi);
  const expected = strings.map((s) => s.midi);
  if (args.includes("--debug")) {
    const show = new Set();
    frames.forEach((f, i) => {
      if (f.reading && !expected.includes(f.reading.midi)) for (let j = Math.max(0, i - 6); j <= i; j++) show.add(j);
    });
    for (const i of [...show].sort((a, b) => a - b)) {
      const f = frames[i];
      console.log(
        `   ${f.t.toFixed(3)} s shows ${f.reading ? f.reading.midi + (f.reading.held ? " (held)" : "") : "-"}; raw ${f.raw ? hzToMidi(f.raw.hz).toFixed(2) + " clarity " + f.raw.clarity.toFixed(2) : "none"}; first ${f.first ? hzToMidi(f.first.hz).toFixed(2) : "-"} factor ${f.factor} level ${f.level.toFixed(4)}`,
      );
    }
  }
  const latencies = strings.map((s, k) => {
    const onset = gap * (k + 1);
    const f = frames.find((fr) => fr.t >= onset && fr.reading && fr.reading.midi === s.midi && !fr.reading.held);
    return f ? (f.t - onset) * 1000 : NaN;
  });
  if (args.includes("--debug"))
    latencies.forEach((ms, k) => {
      if (!(ms > 1000)) return;
      const onset = gap * (k + 1);
      for (const f of frames.filter((fr) => fr.t >= onset && fr.t < onset + 0.4))
        console.log(`   slow ${f.t.toFixed(3)} s shows ${f.reading?.midi}; raw ${f.raw ? hzToMidi(f.raw.hz).toFixed(2) + " clarity " + f.raw.clarity.toFixed(2) : "none"}; first ${f.first ? hzToMidi(f.first.hz).toFixed(2) : "-"} factor ${f.factor} level ${f.level.toFixed(4)}`);
    });
  return { ok: shown.join(",") === expected.join(","), shown, expected, latencies };
}

if (only !== "plucks") console.log("\nstring by string (each string muted as the next is plucked, damped 0.3 s later, or left to ring):");
const seqSummary = [];
for (const sr of only === "plucks" ? [] : RATES)
  for (const timbre of ["pluck", "pluck, weak fundamental", "karplus-strong"].filter((t) => !timbreOnly || t === timbreOnly))
    for (const [name, strings] of [
      ["bass", BASS],
      ["guitar", GUITAR],
    ]) {
      if (timbre === "pluck, weak fundamental" && name === "guitar") continue;
      for (const [gap, damp] of [
        [1.2, 0],
        [1.2, 0.3],
        [0.6, 0.3],
        [3, null],
      ]) {
        const r = tuningRun(strings, timbre, sr, 500 + seqSummary.length * 10, gap, damp);
        seqSummary.push({ sr, timbre, name, gap, damp, ...r });
        console.log(
          `${sr} Hz ${timbre} ${name} every ${gap} s, ${damp === null ? "left ringing" : damp === 0 ? "muted" : `damped after ${damp} s`}: ${r.ok ? "notes in order, no flicker" : `SHOWN ${r.shown.join(",")} expected ${r.expected.join(",")}`}; note shown after ${r.latencies.map((v) => fmt(v, 0)).join(", ")} ms`,
        );
      }
    }

// ---------- Turning a peg: a sustained tone gliding up to pitch ----------
if (!only) console.log("\nturning a peg (a held tone gliding from -30 to 0 cents over 1.5 s, then held):");
for (const str of only ? [] : [BASS[0], GUITAR[0], GUITAR[5]]) {
  const sr = 48000;
  const n = Math.round(4 * sr);
  const x = new Float32Array(n);
  let phase = [0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const cents = t < 0.5 ? -30 : t < 2 ? -30 + (30 * (t - 0.5)) / 1.5 : 0;
    const f = midiToHz(str.midi + cents / 100);
    let v = 0;
    for (let k = 0; k < 5; k++) {
      phase[k] += (2 * Math.PI * f * (k + 1)) / sr;
      v += Math.sin(phase[k]) / (k + 1);
    }
    x[i] = 0.2 * v;
  }
  const frames = run(x, sr);
  const lags = frames
    .filter((f) => f.t > 0.8 && f.t < 2 && f.reading)
    .map((f) => {
      const truth = -30 + (30 * (f.t - 0.5)) / 1.5;
      return truth - f.reading.cents;
    });
  const after = frames.find((f) => f.t >= 2 && f.reading && Math.abs(f.reading.cents) <= 1);
  console.log(`${str.label}: behind by ${fmt(stats(lags).mean, 1)} cents while gliding (${fmt(stats(lags).mean / 20, 2)} s at 20 c/s); within 1 cent ${after ? fmt((after.t - 2) * 1000, 0) : "-"} ms after it stops`);
}

if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ detector: detectorName, summary, sequences: seqSummary }, null, 1));
