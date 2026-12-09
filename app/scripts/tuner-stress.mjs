#!/usr/bin/env node
// Harder measurements for the tuner (proto-tuner, 2026-12-09), on generated sound only: how long
// until the reading is right and stays right, and how it copes with room noise, mains hum, a
// 5-string bass's low B0, the weak tail of a long decay, soft plucks and very bright plucks. The
// app's own loop: one block every HOP_SECONDS through detectPitch and the PitchTracker.
//
//   node scripts/tuner-stress.mjs [--only latency,noise,hum,lowbass,decay,soft,harmonics] [--rate 44100] [--debug] [--json out.json]
//
// One process, small memory (a few seconds of sound at a time).

import { writeFileSync } from "node:fs";
import { analysisSizes, BASS_MIN_HZ, detectPitch, HOP_SECONDS, HumWatch, hzToMidi, midiToHz, MIN_HZ, PitchTracker, removeMains, rms } from "../src/tuner/pitch.ts";
import { hum, karplusStrong, mix, pinkNoise, pluck, whiteNoise } from "../src/tuner/tones.ts";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const only = flag("--only")?.split(",") ?? null;
const debug = args.includes("--debug");
const jsonOut = flag("--json");
const RATE = Number(flag("--rate") ?? 48000);
/** The detector's floor: chromatic and guitar (MIN_HZ) unless given; the low-bass section always uses the Bass tuning's. */
const FLOOR = Number(flag("--min-hz") ?? MIN_HZ);
/**
 * --no-notch: without the mains notches the app puts in front of the analyser once it has heard
 * hum on its own; --always-notch: with them from the start; --no-gate: without the tracker's
 * mains gate.
 */
const ALWAYS = args.includes("--always-notch");
const NOTCH = !args.includes("--no-notch");
const trackerOptions = args.includes("--no-gate") ? { mainsGate: false } : {};
const want = (section) => !only || only.includes(section);

const ONSET = 0.5;
/** A reading counts as stable once the right note stays within this many cents of the truth. */
const STABLE_CENTS = 3;

const STRINGS = {
  B0: { midi: 23, B: 6e-4 }, // a 5-string bass's low B: the stiffest string here
  E1: { midi: 28, B: 3e-4 },
  A1: { midi: 33, B: 2e-4 },
  D2: { midi: 38, B: 1.5e-4 },
  G2: { midi: 43, B: 1e-4 },
  E2: { midi: 40, B: 1e-4 },
  A2: { midi: 45, B: 8e-5 },
  D3: { midi: 50, B: 5e-5 },
  G3: { midi: 55, B: 4e-5 },
  B3: { midi: 59, B: 2e-5 },
  E4: { midi: 64, B: 1.5e-5 },
};
const BASS = ["E1", "A1", "D2", "G2"];
const GUITAR = ["E2", "A2", "D3", "G3", "B3", "E4"];

/** A tone of one string, `cents` off its note. */
function tone(name, cents, sr, seconds, kind, seed, extra = {}) {
  const s = STRINGS[name];
  const hz = midiToHz(s.midi + cents / 100);
  if (kind === "karplus-strong") return karplusStrong(hz, sr, seconds, seed, extra.amp ?? 0.5);
  const weak = kind === "weak fundamental" ? { fundamental: 0.2, pluckAt: 0.12 } : {};
  return pluck(hz, sr, seconds, { inharmonicity: s.B, seed, ...weak, ...extra });
}

/** The tone placed at ONSET in `total` seconds of silence. */
function place(x, sr, total) {
  const out = new Float32Array(Math.round(total * sr));
  out.set(x.subarray(0, Math.min(x.length, out.length - Math.round(ONSET * sr))), Math.round(ONSET * sr));
  return out;
}

/** RMS of the first second of a tone (what "the note's level" means below). */
const levelOf = (x, sr) => rms(x.subarray(0, Math.round(sr)));

