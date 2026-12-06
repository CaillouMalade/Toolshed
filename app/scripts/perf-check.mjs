// Measures how fast the app feels, the same way for every version, so before and after can be
// compared on one machine in one sitting:
//
// - startup: time from navigation to the start screen, and which engine commands it calls;
// - track open: time from the engine's answer to a playable mixer (reading and decoding parts);
// - playback: frames per second, the longest gap between two frames, how busy the main thread
//   is (ms per second), layouts, style recalculations and DOM changes per second, in three
//   places: the mixer in view, the tab in view, and the tab with its text open at the bottom;
// - clicks: time from pressing a control to the frame that shows the change, while playing.
//
//   node scripts/perf-check.mjs --url <http://host:port/?preview=<run>> [--port 9222]
//        [--seconds 5] [--throttle 1] [--scale 2] [--out result.json]
//
// It drives a Chromium browser (Edge) started with --remote-debugging-port, through the
// development hooks (window.__musicEncoderTest), so the page must be a development build or a
// production build made with VITE_TEST_HOOKS=1. `--throttle 4` slows the CPU four times
// (a busier or slower machine); `--scale 2` draws at a Retina pixel density.
// It checks nothing: it prints the numbers, and writes them to --out as JSON.

import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const port = Number(flag("--port", 9222));
const url = flag("--url");
const seconds = Number(flag("--seconds", 5));
const throttle = Number(flag("--throttle", 1));
const scale = Number(flag("--scale", 2));
const out = flag("--out");
if (!url) {
  console.error("usage: node scripts/perf-check.mjs --url <page url> [--port 9222] [--seconds 5] [--throttle 1] [--scale 2] [--out file]");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageSocket() {
  for (let i = 0; i < 60; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new Error(`no page on port ${port}`);
}

const ws = new WebSocket(await pageSocket());
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let nextId = 1;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data ?? ""}`)) : resolve(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(expression, timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await evaluate(`Boolean(${expression})`).catch(() => false)) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${expression}`);
}

await send("Page.enable");
await send("Runtime.enable");
await send("Performance.enable", { timeDomain: "threadTicks" }).catch(() => send("Performance.enable"));
await send("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: scale, mobile: false });
await send("Emulation.setCPUThrottlingRate", { rate: throttle });

// Recorded from the first line of the page on: when the start screen shows, and every click's
// time to the frame that shows its effect.
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `
    window.__perf = { shell: null, clicks: [] };
    new MutationObserver((_, obs) => {
      if (document.querySelector(".dropzone")) { window.__perf.shell = performance.now(); obs.disconnect(); }
    }).observe(document, { childList: true, subtree: true });
    addEventListener("pointerdown", (e) => { window.__perf.down = e.timeStamp; }, true);
    addEventListener("click", () => {
      const t0 = window.__perf.down;
      if (t0 == null) return;
      window.__perf.down = null;
      const handled = performance.now();
      requestAnimationFrame(() => setTimeout(() => window.__perf.clicks.push({ handled: handled - t0, painted: performance.now() - t0 }), 0));
    });
  `,
});

const result = { url, throttle, scale, seconds, when: new Date().toISOString() };

// ---------- startup ----------
await send("Page.navigate", { url });
await waitFor("window.__perf && window.__perf.shell !== null", 30000);
await sleep(1500);
result.startup = await evaluate(`({
  shellMs: Math.round(window.__perf.shell),
  domContentLoadedMs: Math.round(performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd),
  calls: (window.__musicEncoderPreview?.calls ?? []).map((c) => c.cmd),
})`);
console.log("startup", JSON.stringify(result.startup));

// ---------- open the track ----------
await evaluate(`window.__musicEncoderTest.processFile("perf-track.wav"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "loading_audio"`, 60000);
const loadStart = Date.now();
await waitFor(`window.__musicEncoderTest.state().phase === "ready"`, 120000);
result.trackOpenMs = Date.now() - loadStart;
await sleep(1000);
result.dom = await evaluate(`document.querySelectorAll("*").length`);
console.log("track open ms", result.trackOpenMs, "DOM nodes", result.dom);

// ---------- playback ----------
async function metrics() {
  const { metrics } = await send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}
await evaluate(`
  window.__frames = { n: 0, maxGap: 0, last: 0, on: false, muts: 0 };
  (function loop(t) {
    const f = window.__frames;
    if (f.on) { f.n++; if (f.last) f.maxGap = Math.max(f.maxGap, t - f.last); }
    f.last = t;
    requestAnimationFrame(loop);
  })(performance.now());
  new MutationObserver((records) => { if (window.__frames.on) window.__frames.muts += records.length; })
    .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  true`);

