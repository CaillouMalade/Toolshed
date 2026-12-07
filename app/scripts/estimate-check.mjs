#!/usr/bin/env node
// How long a separation takes in the running app, piece by piece, against the estimate the app
// shows (src/estimate.ts). Drives a development build through the WebView2 DevTools protocol
// (same connection as fix-check.mjs) and the test hook:
//
//   node scripts/estimate-check.mjs <audio file> [--again M2] [--port 9222] [--out file.json]
//
// 1. separates the file (always, even when it is in the library) with the model in Settings;
// 2. with --again, separates the same track again with model M2 (v0.3: "Separate the whole track
//    with…" in the Fix menu; v0.2's "Try another model…").
// For each run it records, polling the app's state every 50 ms:
//   - the estimate shown (the "time left" line's title: "... about N s in all");
//   - from the start to the engine's first progress line (the engine process starting);
//   - the engine's own timings (result.json: decode, load, separate, write, describe, total);
//   - from the engine's end to the mixer being ready (reading and decoding every part);
//   - the whole time, from the click to the mixer.
// It deletes the run folders it made, by name, and nothing else. Run it on an idle machine:
// another program on the graphics card changes every number.

import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--again"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const again = flag("--again");
const outFile = flag("--out");
if (!input) {
  console.error("usage: node scripts/estimate-check.mjs <audio file> [--again M2] [--port 9222] [--out file.json]");
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- CDP plumbing ----------
async function connect() {
  for (let i = 0; i < 120; i++) {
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
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expression.slice(0, 120)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
const T = "window.__musicEncoderTest";
for (let i = 0; i < 600 && !(await evaluate(`!!${T} && ${T}.library().status === "ready"`).catch(() => false)); i++) await sleep(100);
const runsDir = resolve(await evaluate(`${T}.runsDir()`));
const runFolders = () => (existsSync(runsDir) ? readdirSync(runsDir).filter((n) => /^\d{8}-\d{6}-/.test(n)) : []);
const before = new Set(runFolders());
console.log(`runs folder ${runsDir}`);

/** Start a run with `start` (an expression) and time its pieces until the mixer is ready. */
async function timed(label, start) {
  const t0 = performance.now();
  await evaluate(`(${start}, true)`);
  const marks = {};
  let estimate = null;
  for (;;) {
    const s = await evaluate(`(() => { const s = ${T}.state(); const tl = document.querySelector('[data-testid="time-left"]');
      return { phase: s.phase, percent: s.progress?.percent ?? null, duration: s.progress?.durationS ?? null, title: tl?.getAttribute('title') ?? null }; })()`);
    const t = (performance.now() - t0) / 1000;
    if (s.phase === "running" && s.percent !== null && marks.firstProgress === undefined) marks.firstProgress = t;
    if (s.duration !== null && marks.durationKnown === undefined) marks.durationKnown = t;
    if (s.title && estimate === null) estimate = s.title;
    if (s.phase === "loading_audio" && marks.engineDone === undefined) marks.engineDone = t;
    if (s.phase === "ready" || s.phase === "error") {
      marks.ready = t;
      if (s.phase === "error") throw new Error(`${label}: ${JSON.stringify(await evaluate(`${T}.state().error`))}`);
      break;
    }
    if (t > 30 * 60) throw new Error(`${label}: no result after 30 minutes`);
    await sleep(50);
  }
  const r = await evaluate(`(() => { const s = ${T}.state(); return { runDir: s.runDir, timings: s.result.timings, duration: s.result.audio.duration_s, model: s.result.separator.name, device: s.result.separator.device, firstDownload: s.result.separator.first_download ?? null }; })()`);
  const estimateS = Number(/([\d.]+) (s|min) in all/.exec(estimate ?? "")?.[1] ?? NaN) * (/min in all/.test(estimate ?? "") ? 60 : 1);
  const row = {
    label,
    model: r.model,
    device: r.device,
    first_download: r.firstDownload,
    track_s: r.duration,
    estimate_shown: estimate,
    estimate_s: Number.isFinite(estimateS) ? estimateS : null,
    to_engine_first_line_s: round(marks.firstProgress),
    engine: r.timings,
    engine_end_to_ready_s: round(marks.ready - marks.engineDone),
    click_to_ready_s: round(marks.ready),
    run_dir: r.runDir,
  };
  console.log(JSON.stringify(row));
  return row;
}
const round = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

const rows = [];
let failed = false;
try {
  rows.push(await timed("separate the file", `${T}.separateFile(${JSON.stringify(resolve(input))})`));
  if (again) rows.push(await timed(`separate again with ${again}`, `${T}.separateWith(${JSON.stringify(again)})`));
} catch (e) {
  failed = true;
  console.log(`FAIL ${e.message}`);
} finally {
  await sleep(500);
  const made = runFolders().filter((n) => !before.has(n));
  // Only the folders of the runs this script started (a development build has its own runs
  // folder per checkout, so nothing else should appear here).
  for (const row of rows) {
    const name = row.run_dir?.split(/[\\/]/).pop();
    if (name && made.includes(name)) {
      rmSync(join(runsDir, name), { recursive: true, force: true });
      console.log(`removed run folder ${name}`);
    }
  }
  if (outFile) writeFileSync(outFile, JSON.stringify(rows, null, 2));
  ws.close();
  process.exit(failed ? 1 : 0);
}
