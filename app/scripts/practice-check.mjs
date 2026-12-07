#!/usr/bin/env node
// Backing track and practice tools, checked in the running app through the WebView2
// DevTools protocol (same connection as e2e-cdp.mjs), with real mouse clicks and key
// presses. Takes the screenshots at 1440x900.
//
//   node scripts/practice-check.mjs <input-file or link> [--port 9222] [--out screenshots/practice]
//        [--export-dir <dir>]   (the MUSIC_ENCODER_EXPORT_DIR the app was started with)
//
// What it checks: the parts-heard chips by click and keyboard, and the presets, read back
// from the audio graph's gains;
// transpose (the shifter's ratio, and in an exported file by how far its spectrum moved);
// the A-B loop during real playback (the playhead wraps, every stem plays a looping copy
// of the same length); a seek outside the loop turns it off; the count-in holds the
// playhead for one bar at the track's tempo; the metronome (v0.3, in the Practice card) clicks
// on the track's beats while it plays.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeWav } from "../src/mixer/wav.ts";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--export-dir"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots/practice");
const exportDir = flag("--export-dir") ? resolve(flag("--export-dir")) : null;
if (!input) {
  console.error("usage: node scripts/practice-check.mjs <input-file> [--port 9222] [--out dir] [--export-dir dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!cond) failures++;
}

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
async function evaluate(expression, { gesture = false } = {}) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: gesture });
  if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}
async function shot(name) {
  await sleep(350);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
}
const state = () => evaluate("window.__musicEncoderTest.state()");
const mixer = async () => (await state()).mixer;
const engine = () => evaluate("window.__musicEncoderEngine.debugSnapshot()");
const dispatch = (action) => evaluate(`window.__musicEncoderTest.dispatch(${JSON.stringify(action)})`);

// Modifiers in CDP: Alt 1, Ctrl 2, Meta 4, Shift 8.
const CTRL = 2;
const SHIFT = 8;
/** A real mouse click in the middle of the element. */
async function clickAt(selector, modifiers = 0) {
  const r = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1, modifiers });
  }
  await sleep(120);
}
/** Mark the button with this exact text so clickAt can find it. */
async function markButton(text) {
  const ok = await evaluate(`(() => { document.querySelectorAll('[data-pc]').forEach(e => e.removeAttribute('data-pc'));
    const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
    if (b) b.setAttribute('data-pc', '1'); return !!b; })()`);
  if (!ok) throw new Error(`no button "${text}"`);
  return "[data-pc]";
}
const clickButton = async (text, modifiers = 0) => clickAt(await markButton(text), modifiers);
const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  "[": { key: "[", code: "BracketLeft", windowsVirtualKeyCode: 219, text: "[" },
  "]": { key: "]", code: "BracketRight", windowsVirtualKeyCode: 221, text: "]" },
  l: { key: "l", code: "KeyL", windowsVirtualKeyCode: 76, text: "l" },
  a: { key: "a", code: "KeyA", windowsVirtualKeyCode: 65, text: "a" },
  " ": { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
};
async function press(name, modifiers = 0) {
  const k = KEYS[name];
  const text = modifiers & CTRL ? undefined : k.text;
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...k, text, modifiers });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode, modifiers });
  await sleep(120);
}
/** Gains as the audio graph has them once the 15 ms smoothing has settled. */
async function heardParts() {
  await sleep(250);
  const e = await engine();
  return Object.entries(e.tracks).filter(([, t]) => t.gain > 0.01).map(([n]) => n);
}
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// ---------- pitch of an exported file against the stem ----------
/** In-place radix-2 FFT of (re, im). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(a * k), d = Math.sin(a * k);
        const xr = re[i + k + len / 2] * c - im[i + k + len / 2] * d;
        const xi = re[i + k + len / 2] * d + im[i + k + len / 2] * c;
        re[i + k + len / 2] = re[i + k] - xr;
        im[i + k + len / 2] = im[i + k] - xi;
        re[i + k] += xr;
        im[i + k] += xi;
      }
    }
  }
}
/** Average magnitude spectrum on a log-frequency axis, 30 Hz to 6 kHz, in quarter semitones. From 30 Hz
 * (and with a long FFT, 1.3 Hz bins) so a bass part whose notes sit below 60 Hz is measured too. */