async function measure(label) {
  await evaluate(`Object.assign(window.__frames, { n: 0, maxGap: 0, last: 0, muts: 0, on: true }), true`);
  const m0 = await metrics();
  const t0 = Date.now();
  await sleep(seconds * 1000);
  const m1 = await metrics();
  const wall = (Date.now() - t0) / 1000;
  const f = await evaluate(`(() => { const f = window.__frames; f.on = false; return { n: f.n, maxGap: f.maxGap, muts: f.muts }; })()`);
  const per = (k) => (m1[k] - m0[k]) / wall;
  const row = {
    fps: +(f.n / wall).toFixed(1),
    maxFrameGapMs: Math.round(f.maxGap),
    mainThreadMsPerS: Math.round(per("TaskDuration") * 1000),
    scriptMsPerS: Math.round(per("ScriptDuration") * 1000),
    layoutsPerS: +per("LayoutCount").toFixed(1),
    styleRecalcsPerS: +per("RecalcStyleCount").toFixed(1),
    layoutMsPerS: Math.round(per("LayoutDuration") * 1000),
    styleMsPerS: Math.round(per("RecalcStyleDuration") * 1000),
    domChangesPerS: Math.round(f.muts / wall),
  };
  console.log(label, JSON.stringify(row));
  return row;
}

const playLabel = `document.querySelector('button[aria-label="Play"]')`;
async function click(selector) {
  const box = await evaluate(`(() => {
    const el = ${selector};
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!box) throw new Error(`nothing to click: ${selector}`);
  await sleep(150);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }
}

await evaluate(`window.scrollTo(0, 0), true`);
await click(playLabel);
await waitFor(`window.__musicEncoderTest.player().playing`, 5000);
await sleep(1000);
result.audio = await evaluate(`(() => { const s = window.__musicEncoderEngine?.debugSnapshot?.(); return s ? { state: s.state, sampleRate: s.sampleRate, position: s.position } : null; })()`);
result.playback = {};
await evaluate(`window.scrollTo(0, 0), true`);
await sleep(300);
result.playback.mixer = await measure("playing, mixer in view");
await evaluate(`document.querySelector('[data-testid="tab-strip"], .tab-view, canvas.tab-canvas')?.scrollIntoView({ block: "center" }), true`);
await sleep(300);
result.playback.tab = await measure("playing, tab in view");
const opened = await evaluate(`(() => {
  const d = Array.from(document.querySelectorAll("details")).find((x) => /tab as text/i.test(x.querySelector("summary")?.textContent ?? ""));
  if (!d) return false;
  d.open = true;
  d.scrollIntoView({ block: "end" });
  return true;
})()`);
await sleep(300);
result.playback.tabText = opened ? await measure("playing, tab text open") : null;
if (opened) await evaluate(`Array.from(document.querySelectorAll("details")).forEach((d) => { if (/tab as text/i.test(d.textContent)) d.open = false; }), true`);

// ---------- clicks while playing ----------
await evaluate(`window.__perf.clicks = [], true`);
const targets = [
  `document.querySelector('button[aria-label="Mute Vocals"]')`,
  `Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "No vocals")`,
  `document.querySelector('button[aria-label="Mute Drums"]')`,
  `Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "Everything")`,
];
for (let round = 0; round < 3; round++) {
  for (const t of targets) {
    await click(t);
    await sleep(250);
  }
}
const clicks = await evaluate(`window.__perf.clicks`);
const sorted = clicks.map((c) => c.painted).sort((a, b) => a - b);
const pct = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]);
result.clicks = { n: sorted.length, medianMs: pct(0.5), p90Ms: pct(0.9), maxMs: Math.round(sorted[sorted.length - 1]) };
console.log("clicks while playing", JSON.stringify(result.clicks));

// Pause and play: the transport's own button.
await evaluate(`window.__perf.clicks = [], true`);
for (let i = 0; i < 6; i++) {
  await click(`document.querySelector('button[aria-label="Pause"], button[aria-label="Play"]')`);
  await sleep(300);
}
const pp = (await evaluate(`window.__perf.clicks`)).map((c) => c.painted).sort((a, b) => a - b);
result.playPause = { n: pp.length, medianMs: Math.round(pp[Math.floor(pp.length / 2)]), maxMs: Math.round(pp[pp.length - 1]) };
console.log("play/pause", JSON.stringify(result.playPause));

await evaluate(`(() => { const b = document.querySelector('button[aria-label="Pause"]'); if (b) b.click(); return true; })()`);
if (out) writeFileSync(out, JSON.stringify(result, null, 2));
ws.close();
