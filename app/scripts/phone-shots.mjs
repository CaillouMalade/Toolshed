// The page as the Android app shows it (v0.5.0-beta.3), checked and photographed in a desktop
// Chromium: a phone held upright (390 x 844) or the Galaxy Z Fold's inner screen (750 x 832),
// in either theme, light or dark. Before the page loads, a stand-in for MainActivity's bridge
// (window.ToolshedAndroid) is put on it, as the shell does, so the page lays itself out for the
// phone (mobile/phone.css); the browser preview answers the phone's native player and Android's
// back button (src/dev/browserPreview.ts). Taps are touch events.
//
//   node scripts/phone-shots.mjs --url <http://host:port/?preview=<run>> [--port 9333]
//        [--out screenshots/phone] [--width 390] [--height 844] [--theme <id: sienna|default|...>]
//        [--scheme light|dark]
//
// Start the browser with a microphone it can open without asking (the tuner):
//   msedge --headless=new --remote-debugging-port=9333 --use-fake-ui-for-media-stream
//          --use-fake-device-for-media-stream [--use-file-for-fake-audio-capture=<file.wav>]
//          --autoplay-policy=no-user-gesture-required --user-data-dir=<empty dir>
// (scripts/tuner-check.mjs --make-wav makes a sound to tune to.)
//
// Checks: the page tells the shell its theme (the system bars' colour); Settings shows Theme;
// the top bar's Utilities button opens the panel, a sheet on the screen's bottom edge over a
// dimmed page under 700 px, the desktop's drawer on the right from 700 px; its controls, and
// a track's page's, are at least 44 px; Android's back closes the panel before it leaves a
// track, then leaves it; the page going out of sight (the app in the background, the screen
// off) stops the metronome and the tuner; a refused microphone says how to allow it and opens
// Android's settings. Exits 1 if a check fails. What only a phone can tell (the permission prompt, the back gesture, the
// audio's timing) is not checked here. The output folder is git-ignored.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, sleep } from "./cdp.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const port = Number(flag("--port", 9333));
const url = flag("--url");
const outDir = resolve(flag("--out", "screenshots/phone"));
const width = Number(flag("--width", 390));
const height = Number(flag("--height", 844));
const theme = flag("--theme", "sienna");
const scheme = flag("--scheme", "light");
if (!url || !/^[a-z0-9-]+$/.test(theme) || !["light", "dark"].includes(scheme)) {
  console.error("usage: node scripts/phone-shots.mjs --url <page url> [--port 9333] [--out dir] [--width 390] [--height 844] [--theme <id: sienna|default|...>] [--scheme light|dark]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const sheet = width < 700;
const tag = `${width}x${height}-${theme}-${scheme}`;

const { send, evaluate, waitFor, close } = await connect(port);
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

/** A tap (touch start and end) in the middle of the first element matching `selector`. */
async function tap(selector) {
  const p = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
    e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!p) throw new Error(`nothing matches ${selector}`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(250);
}

async function shot(name) {
  await sleep(450);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, `${tag}-${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}

const panelOpen = () => evaluate(`!!document.querySelector('[data-testid="utilities-panel"]')`);
const phase = () => evaluate(`window.__musicEncoderTest.state().phase`);
const pressBack = () => evaluate(`window.__musicEncoderPreview.pressBack()`);
const steadyRunning = () => evaluate(`document.querySelector('[data-testid="steady-toggle"]')?.textContent.trim() === "Stop"`);
const tunerOn = () => evaluate(`document.querySelector('[data-testid="tuner-toggle"]')?.checked === true`);
/** The page out of sight and back, as Android does when the app goes to the background. */
const visibility = (state) =>
  evaluate(`(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${JSON.stringify(state)} });
    document.dispatchEvent(new Event("visibilitychange")); return true; })()`);
/** Interactive things in the element smaller than 44 px across or high (a box's own square
 *  aside: its label is the target). */
const smallTargets = (root) =>
  evaluate(`(() => { const root = document.querySelector(${JSON.stringify(root)}); if (!root) return ["no " + ${JSON.stringify(root)}];
    const out = [];
    for (const e of root.querySelectorAll("button, select, a[href], input:not([type=checkbox]):not([type=radio]), label.check, summary")) {
      const r = e.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(e).visibility === "hidden") continue;
      if (r.width < 44 || r.height < 44) out.push((e.dataset.testid || e.getAttribute("aria-label") || e.textContent.trim().slice(0, 24) || e.tagName) + " " + Math.round(r.width) + "x" + Math.round(r.height));
    }
    return out; })()`);

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
// MainActivity's bridge, before any of the page's scripts; what the page tells it is kept.
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `window.__shell = { themes: [], settings: 0 };
    window.ToolshedAndroid = { ready: () => "[]", pickFile() {}, setTheme(t) { window.__shell.themes.push(t); }, openAppSettings() { window.__shell.settings++; } };`,
});
await send("Page.navigate", { url });
await waitFor("!!window.__musicEncoderTest", 30000);
await evaluate(theme === "sienna" ? `(localStorage.removeItem("musicEncoder.theme"), true)` : `(localStorage.setItem("musicEncoder.theme", ${JSON.stringify(theme)}), true)`);
await send("Page.reload", { ignoreCache: true });
await sleep(500);
await waitFor("!!window.__musicEncoderTest", 30000);
await evaluate("document.fonts.ready.then(() => true)");
await sleep(400);

// The start screen.
const look = await evaluate(`({ android: document.documentElement.classList.contains("android"), theme: document.documentElement.dataset.theme ?? "default",
  told: window.__shell.themes.at(-1) ?? null, paper: getComputedStyle(document.body).backgroundColor })`);
check(look.android, "the page is laid out as the Android app");
check(look.theme === theme, `the page is in ${theme} (${look.theme})`);
check(look.told === theme, `the shell was told the theme, for the system bars (${look.told})`);
console.log(`     paper ${look.paper}`);
check((await smallTargets(".topbar")).length === 0, `the top bar's buttons are 44 px or more (${(await smallTargets(".topbar")).join(", ") || "all"})`);
await shot("01-start");

