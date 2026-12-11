#!/usr/bin/env node
// The Utilities panel as v2 makes it (utilities-v2, 2026-12-11), in a real Chromium through the
// browser preview: docked beside the app, resized by dragging, by the keys and by a double-click,
// its width kept; the mixer's canvases following; the tuner's reference notes played (and
// rendered offline to measure their pitch and their edges); the microphone ignored while one
// sounds; the open tunings. Screenshots in light and dark.
//
//   node scripts/utilities-check.mjs --url <http://host:port/?preview=<run>> [--port 9333]
//        [--out screenshots/utilities] [--width 1440] [--height 900] [--theme <id>]
//
// Start Edge as for tuner-check.mjs (a generated WAV as its microphone, which never hears the
// reference tone: what is checked is that the tuner ignores the microphone while it sounds).
// The run folder needs play-along files (mock engine `chords`, `tab --part guitar`). Exits 1 if
// a check fails. The output folder is git-ignored.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, sleep } from "./cdp.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const port = Number(flag("--port", 9333));
const url = flag("--url");
const width = Number(flag("--width", 1440));
const height = Number(flag("--height", 900));
const theme = flag("--theme", "sienna");
const outDir = resolve(flag("--out", `screenshots/utilities/${theme}-${width}`));
if (!url || !/^[a-z0-9-]+$/.test(theme)) {
  console.error("usage: node scripts/utilities-check.mjs --url <page url> [--port 9333] [--out dir] [--width 1440] [--height 900] [--theme <id>]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const { send, evaluate, waitFor, close } = await connect(port);
await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
const scheme = (value) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
await scheme("light");

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

/** Visible elements past the window's sides, or a sideways scroll (as theme-shots.mjs). */
const pastTheEdges = () =>
  evaluate(`(() => {
    const root = document.documentElement;
    const out = [];
    if (root.scrollWidth > root.clientWidth + 1) out.push("the page scrolls sideways by " + (root.scrollWidth - root.clientWidth) + " px");
    const held = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible") return true; return false; };
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || (r.right <= root.clientWidth + 1 && r.left >= -1)) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || el.closest(".visually-hidden") || st.clipPath === "inset(50%)" || held(el)) continue;
      // The panel sliding: it is fixed and moves out of the window on purpose.
      if (el.closest('[data-testid="utilities-panel"][data-state="closing"]')) continue;
      out.push(el.tagName.toLowerCase() + "." + [...el.classList].slice(0, 2).join(".") + " " + Math.round(r.left) + ".." + Math.round(r.right));
      if (out.length > 6) break;
    }
    return out;
  })()`);

/** What is inside the app's own width: the app ends at the panel; nothing of it is under it. */
const underPanel = () =>
  evaluate(`(() => {
    const p = document.querySelector('[data-testid="utilities-panel"]');
    if (!p) return [];
    const left = p.getBoundingClientRect().left;
    const out = [];
    for (const el of document.querySelectorAll(".app *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.right <= left + 1) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || el.closest(".visually-hidden") || st.clipPath === "inset(50%)" || st.position === "fixed" || el.closest("dialog, .menu, .drop-overlay")) continue;
      let held = false;
      for (let q = el.parentElement; q && !q.classList.contains("app"); q = q.parentElement) if (getComputedStyle(q).overflowX !== "visible" && q.getBoundingClientRect().right <= left + 1) held = true;
      if (held) continue;
      out.push(el.tagName.toLowerCase() + "." + [...el.classList].slice(0, 2).join(".") + " " + Math.round(r.left) + ".." + Math.round(r.right));
      if (out.length > 6) break;
    }
    return out;
  })()`);

async function shot(name, { edges = true } = {}) {
  await sleep(150);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
  if (!edges) return;
  const out = await pastTheEdges();
  check(out.length === 0, `${name}: nothing past the window's edges${out.length ? " (" + out.join("; ") + ")" : ""}`);
  const inside = await evaluate(`(() => { const s = document.querySelector(".utilities-scroll"); return s ? { scroll: s.scrollWidth, client: s.clientWidth } : null; })()`);
  if (inside) check(inside.scroll <= inside.client + 1, `${name}: everything in the panel fits its width, no sideways scroll (${inside.scroll} in ${inside.client})`);
  const tall = await evaluate(`[...document.querySelectorAll(".tuner-ref .tuner-string")].map((b) => Math.round(b.getBoundingClientRect().height)).filter((h) => h > 56)`);
  check(tall.length === 0, `${name}: the note buttons are one line tall${tall.length ? " (" + tall.join(", ") + " px)" : ""}`);
  const under = await underPanel();
  check(under.length === 0, `${name}: nothing of the app under the panel${under.length ? " (" + under.join("; ") + ")" : ""}`);
}

/** Light, then dark, then back to light. */
async function pair(name) {
  await scheme("light");
  await sleep(250);
  await shot(`${name}-light`);
  await scheme("dark");
  await sleep(350);
  await shot(`${name}-dark`);
  await scheme("light");
  await sleep(250);
}

const geometry = () =>
  evaluate(`(() => {
    const p = document.querySelector('[data-testid="utilities-panel"]');
    const s = document.querySelector('[data-testid="utilities-resize"]');
    const a = document.querySelector(".app").getBoundingClientRect();
    const r = p?.getBoundingClientRect();
    return { open: !!p, dock: p?.dataset.dock ?? null, state: p?.dataset.state ?? null, panelLeft: r ? Math.round(r.left) : null, panelWidth: r ? Math.round(r.width) : null,
      panelTop: r ? Math.round(r.top) : null, panelBottom: r ? Math.round(r.bottom) : null,
      appRight: Math.round(a.right), appWidth: Math.round(a.width), window: document.documentElement.clientWidth, height: window.innerHeight,
      sep: s ? { role: s.getAttribute("role"), orientation: s.getAttribute("aria-orientation"), now: Number(s.getAttribute("aria-valuenow")), min: Number(s.getAttribute("aria-valuemin")), max: Number(s.getAttribute("aria-valuemax")), label: s.getAttribute("aria-label"), tab: s.tabIndex } : null,
      saved: localStorage.getItem("musicEncoder.utilitiesWidth") };
  })()`);

const center = (selector) =>
  evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
async function click(selector) {
  await evaluate(`(document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center" }), true)`);
  await sleep(80);
  const { x, y } = await center(selector);
  await mouse("mouseMoved", x, y, { buttons: 0 });
  await mouse("mousePressed", x, y);
  await mouse("mouseReleased", x, y);
  await sleep(80);
}
const key = async (k, modifiers = 0) => {
  const codes = { ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, Escape: 27 };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: codes[k], modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: codes[k], modifiers });
  await sleep(60);
};
const select = (testid, value) =>
  evaluate(`(() => { const s = document.querySelector('[data-testid="${testid}"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${JSON.stringify(String(value))}); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
const refNames = () => evaluate(`[...document.querySelectorAll('.tuner-ref .tuner-string')].map((b) => b.getAttribute("aria-label"))`);
const pressed = () => evaluate(`[...document.querySelectorAll('.tuner-ref .tuner-string[aria-pressed="true"]')].map((b) => b.getAttribute("aria-label"))`);

/** The first width in a window `w` px wide without its scrollbar (utilitiesDock.ts). */
const defaultFor = (w) => Math.min(336, Math.max(260, Math.min(Math.floor(w / 2), w - 360)));

async function load() {
  await send("Page.navigate", { url });
  await waitFor("!!window.__musicEncoderTest", 30000);
  await evaluate(`(() => {
    ${theme === "sienna" ? `localStorage.removeItem("musicEncoder.theme");` : `localStorage.setItem("musicEncoder.theme", ${JSON.stringify(theme)});`}
    for (const k of ["musicEncoder.utilitiesWidth", "musicEncoder.tunerTuning", "musicEncoder.tunerOctave"]) localStorage.removeItem(k);
    return true; })()`);
  await send("Page.reload");
  await sleep(300);
  await waitFor("!!window.__musicEncoderTest", 30000);
  await evaluate("document.fonts.ready.then(() => true)");
  await waitFor(`!!document.querySelector(".dropzone")`, 10000);
  await sleep(400);
  check((await evaluate(`document.documentElement.dataset.theme ?? "default"`)) === theme, `the page is in ${theme}`);
}

// ---------- 1. Closed, then open: docked, the app beside it ----------
await load();
let g = await geometry();
check(!g.open && g.appWidth === g.window, `closed: the app takes the whole window (${g.appWidth} of ${g.window})`);
await pair("u01-start-closed");

await click('[data-testid="open-utilities"]');
await sleep(80);
const sliding = await evaluate(`(() => { const p = document.querySelector('[data-testid="utilities-panel"]'); return { anim: getComputedStyle(p).animationName, x: Math.round(new DOMMatrix(getComputedStyle(p).transform).m41), app: Math.round(document.querySelector(".app").getBoundingClientRect().width) }; })()`);
check(sliding.anim === "utilities-slide-in" && sliding.x > 0 && sliding.app > width - 336, `it slides in, the app narrowing with it (${JSON.stringify(sliding)})`);
await sleep(400);
g = await geometry();
check(g.dock === "docked", `docked (${g.dock})`);
check(g.panelWidth === defaultFor(g.window), `${defaultFor(g.window)} px wide at first in a ${g.window} px window (${g.panelWidth})`);
check(Math.abs(g.appRight - g.panelLeft) <= 1 && g.appWidth === g.window - g.panelWidth, `the app narrowed to the panel's edge (app ${g.appWidth}, ends ${g.appRight}; panel from ${g.panelLeft})`);
check(g.panelTop === 0 && g.panelBottom === g.height, `full height (${g.panelTop}..${g.panelBottom} of ${g.height})`);
check(g.sep?.role === "separator" && g.sep.orientation === "vertical" && g.sep.label === "Resize Utilities" && g.sep.tab === 0, `its edge is a focusable vertical separator named "Resize Utilities" (${JSON.stringify(g.sep)})`);
check(g.sep?.now === g.panelWidth && g.sep.min === 260 && g.sep.max === Math.max(260, Math.min(Math.floor(g.window / 2), g.window - 360)), `the separator's value is the width, 260 to its maximum (${JSON.stringify(g.sep)})`);
check((await evaluate("document.activeElement?.id")) === "utilities-title", "the focus moved to the panel's heading");
await pair("u02-start-open");

// ---------- 2. Resized: keys, drag, double-click; kept ----------
await evaluate(`(document.querySelector('[data-testid="utilities-resize"]').focus(), true)`);
const w0 = (await geometry()).panelWidth;
await key("ArrowLeft");
await key("ArrowLeft");
g = await geometry();
const max = g.sep.max;
check(g.panelWidth === Math.min(max, w0 + 32) && g.sep.now === g.panelWidth && g.appWidth === g.window - g.panelWidth, `two ← widen it by 16 px each, the app following at once (${w0} -> ${g.panelWidth}; app ${g.appWidth})`);
await key("ArrowRight", 8); // Shift
g = await geometry();
check(g.panelWidth === Math.max(260, Math.min(max, w0 + 32) - 64), `Shift+→ narrows it by 64 px (${g.panelWidth})`);
await key("End");
g = await geometry();
// (The page may gain its scrollbar meanwhile: then the widest is half of the narrower width.)
await sleep(200);
g = await geometry();
check(g.panelWidth === g.sep.max && g.sep.max === Math.min(Math.floor(g.window / 2), g.window - 360) && g.appWidth >= 360 && Math.abs(g.appRight - g.panelLeft) <= 1, `End: the widest, ${g.panelWidth} px in a ${g.window} px window, the app ${g.appWidth} px beside it`);
check(Number(g.saved) >= g.panelWidth, `the width is kept (${g.saved})`);
await evaluate("document.activeElement.blur(), true");
await pair("u03-start-widest");
await evaluate(`(document.querySelector('[data-testid="utilities-resize"]').focus(), true)`);
await key("Home");
g = await geometry();
check(g.panelWidth === 260, `Home: the narrowest, 260 px (${g.panelWidth})`);
await evaluate("document.activeElement.blur(), true");

// Drag its edge 120 px to the left, in steps, as a hand would.
{
  const { x, y } = await center('[data-testid="utilities-resize"]');
  const before = (await geometry()).panelWidth;
  await mouse("mouseMoved", x, y, { buttons: 0 });
  await mouse("mousePressed", x, y);
  for (let i = 1; i <= 6; i++) {
    await mouse("mouseMoved", x - i * 20, y);
    await sleep(20);
  }
  const during = await evaluate(`({ resizing: "utilitiesResizing" in document.documentElement.dataset, transition: getComputedStyle(document.querySelector(".app")).transitionDuration })`);
  await mouse("mouseReleased", x - 120, y);
  await sleep(150);
  g = await geometry();
  check(during.resizing && during.transition === "0s", `while dragged nothing slides: the app follows the pointer (${JSON.stringify(during)})`);
  check(g.panelWidth === Math.min(max, before + 120) && g.saved === String(g.panelWidth), `dragged 120 px left: ${before} -> ${g.panelWidth} px, kept (${g.saved})`);
  check(!(await evaluate(`"utilitiesResizing" in document.documentElement.dataset`)), "the drag is over when the button is let go");
  // Then a double-click on the edge: back to the first width, and nothing kept.
  const c = await center('[data-testid="utilities-resize"]');
  await mouse("mousePressed", c.x, c.y, { clickCount: 1 });
  await mouse("mouseReleased", c.x, c.y, { clickCount: 1 });
  await mouse("mousePressed", c.x, c.y, { clickCount: 2 });
  await mouse("mouseReleased", c.x, c.y, { clickCount: 2 });
  await sleep(150);
  g = await geometry();
  check(g.panelWidth === defaultFor(g.window) && g.saved === null, `a double-click puts it back to ${defaultFor(g.window)} px (${g.panelWidth}, kept: ${g.saved})`);
}

// Kept across a restart.
await evaluate(`(document.querySelector('[data-testid="utilities-resize"]').focus(), true)`);
await key("Home");
await key("ArrowLeft");
const keptWidth = (await geometry()).panelWidth;
await send("Page.reload");
await waitFor("!!window.__musicEncoderTest", 30000);
await waitFor(`!!document.querySelector(".dropzone")`, 10000);
await click('[data-testid="open-utilities"]');
await sleep(400);
g = await geometry();
check(g.panelWidth === keptWidth, `reopened after a restart at the width it was left (${keptWidth} -> ${g.panelWidth})`);

// Closed: it slides out, the app takes the window again, the focus back on the button.
await key("Escape");
await sleep(60);
const out = await geometry();
check(out.state === "closing", `Esc: it slides out (${out.state})`);
await sleep(400);
g = await geometry();
check(!g.open && g.appWidth === g.window, `then it is gone and the app has the whole window again (${g.appWidth})`);
check((await evaluate("document.activeElement?.dataset.testid")) === "open-utilities", "the focus went back to the Utilities button");
await evaluate("document.activeElement.blur(), true");

// Reduced motion: no slide either way, the app beside it at once.
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }, { name: "prefers-reduced-motion", value: "reduce" }] });
await sleep(100);
await click('[data-testid="open-utilities"]');
await sleep(40);
const still = await evaluate(`(() => { const p = document.querySelector('[data-testid="utilities-panel"]'); return { anim: getComputedStyle(p).animationDuration, x: Math.round(new DOMMatrix(getComputedStyle(p).transform).m41), app: Math.round(document.querySelector(".app").getBoundingClientRect().width), panel: Math.round(p.getBoundingClientRect().width), window: document.documentElement.clientWidth }; })()`);
check(still.anim === "0s" && still.x === 0 && still.app === still.window - still.panel, `reduced motion: open at once, no slide (${JSON.stringify(still)})`);
await key("Escape");
await sleep(40);
check(!(await evaluate(`!!document.querySelector('[data-testid="utilities-panel"]')`)) && (await geometry()).appWidth === (await geometry()).window, "reduced motion: closed at once");
await scheme("light");
await evaluate("document.activeElement.blur(), true");

