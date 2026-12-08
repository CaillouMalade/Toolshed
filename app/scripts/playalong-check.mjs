#!/usr/bin/env node
// "Play along" (chords, tab, lyrics) checked in the running desktop app through the WebView2
// DevTools protocol (same connection as e2e-cdp.mjs), with real clicks and key presses.
// Screenshots at 1440x900 (and one at 400 px wide).
//
//   node scripts/playalong-check.mjs <input-file> [--artist A --title T] [--port 9222]
//        [--out screenshots/playalong] [--timeout-min 15]
//
// Start the app as for e2e-cdp.mjs (dev build, remote debugging on), with the mock engine or
// the real one. The browser preview works too for a run that already has its play-along files
// (it cannot run a job): the stop and the first-make checks are then skipped. What it checks:
// - the card opens on its Chords view; Tab is the second view, marked Beta (v0.3);
// - a job can be stopped part-way: no error, its button is back;
// - while one job runs its section shows progress and Stop, and the other buttons wait;
// - the chords, the guitar (or bass) tab and the lyrics are made and shown (the lyrics may come
//   by themselves, v0.3); the tab says it is a draft;
// - the sections bar: a section plays from its start, its loop button loops it;
// - while playing, at 1x, at 0.5x, inside an A-B loop and after a seek: the chord named "now",
//   the tab strip's position and the lyric line marked current all match the player's time
//   (read back against the files the engine wrote);
// - the focus: on Stop while a job runs, on the section's heading when it is done;
// - the keyboard: arrows move between lyric lines without moving the mixer's highlighted row,
//   Enter plays from the line; the transpose renames the chords and the tab says what to do;
// - the drum sheet (v0.3.2, Beta), when the track has a drum part: made on request, marked a
//   draft, and its strip follows the player at 1x, at 0.5x, inside an A-B loop and after a seek;
// - reduced motion: the tab turns pages instead of scrolling;
// - the track opened again from the library shows everything at once, with no job run;
// - 400 px wide: no sideways scrolling.
// It deletes nothing; the results stay in the run folder (with the track, in the library).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--artist", "--title", "--timeout-min"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/playalong");
const artist = flag("--artist");
const title = flag("--title");
const jobTimeout = (Number(flag("--timeout-min")) || 15) * 60 * 1000;
if (!input) {
  console.error("usage: node scripts/playalong-check.mjs <input-file> [--artist A --title T] [--port 9222] [--out dir] [--timeout-min 15]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!cond) failures++;
}

// ---------- CDP plumbing (as in library-check.mjs) ----------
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
async function waitFor(expr, timeoutMs, label) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeoutMs) {
    const v = await evaluate(expr).catch(() => null);
    if (v) return { value: v, ms: performance.now() - t0 };
    await sleep(25);
  }
  throw new Error(`timeout waiting for ${label}`);
}
async function shot(name, selector = '[data-testid="playalong"]') {
  if (selector) await evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start' })`);
  await sleep(400);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}
const T = "window.__musicEncoderTest";
const state = () => evaluate(`${T}.state()`);
const player = () => evaluate(`${T}.player()`);
const dispatch = (action) => evaluate(`${T}.dispatch(${JSON.stringify(action)})`);

async function clickAt(selector) {
  const r = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(150);
}
// v0.4.1: two cards, Chords (data-testid="playalong") and Tab ("playalong-tab").
const PA = '[data-testid^="playalong"]';
/** The play-along button whose text is exactly `text`: null, or whether it is disabled. */
const buttonState = (text) =>
  evaluate(`(() => { const b = [...document.querySelectorAll('${PA} button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}); return b ? { disabled: b.disabled } : null; })()`);