function logSpectrum(x, sr) {
  const N = 32768;
  const mag = new Float64Array(N / 2);
  let frames = 0;
  for (let at = 0; at + N <= x.length; at += N / 2) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    fft(re, im);
    for (let k = 0; k < N / 2; k++) mag[k] += Math.hypot(re[k], im[k]);
    frames++;
  }
  const bins = Math.round(Math.log2(6000 / 30) * 48);
  const out = new Float64Array(bins);
  for (let b = 0; b < bins; b++) {
    const f = 30 * Math.pow(2, b / 48);
    const k = (f * N) / sr;
    const k0 = Math.floor(k);
    out[b] = Math.log1p((mag[k0] + (mag[k0 + 1] - mag[k0]) * (k - k0)) / Math.max(1, frames));
  }
  return out;
}
/** How many semitones the second signal's spectrum sits above the first's (best correlation). */
function pitchShiftSemitones(a, b, sr) {
  const A = logSpectrum(a, sr), B = logSpectrum(b, sr);
  let best = 0, bestScore = -Infinity;
  for (let q = -64; q <= 64; q++) {
    let sum = 0, n = 0;
    for (let i = 0; i < A.length; i++) {
      const j = i + q;
      if (j < 0 || j >= B.length) continue;
      sum += A[i] * B[j];
      n++;
    }
    const score = sum / Math.max(1, n);
    if (score > bestScore) [bestScore, best] = [score, q];
  }
  return best / 4;
}