// ---------- 3. The mixer and the tab beside it ----------
await evaluate(`void window.__musicEncoderTest.separateFile("perf-track.wav"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "ready"`, 180000);
await sleep(1500);
await evaluate("window.scrollTo(0, 0), true");
const canvases = () =>
  evaluate(`(() => [...document.querySelectorAll(".channel canvas.waveform, canvas.tab-canvas")].filter((c) => c.offsetParent).map((c) => ({ cls: c.className, css: Math.round(c.getBoundingClientRect().width), px: c.width, dpr: window.devicePixelRatio })))()`);
const canvasesFit = (list) => list.length > 0 && list.every((c) => Math.abs(c.px - Math.round(c.css * c.dpr)) <= 2);
const wide = await canvases();
await click('[data-testid="open-utilities"]');
await sleep(500);
const docked = await canvases();
check(canvasesFit(docked) && docked[0].css < wide[0].css, `the waveforms were drawn again at their new width (${wide[0]?.css} -> ${docked[0]?.css} px; ${docked.length} canvases, each its size)`);
await pair("u04-mixer-docked");
await evaluate(`(document.querySelector('[data-testid="utilities-resize"]').focus(), true)`);
await key("End");
await sleep(300);
const narrow = await canvases();
check(canvasesFit(narrow), `widest panel: every canvas drawn at its size (${narrow.map((c) => c.css + "/" + c.px).join(", ")})`);
await evaluate("document.activeElement.blur(), true");
await pair("u05-mixer-widest");
// The tab card open beside the panel.
await evaluate(`(() => { const b = document.querySelector('[data-testid="tab-toggle"]'); if (b && b.getAttribute("aria-expanded") !== "true") b.click(); return true; })()`);
await sleep(300);
if (await evaluate(`!!document.querySelector('[data-testid="tab-toggle"]')`)) {
  await waitFor(`!!document.querySelector("canvas.tab-canvas")`, 15000).catch(() => {});
  await evaluate(`(document.querySelector("canvas.tab-canvas") ?? document.querySelector('[data-testid="tab-toggle"]')).scrollIntoView({ block: "center" }), true`);
  await sleep(500);
  const tab = (await canvases()).filter((c) => c.cls.includes("tab-canvas"));
  check(tab.length > 0 && canvasesFit(tab), `the tab is drawn at its width beside the panel (${tab.map((c) => c.css + "/" + c.px).join(", ")})`);
  await pair("u06-tab-docked");
}
// The chords card (its chord shapes are SVG, laid out again, not redrawn) beside the widest panel.
await evaluate(`(() => { const b = document.querySelector('[data-testid="tab-toggle"]'); if (b?.getAttribute("aria-expanded") === "true") b.click(); const c = document.querySelector('[data-testid="chords-toggle"]'); if (c && c.getAttribute("aria-expanded") !== "true") c.click(); return true; })()`);
if (await evaluate(`!!document.querySelector('[data-testid="chords-toggle"]')`)) {
  await waitFor(`!!document.querySelector('[data-testid="chord-strip"]')`, 15000).catch(() => {});
  await evaluate(`(document.querySelector(".chord-diagram") ?? document.querySelector('[data-testid="playalong"]')).scrollIntoView({ block: "center" }), true`);
  await sleep(400);
  check(await evaluate(`[...document.querySelectorAll(".chord-diagram")].length > 0`), "the chord shapes are there beside the panel");
  await pair("u06c-chords-docked");
  await evaluate(`(document.querySelector('[data-testid="chords-toggle"]').click(), true)`);
}
await evaluate(`(document.querySelector('[data-testid="utilities-resize"]').focus(), true)`);
await key("Home");
await evaluate("document.activeElement.blur(), true");
await evaluate("window.scrollTo(0, 0), true");
await pair("u06b-mixer-narrowest-panel");

