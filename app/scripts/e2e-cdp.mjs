#!/usr/bin/env node
// End-to-end check of the running desktop app through the WebView2 DevTools
// protocol (no extra dependencies: Node's built-in fetch and WebSocket).
//
// 1. Start the app in dev mode with remote debugging and an engine, e.g.:
//      $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
//      $env:MUSIC_ENCODER_ENGINE = "node <repo>\app\mock-engine\mock-engine.mjs"
//      npm run tauri dev
// 2. node scripts/e2e-cdp.mjs <input-file> [--port 9222] [--out screenshots] [--expect-error]
//
// It drives the same code path as a picked/dropped file (the dev-only
// window.__musicEncoderTest hook calls the same processFile function), checks
// progress, the description, the mixer and playback (play, speed, solo, mute),
// runs a sample-alignment test of the sync strategy inside WebView2, and saves
// screenshots. The native file dialog and OS drag-and-drop are not driven here.

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";

const args = process.argv.slice(2);
const input = args.find((a) => !a.startsWith("--"));
const port = Number(args[args.indexOf("--port") + 1] || 9222) || 9222;
const outDir = resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : "screenshots");
const expectError = args.includes("--expect-error");
if (!input) {
  console.error("usage: node scripts/e2e-cdp.mjs <input-file> [--port 9222] [--out dir] [--expect-error]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!cond) failures++;
}

// ---------- CDP plumbing ----------
async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // app not up yet
    }
    await sleep(1000);
  }
  throw new Error(`no WebView2 page on port ${port}`);
}

