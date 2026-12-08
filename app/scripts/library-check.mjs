#!/usr/bin/env node
// The library and the search, checked in the running desktop app through the WebView2 DevTools
// protocol (same connection as e2e-cdp.mjs), with real clicks, typing and key presses.
// Screenshots at 1440x900 (and one at 400 px wide).
//
//   node scripts/library-check.mjs <input-file> [--link <url>] [--search "<words>"]
//        [--port 9222] [--out screenshots/library] [--runs-dir <the app's runs folder>]
//
// Start the app as for e2e-cdp.mjs (dev build, remote debugging on). What it checks:
// - a separated file is listed in the library, with a track.json next to its result;
// - the same file again, and a copy of it in another folder, open from the library without a
//   new run, and how long that takes against separating;
// - the Library dialog (the top bar's split pill): the library in it, "In the mixer", the filter, a confirmation
//   opened from inside it that Escape closes alone, removing an unfinished run;
// - search: words in the field and Enter list songs; picking one looks it up;
// - a link: separated once, then looked up again it is offered from the library at once;
// - keyboard: Tab from the field reaches a track's Open button, Enter opens it, and the focus
//   lands on the "Opened from your library" notice;
// - a track whose folder went away behind the app's back: the reason shows in the library;
// - delete: each track this script made is deleted through the interface (and its folder
//   is gone from disk), the focus stays in the library; nothing else in the runs folder is touched;
// - 400 px wide: no sideways scrolling.

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--runs-dir", "--link", "--search"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/library");
// The runs folder: --runs-dir, else asked of the running app once connected (a development
// build keeps its runs in its own folder per checkout, src-tauri/src/config.rs `data_dirs`).
let runsDir = flag("--runs-dir") && resolve(flag("--runs-dir"));
const link = flag("--link");
const query = flag("--search");
if (!input) {
  console.error('usage: node scripts/library-check.mjs <input-file> [--link <url>] [--search "<words>"] [--port 9222] [--out dir] [--runs-dir dir]');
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
  for (let i = 0; i < 60; i++) {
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
  if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
/** Polls every 25 ms; resolves with the value and the time it took. */
async function waitFor(expr, timeoutMs, label) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeoutMs) {
    const v = await evaluate(expr).catch(() => null);
    if (v) return { value: v, ms: performance.now() - t0 };
    await sleep(25);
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
const phase = async () => (await state()).phase;
const dispatch = (action) => evaluate(`${T}.dispatch(${JSON.stringify(action)})`);
const library = async () => {
  await evaluate(`${T}.refreshLibrary()`);
  await sleep(300);
  const l = await evaluate(`${T}.library()`);
  if (l.status !== "ready") throw new Error(`library not ready: ${JSON.stringify(l)}`);
  return l.library;
};

async function clickAt(selector) {
  const r = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(150);
}
/** Click the button whose text or accessible name is exactly `text` (inside `scope`, if given). */
async function clickButton(text, scope = "document") {
  const ok = await evaluate(`(() => { document.querySelectorAll('[data-lc]').forEach(e => e.removeAttribute('data-lc'));
    const root = ${scope === "document" ? "document" : `document.querySelector(${JSON.stringify(scope)})`};
    const b = root && [...root.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
    if (b) b.setAttribute('data-lc', '1'); return !!b; })()`);
  if (!ok) throw new Error(`no button "${text}" in ${scope}`);
  await clickAt("[data-lc]");
}
const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
};
async function press(name) {
  const k = KEYS[name];
  await send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  await sleep(150);
}
/** Click into the field, empty it, and type as a keyboard would. */
async function typeInField(text) {
  await clickAt("#link-input");
  await evaluate(`document.querySelector('#link-input').select()`);
  await send("Input.insertText", { text });
  await sleep(150);
}
const cardState = `document.querySelector('[data-testid="link-card"]')?.dataset.state`;
// v0.3.2: no notice above the mixer; the focus goes to the mixer's title and the status region says where the track came from.
const onNotice = `document.activeElement?.id === "mixer-title" && /library/i.test(document.querySelector('[data-testid="run-announce"]')?.textContent ?? "")`;
async function toIdle() {
  await dispatch({ type: "reset" });
  await evaluate(`(() => { const b = [...document.querySelectorAll('.link-card button')].find(b => b.textContent.trim() === 'Clear'); b && b.click(); })()`);
  await waitFor(`${T}.state().phase === "idle"`, 5000, "the start screen");
}

const made = []; // run folders this script created (deleted at the end, through the interface)

try {
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(`!!window.__musicEncoderTest && ${T}.library().status === "ready"`, 30000, "the app and its library");
  if ((await phase()) !== "idle") await toIdle();
  await shot("01-start.png");

  // ---------- a file: separated once, then from the library ----------
  const file = resolve(input);
  const t0 = performance.now();
  await evaluate(`${T}.processFile(${JSON.stringify(file)})`);
  await waitFor(`["ready", "error"].includes(${T}.state().phase)`, 20 * 60 * 1000, "the separated file");
  const separateMs = performance.now() - t0;
  check((await phase()) === "ready", "the file was separated", `${(separateMs / 1000).toFixed(1)} s from start to the mixer`);
  const firstRunDir = (await state()).runDir;
  let lib = await library();
  const fileEntry = lib.entries.find((e) => e.run_dir === firstRunDir);
  check(!!fileEntry, "it is in the library", fileEntry ? `${fileEntry.title}, ${(fileEntry.bytes / 1e6).toFixed(0)} MB` : "");
  made.push(basename(firstRunDir));
  const trackJson = JSON.parse(readFileSync(join(firstRunDir, "track.json"), "utf8"));
  check(trackJson.file?.name === basename(file) && trackJson.file?.size === statSync(file).size, "track.json names the file by name and size", JSON.stringify(trackJson.file));

  await toIdle();
  await shot("02-start-with-library.png");
  const foldersBefore = runFolders().length;
  const t1 = performance.now();
  await evaluate(`${T}.processFile(${JSON.stringify(file)})`);
  await waitFor(`${T}.state().phase === "ready"`, 60000, "the file from the library");
  const reopenMs = performance.now() - t1;
  const s1 = await state();
  check(s1.fromLibrary?.run_dir === firstRunDir, "the same file opens from the library", `${(reopenMs / 1000).toFixed(2)} s to the mixer, against ${(separateMs / 1000).toFixed(1)} s to separate`);
  check(runFolders().length === foldersBefore, "no new run was started");
  check(!(await evaluate(`!!document.querySelector('[data-testid="from-library"]')`)), "no notice above the mixer (v0.3.2)");
  check(/library/i.test(await evaluate(`document.querySelector('[data-testid="run-announce"]')?.textContent ?? ""`)), "the status region says it came from the library");
  await shot("03-mixer-from-library.png");

  // A copy in another folder, with the same date: the same track.
  const movedDir = join(tmpdir(), `library-check-${process.pid}`);
  mkdirSync(movedDir, { recursive: true });
  const moved = join(movedDir, basename(file));
  copyFileSync(file, moved);
  const st = statSync(file);
  utimesSync(moved, st.atime, st.mtime);
  await toIdle();
  await evaluate(`${T}.processFile(${JSON.stringify(moved)})`);
  await waitFor(`${T}.state().phase === "ready"`, 60000, "the moved file");
  const s2 = await state();
  check(s2.fromLibrary?.run_dir === firstRunDir && s2.inputPath === moved, "a copy of the file in another folder opens from the library too");
  rmSync(movedDir, { recursive: true, force: true });

  // ---------- the Library dialog over the mixer (the top bar's split pill, left half) ----------
  await clickButton("Library");
  await waitFor(`!!document.querySelector('.link-dialog[open] [data-testid="library"]')`, 5000, "the library in the dialog");
  check(await evaluate(`document.querySelector('.link-dialog[open] .library-item-open')?.textContent.includes('In the mixer')`), "the dialog marks the track in the mixer as such");
  await shot("04-dialog-library.png");
  await clickAt("#library-find");
  await send("Input.insertText", { text: "zzz-no-such-track" });
  await sleep(150);
  check(await evaluate(`document.querySelectorAll('.link-dialog .library-item').length === 0`), "typing in the find field narrows the library at once");
  // The count is read out once the typing pauses (half a second).
  const count = await waitFor(`document.querySelector('.link-dialog .library-filter-count')?.textContent.includes("No track in your library matches")`, 3000, "the count");
  check(!!count.value, "the count of matches follows when the typing pauses");
  await shot("05-dialog-filtered.png");
  await press("Escape"); // empties the field
  check((await evaluate(`document.querySelector('#library-find').value`)) === "", "Escape in the find field empties it");
  check(await evaluate(`!!document.querySelector('.link-dialog[open]')`), "and leaves the dialog open");

  // An unfinished run (a folder this script makes), removed from inside the dialog.
  const unfinished = join(runsDir, "20000101-000000-library-check-unfinished");
  mkdirSync(join(unfinished, "stems"), { recursive: true });
  writeFileSync(join(unfinished, "stems", "partial.bin"), Buffer.alloc(2_000_000));
  await evaluate(`${T}.refreshLibrary()`);
  await waitFor(`!!document.querySelector('.link-dialog .library-unfinished')`, 5000, "the unfinished run line");
  await clickButton("Remove the unfinished run", ".link-dialog");
  await waitFor(`!!document.querySelector('.confirm-dialog[open]')`, 3000, "the confirmation");
  await shot("06-confirm-remove-unfinished.png");
  await press("Escape");
  const afterEsc = await evaluate(`({ confirm: !!document.querySelector('.confirm-dialog[open]'), outer: !!document.querySelector('.link-dialog[open]') })`);
  check(!afterEsc.confirm && afterEsc.outer, "Escape closes the confirmation alone, not the dialog under it", JSON.stringify(afterEsc));
  await clickButton("Remove the unfinished run", ".link-dialog");
  await waitFor(`!!document.querySelector('.confirm-dialog[open]')`, 3000, "the confirmation again");
  await clickButton("Remove runs", ".confirm-dialog");
  await waitFor(`!document.querySelector('.confirm-dialog[open]')`, 10000, "the removal");
  check(!existsSync(unfinished), "the unfinished run's folder is gone");
  await clickButton("Close", ".link-dialog");

  // ---------- search ----------
  if (query) {
    await toIdle();
    await typeInField(query);
    check((await evaluate(`document.querySelector('.link-form button[type=submit]').textContent.trim()`)) === "Search", "the button says Search for words");
    const t2 = performance.now();
    await press("Enter");
    await waitFor(`["results", "error"].includes(${cardState})`, 60000, "the search results");
    const searchMs = performance.now() - t2;
    const n = await evaluate(`document.querySelectorAll('.result-pick').length`);
    check((await evaluate(cardState)) === "results" && n > 0, "words and Enter list songs", `${n} songs in ${(searchMs / 1000).toFixed(2)} s`);
    check(await evaluate(`document.activeElement?.classList.contains('result-pick')`), "the focus moves to the first song");
    await shot("07-search-results.png");
    const t3 = performance.now();
    await clickAt(".result-pick");
    await waitFor(`["track", "in-library", "error"].includes(${cardState})`, 90000, "the song's lookup");
    const pickMs = performance.now() - t3;
    check(["track", "in-library"].includes(await evaluate(cardState)), "picking a song looks it up", `${(pickMs / 1000).toFixed(2)} s, ${await evaluate(`document.querySelector('.link-match-title')?.textContent ?? ''`)}`);
    check(await evaluate(`[...document.querySelectorAll('.link-card button')].some(b => b.textContent.trim() === 'Back to the results')`), "the card offers to go back to the results");
    await shot("08-search-picked.png");
    await clickButton("Back to the results");
    check((await evaluate(cardState)) === "results", "back to the results");
  }

  // ---------- a link: separated once, then offered from the library at once ----------
  if (link) {
    await toIdle();
    await typeInField(link);
    check((await evaluate(`document.querySelector('.link-form button[type=submit]').textContent.trim()`)) === "Look up", "the button says Look up for a link");
    await press("Enter");
    await waitFor(`["track", "error"].includes(${cardState})`, 90000, "the link's card");
    check((await evaluate(cardState)) === "track", "the link was looked up");
    const t4 = performance.now();
    await clickAt('[data-testid="link-start"]');
    await waitFor(`["ready", "error"].includes(${T}.state().phase)`, 20 * 60 * 1000, "the separated link");
    const linkMs = performance.now() - t4;
    check((await phase()) === "ready", "the link was separated", `${(linkMs / 1000).toFixed(1)} s`);
    const linkRunDir = (await state()).runDir;
    made.push(basename(linkRunDir));
    lib = await library();
    const linkEntry = lib.entries.find((e) => e.run_dir === linkRunDir);
    check(!!linkEntry?.is_link && !!linkEntry.title && linkEntry.thumbnail_data?.startsWith("data:image/"), "the library names the link and keeps its picture", linkEntry ? `${linkEntry.artist} - ${linkEntry.title}` : "");

    await toIdle();
    await typeInField(link);
    const t5 = performance.now();
    await press("Enter");
    const hit = await waitFor(`${cardState} === "in-library" || !!document.querySelector('[data-testid="link-hit"]')`, 90000, "the library's copy");
    check(!!hit.value, "the same link is offered from the library", `${((performance.now() - t5) / 1000).toFixed(2)} s after Enter at most (the lookup itself goes on)`);
    await shot("09-link-in-library.png");
    const t6 = performance.now();
    await clickAt('[data-testid="link-open-hit"]');
    await waitFor(`${T}.state().phase === "ready"`, 60000, "the link from the library");
    const s3 = await state();
    check(s3.fromLibrary?.run_dir === linkRunDir, "it opens from the library", `${((performance.now() - t6) / 1000).toFixed(2)} s from the click to the mixer; ${((performance.now() - t5) / 1000).toFixed(2)} s from Enter`);
    check(await evaluate(onNotice), "the focus is on the mixer's title, and the status region says where it came from");
  }

  // ---------- keyboard: from the field to a track's Open button ----------
  await toIdle();
  await clickAt("#link-input");
  let reached = null;
  for (let i = 0; i < 25 && !reached; i++) {
    await press("Tab");
    reached = await evaluate(`(() => { const a = document.activeElement; const n = a?.getAttribute('aria-label') ?? ''; return n.startsWith('Open ') ? n : null; })()`);
  }
  check(!!reached, "Tab from the field reaches a track's Open button", reached ?? "");
  if (reached) {
    await shot("10-keyboard-focus-open.png");
    await press("Enter");
    await waitFor(`${T}.state().phase === "ready"`, 60000, "the track opened from the keyboard");
    check(!!(await state()).fromLibrary, "Enter on it opens the track from the library");
    check(await evaluate(onNotice), "the focus is on the mixer's title, and the status region says where it came from", await evaluate(`document.activeElement?.className ?? ""`));
  }

  // ---------- narrow window ----------
  await toIdle();
  await send("Emulation.setDeviceMetricsOverride", { width: 400, height: 860, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const overflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  check(overflow <= 0, "400 px wide: no sideways scrolling", `${overflow} px`);
  await shot("11-start-400px.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // ---------- a track whose folder went away behind the app's back ----------
  const gone = "20000101-000001-library-check-gone";
  cpSync(firstRunDir, join(runsDir, gone), { recursive: true });
  await evaluate(`${T}.refreshLibrary()`);
  await waitFor(`!!document.querySelector('.library-item[data-id="${gone}"]')`, 10000, "the copied track in the list");
  rmSync(join(runsDir, gone), { recursive: true, force: true });
  await clickAt(`.library-item[data-id="${gone}"] .library-open`);
  const alert = await waitFor(`document.querySelector('[data-testid="library"] [role="alert"]')?.textContent ?? ""`, 10000, "the reason it could not be opened");
  check(String(alert.value).includes("could not be opened") && (await phase()) === "idle", "a track that cannot be opened says why, in the library", String(alert.value).slice(0, 120));
  await shot("12-open-failed.png");

  // ---------- delete what this script made, through the interface ----------
  lib = await library();
  let first = true;
  for (const id of made) {
    const entry = lib.entries.find((e) => e.id === id);
    if (!entry) continue;
    await clickAt(`.library-item[data-id="${id}"] button[aria-label^="Delete "]`);
    await waitFor(`!!document.querySelector('.confirm-dialog[open]')`, 3000, "the delete confirmation");
    if (first) await shot("13-confirm-delete.png");
    first = false;
    await clickButton("Delete track", ".confirm-dialog");
    await waitFor(`!document.querySelector('.library-item[data-id="${id}"]')`, 15000, "the deleted track to leave the list");
    check(!existsSync(join(runsDir, id)), `deleting "${entry.title}" removes its folder`);
    const focus = await evaluate(`(() => { const a = document.activeElement; return a?.classList.contains('library-open') ? a.getAttribute('aria-label') : a?.id === 'library-title' ? 'the library heading' : null; })()`);
    check(!!focus, "after the delete the focus is on the next track or the library", focus ?? "");
  }
  await shot("14-start-after-delete.png");
  const leftOver = runFolders().filter((n) => !before.has(n));
  check(leftOver.length === 0, "nothing this script made is left in the runs folder", leftOver.join(", "));
  check([...before].every((n) => existsSync(join(runsDir, n))), "every run folder that was there before is still there");
} catch (err) {
  console.error(err);
  failures++;
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
ws.close();
process.exit(failures ? 1 : 0);