// ---------- 4. Reference notes ----------
// Every oscillator started, with its frequency and context, to see what a click plays.
await evaluate(`(() => { window.__oscs = []; const start = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (...a) { window.__oscs.push({ hz: this.frequency.value, ctx: this.context }); return start.apply(this, a); }; return true; })()`);
await evaluate(`(document.querySelector('[data-testid="tuner-tuning"]').scrollIntoView({ block: "center" }), true)`);
check(JSON.stringify(await refNames()) === JSON.stringify(["Play C4", "Play C sharp4", "Play D4", "Play D sharp4", "Play E4", "Play F4", "Play F sharp4", "Play G4", "Play G sharp4", "Play A4", "Play A sharp4", "Play B4"]), "chromatic: the twelve notes of octave 4");
await click('.tuner-ref .tuner-string[aria-label="Play A4"]');
let ref = await evaluate(`(async () => { const m = await import("/src/tuner/reference.ts"); return { playing: m.referencePlayer().playing(), sounding: m.referencePlayer().sounding(), oscs: window.__oscs.map((o) => Math.round(o.hz * 1000) / 1000), state: window.__oscs[0]?.ctx.state }; })()`);
check(ref.playing === 69 && ref.oscs[0] === 440 && ref.state === "running", `a click on A4 plays 440 Hz and its harmonics (${ref.oscs.join(", ")}; context ${ref.state})`);
check(JSON.stringify(await pressed()) === JSON.stringify(["Play A4"]), "A4 is pressed while it sounds");
await shot("u07-reference-a4-light", { edges: false });
await click('.tuner-ref .tuner-string[aria-label="Play E4"]');
check(JSON.stringify(await pressed()) === JSON.stringify(["Play E4"]), "a click on E4 replaces A4");
await click('.tuner-ref .tuner-string[aria-label="Play E4"]');
await sleep(60);
check((await pressed()).length === 0, "a second click on E4 stops it");
await select("tuner-octave", 2);
await sleep(100);
check((await refNames())[4] === "Play E2", "octave 2 offers E2");
await click('.tuner-ref .tuner-string[aria-label="Play E2"]');
await sleep(2700);
check((await pressed()).length === 0, "left alone, a tone ends by itself after about two seconds");
check(Math.abs((await evaluate(`window.__oscs.at(-7)?.hz ?? window.__oscs.find((o) => Math.abs(o.hz - 82.407) < 0.01)?.hz`)) - 82.407) < 0.01, "E2 is 82.41 Hz");

