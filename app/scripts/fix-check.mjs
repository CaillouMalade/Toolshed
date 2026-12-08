#!/usr/bin/env node
// "When it didn't work properly", checked in the running desktop app through the WebView2
// DevTools protocol (same connection as e2e-cdp.mjs), with real clicks and key presses.
// Screenshots at 1440x900 (and one at 400 px wide).
//
//   node scripts/fix-check.mjs <input-file | --link <url>> [--port 9222] [--out screenshots/fix]
//        [--split-model melband_guitar] [--runs-dir <dir>]
//
// Start the app as for e2e-cdp.mjs (dev build, remote debugging on, the real engine). Checks:
// - the run keeps its original (mix.wav), and O, or "Back to the parts" in the mixer's note,
//   switches between the original and the parts, read back from the audio graph's gains, while
//   it plays;
// - the Fix menu in the top bar has two items only (v0.3.2): the heavier model, and "One part
//   isn't separated well…". Enter opens it on its first item, Escape closes it and gives the
//   focus back; the part dialog asks for the part, then what is wrong with it, and each answer
//   leads to its repair: less bleed, a redo with the other 6-part model, the guitar specialist
//   inside Other. Each changes the parts while playback goes on, with only the changed parts'
//   new files; the time each took against the estimate shown. Escape closes the dialog and gives
//   the focus back to the Fix button;
// - undo, and back to the first separation (Changes made, at the bottom of the part dialog),
//   remove the changes and their files;
// - a change that cannot be made says why and what next; Stop stops a change and leaves the
//   parts as they were;
// - "Sound not great? Separate again with the heavier model" separates the whole track again
//   with BS-RoFormer SW, shows the time left while it runs, and the first separation stays in
//   the library; on a track BS-RoFormer SW made, the item says so and cannot be picked;
// - 400 px wide: no sideways scrolling with a Fix dialog open.
// The run folders of the runs this script starts are deleted at the end; nothing else is touched.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--runs-dir", "--split-model", "--link"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/fix");
// The runs folder: --runs-dir, else asked of the running app once connected (a development
// build keeps its runs in its own folder per checkout, src-tauri/src/config.rs `data_dirs`).
let runsDir = flag("--runs-dir") && resolve(flag("--runs-dir"));
// A part is redone with the other 6-part model of the picker (v0.3), the one that did not make the
// parts; the whole track again is always the heavier model (v0.3.2).
const SIX_PART = ["bs_roformer_sw", "htdemucs_6s"];
const splitModel = flag("--split-model") ?? "melband_guitar";
const link = flag("--link");
if (!input && !link) {
  console.error("usage: node scripts/fix-check.mjs <input-file> [--port 9222] [--out dir] [--split-model name] [--runs-dir dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!cond) failures++;
}
const runFolders = () => (existsSync(runsDir) ? readdirSync(runsDir).filter((n) => /^\d{8}-\d{6}-/.test(n)) : []);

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
async function waitFor(expr, timeoutMs, label) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeoutMs) {
    const v = await evaluate(expr).catch(() => null);
    if (v) return { value: v, ms: performance.now() - t0 };
    await sleep(50);
  }
  throw new Error(`timeout waiting for ${label}`);
}
async function shot(name) {
  await sleep(400);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}
const T = "window.__musicEncoderTest";
await waitFor(`!!${T}`, 30000, "the test hook");
runsDir ??= resolve(await evaluate(`${T}.runsDir()`));
const before = new Set(runFolders());
console.log(`runs folder ${runsDir}: ${before.size} run folder(s) before; none of them is touched`);
const state = () => evaluate(`${T}.state()`);
const graph = () => evaluate(`window.__musicEncoderEngine.debugSnapshot()`);