/** The app's loop. */
function run(signal, sr, minHz = FLOOR) {
  const { block, buffer } = analysisSizes(sr);
  const hop = Math.round(HOP_SECONDS * sr);
  const tracker = new PitchTracker(trackerOptions);
  const frames = [];
  const padded = new Float32Array(buffer + signal.length);
  padded.set(signal, buffer);
  if (ALWAYS) removeMains(padded, sr, 50), removeMains(padded, sr, 60);
  const watch = new HumWatch();
  for (let end = buffer + hop; end <= padded.length; end += hop) {
    // As in the app: from the moment hum is named, the sound reaching the analyser goes through
    // the notches (from rest), while the older sound in its buffer stays as it was.
    const mains = NOTCH && !ALWAYS && watch.heard === null ? watch.push(detectPitch(padded.subarray(end - buffer, end), sr, block, undefined, undefined, minHz), rms(padded.subarray(end - block, end))) : null;
    if (mains) removeMains(padded.subarray(end), sr, mains);
    const buf = padded.subarray(end - buffer, end);
    const raw = detectPitch(buf, sr, block, undefined, undefined, minHz);
    const level = rms(buf.subarray(buffer - block));
    const t = (end - buffer) / sr;
    frames.push({ t, reading: tracker.push(raw, level, t), raw, level });
  }
  return frames;
}

/**
 * What one note did: when it was first named, when it became stable (right note, within
 * STABLE_CENTS of the truth, and stayed so to `until`), wrong-note frames, readings before the
 * note began, and the worst error once settled.
 */
function score(frames, midi, cents, until = ONSET + 2) {
  const ok = (f) => f.reading && f.reading.midi === midi && Math.abs(f.reading.cents - cents) <= STABLE_CENTS;
  const first = frames.find((f) => f.t >= ONSET && f.reading && f.reading.midi === midi && !f.reading.held);
  let stable = null;
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    if (f.t > until) continue;
    if (f.t < ONSET || !ok(f)) break;
    stable = f.t - ONSET;
  }
  const settled = frames.filter((f) => f.t >= ONSET + 0.5 && f.t <= until && f.reading && f.reading.midi === midi);
  const wrong = frames.filter((f) => f.reading && f.reading.midi !== midi);
  return {
    first: first ? (first.t - ONSET) * 1000 : null,
    stable: stable === null ? null : stable * 1000,
    wrong: wrong.length,
    wrongNotes: [...new Set(wrong.map((f) => f.reading.midi))],
    early: frames.filter((f) => f.t < ONSET && f.reading).length,
    maxErr: settled.length ? Math.max(...settled.map((f) => Math.abs(f.reading.cents - cents))) : null,
  };
}