// Rendered offline: the pitch, the level, no click at the start, the end or an early stop.
const render = await evaluate(`(async () => {
  const ref = await import("/src/tuner/reference.ts");
  const pitch = await import("/src/tuner/pitch.ts");
  const sr = 48000;
  const measure = async (midi, stopAt) => {
    const ctx = new OfflineAudioContext(1, Math.round(sr * 2.5), sr);
    const player = new ref.ReferencePlayer({ createContext: () => ctx, now: () => 0 });
    player.play(midi);
    if (stopAt) ctx.suspend(stopAt).then(() => { player.stop(); ctx.resume(); });
    const x = (await ctx.startRendering()).getChannelData(0);
    const at = (s) => Math.round(s * sr);
    const diffMax = (a, b) => { let m = 0; for (let i = Math.max(1, at(a)); i < at(b); i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return m; };
    const peak = (a, b) => { let m = 0; for (let i = at(a); i < at(b); i++) m = Math.max(m, Math.abs(x[i])); return m; };
    const block = x.slice(at(0.3), at(0.3) + 4096);
    const est = pitch.detectPitch(block, sr, pitch.analysisSizes(sr).block);
    // A click is a step: the sound jumping from one sample to the next by more than it does while
    // it rings. The start is compared with the 40 ms after the attack (the same harmonics, as
    // loud), an early stop with the 50 ms before it.
    return { hz: est?.hz ?? null, peak: peak(0, 2.5), first: Math.abs(x[0]), startStep: diffMax(0, 0.004), steadyStep: diffMax(0.02, 0.06),
      stopStep: stopAt ? diffMax(stopAt, stopAt + 0.06) : null, beforeStop: stopAt ? diffMax(stopAt - 0.05, stopAt) : null, after: stopAt ? peak(stopAt + ref.RELEASE_SECONDS + 0.01, 2.5) : peak(ref.TONE_SECONDS + 0.03, 2.5), endPeak: peak(ref.TONE_SECONDS - 0.05, ref.TONE_SECONDS) };
  };
  return { e2: await measure(40), a4: await measure(69, 0.5), e1: await measure(28) };
})()`);
for (const [name, want] of [["e2", 82.407], ["e1", 41.203]]) {
  const r = render[name];
  const cents = r.hz ? 1200 * Math.log2(r.hz / want) : null;
  check(cents !== null && Math.abs(cents) < 1.5, `${name.toUpperCase()} rendered reads ${r.hz?.toFixed(3)} Hz on the tuner's own detector (${cents?.toFixed(2)} cents)`);
  check(r.peak > 0.1 && r.peak <= 0.3, `${name.toUpperCase()}: peak level ${r.peak.toFixed(3)} (well under full scale, clearly heard)`);
  check(r.first < 1e-3 && r.startStep <= r.steadyStep * 1.05, `${name.toUpperCase()}: starts from silence with no step (first sample ${r.first.toExponential(1)}, largest step at the start ${r.startStep.toFixed(4)} vs ${r.steadyStep.toFixed(4)} while it rings)`);
  check(r.after < 1e-4 && r.endPeak < 0.02, `${name.toUpperCase()}: dies away to silence (last 50 ms peak ${r.endPeak.toFixed(4)}, after the end ${r.after.toExponential(1)})`);
}
check(render.a4.stopStep <= render.a4.beforeStop * 1.05 && render.a4.after < 1e-4, `A4 stopped at 0.5 s: faded, not cut (largest step ${render.a4.stopStep.toFixed(4)} vs ${render.a4.beforeStop.toFixed(4)} just before; then ${render.a4.after.toExponential(1)})`);
check(Math.abs(1200 * Math.log2(render.a4.hz / 440)) < 1.5, `A4 rendered reads ${render.a4.hz?.toFixed(2)} Hz`);

