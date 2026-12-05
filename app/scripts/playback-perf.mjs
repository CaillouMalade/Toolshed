// Measures what the hand-drawn look costs while a track plays: frames drawn per second, the
// longest gap between two frames, how busy the page's main thread is, and whether the audio
// clock keeps up with the wall clock. The frame rate cannot exceed the display's (about 30
// over a remote desktop session), so read it next to the "off" figure, not on its own.
// It measures with the pencil-line filters on and off, alternating, so the two can be compared
// on the same machine in the same minute.
//
//   node scripts/playback-perf.mjs <input-file> [--port 9222] [--seconds 4] [--rounds 3]
//
// Works against the browser preview and against the desktop app, like e2e-cdp.mjs, and uses
// the same dev-only hooks. It checks nothing and prints one JSON line per measurement.

import { resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--seconds", "--rounds"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const seconds = Number(flag("--seconds") || 4);
const rounds = Number(flag("--rounds") || 3);
if (!input) {
  console.error("usage: node scripts/playback-perf.mjs <input-file> [--port 9222] [--seconds 4] [--rounds 3]");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 60; i++) {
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

async function waitFor(expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await evaluate(expr).catch(() => null)) return;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}

await waitFor("!!window.__musicEncoderTest", 30000, "the app's test hook (is this a dev build?)");
await evaluate("document.fonts.ready.then(() => true)");
if ((await evaluate("window.__musicEncoderTest.state().phase")) !== "ready") {
  await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
  await waitFor("['ready','error'].includes(window.__musicEncoderTest.state().phase)", 20 * 60_000, "the run to finish");
}
if ((await evaluate("window.__musicEncoderTest.state().phase")) !== "ready") throw new Error("the run did not reach the mixer");

await evaluate("window.__musicEncoderTest.dispatch({ type: 'set_speed', speed: 1 })");
const viewport = await evaluate("({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })");
console.log(JSON.stringify({ viewport, seconds, rounds }));

await send("Performance.enable");
async function mainThreadSeconds() {
  const { metrics } = await send("Performance.getMetrics");
  return metrics.find((m) => m.name === "TaskDuration")?.value ?? 0;
}

/** Plays from the start for `seconds` and reports what the page managed in that time. */
async function measure(label) {
  await evaluate("window.__musicEncoderEngine.pause(); window.__musicEncoderEngine.seek(0)");
  await sleep(200);
  await evaluate("document.querySelector('.btn-play').click()", { gesture: true });
  await sleep(700); // the audio context needs a moment to start; that is not what is measured
  const busyBefore = await mainThreadSeconds();
  const result = await evaluate(`new Promise((done) => {
    const engine = window.__musicEncoderEngine;
    const t0 = performance.now();
    const p0 = engine.debugSnapshot().position;
    let frames = 0, last = t0, longest = 0, over50 = 0;
    function tick(now) {
      frames++;
      const gap = now - last;
      if (gap > longest) longest = gap;
      if (gap > 50) over50++;
      last = now;
      if (now - t0 < ${seconds * 1000}) requestAnimationFrame(tick);
      else {
        const wall = (performance.now() - t0) / 1000;
        done({
          fps: +(frames / wall).toFixed(1),
          longestFrameMs: +longest.toFixed(1),
          framesOver50ms: over50,
          audioSecondsPerSecond: +((engine.debugSnapshot().position - p0) / wall).toFixed(3),
        });
      }
    }
    requestAnimationFrame(tick);
  })`);
  // Share of the measured time the main thread spent on tasks (script, style, layout, paint
  // records). Rasterising the filters happens off this thread and shows in the frame rate.
  result.mainThreadBusy = +((await mainThreadSeconds()) - busyBefore).toFixed(3);
  result.mainThreadBusy = +(result.mainThreadBusy / seconds).toFixed(3);
  await evaluate("window.__musicEncoderEngine.pause()");
  console.log(JSON.stringify({ filters: label, ...result }));
  return result;
}

const OFF = "playback-perf-no-filters";
const setFilters = (on) =>
  evaluate(`(() => {
    document.getElementById(${JSON.stringify(OFF)})?.remove();
    if (${on}) return;
    const style = document.createElement('style');
    style.id = ${JSON.stringify(OFF)};
    style.textContent = '*, *::before, *::after { filter: none !important; }';
    document.head.append(style);
  })()`);

const totals = { on: [], off: [] };
for (let i = 0; i < rounds; i++) {
  for (const label of ["on", "off"]) {
    await setFilters(label === "on");
    await sleep(300);
    totals[label].push(await measure(label));
  }
}
await setFilters(true);

const mean = (list, key) => +(list.reduce((s, r) => s + r[key], 0) / list.length).toFixed(3);
for (const label of ["on", "off"]) {
  console.log(
    JSON.stringify({
      filters: label,
      meanFps: mean(totals[label], "fps"),
      worstFrameMs: Math.max(...totals[label].map((r) => r.longestFrameMs)),
      meanMainThreadBusy: mean(totals[label], "mainThreadBusy"),
      meanAudioSecondsPerSecond: mean(totals[label], "audioSecondsPerSecond"),
    }),
  );
}
ws.close();
