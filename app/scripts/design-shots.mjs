// Screenshots of the interface in its key states, at a fixed 1440x900, for design review.
//
//   node scripts/design-shots.mjs <input-file> [--port 9222] [--out screenshots/design] [--width 1440] [--height 900]
//
// Works against the browser preview (Edge started with --remote-debugging-port) and against
// the desktop app (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222), like
// e2e-cdp.mjs, and uses the same dev-only window.__musicEncoderTest hook. It checks nothing:
// e2e-cdp.mjs is the test. The output folder is git-ignored.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--width", "--height"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/design");
const width = Number(flag("--width") || 1440);
const height = Number(flag("--height") || 900);
if (!input) {
  console.error("usage: node scripts/design-shots.mjs <input-file> [--port 9222] [--out dir] [--width 1440] [--height 900]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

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

async function shot(name) {
  await sleep(350); // let transitions and the font settle
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}

const state = () => evaluate("window.__musicEncoderTest.state()");
const dispatch = (action) => evaluate(`window.__musicEncoderTest.dispatch(${JSON.stringify(action)})`);
const clickButton = (text) =>
  evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`, { gesture: true });
const key = async (k) => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
  await sleep(120);
};
const TAB = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 };

await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
await waitFor("!!window.__musicEncoderTest", 30000, "the app's test hook (is this a dev build?)");
await evaluate("document.fonts.ready.then(() => true)");

// 1. Empty: waiting for a file.
await dispatch({ type: "reset" });
await shot("01-empty.png");

// 2. Processing: the engine is separating.
const t0 = Date.now();
await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
let shotProgress = false;
for (;;) {
  const s = await state();
  if (s.phase === "running" && !shotProgress && s.progress.percent >= 40) {
    await shot("02-processing.png");
    shotProgress = true;
  }
  if (s.phase !== "running" && s.phase !== "loading_audio") break;
  if (Date.now() - t0 > 20 * 60_000) throw new Error("run took more than 20 minutes");
  await sleep(100);
}
if ((await state()).phase !== "ready") {
  await shot("error.png");
  throw new Error(`the run did not reach the mixer: ${JSON.stringify((await state()).error)}`);
}

// 3. Results: description and mixer, nothing touched.
await shot("03-results-mixer.png");

// 4. The mixer in use: part of the track played, one part out of the mix (its chip), one at
//    another volume, the second row highlighted for the keyboard.
const names = (await state()).mixer.channels.map((c) => c.name);
await evaluate("window.__musicEncoderEngine.seek(window.__musicEncoderEngine.duration * 0.42)");
await evaluate(`(() => { const c = document.querySelector('.channel canvas'); const r = c.getBoundingClientRect();
  c.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * 0.42, bubbles: true })); })()`);
await dispatch({ type: "toggle_heard", name: names[names.length - 1] });
await dispatch({ type: "set_volume", name: names[0], db: -9 });
await dispatch({ type: "set_speed", speed: 0.8 });
await dispatch({ type: "focus_channel", name: names[1] });
await shot("04-mixer-in-use.png");

// 5. One part heard alone (a double-click on its chip; v0.3 has no Solo buttons), then every
//    part again.
await dispatch({ type: "hear_alone", name: names[1] });
await shot("05-mixer-solo.png");
await dispatch({ type: "apply_preset", id: "all" });

// 5b. The Fix menu, open, in the top bar (v0.3).
if (await evaluate(`!!document.querySelector('[data-testid="fix-menu"]')`)) {
  await evaluate(`document.querySelector('[data-testid="fix-menu"]').click()`, { gesture: true });
  await waitFor(`!!document.querySelector('[role="menu"]')`, 5000, "the Fix menu");
  await shot("05b-fix-menu.png");
  await key({ key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
}

// 5c. Play along on its Tab view (it opens on Chords, which 03 shows).
await evaluate(`document.querySelector('[data-testid="playalong-tab"]')?.scrollIntoView({ block: 'start' }), document.querySelector('[data-testid="playalong"]')?.scrollIntoView({ block: 'start' })`, { gesture: true });
await sleep(300);
await shot("05c-playalong-tab.png");
await evaluate(`document.querySelector('[data-testid="playalong"]')?.scrollIntoView({ block: 'start' }), window.scrollTo(0, 0)`, { gesture: true });
await sleep(200);

// 6. Keyboard focus: the ring on a button, then on a slider.
await evaluate("document.querySelector('.btn-play').focus()");
await key(TAB);
await key({ ...TAB, modifiers: 8 });
await shot("06-focus-ring.png");
await evaluate("document.activeElement.blur()");

// 7. Export dialog.
await evaluate(`document.querySelector('[data-testid="open-export"]').click()`, { gesture: true });
await waitFor(`!!document.querySelector('[data-testid="export-mix"]')`, 5000, "the export dialog");
await shot("07-export.png");
await clickButton("Close");

// 8. Settings with the model list.
await clickButton("Settings");
await waitFor(`['ready','error'].includes(document.querySelector('[data-testid="model-field"]')?.dataset.state)`, 90000, "the model list");
await shot("08-settings.png");
await clickButton("Close");

// 9. An error: a file that does not exist.
await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input) + ".missing")})`);
await waitFor("window.__musicEncoderTest.state().phase === 'error'", 30000, "the error panel");
await shot("09-error.png");

// The app keeps the speed from one track to the next: leave it as it was found, so that
// e2e-cdp.mjs can run on the same window afterwards.
await dispatch({ type: "set_speed", speed: 1 });
await dispatch({ type: "reset" });
await send("Emulation.clearDeviceMetricsOverride");
ws.close();