async function clickAt(selector) {
  const r = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(150);
}
/** Click the button whose text (trimmed) or accessible name is `text`, inside `scope`. */
async function clickButton(text, scope = "document") {
  const ok = await evaluate(`(() => { document.querySelectorAll('[data-fc]').forEach(e => e.removeAttribute('data-fc'));
    const root = ${scope === "document" ? "document" : `document.querySelector(${JSON.stringify(scope)})`};
    const b = root && [...root.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
    if (b) b.setAttribute('data-fc', '1'); return !!b && !b.disabled; })()`);
  if (!ok) throw new Error(`no enabled button "${text}" in ${scope}`);
  await clickAt("[data-fc]");
}
const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  o: { key: "o", code: "KeyO", windowsVirtualKeyCode: 79, text: "o" },
};
// The Fix menu in the top bar and the dialog each repair opens (v0.3).
const FIX = '[data-testid="fix-menu"]';
const panel = "dialog.fix-dialog";
/** Open the Fix menu with a click and pick its item `key` (heavier, part). */
async function fixItem(key) {
  if (!(await evaluate(`!!document.querySelector('[data-testid="fix-${key}"]')`))) await clickAt(FIX);
  await waitFor(`!!document.querySelector('[data-testid="fix-${key}"]')`, 5000, `the Fix menu's ${key} item`);
  await clickAt(`[data-testid="fix-${key}"]`);
}
/** Close the Fix dialog with its Done (or "Close (it keeps going)") button. */
async function closeDialog() {
  if (!(await evaluate(`!!document.querySelector(${JSON.stringify(panel)})`))) return;
  const label = await evaluate(`[...document.querySelectorAll('${panel} .actions button')].map(b => b.textContent.trim())[0]`);
  await clickButton(label, panel);
  await waitFor(`!document.querySelector(${JSON.stringify(panel)})`, 5000, "the Fix dialog to close");
}
/** Answer "What's wrong with…?" (bleed, thin, hiding), when the dialog asks it. */
async function answer(problem) {
  const sel = `${panel} input[name$="-problem"][value="${problem}"]`;
  if (await evaluate(`!!document.querySelector('${sel}')`)) await clickAt(sel);
  await waitFor(`!!document.querySelector('${panel} [data-testid="fix-${problem === "thin" ? "redo" : problem === "hiding" ? "split" : "bleed"}"]')`, 3000, `the repair for "${problem}"`);
}
/** Choose the part a Fix dialog works on: its chip (a radio inside a label). */
async function choosePart(part) {
  await clickAt(`${panel} label.part-choice:has(input[value="${part}"])`);
  await waitFor(`document.querySelector('${panel} input[value="${part}"]')?.checked`, 3000, `the ${part} chosen in the dialog`);
}
async function press(name) {
  const k = KEYS[name];
  await send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  await sleep(150);
}
/** Parts heard, from the audio graph's gains once the smoothing (2 ms time constant) has settled. */
async function heard() {
  await sleep(250);
  const g = await graph();
  return { parts: Object.entries(g.tracks).filter(([, t]) => t.gain > 0.01).map(([n]) => n), original: g.original?.gain ?? null };
}
/** The original is silent: not loaded yet (it loads the first time it is asked for, since v0.2),
 *  or faded under the same 0.01 as a part (a switch fades, it never cuts). */
const originalSilent = (h) => h.original === null || h.original < 0.01;
const stemFiles = (dir) => readdirSync(join(dir, "stems")).sort();
const resultOf = (dir) => JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
const hint = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);

/** Run one change from the panel's button and wait for it; returns seconds and the estimate shown. */
async function change(label, button, panel, estimateHintSel) {
  const shown = estimateHintSel ? ((await hint(estimateHintSel)) ?? "").match(/Takes ([^.]+)\./)?.[1] ?? "no estimate" : "";
  const edits0 = (await state()).result.edits?.length ?? 0;
  const t0 = performance.now();
  await clickButton(button, panel);
  await waitFor(`${T}.state().rework.status === "running"`, 5000, `${label} to start`);
  await waitFor(`${T}.state().rework.status !== "running"`, 15 * 60 * 1000, `${label} to finish`);
  const seconds = (performance.now() - t0) / 1000;
  const s = await state();
  check(s.rework.status === "idle" && s.rework.done, `${label}: done`, `${seconds.toFixed(1)} s (estimate shown: ${shown}); ${s.rework.status === "error" ? s.rework.error.message : ""}`);
  return { seconds, shown, edits: (s.result.edits?.length ?? 0) - edits0, s };
}

const made = [];
/** The heavier model (FixPanel.tsx HEAVY_MODEL). */
const HEAVY = "bs_roformer_sw";
/** Thrown to end the checks early, as passed. */
class Done extends Error {}