async function clickButton(text) {
  const ok = await evaluate(`(() => { document.querySelectorAll('[data-pc]').forEach(e => e.removeAttribute('data-pc'));
    const b = [...document.querySelectorAll('${PA} button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
    if (b) b.setAttribute('data-pc', '1'); return !!b; })()`);
  if (!ok) throw new Error(`no button "${text}" in the play-along card`);
  await clickAt("[data-pc]");
}
/** Play and Pause are in the player bar docked at the bottom (not in the play-along card since v0.2). */
async function clickPlayer(label) {
  const ok = await evaluate(`(() => { document.querySelectorAll('[data-pc]').forEach(e => e.removeAttribute('data-pc'));
    const b = document.querySelector('[data-testid="player-bar"] button[aria-label=${JSON.stringify(label)}]');
    if (b) b.setAttribute('data-pc', '1'); return !!b; })()`);
  if (!ok) throw new Error(`no "${label}" button in the player bar`);
  await clickAt("[data-pc]");
}
/** Bring the "chords" or the "tab" card into view (v0.4.1: two cards, both always shown). */
async function showView(view) {
  await evaluate(`document.querySelector('[data-testid="${view === "tab" ? "playalong-tab" : "playalong"}"]')?.scrollIntoView({ block: "start" }), true`);
  await sleep(200);
}
const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
};
async function press(name) {
  const k = KEYS[name];
  await send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  await sleep(150);
}
async function typeInto(selector, text) {
  await clickAt(selector);
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
  await send("Input.insertText", { text });
  await sleep(100);
}

// ---------- the same rules as the app (src/playalong/timeline.ts), on the engine's files ----------
const indexAt = (items, t) => {
  let found = -1;
  for (let i = 0; i < items.length && items[i].start <= t; i++) found = i;
  return found;
};
/** A file the engine wrote in the run folder; in the browser preview the run folder is a path on the dev server. */
const readResult = async (runDir, file) => {
  const p = join(runDir, "playalong", file);
  if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8"));
  if (!runDir.startsWith("/") || !(await evaluate("!!window.__musicEncoderPreview"))) return null;
  const res = await fetch(new URL(`${runDir}/playalong/${file}`, await evaluate("location.origin")));
  // The dev server answers a missing file with the app's page: only JSON counts.
  return res.ok && /json/.test(res.headers.get("content-type") ?? "") ? res.json() : null;
};
const TAB_PX = 140;

/** One frame's view and the player's time, read together. */
const frame = () =>
  evaluate(`(() => {
    const p = ${T}.player();
    const strip = document.querySelector('[data-testid="tab-strip"]');
    // The tab is drawn on a canvas; a test build writes where the drawing is on it.
    const canvas = strip?.querySelector('canvas.tab-canvas');
    const shift = canvas?.dataset.shift !== undefined ? Number(canvas.dataset.shift) : null;
    const cur = document.querySelector('.lyric-list [aria-current="true"]');
    return { t: p.position, playing: p.playing, width: strip?.clientWidth ?? null, shift, playhead: canvas?.dataset.playheadX !== undefined ? Number(canvas.dataset.playheadX) : null,
      chordNow: document.querySelector('[data-testid="chord-now"]')?.textContent.replace("none", "") ?? null,
      line: cur ? Number(cur.dataset.index) : null };
  })()`);

/** Sample `n` frames while playing; every one must agree with the files. */
async function syncCheck(label, chords, tab, lyrics, n = 12, gapMs = 180) {
  const problems = [];
  let shiftRate = null;
  let first = null;
  for (let i = 0; i < n; i++) {
    const f = await frame();
    if (!first) first = f;
    const c = chords.chords[indexAt(chords.chords, f.t)];
    const want = c && f.t < c.end && c.label !== "N" ? c.label : "–";
    if (f.chordNow !== want) problems.push(`t=${f.t.toFixed(2)} chord ${f.chordNow} != ${want}`);
    if (tab && f.shift !== null) {
      const lead = Math.min(140, f.width * 0.2);
      const expect = f.t * TAB_PX - lead;
      if (Math.abs(f.shift - expect) > 1.5) problems.push(`t=${f.t.toFixed(2)} tab shift ${f.shift.toFixed(1)} != ${expect.toFixed(1)}`);
    }
    if (lyrics?.lines?.length) {
      const want = indexAt(lyrics.lines, f.t);
      if ((f.line ?? -1) !== want) problems.push(`t=${f.t.toFixed(2)} lyric line ${f.line} != ${want}`);
    }
    if (i === n - 1 && first && f.t !== first.t) shiftRate = (f.shift - first.shift) / (f.t - first.t);
    await sleep(gapMs);
  }
  check(problems.length === 0, `${label}: chord, tab and lyric line match the player's time in ${n} frames`, problems.slice(0, 3).join("; "));
  return shiftRate;
}

