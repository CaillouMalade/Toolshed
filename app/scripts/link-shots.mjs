// Screenshots of the link flow at a fixed 1440x900: the field, the card of a Deezer track and
// its YouTube match, the other candidates, an album, an error, the fetch stage, the dialog
// over the mixer. Checks the card's states on the way, and nothing more.
//
//   node scripts/link-shots.mjs [--port 9222] [--out screenshots/links] [--real]
//
// Run it against the desktop app in dev mode with remote debugging (see design-shots.mjs).
// With the mock engine (MUSIC_ENCODER_ENGINE = node mock-engine/mock-engine.mjs) every link is
// invented and nothing goes to the network. --real is for the real engine: it uses real links,
// skips the invented error, and the run fetches audio from YouTube (delete the run folder
// afterwards: it holds the stems of someone's music). The output folder is git-ignored.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/links");
const real = args.includes("--real");
mkdirSync(outDir, { recursive: true });

// Mock links point nowhere; real ones are the links of the manual check (docs/PROJECT_LOG.md).
const LINKS = real
  ? {
      deezer: "https://www.deezer.com/track/3135556",
      album: "https://www.deezer.com/album/302127",
      direct: "https://soundcloud.com/naanmoons/rainy-day-free-download-creative-commons-attribution-copyleft",
    }
  : {
      deezer: "https://www.deezer.com/track/90001",
      album: "https://www.deezer.com/album/9000",
      direct: "https://www.youtube.com/watch?v=mockNight01",
      error: "https://www.youtube.com/watch?v=mockGone01&mock-error=private",
    };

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

async function shot(name, settleMs = 350) {
  await sleep(settleMs); // let transitions and the font settle
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}

const hook = "window.__musicEncoderTest";
const state = () => evaluate(`${hook}.state()`);
const cardState = `document.querySelector('[data-testid="link-card"]')?.dataset.state`;
async function lookUp(url, expected, timeoutMs = real ? 60000 : 10000) {
  const t0 = Date.now();
  await evaluate(`${hook}.lookUp(${JSON.stringify(url)})`);
  await waitFor(`${cardState} === ${JSON.stringify(expected)}`, timeoutMs, `the ${expected} card for ${url}`);
  const ms = Date.now() - t0;
  console.log(`${url}: ${expected} card after ${(ms / 1000).toFixed(1)} s`);
  return ms;
}

await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await waitFor(`!!${hook}`, 30000, "the app's test hook (is this a dev build?)");
await evaluate("document.fonts.ready.then(() => true)");
await evaluate(`${hook}.dispatch({ type: "reset" })`);
await evaluate(`document.querySelector('[data-testid="link-card"]') && [...document.querySelectorAll('.link-card button')].find(b => b.textContent.trim() === 'Clear')?.click()`);

// 1. The drop zone with the link field and the terms note.
if (!(await evaluate(`!!document.querySelector('#link-input') && !!document.querySelector('[data-testid="link-terms"]')`))) {
  throw new Error("no link field or terms note on the drop zone");
}
await shot("01-link-field.png");

// 2. A Deezer track pasted on the page (the window's own paste handler, with share-sheet text
//    around the link): the card with the YouTube match. Focus lands on "Separate this track".
await evaluate(`(() => { document.activeElement?.blur(); const dt = new DataTransfer();
  dt.setData('text/plain', ${JSON.stringify(`Listen on Deezer: ${LINKS.deezer}`)});
  document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
await waitFor(`${cardState} === "track"`, real ? 60000 : 10000, "the card of the pasted link");
if ((await evaluate(`document.querySelector('#link-input').value`)) !== LINKS.deezer) throw new Error("the pasted link is not in the field");
const focused = await evaluate(`document.activeElement?.dataset.testid`);
if (focused !== "link-start") throw new Error(`focus after the lookup is on ${focused}, not the start button`);
await shot("02-deezer-card.png");

// 3. The other candidates, opened; the second one chosen.
await evaluate(`document.querySelector('.link-alternatives').open = true`);
await evaluate(`document.querySelectorAll('.candidate input')[1]?.click()`, { gesture: true });
await waitFor(`!!document.querySelector('.candidate-chosen') && document.querySelector('.link-match-title').textContent.includes('Your choice')`, 3000, "the chosen candidate");
await shot("03-alternatives.png");

// 4. An album: pick a track from the list.
await lookUp(LINKS.album, "collection");
await shot("04-album.png");

// 5. A link that fails (mock only: a real private video would need a real one to point at).
if (LINKS.error) {
  await lookUp(LINKS.error, "error");
  const reason = await evaluate(`document.querySelector('[data-testid="link-card"]').dataset.reason`);
  if (reason !== "private") throw new Error(`error card reason ${reason}`);
  await shot("05-link-error.png");
}

// 6. A direct link, started: the progress screen with the fetch stage.
await lookUp(LINKS.direct, "track");
const t0 = Date.now();
await evaluate(`${hook}.startLink()`);
await waitFor(`${hook}.state().phase === 'running'`, 5000, "the run to start");
let shotFetch = false;
let fetchSeen = false;
for (;;) {
  const s = await state();
  if (s.phase === "running" && s.progress?.stage === "fetch") {
    fetchSeen = true;
    if (!shotFetch && s.progress.percent > 0.5) {
      await shot("06-fetch-progress.png", 0); // the mock's fetch is quick
      shotFetch = true;
    }
  }
  if (s.phase !== "running" && s.phase !== "loading_audio") break;
  if (Date.now() - t0 > 20 * 60_000) throw new Error("run took more than 20 minutes");
  await sleep(100);
}
const end = await state();
console.log(`run: ${end.phase} after ${((Date.now() - t0) / 1000).toFixed(1)} s, fetch stage seen: ${fetchSeen}`);
if (end.phase !== "ready") {
  await shot("error.png");
  throw new Error(`the link run did not reach the mixer: ${JSON.stringify(end.error)}`);
}
if (!shotFetch) console.log("the fetch stage went by too fast for a screenshot");
await shot("07-link-result.png");

// 7. Over the mixer: a pasted link opens the dialog, the track stays loaded.
await lookUp(LINKS.deezer, "track");
if (!(await evaluate(`!!document.querySelector('.link-dialog[open]')`))) throw new Error("no link dialog over the mixer");
if ((await state()).phase !== "ready") throw new Error("the mixer was dropped by the lookup");
await shot("08-link-dialog.png");
await evaluate(`[...document.querySelectorAll('.link-dialog button')].find(b => b.getAttribute('aria-label') === 'Close').click()`, { gesture: true });

await evaluate(`${hook}.dispatch({ type: "reset" })`);
await send("Emulation.clearDeviceMetricsOverride");
ws.close();