try {
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(`!!window.__musicEncoderTest && ${T}.library().status === "ready"`, 120000, "the app and its library");

  // ---------- 1. separate ----------
  const t0 = performance.now();
  if (link) {
    await evaluate(`${T}.lookUp(${JSON.stringify(link)})`);
    await waitFor(`${T}.link().lookup.status === "track"`, 120000, "the link's lookup");
    const before = await waitFor(`document.querySelector('.link-page')?.textContent`, 5000, "the link card");
    check(/[Ss]eparating (it )?takes (about|a few)/.test(before.value), "the card says how long separating will take, before it starts", before.value);
    await shot("00-link-card.png");
    await evaluate(`${T}.startLink()`);
  } else {
    await evaluate(`${T}.separateFile(${JSON.stringify(resolve(input))})`);
  }
  await waitFor(`["ready", "error"].includes(${T}.state().phase)`, 20 * 60 * 1000, "the separated file");
  let s = await state();
  check(s.phase === "ready", "the file was separated", `${((performance.now() - t0) / 1000).toFixed(1)} s to the mixer, ${s.result?.separator.name} on ${s.result?.separator.device}`);
  const runDir = s.runDir;
  made.push(basename(runDir));
  const parts = s.result.stems.map((x) => x.name);
  console.log(`parts: ${parts.join(", ")}; ${s.result.audio.duration_s.toFixed(1)} s`);
  check(existsSync(join(runDir, "mix.wav")) && !!s.result.mix, "the run kept its original as mix.wav", s.result.mix?.path);
  await waitFor(`${T}.player().hasOriginal`, 20000, "the original in the player");
  const firstFiles = stemFiles(runDir);
  const otherModel = SIX_PART.find((n) => n !== s.result.separator.name);

  // ---------- 2. the A/B with O ----------
  await evaluate(`${T}.player().toggle()`);
  await waitFor(`${T}.player().playing`, 5000, "playback");
  await evaluate(`document.activeElement?.blur()`);
  let h = await heard();
  check(h.parts.length === parts.length && originalSilent(h), "playing the parts", JSON.stringify(h));
  await press("o");
  h = await heard();
  s = await state();
  check(s.mixer.listen === "original" && h.parts.length === 0 && h.original > 0.99, "O plays the original alone", JSON.stringify(h));
  // v0.3.2: comparing is not in the Fix menu any more; the mixer's note says O, and has a way back.
  const note = await hint('[data-testid="original-note"]');
  check(/\(O\)/.test(note ?? "") && /Back to the parts/.test(note ?? ""), "the mixer says the original plays, how to go back", note);
  const g = await graph();
  check(g.original?.scheduled !== null, "the original runs in step with the parts", `scheduled ${JSON.stringify(g.original?.scheduled)}`);
  await shot("01-original.png");
  await clickButton("Back to the parts", '[data-testid="original-note"]');
  h = await heard();
  check((await state()).mixer.listen === "parts" && h.parts.length === parts.length && originalSilent(h), "Back to the parts: the parts again", JSON.stringify(h));
  await press("o");
  check((await state()).mixer.listen === "original", "O plays the original again");
  await press("o");
  h = await heard();
  check((await state()).mixer.listen === "parts" && h.parts.length === parts.length && originalSilent(h), "O again: back to the parts", JSON.stringify(h));

  // ---------- 3. the Fix menu and its dialog, from the keyboard ----------
  const target = parts.includes("bass") ? "bass" : parts[0];
  await evaluate(`document.querySelector('${FIX}').focus()`);
  await press("Enter");
  await waitFor(`document.activeElement?.dataset.testid === "fix-heavier"`, 5000, "the Fix menu, on its first item");
  check((await evaluate(`document.querySelector('${FIX}').getAttribute('aria-expanded')`)) === "true", "Enter on Fix opens its menu on the first item; aria-expanded true");
  const menuItems = await evaluate(`[...document.querySelectorAll('[role=menu] [role^=menuitem]')].map(b => b.textContent.trim())`);
  check(
    menuItems.length === 2 && menuItems[0].startsWith("Sound not great? Separate again with the heavier model") && menuItems[1] === "One part isn’t separated well…",
    "the Fix menu has exactly its two items",
    menuItems.join(" | "),
  );
  await press("Escape");
  check(
    (await evaluate(`!document.querySelector('[role=menu]') && document.activeElement?.dataset.testid === "fix-menu"`)) === true,
    "Escape closes the menu and gives the focus back to the Fix button",
  );
  await press("Enter");
  await waitFor(`document.activeElement?.dataset.testid === "fix-heavier"`, 5000, "the Fix menu again");
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await waitFor(`document.activeElement?.dataset.testid === "fix-part"`, 5000, "Down to the second item");
  await press("Enter");
  await waitFor(`!!document.querySelector(${JSON.stringify(panel)})`, 20000, "the part dialog");
  await waitFor(`${T}.models().status === "ready"`, 60000, "the model list");
  await choosePart(target);
  await waitFor(`!!document.querySelector('${panel} [data-testid="fix-question"]')`, 5000, "the question about the part");
  const question = await hint(`${panel} [data-testid="fix-question"]`);
  check(/What’s wrong with/.test(question ?? ""), "the dialog asks what is wrong with the part", question);
  await answer("bleed");
  await sleep(300);
  await shot("02-fix-panel.png");
  await evaluate(`document.querySelector('${panel} input.bleed').focus()`);
  await press("Escape");
  check(
    (await evaluate(`!document.querySelector(${JSON.stringify(panel)}) && document.activeElement?.dataset.testid === "fix-menu"`)) === true,
    "Escape closes the dialog and gives the focus back to the Fix button",
    await evaluate(`document.activeElement?.tagName + ' ' + (document.activeElement?.dataset.testid ?? '')`),
  );
  await fixItem("part");
  await waitFor(`!!document.querySelector(${JSON.stringify(panel)})`, 5000, "the part dialog again");
  await choosePart(target);
  await answer("bleed");

  // ---------- 4. less bleed, while playing ----------
  await evaluate(`document.querySelector('${panel} input.bleed').focus()`);
  await press("ArrowRight"); // the scale runs from "As separated" (left) to "Less bleed" (right)
  await press("ArrowRight");
  check((await evaluate(`document.querySelector('${panel} input.bleed').getAttribute('aria-valuetext')`)) === "Less bleed, 50%", "the bleed slider moves with the arrow keys", "Less bleed, 50%");
  const posBefore = (await evaluate(`${T}.player()`)).position;
  const applyLabel = await evaluate(`[...document.querySelectorAll('${panel} button')].map(b => b.textContent.trim()).find(t => t.startsWith('Apply to '))`);
  const bleed = await change("less bleed on the " + target, applyLabel, panel, `${panel} [id$="-bleed-hint"]`);
  s = bleed.s;
  const p = await evaluate(`${T}.player()`);
  check(p.playing && p.position > posBefore, "playback went on through the change", `${posBefore.toFixed(1)} s -> ${p.position.toFixed(1)} s`);
  const e1 = s.result.edits?.[0];
  check(bleed.edits === 1 && e1?.action === "bleed" && e1.amount === -0.5, "one edit: bleed -0.5", JSON.stringify(e1 && { action: e1.action, part: e1.part, amount: e1.amount, changed: e1.changed }));
  const changedFiles = stemFiles(runDir).filter((f) => !firstFiles.includes(f));
  check(changedFiles.length === e1.changed.length && changedFiles.every((f) => /\.e1\.wav$/.test(f)), "only the changed parts got new files", changedFiles.join(", "));
  check(s.result.stems.find((x) => x.name === target).path.endsWith(`${target}.e1.wav`), "the mixer plays the new file");
  await waitFor(`!!document.querySelector('[data-testid="rework-done"]')`, 3000, "the done notice");
  check(/^Applied to the /.test((await hint('[data-testid="rework-done"]')) ?? ""), "it says what was done", await hint('[data-testid="rework-done"]'));
  await shot("03-after-bleed.png");

  // ---------- 5. redo with the other 6-part model ----------
  // v0.3: no choice of model; the menu item names the other 6-part model.
  await closeDialog();
  await fixItem("part");
  await waitFor(`!!document.querySelector(${JSON.stringify(panel)})`, 5000, "the part dialog");
  await choosePart(target);
  const answers = await evaluate(`[...document.querySelectorAll('${panel} input[name$="-problem"]')].map(i => i.value)`);
  check(answers.includes("thin"), `"thin or watery" is an answer for the ${target} (a redo with ${otherModel})`, answers.join(", "));
  await answer("thin");
  const redoLabel = await evaluate(`[...document.querySelectorAll('${panel} button')].map(b => b.textContent.trim()).find(t => t.startsWith('Redo '))`);
  const redoHintSel = `${panel} .fix-group .hint`;
  await evaluate(`${T}.player().seek(0)`); // a short track must not end during the redo
  const redo = await change(`redo the ${target} with ${otherModel}`, redoLabel, panel, redoHintSel);
  const e2 = redo.s.result.edits?.at(-1);
  check(redo.edits === 1 && e2?.action === "redo" && e2.model === otherModel, "one more edit: redo", JSON.stringify(e2 && { label: e2.label, seconds: e2.seconds }));
  check((await evaluate(`${T}.player().playing`)) === true, "still playing after the redo");
  await shot("04-after-redo.png");

  // ---------- 6. the guitar specialist inside "other" ----------
  if (parts.includes("other")) {
    await closeDialog();
    await fixItem("part");
    await waitFor(`!!document.querySelector(${JSON.stringify(panel)}) && ${T}.models().status === "ready"`, 5000, "the part dialog");
    await choosePart("other");
    await answer("hiding");
    const splitButton = await evaluate(`[...document.querySelectorAll('${panel} button')].map(b => b.textContent.trim()).find(t => t.startsWith('Find the'))`);
    check(!!splitButton, "the rest offers a specialist", splitButton);
    if (splitButton) {
      const split = await change(`${splitButton} (${splitModel})`, splitButton, panel, `${panel} .fix-group .hint:not([data-testid="finder-hint"])`);
      const e3 = split.s.result.edits?.at(-1);
      check(split.edits === 1 && e3?.action === "split" && e3.model === splitModel, "one more edit: split", JSON.stringify(e3 && { label: e3.label, changed: e3.changed }));
      const names = split.s.result.stems.map((x) => x.name);
      check(names.includes("guitar"), "a guitar part is there", names.join(", "));
      await shot("05-after-split.png");
    }
  }
  // The dialog left open (the split's, else the redo's) shows the changes' progress and errors.
  const openPanel = panel;

  // ---------- 7. a change that cannot be made, then Stop ----------
  await evaluate(`void ${T}.rework({ action: "redo", part: "drums", model: ${JSON.stringify(splitModel)} })`);
  await waitFor(`${T}.state().rework.status === "error"`, 120000, "the refused change");
  const err = await hint('[data-testid="rework-error"]');
  check(/This change cannot be made/.test(err ?? "") && /Pick another model or another part/.test(err ?? "") && /The parts are as they were/.test(err ?? ""), "a refused change says what to do next and that nothing changed", err);
  await shot("06-change-refused.png");
  await clickButton("Dismiss", openPanel);
  check((await state()).rework.status === "idle", "Dismiss clears it");

  const editsBeforeStop = (await state()).result.edits.length;
  await evaluate(`void ${T}.rework({ action: "redo", part: "drums", model: ${JSON.stringify(otherModel)} })`);
  await waitFor(`${T}.state().rework.status === "running" && ${T}.state().rework.percent > 5`, 120000, "a change under way");
  const tStop = performance.now();
  await clickButton("Stop", openPanel);
  await waitFor(`${T}.state().rework.status === "idle"`, 30000, "the change to stop");
  s = await state();
  check(s.result.edits.length === editsBeforeStop, "Stop leaves the parts as they were", `stopped in ${((performance.now() - tStop) / 1000).toFixed(2)} s; ${s.result.edits.length} edits`);
  check(resultOf(runDir).edits.length === editsBeforeStop, "result.json is unchanged on disk");

  // ---------- 8. undo, and back to the first separation ----------
  // "Changes made (n)", at the bottom of the part dialog (v0.3.2).
  await closeDialog();
  await fixItem("part");
  await waitFor(`!!document.querySelector('${panel} [data-testid="fix-changes"]')`, 5000, "Changes made in the part dialog");
  if (!(await evaluate(`document.querySelector('${panel} [data-testid="fix-changes"]').open`))) await clickAt(`${panel} [data-testid="fix-changes"] > summary`);
  await clickButton("Undo the last change", openPanel);
  await waitFor(`${T}.state().rework.status === "idle" && ${T}.state().result.edits.length === ${editsBeforeStop - 1}`, 120000, "undo");
  check(true, "Undo removes the last change", `${editsBeforeStop} -> ${editsBeforeStop - 1}`);
  await clickButton("Back to the first separation…", openPanel);
  check((await evaluate(`document.activeElement?.textContent.trim()`)) === "Keep them", "the confirmation takes the focus to its safe button", "Keep them");
  await shot("07-confirm-reset.png");
  await clickButton("Keep them", openPanel);
  check((await evaluate(`document.activeElement?.textContent.trim()`)) === "Back to the first separation…", "Keep them gives the focus back");
  await clickButton("Back to the first separation…", openPanel);
  await clickButton("Remove the changes", openPanel);
  await waitFor(`${T}.state().rework.status === "idle" && ${T}.state().result.edits.length === 0`, 120000, "reset");
  await sleep(200);
  check(
    (await evaluate(`document.activeElement !== document.body && document.activeElement?.closest(${JSON.stringify(panel)}) !== null`)) === true,
    "after the reset the focus stays in the dialog, not lost",
    await evaluate(`document.activeElement?.tagName + ' ' + (document.activeElement?.textContent ?? '').trim().slice(0, 40)`),
  );
  s = await state();
  check(JSON.stringify(stemFiles(runDir)) === JSON.stringify(firstFiles), "back to the first separation: only the first files remain", stemFiles(runDir).join(", "));
  check(JSON.stringify(s.result.stems.map((x) => x.name)) === JSON.stringify(parts), "the first parts are back", s.result.stems.map((x) => x.name).join(", "));

  // ---------- 9. narrow ----------
  await send("Emulation.setDeviceMetricsOverride", { width: 400, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  // The part dialog is still open; the page behind it and the dialog itself are measured.
  const overflow = await evaluate(`Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth,
    (() => { const d = document.querySelector('${openPanel} .dialog-scroll'); return d ? d.scrollWidth - d.clientWidth : 0; })())`);
  const wide = await evaluate(`[...document.querySelectorAll('main *, ${openPanel} *')].filter(e => !e.closest('.waveform-wrap') && e.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
    .slice(0, 6).map(e => e.tagName.toLowerCase() + '.' + [...e.classList].join('.') + ' ' + Math.round(e.getBoundingClientRect().right))`);
  check(overflow <= 0, "400 px wide with a Fix dialog open: no sideways scrolling", overflow > 0 ? `${overflow} px; ${wide.join(", ")}` : "0 px");
  await shot("08-narrow.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);

  // ---------- 10. the whole track with another model ----------
  await evaluate(`${T}.player().playing && ${T}.player().toggle()`);
  await closeDialog();
  if (s.result.separator.name === HEAVY) {
    await clickAt(FIX);
    await waitFor(`!!document.querySelector('[data-testid="fix-heavier"]')`, 5000, "the Fix menu");
    const item = await hint('[data-testid="fix-heavier"]');
    check(
      /already come from it/.test(item ?? "") && (await evaluate(`document.querySelector('[data-testid="fix-heavier"]').getAttribute('aria-disabled')`)) === "true",
      "made by the heavier model already: the menu says so, and the item cannot be picked",
      item,
    );
    await shot("09-heavier-already.png");
    await press("Escape");
    throw new Done();
  }
  await fixItem("heavier");
  await waitFor(`!!document.querySelector('.heavier-model [data-testid="heavier-facts"]')`, 60000, "the heavier model's facts");
  const facts = await hint('.heavier-model [data-testid="heavier-facts"]');
  await shot("09-heavier-model.png");
  const t2 = performance.now();
  await clickButton("Separate again", ".heavier-model");
  await waitFor(`${T}.state().phase === "running"`, 5000, "the new run");
  const left = await waitFor(`document.querySelector('[data-testid="time-left"]')?.textContent`, 60000, "the time left").catch(() => null);
  check(!!left, "the time left shows while it runs", left?.value);
  await shot("10-time-left.png");
  await waitFor(`["ready", "error"].includes(${T}.state().phase)`, 20 * 60 * 1000, "the second separation");
  s = await state();
  check(s.phase === "ready" && s.result.separator.name === HEAVY, `separated again with ${HEAVY}`, `${((performance.now() - t2) / 1000).toFixed(1)} s (dialog said: ${facts})`);
  if (s.runDir) made.push(basename(s.runDir));
  await evaluate(`${T}.refreshLibrary()`);
  await sleep(500);
  const lib = await evaluate(`${T}.library()`);
  check(lib.status === "ready" && lib.library.entries.some((e) => e.run_dir === runDir), "the first separation is still in the library");
} catch (e) {
  if (!(e instanceof Done)) {
    failures++;
    console.log(`FAIL ${e.message}`);
    await shot("zz-failure.png").catch(() => {});
  }
} finally {
  await evaluate(`${T}.player().playing && ${T}.player().toggle()`).catch(() => {});
  await evaluate(`${T}.dispatch({ type: "reset" })`).catch(() => {});
  await sleep(500);
  // Only the folders of runs this script started: the runs folder is shared with any other copy
  // of the app (another checkout, a release build), whose new folders are left alone.
  for (const name of made) {
    rmSync(join(runsDir, name), { recursive: true, force: true });
    console.log(`removed run folder ${name}`);
  }
  const others = runFolders().filter((n) => !before.has(n) && !made.includes(n));
  if (others.length) console.log(`left alone: ${others.join(", ")} (not started by this script)`);
  ws.close();
  console.log(failures ? `${failures} check(s) failed` : "all checks passed");
  process.exit(failures ? 1 : 0);
}