// ---------- 5. The microphone ignored while a tone sounds ----------
await click('[data-testid="tuner-toggle"]');
await waitFor(`document.querySelector('[data-testid="tuner-readout"]')?.dataset.state === "out" || document.querySelector('[data-testid="tuner-readout"]')?.dataset.state === "in-tune"`, 12000).catch(() => {});
const heardBefore = await evaluate(`document.querySelector('[data-testid="tuner-readout"]')?.dataset.state`);
check(heardBefore === "out" || heardBefore === "in-tune", `listening: the microphone's string is shown (${heardBefore})`);
await click('.tuner-ref .tuner-string[aria-label="Play A2"]');
const states = await evaluate(`(async () => { const out = []; const t0 = performance.now(); while (performance.now() - t0 < 1800) { await new Promise((r) => setTimeout(r, 50)); out.push(document.querySelector('[data-testid="tuner-readout"]')?.dataset.state ?? "none"); } return out; })()`);
check(states.slice(2).every((s) => s === "listening"), `while A2 sounds, nothing is read from the microphone (${states.filter((s) => s === "listening").length} of ${states.length} samples "listening")`);
await waitFor(`document.querySelector('[data-testid="tuner-readout"]')?.dataset.state !== "listening"`, 8000).catch(() => {});
check((await evaluate(`document.querySelector('[data-testid="tuner-readout"]')?.dataset.state`)) !== "listening", "after the tone and its guard, the microphone is read again");

