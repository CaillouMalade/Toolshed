#!/usr/bin/env node
// Keyboard-only and accessibility-tree pass over the running app (improvement-loop quality bar:
// keyboard, focus, names). What a screen reader reads comes from Chromium's accessibility tree,
// which this reads through the DevTools protocol; no screen reader is driven.
//
//   node scripts/a11y-check.mjs <input-file> [--port 9222] [--out screenshots/a11y]
//   node scripts/a11y-check.mjs --setup-only [--port 9222] [--out dir]
//        the engine setup screen of a release build started with no engine (an empty
//        MUSIC_ENCODER_DATA_DIR): read and walked, nothing is installed
//
// For each surface (the mixer page with Play along, the Fix menu and one of its dialogs,
// Settings, the engine setup screen opened from Settings):
// - every control in the accessibility tree has a role and a name, and no image is unnamed;
// - a walk with real Tab key presses: each stop is named, shows a focus indicator
//   (:focus-visible with an outline or a box shadow), is on screen and not under the sticky
//   bar; the walk comes back round (no trap) and reaches every enabled control in the DOM;
// - dialogs: Tab stays inside, Escape closes, the focus goes back to what opened it.
// Uses the dev-only hooks of e2e-cdp.mjs. Screenshots of each surface go to --out.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const setupOnly = args.includes("--setup-only");
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/a11y");
if (!input && !setupOnly) {
  console.error("usage: node scripts/a11y-check.mjs <input-file> | --setup-only [--port 9222] [--out dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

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
async function key(keyName, code, vk, modifiers = 0) {
  // Enter and Space carry their text, so a focused button is activated as by a real key press.
  const text = keyName === "Enter" ? "\r" : keyName === " " ? " " : undefined;
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: keyName, code, windowsVirtualKeyCode: vk, modifiers, text, unmodifiedText: text });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(60);
}
const tab = (shift = false) => key("Tab", "Tab", 9, shift ? 8 : 0);
async function shot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, "base64"));
}