// ---------- the flow ----------
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await waitFor("!!window.__musicEncoderTest", 30000, "the app's test hook (is this a dev build?)");
await evaluate("document.fonts.ready.then(() => true)");
await dispatch({ type: "reset" });
const t0 = Date.now();
if (/^https?:\/\//.test(input)) {
  // A link: look it up, then "Separate this track", as a user would.
  await evaluate(`window.__musicEncoderTest.lookUp(${JSON.stringify(input)})`);
  await waitFor(`document.querySelector('[data-testid="link-card"]')?.dataset.state === "track"`, 90000, "the link's card");
  await evaluate("window.__musicEncoderTest.startLink()");
  await waitFor("window.__musicEncoderTest.state().phase !== 'idle'", 10000, "the run to start");
} else {
  await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
}
for (;;) {
  const s = await state();
  if (s.phase !== "running" && s.phase !== "loading_audio") break;
  if (Date.now() - t0 > 20 * 60_000) throw new Error("run took more than 20 minutes");
  await sleep(200);
}
let s = await state();
if (s.phase !== "ready") throw new Error(`the run did not reach the mixer: ${JSON.stringify(s.error)}`);
console.log(`input to mixer: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const names = s.mixer.channels.map((c) => c.name);
const tempo = s.result.description.tempo_bpm;
console.log(`parts: ${names.join(", ")}; tempo ${tempo}; ${s.result.audio.duration_s.toFixed(1)} s`);
await shot("10-mixer-ready.png");

// 1. Parts heard: a chip per part takes it out of the mix and brings it back, at once.
const chip = (n) => `[data-testid="chip-${n}"]`;
await clickAt(chip(names[1]));
let heard = await heardParts();
check(!heard.includes(names[1]) && heard.length === names.length - 1, "a part's chip takes it out of the mix", heard.join(","));
check(await evaluate(`document.querySelector('${chip(names[1])}').getAttribute('aria-pressed') === 'false'`), "the chip shows it is out");
await clickAt(chip(names[3]));
heard = await heardParts();
check(sameSet(heard, names.filter((n) => n !== names[1] && n !== names[3])), "a second chip takes that part out too", heard.join(","));
await dispatch({ type: "set_volume", name: names[0], db: -9 });
await clickAt(chip(names[1]));
heard = await heardParts();
check(heard.includes(names[1]), "pressing it again brings the part back", heard.join(","));
check((await mixer()).channels.find((c) => c.name === names[0]).volumeDb === -9, "volumes stay as they were");
await shot("11-parts-heard.png");

// 2. The chips with the keyboard: Space on a focused chip.
await evaluate(`document.querySelector('${chip(names[3])}').focus()`);
await press(" ");
heard = await heardParts();
check(heard.includes(names[3]), "Space on a focused chip brings its part back", heard.join(","));
await dispatch({ type: "set_volume", name: names[0], db: 0 });

// 3. Presets.
const presetLabels = await evaluate("[...document.querySelectorAll('.preset')].map(b => b.textContent.trim())");
console.log(`presets: ${presetLabels.join(", ")}`);
if (names.includes("vocals")) {
  await clickButton("No vocals");
  heard = await heardParts();
  check(!heard.includes("vocals") && heard.length === names.length - 1, "\"No vocals\" mutes only the vocals", heard.join(","));
  check(await evaluate(`[...document.querySelectorAll('.preset')].find(b => b.textContent.trim() === 'No vocals').getAttribute('aria-pressed') === 'true'`), "the preset in force is shown pressed");
  await shot("12-preset-no-vocals.png");
  await clickButton("No vocals");
  heard = await heardParts();
  check(heard.length === names.length, "pressing the pressed preset again brings every part back", heard.join(","));
}
if (names.includes("drums") && names.includes("bass")) {
  await clickButton("Drums and bass");
  heard = await heardParts();
  check(sameSet(heard, ["drums", "bass"]), "\"Drums and bass\" plays the rhythm section only", heard.join(","));
}
await clickButton("Everything");

// 4. Transpose: the shifter's ratio, at 1.00x and combined with a speed.
await clickButton("Up a semitone");
await clickButton("Up a semitone");
check((await mixer()).transpose === 2, "two clicks on + transpose up 2 semitones", String((await mixer()).transpose));
await evaluate("window.__musicEncoderTest.player().playing || document.querySelector('.btn-play').click()", { gesture: true });
await sleep(400);
let e = await engine();
check(Math.abs(e.correctorRatio - Math.pow(2, 2 / 12)) < 1e-4, "the shifter runs at 2^(2/12) while playing at 1.00x", `${e.correctorRatio?.toFixed(5)}`);
await dispatch({ type: "set_speed", speed: 0.5 });
await sleep(300);
e = await engine();
check(Math.abs(e.correctorRatio - 2 * Math.pow(2, 2 / 12)) < 1e-4, "at 0.50x with pitch kept the ratio is 2 x 2^(2/12)", `${e.correctorRatio?.toFixed(5)}`);
await dispatch({ type: "set_speed", speed: 1 });
await shot("13-transposed.png");

// 5. The A-B loop during real playback, set with the keyboard at the playhead.
await evaluate("document.activeElement?.blur()");
await evaluate("window.__musicEncoderEngine.seek(2)");
await sleep(150);
await press("[");
await sleep(1500);
await press("]");
let m = await mixer();
check(m.loop.on && m.loop.a !== null && m.loop.b !== null && m.loop.b - m.loop.a > 1, "[ and ] during playback set A and B and start the loop", `A ${m.loop.a?.toFixed(2)} B ${m.loop.b?.toFixed(2)}`);
await sleep(200);
e = await engine();
const lens = Object.values(e.tracks).map((t) => t.loopLength);
check(lens.every((l) => l !== null && l === lens[0]) && Object.values(e.tracks).every((t) => t.looping === true), "every stem plays a looping copy of the same length", `${lens[0]} frames each`);
check(new Set(Object.values(e.tracks).map((t) => JSON.stringify(t.scheduled))).size === 1, "all stems scheduled with the same start time and offset");
const positions = [];
for (let i = 0; i < 35; i++) {
  positions.push((await engine()).position);
  await sleep(100);
}
const inside = positions.every((p) => p >= m.loop.a - 0.02 && p < m.loop.b + 0.02);
const wraps = positions.filter((p, i) => i > 0 && p < positions[i - 1] - 0.5).length;
check(inside && wraps >= 1, "over 3.5 s of playback the playhead stays in the loop and wraps", `${wraps} wrap(s), range ${Math.min(...positions).toFixed(2)}..${Math.max(...positions).toFixed(2)}`);
await shot("14-loop-playing.png");

// A click on a waveform outside the loop turns it off and plays from there.
const outside = Math.min(m.loop.b + 3, s.result.audio.duration_s - 1);
await evaluate(`(() => { const w = document.querySelector('.waveform-wrap'); const r = w.getBoundingClientRect();
  w.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width * ${outside / s.result.audio.duration_s}, bubbles: true })); })()`);
await sleep(300);
m = await mixer();
e = await engine();
check(!m.loop.on && m.loop.a !== null && e.loop === null && e.position > m.loop.b, "a seek outside the loop turns it off, keeps A and B, plays from there", `at ${e.position.toFixed(2)}`);
await press("l");
await sleep(300);
e = await engine();
check((await mixer()).loop.on && e.loop !== null && e.position >= m.loop.a && e.position < m.loop.b + 0.05, "L turns it back on and jumps into it", `at ${e.position.toFixed(2)}`);
await clickButton("Clear the loop");
await sleep(200);
check((await mixer()).loop.a === null && (await engine()).loop === null, "Clear removes the loop");

// 6. Count-in: one bar at the track's tempo, the playhead waits for it. Its box is in the
// Practice card (v0.3), beside the metronome's.
const COUNT_IN = ".practice-card .clicks .check-text:first-child input";
const METRONOME = '.practice-card input[aria-describedby="metronome-why"]';
await evaluate("window.__musicEncoderTest.player().playing && document.querySelector('.btn-play').click()", { gesture: true });
await clickAt(COUNT_IN);
check((await mixer()).countIn === true, "the count-in box turns it on");
await evaluate("window.__musicEncoderEngine.seek(4)");
await sleep(200);
const beat = 60 / tempo;
await clickAt(".btn-play");
const start = Date.now();
await sleep(beat * 1000 * 2);
e = await engine();
check(e.countingIn && Math.abs(e.position - 4) < 0.01, "half-way through the count-in the playhead has not moved", `${e.position.toFixed(3)} s after ${Date.now() - start} ms`);
await sleep(beat * 1000 * 2 + 600);
e = await engine();
check(!e.countingIn && e.position > 4.2, "after one bar the music plays", `${e.position.toFixed(2)} s`);
await clickAt(".btn-play");
await clickAt(COUNT_IN);

// 6b. The metronome: it clicks on the track's beats (the engine's, else the chords'), while playing.
if (await evaluate(`!!document.querySelector('${METRONOME}') && !document.querySelector('${METRONOME}').disabled`)) {
  await clickAt(METRONOME);
  check((await mixer()).metronome === true, "the metronome box turns it on");
  // From the first beat: a quiet intro can have none (the CC test track's start at 16 s), and
  // the metronome clicks only where the track has beats.
  const firstBeat = await evaluate("window.__musicEncoderTest.state().result?.description?.beats?.[0] ?? 0");
  if (firstBeat > 0) await evaluate(`window.__musicEncoderEngine.seek(${Number(firstBeat)})`);
  await clickAt(".btn-play");
  await sleep(1200);
  e = await engine();
  check(e.metronome === true && e.metronomeScheduled.length > 0, "while playing the metronome's clicks are scheduled", `${e.metronomeScheduled.length} click(s) ahead, the first at ${e.metronomeScheduled[0]?.toFixed(3)}`);
  await clickAt(METRONOME);
  await sleep(200);
  e = await engine();
  check((await mixer()).metronome === false && e.metronome === false, "the box again turns it off");
  await clickAt(".btn-play");
} else console.log(`the metronome is off for this track: ${await evaluate(`document.querySelector('#metronome-why')?.textContent ?? 'no box'`)}`);

// 7. Export with a transpose: the file name says it, the length stays, the pitch moves.
if (exportDir) {
  // The loudest part: its zero crossings are its pitch, not noise in a near-silent stem.
  const loudest = [...s.result.stems].sort((x, y) => y.energy_share - x.energy_share)[0].name;
  for (const n of names) if (n !== loudest) await clickAt(chip(n));
  await dispatch({ type: "set_transpose", semitones: 12 });
  await evaluate(`document.querySelector('[data-testid="open-export"]').click()`, { gesture: true });
  await waitFor(`!!document.querySelector('[data-testid="export-mix"]')`, 5000, "the export dialog");
  await shot("15-export-transposed.png");
  await evaluate(`document.querySelector('[data-testid="export-mix"]').click()`, { gesture: true });
  await waitFor(`['done','error'].includes(document.querySelector('[data-testid="export-status"]')?.dataset.state)`, 120000, "the export");
  const lines = await evaluate(`[...document.querySelectorAll('[data-testid="export-status"] p')].map(p => p.textContent)`);
  const path = lines[0]?.replace(/^Saved /, "");
  // When the folder already has that name, the app adds " (2)", " (3)"... before ".wav".
  check(/-\+12st( \(\d+\))?\.wav$/.test(path ?? ""), "the file name carries the transpose", path);
  if (path) {
    const wav = decodeWav(readFileSync(path));
    const stem = decodeWav(readFileSync((await state()).result.stems.find((x) => x.name === loudest).path));
    check(wav.channels[0].length === stem.channels[0].length, "the transposed file keeps the track's length", `${wav.channels[0].length} frames`);
    const sr = wav.sampleRate;
    const [from, to] = [Math.round(1 * sr), Math.round(Math.min(stem.channels[0].length / sr - 1, 20) * sr)];
    const shift = pitchShiftSemitones(stem.channels[0].subarray(from, to), wav.channels[0].subarray(from, to), sr);
    check(Math.abs(shift - 12) <= 0.5, `the exported part (${loudest}) is an octave up: its spectrum moved 12 semitones`, `${shift.toFixed(2)} semitones`);
  }
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Close').click()", { gesture: true });
  await dispatch({ type: "set_transpose", semitones: 0 });
  await clickButton("Everything");
}

// 8. Keyboard focus on the new controls, for the screenshot of the focus ring.
await evaluate(`document.querySelector('${chip(names[1])}').focus()`);
await press("Tab", SHIFT);
await press("Tab");
await shot("16-focus-chip.png");
await evaluate("document.activeElement?.blur()");

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
ws.close();
process.exit(failures === 0 ? 0 : 1);