// ---------- 6. The tunings ----------
await select("tuner-tuning", "open-d");
await sleep(500);
check(JSON.stringify(await refNames()) === JSON.stringify(["Play D2", "Play A2", "Play D3", "Play F sharp3", "Play A3", "Play D4"]), "Open D: D2 A2 D3 F♯3 A3 D4");
await waitFor(`!!document.querySelector('.tuner-ref .tuner-string[data-on]')`, 10000).catch(() => {});
const litNow = await evaluate(`document.querySelector('.tuner-ref .tuner-string[data-on]')?.getAttribute("aria-label") ?? null`);
check(litNow === "Play A2" || litNow === "Play D2", `listening in Open D, the string nearest the microphone's note is lit (${litNow})`);
await pair("u08-tuner-open-d-listening");
await click('[data-testid="tuner-toggle"]');
await sleep(200);
const want = {
  dadgad: ["Play D2", "Play A2", "Play D3", "Play G3", "Play A3", "Play D4"],
  "open-e": ["Play E2", "Play B2", "Play E3", "Play G sharp3", "Play B3", "Play E4"],
  "open-g": ["Play D2", "Play G2", "Play D3", "Play G3", "Play B3", "Play D4"],
  "open-c": ["Play C2", "Play G2", "Play C3", "Play G3", "Play C4", "Play E4"],
};
for (const [id, names] of Object.entries(want)) {
  await select("tuner-tuning", id);
  await sleep(150);
  check(JSON.stringify(await refNames()) === JSON.stringify(names), `${id}: ${names.map((n) => n.slice(5)).join(" ")}`);
}
await select("tuner-tuning", "open-g");
await sleep(150);
await click('.tuner-ref .tuner-string[aria-label="Play G2"]');
await pair("u09-tuner-open-g-playing-g2");
await select("tuner-tuning", "chromatic");
await select("tuner-octave", 4);
await sleep(150);
await pair("u10-tuner-chromatic");

await close();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