try {
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor(`!!window.__musicEncoderTest`, 30000, "the app");
  if ((await state()).phase !== "idle") {
    await dispatch({ type: "reset" });
    await waitFor(`${T}.state().phase === "idle"`, 5000, "the start screen");
  }

  // ---------- the track ----------
  const file = resolve(input);
  await evaluate(`${T}.processFile(${JSON.stringify(file)})`);
  await waitFor(`["ready", "error"].includes(${T}.state().phase)`, 20 * 60 * 1000, "the separated track");
  check((await state()).phase === "ready", "the track is in the mixer");
  const runDir = (await state()).runDir;
  const stems = (await state()).result.stems;
  console.log(`run folder ${runDir}; parts: ${stems.map((s) => `${s.name}${s.present ? "" : " (silent)"}`).join(", ")}`);
  await waitFor(`!!document.querySelector('${PA}')`, 5000, "the play-along card");
  // Since engine 0.4 a separation ends with the chords, so a new run already has chords.json:
  // the run is "fresh" while it has no tab and no lyrics, and the chords are found here only
  // when they did not come with it (an older engine, the mock engine).
  const chordsReady = !!(await readResult(runDir, "chords.json"));
  const fresh = !(await readResult(runDir, "tab-guitar.json")) && !(await readResult(runDir, "tab-bass.json")) && !(await readResult(runDir, "lyrics.json"));
  if (!fresh) console.log("this run already has play-along results: the stop and the first-make checks are skipped");
  else if (chordsReady) {
    check(await evaluate(`!!document.querySelector('[data-testid="chord-strip"]')`), "the chords came with the separation: shown at once, no job to run (engine 0.4)");
  }
  const cards = await evaluate(`[...document.querySelectorAll('${PA}')].map(c => ({ id: c.dataset.testid, title: c.querySelector('h2')?.textContent.trim() }))`);
  check(
    cards.length === 2 && cards[0].id === "playalong" && cards[0].title === "Chords" && cards[1].id === "playalong-tab" && /^Tab\s*Beta$/.test(cards[1].title),
    "Chords and Tab (Beta) are two cards, Chords first (v0.4.1)",
    cards.map((c) => c.title).join(", "),
  );
  await shot("01-play-along-empty.png");

  // ---------- stop part-way ----------
  if (fresh && !chordsReady) {
    await waitFor(`(() => { const b = [...document.querySelectorAll('${PA} button')].find(b => b.textContent.trim() === 'Find the chords'); return b && !b.disabled; })()`, 10000, "Find the chords");
    await clickButton("Find the chords");
    await waitFor(`!!document.querySelector('[data-testid="progress-chords"]')`, 10000, "the chords' progress");
    // The part the card chose itself (the bass when the guitar part is silent).
    const chosen = await evaluate(`document.querySelector('input[name="pa-part"]:checked')?.value ?? "guitar"`);
    await showView("tab");
    const tabButton = await buttonState(`Build the ${chosen} tab`);
    check(tabButton?.disabled === true, "while the chords are found, the tab waits", JSON.stringify(tabButton));
    await showView("chords");
    await shot("02-finding-chords.png");
    await clickButton("Stop");
    await waitFor(`!document.querySelector('[data-testid="progress-chords"]')`, 30000, "the stop");
    const back = await buttonState("Find the chords");
    check(back?.disabled === false && !(await evaluate(`!!document.querySelector('[data-testid="error-chords"]')`)), "Stop: no error, and the button is back");
    check(!(await readResult(runDir, "chords.json")), "Stop: nothing was written");
  }

  // ---------- make the three ----------
  // The part the card starts on (state.ts defaultPart: the guitar when one was heard, else the bass).
  let part = (await evaluate(`document.querySelector('input[name="pa-part"]:checked')?.value ?? "guitar"`)) === "bass" ? "bass" : "guitar";
  // A run made before: the part whose tab is there.
  const otherPart = part === "guitar" ? "bass" : "guitar";
  if (!fresh && !(await readResult(runDir, `tab-${part}.json`)) && (await readResult(runDir, `tab-${otherPart}.json`))) {
    part = otherPart;
    await showView("tab");
    await clickAt(`input[name="pa-part"][value="${part}"]`);
  }
  const timings = {};
  if (fresh) {
    let t0 = performance.now();
    if (!chordsReady) {
    await clickButton("Find the chords");
    await waitFor(`!!document.querySelector('[data-testid="progress-chords"]')`, 10000, "the chords' progress");
    check(await evaluate(`document.activeElement?.textContent.trim() === "Stop"`), "the focus moves to Stop when the job starts (its button is gone)");
    await waitFor(`!!document.querySelector('[data-testid="chord-strip"]') || !!document.querySelector('[data-testid="error-chords"]')`, jobTimeout, "the chords");
    timings.chords = (performance.now() - t0) / 1000;
    check(await evaluate(`!!document.querySelector('[data-testid="chord-strip"]')`), "the chords are shown", `${timings.chords.toFixed(1)} s`);
    await sleep(200);
    check(await evaluate(`document.activeElement?.id === "pa-chords-title"`), "then the focus is on the Chords heading", await evaluate(`document.activeElement?.tagName + "#" + document.activeElement?.id`));
    }

    await showView("tab");
    if (part === "bass") await clickAt('input[name="pa-part"][value="bass"]');
    t0 = performance.now();
    await clickButton(`Build the ${part} tab`);
    await waitFor(`!!document.querySelector('[data-testid="tab-strip"]') || !!document.querySelector('[data-testid="error-tab_${part}"]') || /No notes were found/.test(document.querySelector('${PA}').textContent)`, jobTimeout, "the tab");
    timings.tab = (performance.now() - t0) / 1000;
    check(await evaluate(`!!document.querySelector('[data-testid="tab-strip"]')`), `the ${part} tab is shown`, `${timings.tab.toFixed(1)} s`);

    // A track with no singing (a generated one) gets no lyrics: the card says so, checked below.
    // v0.3 looks the lyrics up by itself when the track has an artist and a title.
    await showView("chords");
    if (stems.some((s) => s.name === "vocals" && s.present)) {
      t0 = performance.now();
      if (await evaluate(`!!document.querySelector('[data-testid="lyrics-source"], [data-testid="progress-lyrics"]')`)) {
        console.log("the lyrics were looked up by themselves when the track opened");
      } else {
        if (artist) await typeInto('input[name="artist"]', artist);
        if (title) await typeInto('input[name="title"]', title);
        await clickButton("Get the lyrics");
      }
      await waitFor(`!!document.querySelector('[data-testid="lyrics-source"]') || !!document.querySelector('[data-testid="error-lyrics"]')`, jobTimeout, "the lyrics");
      timings.lyrics = (performance.now() - t0) / 1000;
      const source = await evaluate(`document.querySelector('[data-testid="lyrics-source"]')?.textContent ?? document.querySelector('[data-testid="error-lyrics"]')?.textContent`);
      check(await evaluate(`!!document.querySelector('[data-testid="lyrics-source"]')`), "the lyrics are shown", `${timings.lyrics.toFixed(1)} s: ${source}`);
    }
  }
  check(await evaluate(`/A draft to correct/.test(document.querySelector('[data-testid="tab-draft"]')?.textContent ?? '')`), "the tab says it is a draft to correct");

  const chords = await readResult(runDir, "chords.json");
  const tab = await readResult(runDir, `tab-${part}.json`);
  const lyrics = await readResult(runDir, "lyrics.json");
  const sections = await readResult(runDir, "sections.json");
  console.log(
    `results: ${chords?.chords.length ?? 0} chord segments (key ${chords?.key?.label ?? "?"}), ${tab?.notes.length ?? 0} ${part} notes, ` +
      `${lyrics?.lines.length ?? 0} lyric lines (${lyrics?.source ?? "none"})`,
  );
  await shot("03-play-along-made.png");

  // ---------- the sections (v0.3; v0.4.1: under Practice, "Play a part on repeat") ----------
  // Shown when the engine is confident of the song's sections, folded behind one button.
  if (sections?.confident && sections.sections.length > 1) {
    const RC = '[data-testid="repeat-card"]';
    check(await evaluate(`!!document.querySelector('${RC}') && !document.querySelector('[data-testid="playalong"] ol.section-list')`), "the sections are under Practice, not in the Chords card");
    if ((await evaluate(`document.querySelector('[data-testid="repeat-toggle"]')?.getAttribute('aria-expanded')`)) !== "true") {
      // From the keyboard: focus the button, then Enter.
      await evaluate(`document.querySelector('[data-testid="repeat-toggle"]').focus(), true`);
      await press("Enter");
      await waitFor(`document.querySelector('[data-testid="repeat-toggle"]')?.getAttribute('aria-expanded') === 'true'`, 3000, "Play a part on repeat opened with Enter");
    }
    await evaluate(`document.querySelector('${RC}').scrollIntoView({ block: "center" }), true`);
    await shot("02b-repeat-open.png");
    const items = await evaluate(`[...document.querySelectorAll('${RC} ol.section-list > li')].map(li => li.querySelector('.section-name')?.textContent ?? '')`);
    check(items.length === sections.sections.length, "the sections bar lists every section", items.join(", "));
    const i = Math.min(2, sections.sections.length - 1);
    const sec = sections.sections[i];
    await clickAt(`${RC} ol.section-list > li:nth-child(${i + 1}) .section-go`);
    await sleep(300);
    const at = (await player()).position;
    check(Math.abs(at - sec.start) < 0.15, "a section plays from its start", `${items[i]}: ${at.toFixed(2)} s, starts at ${sec.start} s`);
    check(await evaluate(`document.querySelector('${RC} ol.section-list > li:nth-child(${i + 1}) .section-go')?.getAttribute('aria-current') === 'true'`), "the section playing is marked");
    await clickAt(`${RC} ol.section-list > li:nth-child(${i + 1}) .section-loop`);
    await sleep(200);
    const loop = (await state()).mixer.loop;
    check(
      loop.on && Math.abs(loop.a - sec.start) < 0.01 && Math.abs(loop.b - sec.end) < 0.01 && (await evaluate(`document.querySelector('${RC} ol.section-list > li:nth-child(${i + 1}) .section-loop')?.getAttribute('aria-pressed') === 'true'`)),
      "its loop button loops the section (the player bar's A-B loop) and shows it pressed",
      JSON.stringify(loop),
    );
    await clickAt(`${RC} ol.section-list > li:nth-child(${i + 1}) .section-loop`);
    await sleep(200);
    check(!(await state()).mixer.loop.on, "pressed again, the section stops looping");
    await dispatch({ type: "clear_loop" });
  } else console.log("no confident sections for this track: the sections bar is not checked");

  // ---------- in step with the player ----------
  // On the Tab view, where the tab strip is drawn; the chord named "now" and the lyric line are
  // read from the Chords view, which follows the music while it is not shown.
  await showView("tab");
  const firstLine = lyrics?.lines?.[0]?.start ?? 0;
  const startAt = Math.max(0, Math.min(firstLine, (await player()).duration - 20));
  await evaluate(`${T}.player().seek(${startAt})`); // seek through the player, as the seek bar does
  await sleep(200);
  await clickPlayer("Play");
  await waitFor(`${T}.player().playing`, 5000, "playback");
  await sleep(500);
  const rate1 = await syncCheck("1x", chords, tab, lyrics);
  await shot("04-playing.png", '[data-testid="tab-strip"]');

  await dispatch({ type: "set_speed", speed: 0.5 });
  await sleep(400);
  const p0 = await player();
  const w0 = performance.now();
  await sleep(2000);
  const p1 = await player();
  const audioRate = (p1.position - p0.position) / ((performance.now() - w0) / 1000);
  check(Math.abs(audioRate - 0.5) < 0.08, "at 0.5x the time runs at half speed", `${audioRate.toFixed(2)} s per s`);
  const rateHalf = await syncCheck("0.5x", chords, tab, lyrics, 8);
  if (rate1 && rateHalf) check(Math.abs(rate1 - TAB_PX) < 3 && Math.abs(rateHalf - TAB_PX) < 3, "the tab moves 140 px per second of music at both speeds", `${rate1.toFixed(1)}, ${rateHalf.toFixed(1)}`);
  await dispatch({ type: "set_speed", speed: 1 });

  // A-B loop of 4 s from a chord change.
  const dur = (await player()).duration;
  const loopA = Math.min(dur - 8, (chords.chords.find((c) => c.start > startAt + 4 && c.label !== "N") ?? { start: startAt + 4 }).start);
  await dispatch({ type: "set_loop_point", which: "a", time: loopA, duration: dur });
  await dispatch({ type: "set_loop_point", which: "b", time: loopA + 4, duration: dur });
  if (!(await state()).mixer.loop.on) await dispatch({ type: "toggle_loop" });
  await sleep(300);
  await evaluate(`${T}.player().seek(${loopA})`);
  await sleep(5000); // past the loop's end once
  let outside = 0;
  for (let i = 0; i < 20; i++) {
    const p = await player();
    if (p.position < loopA - 0.05 || p.position > loopA + 4.1) outside++;
    await sleep(100);
  }
  check(outside === 0, "inside the A-B loop the time stays in the loop", `${outside} of 20 samples outside`);
  await syncCheck("A-B loop", chords, tab, lyrics, 10);
  await dispatch({ type: "loop_off" });

  // ---------- the drum sheet (v0.3.2) ----------
  if (stems.some((s) => s.name === "drums")) {
    await showView("tab");
    await clickAt('input[name="pa-part"][value="drums"]');
    await sleep(200);
    check(await evaluate(`/Beta/.test(document.querySelector('input[name="pa-part"][value="drums"]').closest('label').textContent)`), "Drums sits beside Guitar and Bass, marked Beta");
    if (!(await evaluate(`!!document.querySelector('[data-testid="drum-strip"]')`)) && (await buttonState("Build the drum sheet"))) {
      const d0 = performance.now();
      await clickButton("Build the drum sheet");
      await waitFor(`!!document.querySelector('[data-testid="drum-strip"]') || !!document.querySelector('[data-testid="error-drums"]') || /No hits were found/.test(document.querySelector('${PA}').textContent)`, jobTimeout, "the drum sheet");
      timings.drums = (performance.now() - d0) / 1000;
    }
    const drums = await readResult(runDir, "drums.json");
    check(await evaluate(`!!document.querySelector('[data-testid="drum-strip"]')`), "the drum sheet is shown", `${timings.drums?.toFixed(1) ?? "saved"} s, ${drums?.hits.length ?? "?"} hits: ${JSON.stringify(drums?.stats ?? {})}`);
    check(await evaluate(`/A draft to check by ear/.test(document.querySelector('[data-testid="drums-draft"]')?.textContent ?? '')`), "the drum sheet says it is a draft");
    const drumFrame = () =>
      evaluate(`(() => { const p = ${T}.player(); const strip = document.querySelector('[data-testid="drum-strip"]'); const c = strip?.querySelector('canvas');
        return { t: p.position, width: strip?.clientWidth ?? 0, shift: c?.dataset.shift !== undefined ? Number(c.dataset.shift) : null }; })()`);
    const drumSync = async (label, n = 8) => {
      const bad = [];
      for (let i = 0; i < n; i++) {
        const f = await drumFrame();
        const want = f.t * TAB_PX - Math.min(140, f.width * 0.2);
        if (f.shift === null || Math.abs(f.shift - want) > 1.5) bad.push(`t=${f.t.toFixed(2)} shift ${f.shift} != ${want.toFixed(1)}`);
        await sleep(150);
      }
      check(bad.length === 0, `${label}: the drum sheet matches the player's time in ${n} frames`, bad.slice(0, 3).join("; "));
    };
    if (drums?.hits.length) {
      await evaluate(`${T}.player().seek(${Math.min(10, dur / 2)})`);
      if (!(await player()).playing) await clickPlayer("Play");
      await sleep(500);
      await drumSync("drums at 1x");
      await shot("04b-drum-sheet.png", '[data-testid="drum-strip"]');
      await dispatch({ type: "set_speed", speed: 0.5 });
      await sleep(400);
      await drumSync("drums at 0.5x");
      await dispatch({ type: "set_speed", speed: 1 });
      await dispatch({ type: "set_loop_point", which: "a", time: loopA, duration: dur });
      await dispatch({ type: "set_loop_point", which: "b", time: loopA + 4, duration: dur });
      if (!(await state()).mixer.loop.on) await dispatch({ type: "toggle_loop" });
      await evaluate(`${T}.player().seek(${loopA})`);
      await sleep(4500);
      await drumSync("drums in the A-B loop");
      await dispatch({ type: "loop_off" });
      await evaluate(`${T}.player().seek(${Math.max(0, dur - 15)})`);
      await sleep(300);
      await drumSync("drums after a seek", 5);
    }
    await clickAt(`input[name="pa-part"][value="${part}"]`);
    await sleep(200);
  }

  // ---------- keyboard on the lyrics ----------
  if (lyrics?.lines?.length > 2) {
    await showView("chords");
    await evaluate(`${T}.player().seek(${lyrics.lines[1].start + 0.05})`);
    await sleep(400);
    await clickPlayer("Pause");
    await sleep(300);
    const focusedRow = (await state()).mixer.focused;
    await evaluate(`document.querySelector('.lyric-list [tabindex="0"]').focus()`);
    const at = await evaluate(`Number(document.activeElement.dataset.index)`);
    await press("ArrowDown");
    const moved = await evaluate(`Number(document.activeElement.dataset.index)`);
    check(moved === at + 1, "ArrowDown moves to the next lyric line", `${at} -> ${moved}`);
    check((await state()).mixer.focused === focusedRow, "the mixer's highlighted row did not move");
    await press("Enter");
    await sleep(300);
    const p = await player();
    check(Math.abs(p.position - lyrics.lines[moved].start) < 0.15, "Enter plays from that line's time", `${p.position.toFixed(2)} s, line at ${lyrics.lines[moved].start} s`);
    await shot("05-lyrics-keyboard.png", ".lyric-list");
  }

  // ---------- transpose ----------
  await dispatch({ type: "set_transpose", semitones: 2 });
  await sleep(300);
  const tr = await evaluate(`({ now: document.querySelector('[data-testid="chord-now"]').textContent, advice: document.querySelector('[data-testid="tab-transpose"]')?.textContent ?? '', key: document.querySelector('.pa-key')?.textContent ?? '' })`);
  const t = (await player()).position;
  const c = chords.chords[indexAt(chords.chords, t)];
  console.log(`transposed +2: chord "${c?.label}" shows as "${tr.now}", ${tr.key}`);
  check(c?.label === "N" || tr.now !== c?.label, "the chord is renamed after a transpose", `${c?.label} -> ${tr.now}`);
  check(part === "bass" || /capo on fret 2/.test(tr.advice), "the tab says to put a capo on fret 2", tr.advice);
  await shot("06-transposed.png");
  await dispatch({ type: "set_transpose", semitones: 0 });

  // ---------- reduced motion: pages ----------
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await showView("tab");
  // Without lyrics the keyboard part above is skipped and the player is still going.
  if (!(await player()).playing) await clickPlayer("Play");
  await sleep(600);
  const shifts = new Set();
  const heads = [];
  for (let i = 0; i < 8; i++) {
    const f = await frame();
    shifts.add(Math.round(f.shift));
    heads.push(f.playhead);
    await sleep(120);
  }
  check(shifts.size <= 2 && heads[heads.length - 1] !== heads[0], "with reduced motion the tab page stays still while the playhead moves", `${shifts.size} page position(s), playhead ${heads[0]?.toFixed(0)} -> ${heads[heads.length - 1]?.toFixed(0)}`);
  await clickPlayer("Pause");
  await send("Emulation.setEmulatedMedia", { features: [] });

  // ---------- opened again ----------
  await dispatch({ type: "reset" });
  await waitFor(`${T}.state().phase === "idle"`, 5000, "the start screen");
  const t0 = performance.now();
  await evaluate(`${T}.processFile(${JSON.stringify(file)})`);
  await waitFor(`${T}.state().phase === "ready"`, 60000, "the track from the library");
  const ready = performance.now();
  await waitFor(`!!document.querySelector('[data-testid="chord-strip"]')`, 5000, "the saved chords");
  // The card opens again on its own part: the one checked above may be the other.
  if ((await evaluate(`document.querySelector('input[name="pa-part"]:checked')?.value`)) !== part) {
    await showView("tab");
    await clickAt(`input[name="pa-part"][value="${part}"]`);
  }
  await waitFor(`!!document.querySelector('[data-testid="tab-draft"]')`, 5000, "the saved tab");
  const shown = performance.now();
  check(!(await evaluate(`!!document.querySelector('${PA} [role="progressbar"]')`)), "opened again: no job runs");
  check(shown - ready < 1000, "opened again: the saved results show at once", `${(shown - ready).toFixed(0)} ms after the mixer (${((ready - t0) / 1000).toFixed(2)} s to the mixer)`);

  // ---------- narrow ----------
  await send("Emulation.setDeviceMetricsOverride", { width: 400, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const overflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  check(overflow <= 0, "400 px wide: no sideways scrolling", `${overflow} px`);
  await shot("07-narrow-400.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  writeFileSync(join(outDir, "summary.json"), JSON.stringify({ runDir, part, timings, chords: chords?.chords.length, notes: tab?.notes.length, lyrics: lyrics?.lines.length, source: lyrics?.source, failures }, null, 2));
} catch (err) {
  console.log(`FAIL ${err.message}`);
  failures++;
  await shot("error.png", null).catch(() => {});
}
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
ws.close();
process.exit(failures ? 1 : 0);