// The Utilities panel over the start screen.
await tap('[data-testid="open-utilities"]');
check(await panelOpen(), "the top bar's Utilities button opens the panel");
const box = await evaluate(`(() => { const r = document.querySelector('[data-testid="utilities-panel"]').getBoundingClientRect();
  const s = document.querySelector('[data-testid="utilities-scrim"]'); const sr = s && getComputedStyle(s).display !== "none";
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, scrim: !!sr, vw: innerWidth, vh: innerHeight }; })()`);
if (sheet) {
  check(Math.abs(box.bottom - box.vh) < 1 && box.left === 0 && Math.abs(box.right - box.vw) < 1, `a sheet on the bottom edge, the screen's width (${Math.round(box.left)}-${Math.round(box.right)}, bottom ${Math.round(box.bottom)} of ${box.vh})`);
  check(box.top >= 47, `the page shows above the sheet (top ${Math.round(box.top)})`);
  check(box.scrim, "the page behind the sheet is dimmed");
} else {
  check(Math.abs(box.right - box.vw) < 1 && box.width < 400, `the desktop's drawer on the right (${Math.round(box.width)} px wide)`);
  check(!box.scrim, "no dimmed page beside the drawer");
}
const small = await smallTargets(".utilities-panel");
check(small.length === 0, `the panel's controls are 44 px or more (${small.join(", ") || "all"})`);
await shot("02-utilities");

// The metronome stops when the app goes out of sight.
await tap('[data-testid="steady-toggle"]');
check(await steadyRunning(), "the metronome starts");
await visibility("hidden");
await sleep(200);
check(!(await steadyRunning()), "the app going to the background stops the metronome");
await visibility("visible");

// The tuner, listening, then out of sight.
await tap('[data-testid="tuner-toggle"]');
await waitFor(`document.querySelector('[data-testid="tuner-readout"]')`, 10000).catch(() => {});
await sleep(2500);
check(await tunerOn(), "Listen opens the microphone");
await evaluate(`(() => { const p = document.querySelector('[data-testid="utilities-panel"]'); p.scrollTop = p.scrollHeight; return true; })()`);
await shot("03-tuner");
await visibility("hidden");
await sleep(200);
check(!(await tunerOn()), "the app going to the background stops the tuner");
await visibility("visible");

// Back closes the panel and stays on the start screen.
check(await pressBack(), "the page listens to back while the panel is open");
await sleep(300);
check(!(await panelOpen()) && (await phase()) === "idle", "back closes the panel");

// A song, the panel over it, back twice.
await evaluate(`void window.__musicEncoderTest.separateFile("perf-track.wav"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "ready"`, 120000);
await sleep(1500);
await evaluate("window.scrollTo(0, 0), true");
await shot("04-song");
const smallOnTrack = await smallTargets("body");
check(smallOnTrack.length === 0, `a track's page: every control is 44 px or more (${smallOnTrack.join(", ") || "all"})`);
await tap('[data-testid="open-utilities"]');
await shot("05-song-utilities");
await pressBack();
await sleep(300);
check(!(await panelOpen()) && (await phase()) === "ready", "on a track, back closes the panel first and the track stays");
await pressBack();
await sleep(500);
check((await phase()) === "idle", "back again leaves the track for the start screen");

// A microphone refused: what to do, and Android's settings.
await tap('[data-testid="open-utilities"]');
await evaluate(`(navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("refused", "NotAllowedError")), true)`);
await tap('[data-testid="tuner-toggle"]');
await sleep(400);
const error = await evaluate(`document.querySelector('[data-testid="tuner-error"]')?.textContent ?? null`);
check(/Android's settings/.test(error ?? ""), `a refused microphone says how to allow it (${error})`);
await evaluate(`(() => { const p = document.querySelector('[data-testid="utilities-panel"]'); p.scrollTop = p.scrollHeight; return true; })()`);
await shot("06-mic-refused");
await tap('[data-testid="tuner-app-settings"]');
check((await evaluate("window.__shell.settings")) === 1, "Open Android settings asks the shell for Toolshed's settings page");
await tap('[data-testid="utilities-close"]');

// Settings: Theme is there on the phone.
await tap(".topbar-actions .btn-ghost");
await waitFor(`document.querySelector('[data-testid="theme"]')`, 5000).catch(() => {});
check(await evaluate(`!!document.querySelector('[data-testid="theme"]')`), "Settings shows Theme");
const choices = await evaluate(`Array.from(document.querySelectorAll('input[name="theme"]'), input => input.value)`);
check(choices.join() === "sienna,default,glass,analog-digital,ultramarine,tube-amp,caldera-glacier,hearth", "Settings lists all eight themes");
await evaluate(`document.querySelector('[data-testid="theme"]').scrollIntoView({ block: "center" }), true`);
await shot("07-settings-theme");
await pressBack();

close();
if (failures.length) {
  console.error(`${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("all checks passed");