const ws = new WebSocket(await connect());
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let nextId = 1;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve: res, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : res(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((res, reject) => {
    const id = nextId++;
    pending.set(id, { resolve: res, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

async function evaluate(expression, { gesture = false } = {}) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: gesture });
  if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}

async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}

async function waitFor(expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const state = () => evaluate("window.__musicEncoderTest.state()");
const engine = () => evaluate("window.__musicEncoderEngine.debugSnapshot()");

// ---------- the flow ----------
await waitFor("!!window.__musicEncoderTest", 30000, "app test hook (is this a dev build?)");
await evaluate("window.__musicEncoderTest.dispatch({type: 'reset'})");
await sleep(300);
await screenshot("01-idle.png");

const t0 = Date.now();
await evaluate(`void window.__musicEncoderTest.processFile(${JSON.stringify(resolve(input))})`);

// Progress: sample the state while running.
const seenStages = new Set();
let maxPercent = 0;
let shotProgress = false;
let s;
for (;;) {
  s = await state();
  if (s.phase === "running") {
    seenStages.add(s.progress.stage);
    if (s.progress.percent < maxPercent) check(false, "progress never decreases", `${maxPercent} -> ${s.progress.percent}`);
    maxPercent = Math.max(maxPercent, s.progress.percent);
    if (!shotProgress && s.progress.percent > 20) {
      await screenshot("02-progress.png");
      shotProgress = true;
    }
  }
  if (s.phase === "ready" || s.phase === "error" || s.phase === "idle") break;
  if (Date.now() - t0 > 20 * 60_000) throw new Error("run took more than 20 minutes");
  await sleep(150);
}

if (expectError) {
  check(s.phase === "error", "run ends in the error panel", `${s.error?.kind}: ${s.error?.message}`);
  await sleep(200);
  await screenshot("error.png");
  ws.close();
  process.exit(failures ? 1 : 0);
}

check(s.phase === "ready", "run finishes and the mixer is ready", s.phase === "error" ? JSON.stringify(s.error) : `${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (s.phase !== "ready") {
  await screenshot("error.png");
  process.exit(1);
}
console.log(`stages seen while polling: ${[...seenStages].join(", ")}`);
const stems = s.result.stems.map((x) => x.name);
check(stems.length > 0, "result lists stems", stems.join(", "));
check(s.mixer.channels.length === stems.length, "one mixer row per stem");

const dom = await evaluate(`({
  summary: document.querySelector('.summary')?.textContent ?? '',
  facts: [...document.querySelectorAll('.fact dt')].map(e => e.textContent),
  parts: document.querySelectorAll('.part').length,
  rows: document.querySelectorAll('.channel').length,
  canvases: document.querySelectorAll('canvas.waveform').length,
})`);
check(dom.summary.length > 20, "summary sentence is shown", dom.summary.slice(0, 80) + "...");
check(dom.facts.includes("Tempo") && dom.facts.includes("Key") && dom.facts.includes("Loudness"), "facts row shows tempo, key, loudness");
check(dom.parts === stems.length && dom.rows === stems.length && dom.canvases === stems.length, "parts list, rows and waveforms rendered", JSON.stringify(dom));

let e = await engine();
check(Object.keys(e.tracks).length === stems.length, "every stem decoded into an AudioBuffer", `ctx ${e.sampleRate} Hz`);
const lengths = Object.values(e.tracks).map((t) => t.length);
check(new Set(lengths).size === 1, "all stems have the same length in samples", `${lengths[0]}`);
check(e.correctorRatio !== null, "pitch-corrector worklet loaded");
await screenshot("03-mixer.png");

// Play (CDP userGesture so the autoplay policy lets the AudioContext start).
await evaluate("document.querySelector('.btn-play').click()", { gesture: true });
await sleep(1500);
e = await engine();
check(e.playing && e.state === "running", "playback started", `position ${e.position.toFixed(2)} s`);
const sched = Object.values(e.tracks).map((t) => JSON.stringify(t.scheduled));
check(new Set(sched).size === 1 && sched[0] !== "null", "every source scheduled with the same start time and offset", sched[0]);
const p1 = e.position;
await sleep(1000);
const p2 = (await engine()).position;
check(Math.abs(p2 - p1 - 1) < 0.15, "playhead advances at 1x", `${(p2 - p1).toFixed(3)} s per 1 s`);

// Speed 0.5x applies to every source at once, with pitch correction 1/0.5 = 2.
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_speed', speed: 0.5})");
await sleep(300);
const q1 = await engine();
await sleep(1000);
const q2 = await engine();
const rates = Object.values(q2.tracks).map((t) => t.rate);
check(rates.every((r) => Math.abs(r - 0.5) < 1e-6), "all stems at playbackRate 0.5", rates.join(","));
check(Math.abs(q2.position - q1.position - 0.5) < 0.12, "playhead advances at 0.5x", `${(q2.position - q1.position).toFixed(3)} s per 1 s`);
check(Math.abs(q2.correctorRatio - 2) < 1e-6, "pitch corrector ratio is 1/speed", `${q2.correctorRatio}`);
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_keep_pitch', keepPitch: false})");
await sleep(100);
check((await engine()).correctorRatio === 1, "keep pitch off -> corrector bypassed");
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_keep_pitch', keepPitch: true})");
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_speed', speed: 1.25})");
await sleep(200);
check(Object.values((await engine()).tracks).every((t) => Math.abs(t.rate - 1.25) < 1e-6), "speed 1.25x applied to all stems");

// Solo the first stem, mute the second, turn the third down 6 dB.
const [a, b, c] = stems;
await evaluate(`(() => { const d = window.__musicEncoderTest.dispatch;
  d({type: 'toggle_solo', name: ${JSON.stringify(a)}});
  d({type: 'toggle_solo', name: ${JSON.stringify(c)}});
  d({type: 'toggle_mute', name: ${JSON.stringify(b)}});
  d({type: 'set_volume', name: ${JSON.stringify(c)}, db: -6}); })()`);
await sleep(250); // gain smoothing time constant is 15 ms
e = await engine();
const g = Object.fromEntries(Object.entries(e.tracks).map(([k, t]) => [k, t.gain]));
check(Math.abs(g[a] - 1) < 0.01, `solo ${a} -> gain 1`, g[a].toFixed(3));
check(g[b] < 0.01, `mute ${b} -> silent`, g[b].toFixed(3));
check(Math.abs(g[c] - 0.501) < 0.01, `solo ${c} at -6 dB -> gain 0.501`, g[c].toFixed(3));
check(stems.slice(3).every((n) => g[n] < 0.01), "non-soloed stems silent");
await screenshot("04-mixer-playing.png");

// Seek while playing keeps every source on one schedule.
await evaluate("document.querySelector('.channel canvas').dispatchEvent(new MouseEvent('click', {clientX: document.querySelector('.channel canvas').getBoundingClientRect().left + document.querySelector('.channel canvas').getBoundingClientRect().width / 2, bubbles: true}))");
await sleep(300);
e = await engine();
const sched2 = Object.values(e.tracks).map((t) => JSON.stringify(t.scheduled));
check(new Set(sched2).size === 1, "after seeking, sources share one schedule", sched2[0]);
check(Math.abs(e.position - e.duration / 2) < 0.6, "seek to middle via waveform click", `${e.position.toFixed(2)} / ${e.duration.toFixed(2)}`);

await evaluate("document.querySelector('.btn-play').click()", { gesture: true });
await sleep(200);
check(!(await engine()).playing, "pause works");

// Sample-alignment test of the strategy, run inside WebView2's Web Audio:
// two sources of the same buffer, one inverted, scheduled the same way the
// app does (same when/offset, then a shared playbackRate change). If they are
// sample-aligned the sum is exactly silent.
const align = await evaluate(`(async () => {
  const sr = 44100, ctx = new OfflineAudioContext(1, sr * 2, sr);
  const buf = ctx.createBuffer(1, sr * 3, sr);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.sin(i * 0.05) * 0.5 + (((i * 7919) % 1000) / 1000 - 0.5) * 0.4;
  const inv = ctx.createGain(); inv.gain.value = -1; inv.connect(ctx.destination);
  const s1 = ctx.createBufferSource(), s2 = ctx.createBufferSource();
  s1.buffer = buf; s2.buffer = buf; s1.connect(ctx.destination); s2.connect(inv);
  for (const s of [s1, s2]) { s.start(0.05, 0.731); s.playbackRate.setValueAtTime(0.75, 0.6); }
  const out = (await ctx.startRendering()).getChannelData(0);
  let peak = 0, energy = 0; for (const v of out) { peak = Math.max(peak, Math.abs(v)); }
  // Same graph without the inverter, to prove the test signal was audible.
  const ctx2 = new OfflineAudioContext(1, sr * 2, sr);
  const s3 = ctx2.createBufferSource(); s3.buffer = buf; s3.connect(ctx2.destination); s3.start(0.05, 0.731);
  const ref = (await ctx2.startRendering()).getChannelData(0); for (const v of ref) energy = Math.max(energy, Math.abs(v));
  return { residualPeak: peak, signalPeak: energy };
})()`);
check(align.residualPeak < 1e-6 && align.signalPeak > 0.3, "Web Audio renders identically scheduled sources sample-aligned (inverted sum is silent)", JSON.stringify(align));

// Evidence for the speed-change design: playbackRate alone shifts pitch.
const hz = await evaluate(`(async () => {
  const sr = 44100, ctx = new OfflineAudioContext(1, sr, sr);
  const buf = ctx.createBuffer(1, sr * 2, sr), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.sin(2 * Math.PI * 440 * i / sr);
  const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = 0.5; s.connect(ctx.destination); s.start();
  const out = (await ctx.startRendering()).getChannelData(0);
  let z = 0; for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] >= 0) z++;
  return z;
})()`);
check(Math.abs(hz - 220) <= 3, "playbackRate 0.5 alone halves the pitch (440 Hz sine -> about 220 Hz)", `${hz} Hz`);

// Cancel: start another run and cancel it mid-way.
await evaluate("window.__musicEncoderTest.dispatch({type: 'reset'})");
await sleep(200);
await evaluate(`void window.__musicEncoderTest.processFile(${JSON.stringify(resolve(input))})`);
await waitFor("window.__musicEncoderTest.state().progress.percent > 6", 60000, "second run to start");
const runDir = (await state()).runDir;
const tc = Date.now();
await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click()");
await waitFor("window.__musicEncoderTest.state().phase === 'idle'", 15000, "cancel to finish");
check(true, "cancel returns to the drop zone", `${Date.now() - tc} ms`);
console.log(`cancelled run folder (should be deleted): ${runDir}`);

// Missing input file -> error panel from the Rust side.
await evaluate(`void window.__musicEncoderTest.processFile(${JSON.stringify(resolve(input) + ".missing")})`);
await waitFor("window.__musicEncoderTest.state().phase === 'error'", 10000, "error for a missing file");
s = await state();
check(s.error.kind === "invalid_input", "missing input shows an error", s.error.message);
await screenshot("05-error-missing-input.png");
await evaluate("window.__musicEncoderTest.dispatch({type: 'reset'})");

ws.close();
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