const fmt = (v, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : v.toFixed(d));
const pct = (xs, p) => {
  const s = xs.filter((v) => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null;
};

/** One table row for a group of scores. */
function row(label, scores) {
  const firsts = scores.map((s) => s.first);
  const stables = scores.map((s) => s.stable);
  const line = {
    label,
    runs: scores.length,
    named: scores.filter((s) => s.first !== null).length,
    stable: scores.filter((s) => s.stable !== null).length,
    firstMedian: pct(firsts, 50),
    firstMax: pct(firsts, 100),
    stableMedian: pct(stables, 50),
    stableP95: pct(stables, 95),
    stableMax: pct(stables, 100),
    maxErr: pct(scores.map((s) => s.maxErr), 100),
    wrong: scores.reduce((a, s) => a + s.wrong, 0),
    wrongNotes: [...new Set(scores.flatMap((s) => s.wrongNotes))],
    early: scores.reduce((a, s) => a + s.early, 0),
  };
  console.log(
    [
      label.padEnd(34),
      `${line.named}/${line.runs} named`,
      `${line.stable}/${line.runs} stable`,
      `first ${fmt(line.firstMedian)} / ${fmt(line.firstMax)} ms`,
      `stable ${fmt(line.stableMedian)} / ${fmt(line.stableP95)} / ${fmt(line.stableMax)} ms`,
      `max err ${fmt(line.maxErr)} c`,
      `wrong ${line.wrong}${line.wrongNotes.length ? ` (${line.wrongNotes.join(",")})` : ""}`,
      `early ${line.early}`,
    ].join(" | "),
  );
  return line;
}

const report = {};
const t0 = Date.now();
let seed = 1;

console.log(`tuner stress, ${RATE} Hz, floor ${FLOOR} Hz, mains notches ${ALWAYS ? "always" : NOTCH ? "once hum is heard" : "off"}, mains gate ${trackerOptions.mainsGate === false ? "off" : "on"}. first: median / max ms to the right note; stable: median / p95 / max ms until it stays within ${STABLE_CENTS} c (to 2 s after the pluck).`);

// ---------- 1. Latency: plain plucks, every string, wide detunes ----------
if (want("latency")) {
  console.log("\n1. latency (clean plucks, detunes -40 to +40 c)");
  report.latency = [];
  for (const kind of ["pluck", "weak fundamental", "karplus-strong"])
    for (const [group, names] of [
      ["bass", BASS],
      ["guitar", GUITAR],
    ]) {
      if (kind === "weak fundamental" && group === "guitar") continue;
      const scores = [];
      for (const name of names)
        for (const cents of [-40, -20, -6, 0, 6, 20, 40]) {
          const frames = run(place(tone(name, cents, RATE, 3, kind, seed++), RATE, 3.5), RATE);
          scores.push(score(frames, STRINGS[name].midi, cents));
        }
      report.latency.push(row(`${kind} ${group}`, scores));
    }
}

// ---------- 2. Room noise: white and pink, at falling signal-to-noise ratios ----------
if (want("noise")) {
  console.log("\n2. room noise (noise everywhere, before the pluck too; SNR against the note's first second)");
  report.noise = [];
  const names = ["E1", "A1", "E2", "D3", "G3", "E4"];
  for (const color of (flag("--color") ? [flag("--color")] : ["white", "pink"]))
    for (const snr of [20, 12, 6, 3, 0]) {
      const scores = [];
      for (const name of names)
        for (const cents of [-20, 0, 15]) {
          const x = tone(name, cents, RATE, 3, "pluck", seed++);
          const level = levelOf(x, RATE) * 10 ** (-snr / 20);
          const placed = place(x, RATE, 3.5);
          const noise = color === "white" ? whiteNoise(RATE, 3.5, level, seed++) : pinkNoise(RATE, 3.5, level, seed++);
          const frames = run(mix(placed, noise), RATE);
          const s = score(frames, STRINGS[name].midi, cents);
          if (debug && s.wrong) debugWrong(frames, `${color} ${snr} dB ${name} ${cents}c`, STRINGS[name].midi);
          scores.push(s);
        }
      report.noise.push(row(`${color} noise, SNR ${snr} dB`, scores));
    }
}

// ---------- 3. Mains hum: 50 and 60 Hz with harmonics, under a note and alone ----------
if (want("hum")) {
  console.log("\n3. mains hum (hum with 2nd-4th harmonics; level against the note's first second)");
  report.hum = [];
  const names = ["E1", "A1", "D2", "G2", "E2", "A2", "D3"];
  // Mains drifts a little: 50.2 and 59.8 Hz are past the usual European and American limits.
  for (const mains of [50, 60, 50.2, 59.8])
    for (const db of [-40, -30, -20, -12, -6]) {
      const scores = [];
      for (const name of names)
        for (const cents of [-20, 0, 15]) {
          const x = tone(name, cents, RATE, 3, "pluck", seed++);
          const h = hum(mains, RATE, 3.5, 1);
          const k = (levelOf(x, RATE) * 10 ** (db / 20)) / rms(h);
          scores.push(score(run(mix(place(x, RATE, 3.5), h.map((v) => v * k)), RATE), STRINGS[name].midi, cents));
        }
      report.hum.push(row(`${mains} Hz hum at ${db} dB`, scores));
    }
  // Hum alone: does the tuner show a note when nothing is played?
  for (const mains of [50, 60])
    for (const level of [0.001, 0.003, 0.01, 0.03]) {
      const h = hum(mains, RATE, 3, 1);
      const k = level / rms(h);
      const frames = run(h.map((v) => v * k), RATE);
      const shown = frames.filter((f) => f.reading);
      const notes = [...new Set(shown.map((f) => `${f.reading.name}${f.reading.octave}`))];
      console.log(`${mains} Hz hum alone, RMS ${level} (${fmt(20 * Math.log10(level))} dBFS): ${shown.length}/${frames.length} frames show a note${notes.length ? ` (${notes.join(", ")})` : ""}`);
      report.hum.push({ label: `${mains} Hz hum alone ${level}`, shown: shown.length, frames: frames.length, notes });
    }
}

// ---------- 4. Low bass: B0 on a 5-string and E1, stiff, weak fundamentals ----------
if (want("lowbass")) {
  console.log("\n4. low bass, Bass tuning (B0 on a 5-string, E1; stiff strings; fundamental at 1, 0.3 and 0.1 of a plain pluck)");
  report.lowbass = [];
  for (const name of ["B0", "E1"])
    for (const fundamental of [1, 0.3, 0.1]) {
      const scores = [];
      for (const B of [STRINGS[name].B, STRINGS[name].B * 2])
        for (const cents of [-40, -15, 0, 15, 40]) {
          const x = tone(name, cents, RATE, 3.5, "pluck", seed++, { inharmonicity: B, fundamental, pluckAt: 0.15, decay: 3 });
          const frames = run(place(x, RATE, 4), RATE, BASS_MIN_HZ);
          const s = score(frames, STRINGS[name].midi, cents, ONSET + 3);
          if (debug && (s.stable === null || s.wrong)) debugFrames(frames, `${name} f${fundamental} B${B} ${cents}c`, STRINGS[name].midi);
          scores.push(s);
        }
      report.lowbass.push(row(`${name}, fundamental ${fundamental}`, scores));
    }
  const ks = [];
  for (const cents of [-30, 0, 30]) ks.push(score(run(place(tone("B0", cents, RATE, 3.5, "karplus-strong", seed++), RATE, 4), RATE, BASS_MIN_HZ), 23, cents, ONSET + 3));
  report.lowbass.push(row("B0, karplus-strong", ks));
}

// ---------- 5. The tail of a long decay, over a noise floor ----------
if (want("decay")) {
  console.log("\n5. weak late decay (12 s of ringing over a -72 dBFS noise floor and -78 dBFS 50 Hz hum)");
  report.decay = [];
  for (const kind of ["pluck", "weak fundamental", "karplus-strong"]) {
    const lines = [];
    let wrong = 0;
    const wrongNotes = new Set();
    for (const name of [...BASS, ...GUITAR]) {
      if (kind === "weak fundamental" && GUITAR.includes(name)) continue;
      const cents = 8;
      const x = tone(name, cents, RATE, 12, kind, seed++, { decay: 3 });
      const floor = mix(whiteNoise(RATE, 12.5, 10 ** (-72 / 20), seed++), hum(50, RATE, 12.5, 10 ** (-78 / 20) * Math.SQRT2));
      const frames = run(mix(place(x, RATE, 12.5), floor), RATE);
      const midi = STRINGS[name].midi;
      const bad = frames.filter((f) => f.reading && f.reading.midi !== midi);
      wrong += bad.length;
      bad.forEach((f) => wrongNotes.add(f.reading.midi));
      // The last frame with a fresh, right reading: how quiet was the note then, and how far off?
      const fresh = frames.filter((f) => f.reading && !f.reading.held && f.reading.midi === midi);
      const last = fresh[fresh.length - 1];
      const quiet = fresh.filter((f) => f.level < 10 ** (-40 / 20));
      const quietErr = quiet.length ? Math.max(...quiet.map((f) => Math.abs(f.reading.cents - cents))) : null;
      lines.push(`${name} until ${fmt(last ? last.t - ONSET : null, 1)} s (${fmt(last ? 20 * Math.log10(last.level) : null)} dBFS), quiet max err ${fmt(quietErr)} c${bad.length ? `, WRONG ${bad.length}` : ""}`);
      if (debug && bad.length) debugFrames(frames, `${kind} ${name}`, midi);
      report.decay.push({ kind, name, until: last ? last.t - ONSET : null, untilDb: last ? 20 * Math.log10(last.level) : null, quietErr, wrong: bad.length });
    }
    console.log(`${kind}: wrong-note frames ${wrong}${wrongNotes.size ? ` (${[...wrongNotes].join(",")})` : ""}\n   ${lines.join("\n   ")}`);
  }
}

// ---------- 6. Soft plucks ----------
if (want("soft")) {
  console.log("\n6. soft plucks (peak level, over a -72 dBFS noise floor)");
  report.soft = [];
  for (const peakDb of [-30, -40, -46, -50, -54]) {
    const scores = [];
    for (const name of ["E1", "A1", "E2", "G3", "E4"])
      for (const cents of [-12, 0, 9]) {
        const x = tone(name, cents, RATE, 3, "pluck", seed++, { amp: 10 ** (peakDb / 20) });
        const frames = run(mix(place(x, RATE, 3.5), whiteNoise(RATE, 3.5, 10 ** (-72 / 20), seed++)), RATE);
        scores.push(score(frames, STRINGS[name].midi, cents));
      }
    report.soft.push(row(`peak ${peakDb} dBFS`, scores));
  }
}

// ---------- 7. Harmonics-heavy plucks ----------
if (want("harmonics")) {
  console.log("\n7. harmonics-heavy plucks (picked near the bridge, slow partial roll-off, weak or missing fundamental)");
  report.harmonics = [];
  for (const [label, extra] of [
    ["bridge pick (at 0.05), roll-off 0.8", { pluckAt: 0.05, rolloff: 0.8 }],
    ["bridge pick, roll-off 0.5", { pluckAt: 0.05, rolloff: 0.5 }],
    ["roll-off 0.5, fundamental 0.1", { pluckAt: 0.08, rolloff: 0.5, fundamental: 0.1 }],
    ["roll-off 0.5, no fundamental", { pluckAt: 0.08, rolloff: 0.5, fundamental: 0 }],
    ["pluck at 1/3 (no 3rd, 6th, ...)", { pluckAt: 1 / 3, rolloff: 0.8 }],
  ])
    for (const [group, names] of [
      ["bass", BASS],
      ["guitar", GUITAR],
    ]) {
      const scores = [];
      for (const name of names)
        for (const cents of [-20, 0, 20]) {
          const frames = run(place(tone(name, cents, RATE, 3, "pluck", seed++, extra), RATE, 3.5), RATE);
          const s = score(frames, STRINGS[name].midi, cents);
          if (debug && (s.stable === null || s.wrong)) debugFrames(frames, `${label} ${name} ${cents}c`, STRINGS[name].midi);
          scores.push(s);
        }
      report.harmonics.push(row(`${label}, ${group}`, scores));
    }
}

function debugWrong(frames, label, midi) {
  const bad = frames.filter((f) => f.reading && f.reading.midi !== midi).slice(0, 6);
  console.log(
    `   ${label}: ` +
      bad.map((f) => `${f.t.toFixed(2)}s ${f.reading.midi}${f.reading.held ? "h" : ""} raw ${f.raw ? hzToMidi(f.raw.hz).toFixed(2) + "/" + f.raw.clarity.toFixed(2) : "-"} ${fmt(20 * Math.log10(f.level))}dB`).join(", "),
  );
}

function debugFrames(frames, label, midi) {
  const bad = frames.filter((f) => f.t >= ONSET && (!f.reading || f.reading.midi !== midi)).slice(0, 8);
  console.log(
    `   ${label}: ` +
      bad.map((f) => `${f.t.toFixed(2)}s ${f.reading ? f.reading.midi + (f.reading.held ? "h" : "") : "-"} raw ${f.raw ? hzToMidi(f.raw.hz).toFixed(2) + "/" + f.raw.clarity.toFixed(2) : "-"} ${fmt(20 * Math.log10(f.level))}dB`).join(", "),
  );
}

console.log(`\n${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ rate: RATE, report }, null, 1));
