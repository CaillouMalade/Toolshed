// How long the app takes to answer a click, to the screen and to the sound, the same way for every
// version (v0.3.2 and later), so versions can be compared on one machine in one sitting.
//
//   node scripts/latency-check.mjs --file <input> [--port 9222] [--rounds 5] [--out result.json]
//
// Drive the desktop app (WebView2 started with --remote-debugging-port) or the browser preview,
// with the development hooks (a development build, or a production build made with
// VITE_TEST_HOOKS=1). Use the mock engine (its track is a known A minor loop: Am F C G at 120 BPM,
// one bar each), so every version opens the same generated track.
//
// For each click (real mouse events through the DevTools protocol), from the pointerdown:
// - painted: the first frame after the click was handled (what the eye sees);
// - sound: when the audio graph has made the change, read about every millisecond from the
//   engine (a gain within 1 % of its target, i.e. -40 dB for a mute; a source scheduled and its
//   start time reached on the audio clock; a new playback rate). The output device's own buffer
//   comes on top and is the same for every version.
// Clicks: a part off and on (its chip), hear one part alone (double-click on a chip), a preset,
// play after a 3 s pause, pause, a seek, a speed step, a section's loop button.
//
// Then Play along's timing: while playing, each time the chord shown as "now" changes, where the
// sound reaching the output is at the frame that shows it (getOutputTimestamp, the browser's own
// estimate of what the device plays), against the chord's start. Positive: the highlight is late.
// Measured twice: right after a play that follows a long pause (v0.4.0 suspended the audio
// context after 1.5 s), and in the middle of a play.

import { writeFileSync } from "node:fs";
import { connect, sleep } from "./cdp.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const port = Number(flag("--port", 9222));
const file = flag("--file");
const rounds = Number(flag("--rounds", 5));
const out = flag("--out");
if (!file) {
  console.error("usage: node scripts/latency-check.mjs --file <input> [--port 9222] [--rounds 5] [--out result.json]");
  process.exit(2);
}

const { send, evaluate, waitFor, close } = await connect(port);
await send("Runtime.enable");
await send("Page.enable");

// ---------- in the page: the click recorder and the audio sampler ----------
const RECORDER = `
(() => {
  const L = (window.__lat = { down: null, armed: null, results: [] });
  addEventListener("pointerdown", (e) => { L.down = performance.now(); if (L.armed && L.armed.t0 === null) L.armed.t0 = L.down; }, true);
  const painted = () => {
    const a = L.armed;
    if (!a || a.handled !== null || a.t0 === null) return;
    a.handled = performance.now() - a.t0;
    requestAnimationFrame(() => setTimeout(() => { a.painted = performance.now() - a.t0; }, 0));
  };
  addEventListener(${JSON.stringify("click")}, () => { if (L.armed && !L.armed.dbl) painted(); });
  addEventListener("dblclick", () => { if (L.armed && L.armed.dbl) { L.armed.t0 = L.down; painted(); } });
  // A sampler that yields to the page between reads (a message channel, not a busy loop).
  const ch = new MessageChannel();
  let last = 0;
  ch.port1.onmessage = () => {
    const a = L.armed;
    if (!a) return;
    const now = performance.now();
    if (now - last >= 0.5) {
      last = now;
      const e = window.__musicEncoderEngine;
      if (e && a.t0 !== null && a.sound === null) {
        try { if (a.probe(e.debugSnapshot(), e)) a.sound = now - a.t0; } catch (err) { a.error = String(err); }
      }
    }
    if (a.sound === null && now - a.started < a.timeout) ch.port2.postMessage(0);
    else a.done = true;
  };
  L.arm = (probeSrc, timeout = 1500, dbl = false) => {
    L.armed = { probe: new Function("s", "e", probeSrc), t0: null, handled: null, painted: null, sound: null, started: performance.now(), timeout, dbl, done: false, error: null };
    ch.port2.postMessage(0);
    return true;
  };
  L.take = () => {
    const a = L.armed;
    L.armed = null;
    return a && { handled: a.handled, painted: a.painted, sound: a.sound, error: a.error };
  };
  return true;
})()`;

async function point(selector) {
  return evaluate(`(() => {
    const el = ${selector};
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
  })()`);
}

async function mouse(x, y, clicks = 1) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (let c = 1; c <= clicks; c++) {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: c });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: c });
  }
}

/** One measured click on `selector` (at `fx` of its width), the sound read by `probe`. */
async function measured(selector, probe, { fx = 0.5, dbl = false, timeout = 1500 } = {}) {
  const at = await point(selector);
  if (!at) throw new Error(`nothing to click: ${selector}`);
  await sleep(200);
  await evaluate(`window.__lat.arm(${JSON.stringify(probe)}, ${timeout}, ${dbl})`);
  await mouse(at.x - at.w / 2 + at.w * fx, at.y, dbl ? 2 : 1);
  await sleep(timeout + 100);
  return evaluate(`window.__lat.take()`);
}

