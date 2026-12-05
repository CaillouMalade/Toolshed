#!/usr/bin/env node
// Is the audio thread keeping up? Plays a separated track in the running app at several speeds
// and reads what WebView2 itself reports about the audio it delivered:
// - `AudioContext.playbackStats` (Chromium's playout statistics): underruns (glitches) and their
//   total length, measured where the audio leaves the browser;
// - `AudioContext.renderCapacity` (where the runtime has it): the render thread's load, the
//   share of each render quantum's time it used, and how many quanta came late;
// - the audio clock against the wall clock (a starving graph would fall behind).
// Each figure is printed with the speed, the pitch corrector's ratio and the attack splices.
//
//   node scripts/audio-thread-check.mjs <input-file> [--port 9222] [--seconds 20]
//
// Uses the dev-only hooks of e2e-cdp.mjs (a development build started with
// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>). It fails a speed whose
// playback reported any underrun, or whose audio clock ran more than 1 % slow.

import { resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--seconds"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const seconds = Number(flag("--seconds") || 20);
if (!input) {
  console.error("usage: node scripts/audio-thread-check.mjs <input-file> [--port 9222] [--seconds 20]");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!cond) failures++;
}

async function connect() {
  for (let i = 0; i < 120; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // not up yet
    }
    await sleep(1000);
  }
  throw new Error(`no page on port ${port}`);
}
const ws = new WebSocket(await connect());
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let nextId = 1;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve: res, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else res(msg.result);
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
async function waitFor(expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await evaluate(expr).catch(() => null)) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}

await waitFor("!!window.__musicEncoderTest", 60000, "the app's test hook (is this a dev build?)");
if ((await evaluate("window.__musicEncoderTest.state().phase")) !== "ready") {
  await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
  await waitFor("['ready','error'].includes(window.__musicEncoderTest.state().phase)", 20 * 60_000, "the run to finish");
}
check((await evaluate("window.__musicEncoderTest.state().phase")) === "ready", "the run reached the mixer");
await waitFor("!!window.__musicEncoderEngine && window.__musicEncoderEngine.debugSnapshot().tracks && Object.keys(window.__musicEncoderEngine.debugSnapshot().tracks).length > 0", 120000, "the parts in the player");

const runtime = await evaluate(`({
  userAgent: navigator.userAgent,
  playbackStats: "playbackStats" in AudioContext.prototype,
  renderCapacity: "renderCapacity" in AudioContext.prototype,
  sampleRate: window.__musicEncoderEngine.ctx.sampleRate,
  baseLatency: window.__musicEncoderEngine.ctx.baseLatency,
  outputLatency: window.__musicEncoderEngine.ctx.outputLatency,
  corrector: window.__musicEncoderEngine.pitchCorrectionAvailable,
  hardwareConcurrency: navigator.hardwareConcurrency,
})`);
console.log(JSON.stringify(runtime));
check(runtime.corrector, "the pitch corrector worklet is loaded");

/** Plays from the start at `speed` for `seconds` and reports the runtime's own figures. */
async function measure(speed) {
  await evaluate(`window.__musicEncoderTest.dispatch({ type: 'set_speed', speed: ${speed} })`);
  await evaluate("window.__musicEncoderEngine.pause(); window.__musicEncoderEngine.seek(0)");
  await sleep(300);
  await evaluate("document.querySelector('.btn-play').click()", { gesture: true });
  await sleep(1000); // the context starting and the corrector's crossfade are not what is measured
  const result = await evaluate(`new Promise((done) => {
    const engine = window.__musicEncoderEngine;
    const ctx = engine.ctx;
    const stats = ctx.playbackStats;
    const before = stats ? { u: stats.underrunEvents, d: stats.underrunDuration, t: stats.totalDuration } : null;
    const loads = [];
    const cap = ctx.renderCapacity;
    const onUpdate = (e) => loads.push({ avg: e.averageLoad, peak: e.peakLoad, under: e.underrunRatio });
    if (cap) { cap.addEventListener("update", onUpdate); try { cap.start({ updateInterval: 1 }); } catch {} }
    const t0 = performance.now();
    const c0 = ctx.currentTime;
    setTimeout(() => {
      const wall = (performance.now() - t0) / 1000;
      const out = {
        audioClockPerWallSecond: +((ctx.currentTime - c0) / wall).toFixed(4),
        correctorRatio: engine.debugSnapshot().correctorRatio,
        correctorDelayMs: +(engine.correctorDelay() * 1000).toFixed(1),
      };
      if (stats) {
        out.underruns = stats.underrunEvents - before.u;
        out.underrunMs = +((stats.underrunDuration - before.d) * 1000).toFixed(2);
        out.playedSeconds = +(stats.totalDuration - before.t).toFixed(2);
        out.averageLatencyMs = stats.averageLatency !== undefined ? +(stats.averageLatency * 1000).toFixed(1) : null;
      }
      if (cap) {
        try { cap.stop(); } catch {}
        cap.removeEventListener("update", onUpdate);
        out.renderLoadAverage = loads.length ? +(loads.reduce((a, l) => a + l.avg, 0) / loads.length).toFixed(3) : null;
        out.renderLoadPeak = loads.length ? +Math.max(...loads.map((l) => l.peak)).toFixed(3) : null;
        out.lateQuantaShare = loads.length ? +Math.max(...loads.map((l) => l.under)).toFixed(4) : null;
      }
      done(out);
    }, ${seconds * 1000});
  })`);
  await evaluate("window.__musicEncoderEngine.pause()");
  console.log(JSON.stringify({ speed, ...result }));
  if (result.underruns !== undefined) check(result.underruns === 0, `${speed}x: no underrun in ${seconds} s`, `${result.underruns} (${result.underrunMs} ms)`);
  check(result.audioClockPerWallSecond > 0.99, `${speed}x: the audio clock keeps up`, `${result.audioClockPerWallSecond}`);
  return result;
}

for (const speed of [1, 0.5, 0.75, 1.5]) await measure(speed);
await evaluate("window.__musicEncoderTest.dispatch({ type: 'set_speed', speed: 1 })");
if (!runtime.playbackStats) console.log("NOTE this runtime has no AudioContext.playbackStats: underruns were not measured");
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
ws.close();
process.exit(failures === 0 ? 0 : 1);