await send("Accessibility.enable");
await send("DOM.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

// ---------- the accessibility tree ----------
const CONTROLS = new Set(["button", "link", "checkbox", "radio", "slider", "spinbutton", "combobox", "textbox", "searchbox", "switch", "tab", "menuitem", "listbox", "option", "toggleButton", "PopUpButton", "menuitemcheckbox", "menuitemradio"]);
async function auditTree(surface) {
  const { nodes } = await send("Accessibility.getFullAXTree");
  const live = nodes.filter((n) => !n.ignored);
  const unnamed = [];
  let controls = 0;
  for (const n of live) {
    const role = n.role?.value;
    const name = (n.name?.value ?? "").trim();
    if (CONTROLS.has(role)) {
      controls++;
      if (!name && role !== "option") unnamed.push(`${role}#${n.backendDOMNodeId}`);
    }
    if (role === "image" && !name) unnamed.push(`image#${n.backendDOMNodeId}`);
  }
  const details = [];
  for (const u of unnamed.slice(0, 8)) {
    const id = Number(u.split("#")[1]);
    const { node } = await send("DOM.describeNode", { backendNodeId: id }).catch(() => ({ node: null }));
    details.push(`${u.split("#")[0]} <${node?.localName ?? "?"} ${(node?.attributes ?? []).join(" ").slice(0, 80)}>`);
  }
  check(unnamed.length === 0, `${surface}: every control and image in the accessibility tree is named`, `${controls} controls${unnamed.length ? `; unnamed: ${details.join("; ")}` : ""}`);
  return { controls, unnamed };
}

// ---------- the Tab walk ----------
const DESCRIBE_FOCUS = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + Math.min(r.height / 2, 8);
  const top = document.elementFromPoint(Math.min(Math.max(cx, 0), innerWidth - 1), Math.min(Math.max(cy, 0), innerHeight - 1));
  const bar = document.querySelector(".topbar");
  const barBottom = bar && getComputedStyle(bar).position === "sticky" ? bar.getBoundingClientRect().bottom : 0;
  const ring = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 ? "outline" : cs.boxShadow && cs.boxShadow !== "none" ? "box-shadow" : null;
  return {
    path: el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : ""),
    focusVisible: el.matches(":focus-visible"),
    ring,
    onScreen: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
    uncovered: !!top && (top === el || el.contains(top) || top.contains(el) || !!top.closest("label")?.contains(el)),
    underBar: el.closest(".topbar") ? false : r.top < barBottom - 1,
    inDialog: !!el.closest("dialog[open]"),
    key: el.dataset.a11yKey || (el.dataset.a11yKey = String(Math.random()).slice(2)),
  };
})()`;
async function focusedName() {
  const r = await send("Runtime.evaluate", { expression: "document.activeElement" });
  if (!r.result.objectId) return { role: null, name: "" };
  const { nodes } = await send("Accessibility.getPartialAXTree", { objectId: r.result.objectId, fetchRelatives: false });
  const n = nodes.find((x) => !x.ignored) ?? nodes[0];
  return { role: n?.role?.value ?? null, name: (n?.name?.value ?? "").trim() };
}

/** Tab from the start of `scope` until the focus comes back round; returns the stops. */
async function walk(surface, { scope = "document", inDialog = false, max = 250 } = {}) {
  await evaluate(`(() => { document.activeElement?.blur?.(); const s = ${scope === "document" ? "document.body" : `document.querySelector(${JSON.stringify(scope)})`}; s.setAttribute("tabindex", "-1"); s.focus(); s.removeAttribute("tabindex"); })()`);
  const stops = [];
  const seen = new Set();
  let cameBack = false;
  for (let i = 0; i < max; i++) {
    await tab();
    const d = await evaluate(DESCRIBE_FOCUS);
    if (!d) continue;
    if (seen.has(d.key)) {
      cameBack = true;
      break;
    }
    seen.add(d.key);
    const { role, name } = await focusedName();
    stops.push({ ...d, role, name });
  }
  const problems = [];
  for (const s of stops) {
    if (!s.name) problems.push(`no name: ${s.path} (${s.role})`);
    if (!s.focusVisible || !s.ring) problems.push(`no visible focus: ${s.path} (${s.name})`);
    if (!s.onScreen) problems.push(`off screen: ${s.path} (${s.name})`);
    else if (!s.uncovered || s.underBar) problems.push(`covered: ${s.path} (${s.name})`);
    if (inDialog && !s.inDialog) problems.push(`left the dialog: ${s.path} (${s.name})`);
  }
  check(stops.length > 0 && cameBack, `${surface}: Tab goes round the ${stops.length} stops and back to the first (no trap)`);
  check(problems.length === 0, `${surface}: every Tab stop is named, visibly focused, on screen and uncovered`, problems.slice(0, 10).join("; "));
  // Every enabled, visible control in the scope was reached.
  const missed = await evaluate(`(() => {
    const root = ${scope === "document" ? "document" : `document.querySelector(${JSON.stringify(scope)})`};
    const all = [...root.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')];
    return all.filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest("[inert]") && !el.closest("[hidden]") && !el.closest("details:not([open]) > :not(summary)")
      && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.dataset.a11yKey
      && !(el.type === "radio" && !el.checked && [...root.querySelectorAll('input[type=radio][name="' + el.name + '"]')].some((o) => o.dataset.a11yKey)))
      .map((el) => el.tagName.toLowerCase() + "." + String(el.className).split(" ")[0] + " " + (el.getAttribute("aria-label") || el.textContent.trim().slice(0, 30)));
  })()`);
  check(missed.length === 0, `${surface}: Tab reaches every enabled control`, missed.slice(0, 8).join("; "));
  await evaluate("document.querySelectorAll('[data-a11y-key]').forEach((el) => delete el.dataset.a11yKey)");
  console.log(`  ${surface} tab order: ${stops.map((s) => `${s.role}:${s.name.slice(0, 28)}`).join(" | ")}`);
  return stops;
}

// ---------- surfaces ----------
if (setupOnly) {
  await waitFor("!!document.querySelector('[data-testid=engine-setup]')", 60000, "the setup screen (a release build with no engine?)");
  await sleep(500);
  await auditTree("engine setup");
  await walk("engine setup");
  await shot("engine-setup");
  check(await evaluate("[...document.querySelectorAll('[data-testid=engine-setup] input[type=radio]')].every((r) => !!r.closest('fieldset')?.querySelector('legend'))"), "engine setup: its choices are a group with a legend");
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  ws.close();
  process.exit(failures === 0 ? 0 : 1);
}
await waitFor("!!window.__musicEncoderTest", 60000, "the app's test hook (is this a dev build?)");
if ((await evaluate("window.__musicEncoderTest.state().phase")) !== "ready") {
  await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
  await waitFor("['ready','error'].includes(window.__musicEncoderTest.state().phase)", 20 * 60_000, "the run to finish");
}
check((await evaluate("window.__musicEncoderTest.state().phase")) === "ready", "the run reached the mixer");
await waitFor("!!document.querySelector('[data-testid=playalong]') && !!document.querySelector('[data-testid=fix-menu]')", 60000, "the mixer and Play along");
await evaluate("window.scrollTo(0, 0)");

// 1. The mixer page, Play along included.
await auditTree("mixer page");
await walk("mixer page");
await shot("mixer");

// 2. The Fix menu in the top bar (v0.3: it replaced the Fix button and panel of every row),
// opened from the keyboard: the ARIA menu button pattern.
const FIX = "[data-testid=fix-menu]";
await evaluate(`document.querySelector('${FIX}').focus()`);
await key("Enter", "Enter", 13);
await waitFor("!!document.querySelector('[role=menu]')", 10000, "the Fix menu");
await sleep(200);
check(
  await evaluate(`(() => { const b = document.querySelector('${FIX}'); const id = b.getAttribute('aria-controls'); return b.getAttribute('aria-expanded') === 'true' && !!id && document.getElementById(id)?.getAttribute('role') === 'menu'; })()`),
  "the Fix button names the menu it opens (aria-expanded, aria-controls)",
);
check(await evaluate("['fix-bigger', 'fix-smaller'].includes(document.activeElement?.dataset.testid)"), "Enter opens the menu on its first item");
await auditTree("Fix menu");
await key("ArrowDown", "ArrowDown", 40);
check(await evaluate("document.activeElement?.dataset.testid === 'fix-part'"), "Down moves to the next item");
await key("End", "End", 35);
const lastItem = await evaluate("[...document.querySelectorAll('[role=menu] [role^=menuitem]')].at(-1)?.dataset.testid");
check(await evaluate(`document.activeElement?.dataset.testid === ${JSON.stringify(lastItem)}`), "End moves to the last item", lastItem);
await shot("fix-menu");
await key("Escape", "Escape", 27);
check(await evaluate(`!document.querySelector('[role=menu]') && document.activeElement === document.querySelector('${FIX}')`), "Escape closes the menu and gives the focus back to the Fix button");

// The part dialog, opened from the keyboard: Enter on Fix, Down, Enter on "One part isn't separated well…".
await key("Enter", "Enter", 13);
await waitFor("['fix-bigger', 'fix-smaller'].includes(document.activeElement?.dataset.testid)", 10000, "the Fix menu again");
await key("ArrowDown", "ArrowDown", 40);
await waitFor("document.activeElement?.dataset.testid === 'fix-part'", 10000, "its second item");
await key("Enter", "Enter", 13);
await waitFor("!!document.querySelector('dialog[open].fix-dialog')", 10000, "the Fix dialog");
await sleep(300);
check(await evaluate("!!document.activeElement.closest('dialog[open]')"), "opening a Fix dialog moves the focus into it");
await auditTree("Fix dialog");
await walk("Fix dialog", { scope: "dialog[open]", inDialog: true });
await shot("fix-dialog");
await key("Escape", "Escape", 27);
await sleep(300);
check(await evaluate("!document.querySelector('dialog[open]')"), "Escape closes the Fix dialog");
check(
  await evaluate(`document.activeElement === document.querySelector('${FIX}')`),
  "the focus goes back to the Fix button",
  await evaluate("(() => { const a = document.activeElement; return a ? a.tagName.toLowerCase() + (a.dataset.testid ? ' ' + a.dataset.testid : '') : 'none'; })()"),
);

// 3. Settings: a modal dialog.
const settingsButton = "[aria-label='Settings'], .topbar-actions button[title*='Settings'], .topbar-actions .btn-settings";
const opened = await evaluate(`(() => { const b = document.querySelector(${JSON.stringify(settingsButton)}) ?? [...document.querySelectorAll('.topbar-actions button')].find((x) => /settings/i.test(x.textContent + (x.getAttribute('aria-label') ?? ''))); if (!b) return false; b.focus(); return true; })()`);
check(opened, "the Settings button is found");
await key("Enter", "Enter", 13);
await waitFor("!!document.querySelector('dialog[open]')", 10000, "the Settings dialog");
await sleep(300);
check(await evaluate("!!document.activeElement.closest('dialog[open]')"), "opening Settings moves the focus into it");
await auditTree("Settings");
await walk("Settings", { scope: "dialog[open]", inDialog: true });
await shot("settings");
await key("Escape", "Escape", 27);
await sleep(300);
check(await evaluate("!document.querySelector('dialog[open]')"), "Escape closes Settings");
check(
  await evaluate(`(() => { const a = document.activeElement; return !!a && a.closest('.topbar-actions') !== null; })()`),
  "the focus goes back to the Settings button",
);

// 4. The start screen, then the engine setup screen, from Settings ("Set up the engine…") on the
// start screen, left without installing. Settings offers it only where the app can set its
// engine up (a release build with the engine bundle).
await evaluate("window.__musicEncoderTest.dispatch({ type: 'reset' })");
await waitFor("window.__musicEncoderTest.state().phase === 'idle'", 10000, "the start screen");
await sleep(300);
await auditTree("start screen");
await walk("start screen");
await shot("start");
await evaluate(`(() => { const b = [...document.querySelectorAll('.topbar-actions button')].find((x) => /settings/i.test(x.textContent + (x.getAttribute('aria-label') ?? ''))); b.click(); })()`, { gesture: true });
await waitFor("!!document.querySelector('dialog[open]')", 10000, "Settings again");
const setupLink = await evaluate(`(() => { const b = [...document.querySelectorAll('dialog[open] button')].find((x) => /set up the engine/i.test(x.textContent)); if (!b) return false; b.click(); return true; })()`, { gesture: true });
if (setupLink) {
  await waitFor("!!document.querySelector('[data-testid=engine-setup], .engine-setup')", 10000, "the setup screen");
  await sleep(400);
  await auditTree("engine setup");
  await walk("engine setup");
  await shot("engine-setup");
  // Leave it the way a user would: its own button back, without installing anything.
  const left = await evaluate(`(() => { const b = [...document.querySelectorAll('.engine-setup button, [data-testid=engine-setup] button')].find((x) => /back|not now|cancel|later|close/i.test(x.textContent)); if (!b) return null; const t = b.textContent.trim(); b.click(); return t; })()`, { gesture: true });
  check(!!left, "the setup screen has a way back without installing", left ?? "");
  await sleep(500);
} else {
  console.log("NOTE no \"Set up the engine\" button in Settings in this build: setup screen not checked");
  await key("Escape", "Escape", 27);
}

console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
ws.close();
process.exit(failures === 0 ? 0 : 1);