const T = `window.__musicEncoderTest`;
const playing = () => evaluate(`${T}.player().playing`);

// ---------- open the generated track ----------
await evaluate(RECORDER);
const version = await evaluate(`document.title + " " + (document.querySelector('[data-testid="app-version"]')?.textContent ?? "")`).catch(() => "");
await evaluate(`${T}.processFile(${JSON.stringify(file)}), true`);
await waitFor(`${T}.state().phase === "ready"`, 120000);
await sleep(1500);
// Play along's chords: v0.3 asks for them with a button, v0.4 brings them with the separation
// (the mock engine never does, so every version is asked the same way).
await evaluate(`(() => { const b = Array.from(document.querySelectorAll("button")).find((x) => /find the chords/i.test(x.textContent)); b?.click(); return true; })()`);
await waitFor(`document.querySelector('[data-testid="chord-now"]')`, 60000);
await sleep(800);
const stems = await evaluate(`Object.keys(window.__musicEncoderEngine.debugSnapshot().tracks)`);
const part = stems.includes("vocals") ? "vocals" : stems[0];
const other = stems.find((s) => s !== part);
console.log("version", version.trim(), "parts", stems.join(","));

// The probes run with `this.before`: the engine's snapshot taken just before the click.
// The gain of one part as the audio graph has it (AudioParam.value follows the automation),
// within 1 % of the way to its target.
const gainProbe = (name, target) => `const start = this.before.tracks[${JSON.stringify(name)}].gain, v = s.tracks[${JSON.stringify(name)}].gain;
  return Math.abs(v - ${target}) <= 0.01 * Math.max(1e-6, Math.abs(${target} - start));`;
// A source scheduled after the click, and the audio clock past its start.
const startProbe = `const when = (snap) => Object.values(snap.tracks).map((t) => t.scheduled && t.scheduled.when);
  const was = when(this.before), fresh = when(s).filter((w, i) => w != null && w !== was[i]);
  return s.playing && fresh.length > 0 && s.currentTime >= Math.min(...fresh);`;
const stoppedProbe = `return !s.playing && Object.values(s.tracks).every((t) => t.rate === null);`;
const rate = (snap) => `Object.values(${snap}.tracks).map((t) => t.rate).find((x) => x != null)`;
const rateProbe = `const r = ${rate("s")}; return r != null && r !== ${rate("this.before")};`;
const loopProbe = `return Object.values(s.tracks).some((t) => t.looping === true);`;
const probe = (src) => `return (function (s, e) { ${src} }).call(window.__lat.scratch, s, e);`;

const results = {};
const add = (name, r) => {
  (results[name] ??= []).push(r);
  console.log(name.padEnd(22), JSON.stringify({ painted: r.painted && +r.painted.toFixed(1), sound: r.sound && +r.sound.toFixed(1), error: r.error ?? undefined }));
};
const fresh = () => evaluate(`window.__lat.scratch = { before: window.__musicEncoderEngine.debugSnapshot() }, true`);

