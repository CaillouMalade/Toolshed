// Light and night paper side by side: each key screen photographed twice, once with the system
// set to light and once set to dark, switched while the page is open (as when the user flips
// the Windows or macOS setting with the app running). Between the two photographs it checks that
// what is drawn in code followed the switch: the pencil outlines, the textures, the waveforms
// and the tab.
//
//   node scripts/theme-shots.mjs --url <http://host:port/?preview=<run>> [--port 9222]
//        [--out screenshots/theme] [--width 1440] [--height 900] [--theme <id: sienna|default|...>]
//
// Runs against the browser preview (a Chromium browser started with --remote-debugging-port),
// through the development hooks (window.__musicEncoderTest), on a run folder with play-along
// files (mock engine `chords`, `tab` and `lyrics`). The onboarding screen is the preview's
// `&setup=fresh`. The system setting is emulated (CDP Emulation.setEmulatedMedia). Exits 1 if a
// check fails. The output folder is git-ignored.
//
// --theme picks the theme of Settings (design/theme.ts, any id of its THEMES) before the first
// screen. "sienna" (the default since v0.5.0-beta.3) clears the saved choice, so it also checks
// that nothing saved gives Sienna Grit; any other id ("default" is Pastel Hand-Drawn, its stored
// name) is saved, as choosing it in Settings does, and the page must then be drawn in it. Pastel's pencil outlines are checked across each switch; Sienna Grit has none
// (its outlines are CSS), so there only the paper, the waveforms and the tab are compared.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, sleep } from "./cdp.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const port = Number(flag("--port", 9222));
const url = flag("--url");
const outDir = resolve(flag("--out", "screenshots/theme"));
const width = Number(flag("--width", 1440));
const height = Number(flag("--height", 900));
const theme = flag("--theme", "sienna");
if (!/^[a-z0-9-]+$/.test(theme)) {
  console.error("--theme is a theme id of design/theme.ts (sienna, default, ...)");
  process.exit(2);
}
if (!url) {
  console.error("usage: node scripts/theme-shots.mjs --url <page url> [--port 9222] [--out dir] [--width 1440] [--height 900]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const { send, evaluate, waitFor, close } = await connect(port);
await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

const scheme = (value) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

/** What code drew from the tokens, to compare across a switch. */
const drawn = () =>
  evaluate(`(() => {
    const btn = document.querySelector(".btn[data-sk]");
    const sketch = document.querySelector(".sketch[data-sk]");
    const pixel = (sel) => {
      const c = document.querySelector(sel);
      if (!c || !c.width) return null;
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      // The mean colour of the drawing, each pixel weighted by how much of it is covered. Not the
      // most common colour, and not the mean of the opaque pixels: a gradient (Tube Amp's
      // waveforms) has no stable most common colour, and a thin line over a see-through fill
      // (Super Glass) has opaque pixels only where the anti-aliasing puts them.
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 16) { const a = d[i + 3]; r += d[i] * a; g += d[i + 1] * a; b += d[i + 2] * a; n += a; }
      return n ? Math.round(r / n) + "," + Math.round(g / n) + "," + Math.round(b / n) : null;
    };
    return {
      // The screen (a run in progress becomes the mixer while it is photographed).
      phase: window.__musicEncoderTest?.state().phase ?? null,
      paper: getComputedStyle(document.body).backgroundColor,
      btn: btn ? btn.style.getPropertyValue("--sk-img").length + ":" + btn.style.getPropertyValue("--sk-img").slice(-80) : null,
      sketch: sketch ? sketch.style.getPropertyValue("--sk-img").slice(-80) : null,
      waveform: pixel(".channel canvas.waveform"),
      tab: pixel("canvas.tab-canvas"),
      textures: [...document.querySelectorAll("style[data-textures]")].map((s) => s.dataset.textures).sort().join(","),
    };
  })()`);

/**
 * Switch the system setting, then wait until the page has drawn itself again: the same drawing
 * read twice in a row (the canvases follow in about 0.1 s, the first switch in about 0.35 s) and,
 * when the paper changed, outlines that changed too (two equal reads can come before the
 * outlines are redrawn). After 4 s it gives up and returns what is there, for the checks to fail.
 */
async function switchTo(value) {
  const before = await drawn();
  await scheme(value);
  const t0 = Date.now();
  let last = null;
  for (;;) {
    await sleep(100);
    const now = await drawn();
    const redrawn =
      now.paper === before.paper ||
      ((now.btn === null || now.btn !== before.btn) && (now.sketch === null || now.sketch !== before.sketch));
    if (last && redrawn && JSON.stringify(now) === JSON.stringify(last)) return now;
    if (Date.now() - t0 > 4000) return now;
    last = now;
  }
}

/**
 * The same colour, give or take a few levels: a canvas drawn again after the page read its pixels
 * back is drawn by the CPU instead of the GPU (Chromium's heuristic), so its anti-aliased edges,
 * and so the mean colour, can move by a few levels. A theme switch moves it by far more.
 */
const near = (a, b) => a === b || (typeof a === "string" && typeof b === "string" && a.split(",").every((v, i) => Math.abs(Number(v) - Number(b.split(",")[i])) <= 8));

/** Photograph the page in light, switch to dark, check the drawings followed, photograph again. */
async function pair(name, { expectCanvas = false } = {}) {
  const light = await switchTo("light");
  await shot(`${name}-light.png`);
  const dark = await switchTo("dark");
  await shot(`${name}-dark.png`);
  check(light.paper !== dark.paper, `${name}: the paper changed (${light.paper} -> ${dark.paper})`);
  if (light.btn) check(light.btn !== dark.btn, `${name}: button outlines were drawn again`);
  if (light.sketch) check(light.sketch !== dark.sketch, `${name}: box outlines were drawn again`);
  if (expectCanvas) {
    if (light.waveform !== null || dark.waveform !== null) check(light.waveform !== dark.waveform, `${name}: waveform redrawn (${light.waveform} -> ${dark.waveform})`);
    if (light.tab !== null || dark.tab !== null) check(light.tab !== dark.tab, `${name}: tab redrawn (${light.tab} -> ${dark.tab})`);
  }
  const back = await switchTo("light");
  // (Outlines are not compared: the page itself may change between the shots, as a run progresses.
  // In the preview a separation ends about 3 s after 40 %: when the screen became the mixer in
  // the meantime, a waveform and a tab appeared that were not there before, and only the paper
  // can be compared.)
  if (back.phase !== light.phase) {
    check(back.paper === light.paper, `${name}: back to light, the same paper as before (the screen went from ${light.phase} to ${back.phase} meanwhile)`);
  } else {
    check(back.paper === light.paper && near(back.waveform, light.waveform) && near(back.tab, light.tab), `${name}: back to light, the same paper, waveform and tab as before (${JSON.stringify([light.paper, light.waveform, light.tab])} / ${JSON.stringify([back.paper, back.waveform, back.tab])})`);
  }
  return dark;
}

async function shot(name) {
  await sleep(150);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
  const out = await pastTheEdges();
  check(out.length === 0, `${name}: nothing past the window's edges, no sideways scroll${out.length ? " (" + out.join("; ") + ")" : ""}`);
}

/**
 * What sticks out of the window sideways: the page scrolling sideways, or a visible element past
 * the left or right edge that no box of its own holds: a scrolling one (the tab's notation may
 * scroll) or one that clips it (the chord strip runs under its window). That box is checked too.
 */
const pastTheEdges = () =>
  evaluate(`(() => {
    const root = document.documentElement;
    const out = [];
    if (root.scrollWidth > root.clientWidth + 1) out.push("the page scrolls sideways by " + (root.scrollWidth - root.clientWidth) + " px");
    const right = root.clientWidth;
    const held = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const x = getComputedStyle(p).overflowX;
        if (x !== "visible") return true;
      }
      return false;
    };
    const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.classList.length ? "." + [...el.classList].slice(0, 2).join(".") : "") + (el.dataset.testid ? "[" + el.dataset.testid + "]" : "");
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right <= right + 1 && r.left >= -1) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || st.position === "fixed" && el.closest(".drop-overlay")) continue;
      if (el.closest(".visually-hidden") || (st.clip && st.clip !== "auto") || st.clipPath === "inset(50%)") continue;
      if (held(el)) continue;
      out.push(name(el) + " " + Math.round(r.left) + ".." + Math.round(r.right));
      if (out.length > 6) break;
    }
    return out;
  })()`);

const dispatch = (action) => evaluate(`window.__musicEncoderTest.dispatch(${JSON.stringify(action)})`);
const state = () => evaluate("window.__musicEncoderTest.state()");
const clickText = (text) =>
  evaluate(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error("no button " + ${JSON.stringify(text)}); b.click(); return true; })()`);
const scrollTo = (selector, block = "start") => evaluate(`(document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: ${JSON.stringify(block)} }), true)`);
const key = async (k) => {
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...k });
  await sleep(120);
};
const TAB = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 };

async function load(pageUrl) {
  await scheme("light");
  await send("Page.navigate", { url: pageUrl });
  await waitFor("!!window.__musicEncoderTest", 30000);
  // The theme is read from the webview's storage before the first render: Sienna Grit with
  // nothing saved, Pastel Hand-Drawn when chosen. Set it, then reload.
  const saved = await evaluate(`localStorage.getItem("musicEncoder.theme")`);
  if (saved !== (theme === "sienna" ? null : theme)) {
    await evaluate(theme === "sienna" ? `(localStorage.removeItem("musicEncoder.theme"), true)` : `(localStorage.setItem("musicEncoder.theme", ${JSON.stringify(theme)}), true)`);
    await send("Page.reload");
    await sleep(300);
    await waitFor("!!window.__musicEncoderTest", 30000);
  }
  check((await evaluate(`document.documentElement.dataset.theme ?? "default"`)) === theme, theme === "sienna" ? "nothing saved: the page is in Sienna Grit, the default" : `${theme}, chosen: the page is in it`);
  await evaluate("document.fonts.ready.then(() => true)");
  await sleep(600);
}

// 1. Onboarding: the first-launch engine setup.
await load(`${url}${url.includes("?") ? "&" : "?"}setup=fresh`);
await waitFor(`!!document.querySelector(".setup-card")`, 10000);
await pair("01-onboarding");

// 2. The start screen: open a track, the library, the tools that need no track.
await load(url);
await waitFor(`!!document.querySelector(".dropzone")`, 10000);
const dark = await pair("02-start");
if (theme === "default") check(dark.textures.includes("dark"), "the night textures were rasterised on the first switch");

const ESCAPE = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
const panel = {
  open: async () => {
    await evaluate(`(document.querySelector('[data-testid="open-utilities"]').click(), true)`);
    await waitFor(`!!document.querySelector('[data-testid="utilities-panel"]')`, 5000);
    await sleep(400); // slid in (220 ms), and the app beside it laid out again
  },
  // Gone, or sliding out (utilities-v2): closed either way.
  shown: () => evaluate(`!!document.querySelector('[data-testid="utilities-panel"]:not([data-state="closing"])')`),
  /** Docked (utilities-v2): the app ends where the panel starts, so the panel hides none of it. */
  beside: () =>
    evaluate(`(() => { const p = document.querySelector('[data-testid="utilities-panel"]').getBoundingClientRect(); const a = document.querySelector(".app").getBoundingClientRect();
      return { dock: document.querySelector('[data-testid="utilities-panel"]').dataset.dock, app: Math.round(a.right), panel: Math.round(p.left), width: Math.round(p.width), window: document.documentElement.clientWidth }; })()`),
  start: (beats) =>
    evaluate(`(() => { const s = document.querySelector('[data-testid="steady-beats"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "${beats}"); s.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector('[data-testid="steady-toggle"]').click(); return true; })()`),
  button: () => evaluate(`document.querySelector('[data-testid="steady-toggle"]')?.textContent.trim() ?? null`),
};

// 2b. The Utilities panel with no song: opened from the top bar, the focus on its heading, the
//     metronome running at 7 beats; Esc closes it, the focus back on the button, the metronome stopped.
await panel.open();
check((await evaluate("document.activeElement?.id")) === "utilities-title", "17-utilities-panel: the focus moved to the panel's heading");
await panel.start(7);
await sleep(300);
check((await panel.button()) === "Stop", "17-utilities-panel: the steady metronome started");
const beside17 = await panel.beside();
check(beside17.dock === "docked" && Math.abs(beside17.app - beside17.panel) <= 1, `17-utilities-panel: docked, the app beside it ending at its edge (${JSON.stringify(beside17)})`);
await pair("17-utilities-panel-no-song");
await key(ESCAPE);
await sleep(400);
check(!(await panel.shown()), "17-utilities-panel: Esc closed it");
check((await evaluate("document.activeElement?.dataset.testid")) === "open-utilities", "17-utilities-panel: the focus went back to the Utilities button");
await panel.open();
check((await panel.button()) === "Start", "17-utilities-panel: closing it stopped the metronome");
await evaluate(`(() => { const s = document.querySelector('[data-testid="steady-beats"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "4"); s.dispatchEvent(new Event("change", { bubbles: true })); document.querySelector('[data-testid="utilities-close"]').click(); window.scrollTo(0, 0); return true; })()`);
await sleep(400);
check(!(await panel.shown()), "17-utilities-panel: the X closed it");
// The focus went back to the Utilities button: off it, so its ring is not in the next shots.
await evaluate("document.activeElement.blur(), true");

// 3. Processing.
await evaluate(`void window.__musicEncoderTest.separateFile("perf-track.wav"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "running" && window.__musicEncoderTest.state().progress.percent >= 40`, 30000);
await pair("03-processing");
await waitFor(`window.__musicEncoderTest.state().phase === "ready"`, 180000);
await sleep(1500);

// 4. The mixer, About this track and the player bar, nothing touched.
await evaluate("window.scrollTo(0, 0), true");
await pair("04-mixer", { expectCanvas: true });

// 5. The mixer in use: played to 42 %, the last part muted, the first quieter, row 2 highlighted.
const names = (await state()).mixer.channels.map((c) => c.name);
await evaluate("window.__musicEncoderEngine.seek(window.__musicEncoderEngine.duration * 0.42), true");
await dispatch({ type: "toggle_mute", name: names[names.length - 1] });
await dispatch({ type: "set_volume", name: names[0], db: -9 });
await dispatch({ type: "focus_channel", name: names[1] });
await sleep(300);
await pair("05-mixer-in-use", { expectCanvas: true });

// 5b. The Utilities panel over the song: the mixer stays as it is beside it, and the metronome
//     keeps clicking while the page scrolls; the button closes it.
await panel.open();
await panel.start(4);
await sleep(300);
const beside18 = await panel.beside();
check(beside18.dock === "docked" && Math.abs(beside18.app - beside18.panel) <= 1, `18-utilities-panel: docked beside the mixer, which ends at its edge (${JSON.stringify(beside18)})`);
await pair("18-utilities-panel-over-song", { expectCanvas: true });
await evaluate("window.scrollTo(0, 600), true");
await sleep(300);
check((await panel.shown()) && (await panel.button()) === "Stop" && (await evaluate(`!!document.querySelector(".channel")`)), "18-utilities-panel: open and clicking over the mixer, which is still there");
await evaluate(`(document.querySelector('[data-testid="open-utilities"]').click(), window.scrollTo(0, 0), true)`);
await sleep(400);
check(!(await panel.shown()), "18-utilities-panel: the button closed it");
await evaluate("document.activeElement.blur(), true");

// 6. Keyboard focus rings.
await evaluate("document.querySelector('.btn-play, button[aria-label=\"Play\"]').focus(), true");
await key(TAB);
await key({ ...TAB, modifiers: 8 });
await pair("06-focus-ring");
await evaluate("document.activeElement.blur(), true");

// 7. Play along: two cards that start closed, Chords (sections, diagrams, the chord strip, then
//    the lyrics) and Tab with its canvas; each is opened for its shot and closed after.
const openCard = (id, open) =>
  evaluate(`(() => { const b = document.querySelector('[data-testid="${id}"]'); if ((b.getAttribute("aria-expanded") === "true") !== ${open}) b.click(); return true; })()`);
await openCard("chords-toggle", true);
await sleep(300);
await scrollTo('[data-testid="playalong"]');
await waitFor(`!!document.querySelector('[data-testid="chord-strip"]')`, 15000);
await pair("07-playalong-chords");
await scrollTo("#pa-lyrics-title");
await pair("08-playalong-lyrics");
await openCard("chords-toggle", false);
await openCard("tab-toggle", true);
await sleep(300);
await evaluate(`document.querySelector('[data-testid="playalong-tab"]')?.scrollIntoView({ block: 'start' }), true`);
await waitFor(`!!document.querySelector("canvas.tab-canvas")`, 15000);
await scrollTo(".tab-view", "center");
await pair("09-playalong-tab", { expectCanvas: true });
await openCard("tab-toggle", false);
await evaluate("document.activeElement.blur(), true");
await evaluate(`document.querySelector('[data-testid="playalong"]')?.scrollIntoView({ block: 'start' }), true`);

// 8. Dialogs and menus: export, settings (the engine picker), the Fix menu and one of its
//    dialogs, and the top bar's Library | New track.
await evaluate("window.scrollTo(0, 0), true");
await evaluate(`document.querySelector('[data-testid="open-export"]').click(), true`);
await waitFor(`!!document.querySelector('[data-testid="export-mix"]')`, 5000);
await pair("10-dialog-export");
await clickText("Close");
await clickText("Settings");
await waitFor(`['ready','error'].includes(document.querySelector('[data-testid="model-field"]')?.dataset.state)`, 30000);
await pair("11-dialog-settings");
await clickText("Close");
const ESC = ESCAPE;
await evaluate(`document.querySelector('[data-testid="fix-menu"]').click(), true`);
await waitFor(`!!document.querySelector('[role="menu"]')`, 5000);
await pair("12-fix-menu");
await evaluate(`document.querySelector('[data-testid="fix-part"]').click(), true`);
await waitFor(`!!document.querySelector("dialog[open].fix-dialog")`, 5000);
// The part highlighted in the mixer is picked; the first answer shows its repair under the question.
await evaluate(`document.querySelector('dialog[open].fix-dialog input[name$="-problem"]')?.click(), true`);
await sleep(300);
await pair("13-fix-dialog");
await key(ESC);
await waitFor(`!document.querySelector("dialog[open]")`, 5000);
await evaluate(`document.querySelector('[data-testid="open-new"]').click(), true`);
await waitFor(`!!document.querySelector("dialog[open]")`, 5000);
await sleep(300);
await pair("14-dialog-new-track");
await key(ESC);
await waitFor(`!document.querySelector("dialog[open]")`, 5000);
await evaluate(`document.querySelector('[data-testid="open-library"]').click(), true`);
await waitFor(`!!document.querySelector("dialog[open]")`, 5000);
await sleep(300);
await pair("15-dialog-library");
await key(ESC);

// 9. A status notice and an error.
await evaluate(`void window.__musicEncoderTest.separateFile("missing-file.wav.missing"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "error"`, 30000);
await pair("16-error");

await scheme("light");
await dispatch({ type: "reset" });
await send("Emulation.clearDeviceMetricsOverride");
close();
console.log(failures.length ? `${failures.length} check(s) failed` : "all checks passed");
process.exit(failures.length ? 1 : 0);