const chip = (n) => `document.querySelector('[data-testid="chip-${n}"]')`;
const playBtn = `document.querySelector('[data-testid="play"]')`;
const faster = `document.querySelector('button[aria-label="Faster"]')`;
const slower = `document.querySelector('button[aria-label="Slower"]')`;
const preset = (label) => `Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const seekBar = `document.querySelector('[data-testid="seek"]')`;

async function ensurePlaying() {
  if (!(await playing())) {
    await mouse(...Object.values(await point(playBtn)).slice(0, 2));
    await waitFor(`${T}.player().playing && window.__musicEncoderEngine.debugSnapshot().playing`, 5000);
    await sleep(400);
  }
}

for (let round = 0; round < rounds; round++) {
  // Play after a pause long enough for v0.4.0 to have suspended its audio context.
  if (await playing()) await mouse(...Object.values(await point(playBtn)).slice(0, 2));
  await sleep(3000);
  await fresh();
  add("play after 3 s pause", await measured(playBtn, probe(startProbe), { timeout: 2500 }));
  await sleep(500);
  await ensurePlaying();

  await fresh();
  add("part off", await measured(chip(part), probe(gainProbe(part, 0))));
  await fresh();
  add("part on", await measured(chip(part), probe(gainProbe(part, 1))));
  // Hear one part alone: the other parts go to 0.
  await fresh();
  add("hear alone (dbl-click)", await measured(chip(part), probe(gainProbe(other, 0)), { dbl: true }));
  await fresh();
  add("preset Everything", await measured(preset("Everything"), probe(gainProbe(other, 1))));
  await fresh();
  add("seek", await measured(seekBar, probe(startProbe), { fx: 0.2 + 0.1 * (round % 3) }));
  await fresh();
  add("speed step", await measured(faster, probe(rateProbe)));
  await sleep(300);
  await mouse(...Object.values(await point(slower)).slice(0, 2));
  await sleep(300);

  // A section's loop button (v0.3/v0.4: in Play along; v0.4.1: under "Play a part on repeat").
  await evaluate(`(() => { const t = document.querySelector('[data-testid="repeat-toggle"]'); if (t && t.getAttribute("aria-expanded") !== "true") t.click(); return true; })()`);
  await sleep(300);
  const loopBtn = `Array.from(document.querySelectorAll("button[aria-label^='Loop ']")).find((b) => /to \\d/.test(b.getAttribute("aria-label")))`;
  if (await evaluate(`!!(${loopBtn})`)) {
    await fresh();
    add("section loop on", await measured(loopBtn, probe(loopProbe)));
    await sleep(300);
    await mouse(...Object.values(await point(loopBtn)).slice(0, 2)); // and off again
    await sleep(300);
  }

  await fresh();
  add("pause", await measured(playBtn, probe(stoppedProbe)));
}

// ---------- Play along against the sound ----------
const CHORD_WATCH = `
(() => {
  const L = window.__lat;
  L.changes = [];
  const el = () => document.querySelector('[data-testid="chord-now"]');
  let last = el()?.textContent;
  L.obs?.disconnect();
  L.obs = new MutationObserver(() => {
    const now = el()?.textContent;
    if (now === last) return;
    last = now;
    // The frame that shows it: where the output is at that moment.
    requestAnimationFrame(() => {
      const e = window.__musicEncoderEngine;
      const ctx = e.ctx;
      const s = e.debugSnapshot();
      const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
      const outCtx = ts && ts.contextTime > 0 ? ts.contextTime + (performance.now() - ts.performanceTime) / 1000 : null;
      const outputPos = outCtx === null ? null : s.position - (s.currentTime - outCtx) * s.rate;
      L.changes.push({ chord: now, outputPos, heard: s.heardPosition, sources: s.position, outputLatency: ctx.outputLatency ?? null, baseLatency: ctx.baseLatency ?? null });
    });
  });
  L.obs.observe(document.body, { subtree: true, childList: true, characterData: true });
  return true;
})()`;

// The mock's chords change every bar (2 s at 120 BPM) from 0.
const BAR = 2;
async function chordTiming(label, { pauseFirst }) {
  if (await playing()) await mouse(...Object.values(await point(playBtn)).slice(0, 2));
  await evaluate(`${T}.seek ? ${T}.seek(0.5) : null, true`).catch(() => undefined);
  await sleep(pauseFirst ? 3000 : 200);
  await evaluate(CHORD_WATCH);
  await mouse(...Object.values(await point(playBtn)).slice(0, 2));
  // The play button scrolled into view may have moved under the pointer: press until it plays.
  for (let i = 0; i < 3 && !(await evaluate(`${T}.player().playing`)); i++) {
    await sleep(500);
    if (!(await evaluate(`${T}.player().playing`))) await mouse(...Object.values(await point(playBtn)).slice(0, 2));
  }
  await sleep(9000);
  const changes = await evaluate(`window.__lat.changes`);
  await mouse(...Object.values(await point(playBtn)).slice(0, 2));
  const off = changes
    .filter((c) => c.outputPos !== null)
    .map((c) => ({ ...c, start: Math.round(c.outputPos / BAR) * BAR }))
    .map((c) => ({ late: 1000 * (c.outputPos - c.start), heardMinusOutput: 1000 * (c.heard - c.outputPos), outputLatency: c.outputLatency, baseLatency: c.baseLatency }));
  console.log(label, JSON.stringify(off.map((o) => Math.round(o.late))), "heard-output ms", JSON.stringify(off.map((o) => Math.round(o.heardMinusOutput))), "outputLatency", off[0]?.outputLatency, "baseLatency", off[0]?.baseLatency);
  results[label] = off;
}
await chordTiming("chords after a 3 s pause", { pauseFirst: true });
await chordTiming("chords, quick replay", { pauseFirst: false });

// ---------- summary ----------
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? +v[Math.floor(v.length / 2)].toFixed(1) : null;
};
const summary = {};
for (const [k, rs] of Object.entries(results)) {
  summary[k] = k.startsWith("chords")
    ? { n: rs.length, lateMs: median(rs.map((r) => r.late)), heardMinusOutputMs: median(rs.map((r) => r.heardMinusOutput)) }
    : { n: rs.length, paintedMs: median(rs.map((r) => r.painted)), soundMs: median(rs.map((r) => r.sound)) };
}
console.log("\nmedians", JSON.stringify(summary, null, 1));
if (out) writeFileSync(out, JSON.stringify({ version, when: new Date().toISOString(), summary, results }, null, 1));
close();
