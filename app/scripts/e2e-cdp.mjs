#!/usr/bin/env node
// End-to-end check of the running desktop app through the WebView2 DevTools
// protocol (no extra dependencies: Node's built-in fetch and WebSocket).
//
// 1. Start the app in dev mode with remote debugging and an engine, e.g.:
//      $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
//      $env:MUSIC_ENCODER_ENGINE = "node <repo>\app\mock-engine\mock-engine.mjs"
//      npm run tauri dev
// 2. node scripts/e2e-cdp.mjs <input-file> [--port 9222] [--out screenshots] [--expect-error]
//         [--export-dir <dir>] [--pick-model <name>]
//
// V2 checks: keyboard shortcuts (real key events), the model list in Settings,
// and export. For export on the desktop, start the app with
// MUSIC_ENCODER_EXPORT_DIR=<dir> (exports then skip the native dialogs) and pass
// the same folder as --export-dir; the script reads the files back and compares
// them with the stems. In the browser preview the "saved" files stay in memory
// and no flag is needed. --pick-model chooses that model in Settings and
// processes the file again to check the engine really used it (desktop only).
//
// It drives the same code path as a picked/dropped file (the dev-only
// window.__musicEncoderTest.separateFile hook calls the same function, told to separate
// even a file already in the library: library-check.mjs covers that case), checks
// progress, the description, the mixer and playback (play, speed, solo, mute),
// runs a sample-alignment test of the sync strategy inside WebView2, and saves
// screenshots. The native file dialog and OS drag-and-drop are not driven here.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
// Plain TypeScript without imports: Node 24 runs it directly (type stripping).
import { decodeWav } from "../src/mixer/wav.ts";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--export-dir", "--pick-model"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9222) || 9222;
const outDir = resolve(flag("--out") ?? "screenshots");
const exportDir = flag("--export-dir") ? resolve(flag("--export-dir")) : null;
const pickModel = flag("--pick-model");
const expectError = args.includes("--expect-error");
if (!input) {
  console.error("usage: node scripts/e2e-cdp.mjs <input-file> [--port 9222] [--out dir] [--expect-error]");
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

async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  console.log(`saved ${file}`);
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

const state = () => evaluate("window.__musicEncoderTest.state()");
const engine = () => evaluate("window.__musicEncoderEngine.debugSnapshot()");
const dispatch = (action) => evaluate(`window.__musicEncoderTest.dispatch(${JSON.stringify(action)})`);

// A real key press through the browser's input pipeline (keydown + keyup), as a user would type it.
const KEYS = {
  " ": { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  m: { key: "m", code: "KeyM", windowsVirtualKeyCode: 77, text: "m" },
  s: { key: "s", code: "KeyS", windowsVirtualKeyCode: 83, text: "s" },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
};
async function pressKey(name) {
  const k = KEYS[name];
  await send("Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  await sleep(120);
}
const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`, { gesture: true });
const clickButton = (text) =>
  evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`, { gesture: true });
// Change a <select> the way React expects (native setter + a bubbling change event).
const chooseOption = (selector, value) =>
  evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
// The model picker in Settings: one radio card per model (v0.3; v0.2 had a <select id="model-select">).
// The field says what is saved (data-saved, empty for the engine default) and is busy while it saves.
const MODEL_RADIO = 'input[name="separation-model"]';
const pickModelRadio = (value) => evaluate(`document.querySelector(${JSON.stringify(`${MODEL_RADIO}[value="${value}"]`)}).click()`, { gesture: true });
const modelSaved = (value) =>
  `(() => { const f = document.querySelector('[data-testid="model-field"]'); return !!f && f.dataset.saved === ${JSON.stringify(value)} && !f.hasAttribute('aria-busy'); })()`;
/** The radio cards: value, checked, the model's shown name and the card's whole text. */
const modelCards = () =>
  evaluate(`[...document.querySelectorAll(${JSON.stringify(`[data-testid="model-field"] ${MODEL_RADIO}`)})].map(i => ({
    value: i.value, checked: i.checked,
    name: i.closest('label').querySelector('.model-choice-name')?.textContent ?? '',
    text: i.closest('label').textContent }))`);
const isPreview = async () => evaluate("!!window.__musicEncoderPreview");

// ---------- reading audio back, for the export checks ----------
/** Bytes of a stem: from disk on the desktop, over HTTP from the dev server in the preview. */
async function stemBytes(path, origin) {
  if (/^[a-zA-Z]:[\\/]|^\//.test(path) && !(await isPreview())) return new Uint8Array(readFileSync(path));
  return new Uint8Array(await (await fetch(new URL(path, origin))).arrayBuffer());
}
/** Bytes of the newest exported file: read from --export-dir, or from the preview's memory. */
async function exportedBytes(path) {
  if (!(await isPreview())) return new Uint8Array(readFileSync(path));
  const size = await evaluate(`(() => {
    const hit = [...window.__musicEncoderPreview.exports].reverse().find(e => e.path === ${JSON.stringify(path)});
    window.__e2eBytes = hit ? hit.bytes : null;
    return hit ? hit.bytes.length : -1;
  })()`);
  if (size < 0) throw new Error(`no export recorded for ${path}`);
  // In slices: one message carrying a whole song is more than the WebSocket client accepts.
  const out = new Uint8Array(size);
  const SLICE = 3 * 256 * 1024;
  for (let at = 0; at < size; at += SLICE) {
    const b64 = await evaluate(`(() => { const part = window.__e2eBytes.subarray(${at}, ${Math.min(size, at + SLICE)});
      let text = ''; for (let i = 0; i < part.length; i += 0x8000) text += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
      return btoa(text); })()`);
    out.set(Buffer.from(b64, "base64"), at);
  }
  await evaluate("window.__e2eBytes = null");
  return out;
}
const exportStatus = () =>
  evaluate(`(() => { const el = document.querySelector('[data-testid="export-status"]');
    return el ? { state: el.dataset.state, lines: [...el.querySelectorAll('p')].map(p => p.textContent) } : null; })()`);
async function waitExport(label) {
  await waitFor(`['done','error','idle'].includes(document.querySelector('[data-testid="export-status"]')?.dataset.state)`, 120000, label);
  return exportStatus();
}
/** Largest difference between an exported channel and the gain-weighted sum of the stems. */
function maxDiffToSum(exported, stems, gains, scale = 1) {
  let worst = 0;
  for (let ch = 0; ch < exported.channels.length; ch++) {
    const ref = new Float64Array(exported.channels[ch].length);
    for (const [name, wav] of Object.entries(stems)) {
      const g = gains[name] ?? 1;
      const data = wav.channels[Math.min(ch, wav.channels.length - 1)];
      for (let i = 0; i < Math.min(ref.length, data.length); i++) ref[i] += g * data[i];
    }
    const out = exported.channels[ch];
    for (let i = 0; i < ref.length; i++) worst = Math.max(worst, Math.abs(out[i] - ref[i] * scale));
  }
  return worst;
}
const peakOf = (wav) => wav.channels.reduce((p, c) => c.reduce((q, v) => Math.max(q, Math.abs(v)), p), 0);

// ---------- the flow ----------
await waitFor("!!window.__musicEncoderTest", 30000, "app test hook (is this a dev build?)");
await evaluate("window.__musicEncoderTest.dispatch({type: 'reset'})");
await sleep(300);
await screenshot("01-idle.png");

const t0 = Date.now();
await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);

// Progress: sample the state while running.
const seenStages = new Set();
let maxPercent = 0;
let shotProgress = false;
let s;
for (;;) {
  s = await state();
  if (s.phase === "running") {
    seenStages.add(s.progress.stage);
    if (s.progress.percent < maxPercent) check(false, "progress never decreases", `${maxPercent} -> ${s.progress.percent}`);
    maxPercent = Math.max(maxPercent, s.progress.percent);
    if (!shotProgress && s.progress.percent > 20) {
      await screenshot("02-progress.png");
      shotProgress = true;
    }
  }
  if (s.phase === "ready" || s.phase === "error" || s.phase === "idle") break;
  if (Date.now() - t0 > 20 * 60_000) throw new Error("run took more than 20 minutes");
  await sleep(150);
}

if (expectError) {
  check(s.phase === "error", "run ends in the error panel", `${s.error?.kind}: ${s.error?.message}`);
  await sleep(200);
  await screenshot("error.png");
  ws.close();
  process.exit(failures ? 1 : 0);
}

check(s.phase === "ready", "run finishes and the mixer is ready", s.phase === "error" ? JSON.stringify(s.error) : `${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (s.phase !== "ready") {
  await screenshot("error.png");
  process.exit(1);
}
console.log(`stages seen while polling: ${[...seenStages].join(", ")}`);
const stems = s.result.stems.map((x) => x.name);
check(stems.length > 0, "result lists stems", stems.join(", "));
check(s.mixer.channels.length === stems.length, "one mixer row per stem");

// About this track is pills only in v0.3: the summary sentence, the loudness and the Details
// drawer with its facts were cut.
const present = s.result.stems.filter((x) => x.present).length;
const dom = await evaluate(`({
  pills: [...document.querySelectorAll('.description .pills:not(.part-pills) .pill-label:first-child')].map(e => e.textContent),
  parts: document.querySelectorAll('.description .part-pill').length,
  rows: document.querySelectorAll('.channel').length,
  canvases: document.querySelectorAll('canvas.waveform').length,
  missingLine: document.querySelector('[data-testid="missing-parts"]')?.textContent ?? "",
})`);
check(["Key", "Tempo", "Length", "Model"].every((l) => dom.pills.includes(l)), "About this track shows key, tempo, length and model", dom.pills.join(", "));
// A part the engine did not find (present false) has no row: one quiet line names it (v0.4.1).
const missingCount = stems.length - present;
check(dom.parts === present && dom.rows === present && dom.canvases === present && (missingCount === 0 ? dom.missingLine === "" : dom.missingLine.startsWith("Not detected:")), "parts heard, rows and waveforms rendered", JSON.stringify(dom));

let e = await engine();
// Since v0.4 a part the engine did not find and that is silent (usePlayer.ts silentPart: present
// false, energy share under 0.001) is not decoded: it has no track in the audio graph, so its
// gain reads as silence below.
const silentParts = s.result.stems.filter((x) => x.present === false && x.energy_share < 0.001).map((x) => x.name);
const decoded = silentParts.length === stems.length ? stems : stems.filter((n) => !silentParts.includes(n));
check(Object.keys(e.tracks).length === decoded.length && decoded.every((n) => n in e.tracks), "every heard stem decoded into an AudioBuffer, silent parts skipped", `ctx ${e.sampleRate} Hz; skipped: ${silentParts.join(", ") || "none"}`);
const lengths = Object.values(e.tracks).map((t) => t.length);
check(new Set(lengths).size === 1, "all stems have the same length in samples", `${lengths[0]}`);
check(e.correctorRatio !== null, "pitch-corrector worklet loaded");
// About this track names the model by its readable name, without Settings ever being opened
// (the device it ran on was in the Details drawer, cut in v0.3).
const modelFact = await waitFor(
  `(() => { const v = document.querySelector('[data-testid="pill-model"]')?.textContent ?? ''; return v.replace(/^Model/, '').trim() && !/_/.test(v) ? v : null; })()`,
  30000,
  "the model's readable name in About this track",
).catch(() => null);
check(!!modelFact, "About this track names the model by its readable name", modelFact ?? "");
// The metronome can be turned on straight after separating: the engine's own beat times reach the
// app (engine 0.3.0 on; before the Rust shell passed them on, it waited for the chords).
const metronome = await evaluate(
  `(() => { const b = document.querySelector('.practice-card input[aria-describedby="metronome-why"]'); return b ? { disabled: b.disabled, why: document.querySelector('#metronome-why')?.textContent ?? '' } : null; })()`,
);
check(metronome?.disabled === false, "the metronome is ready as soon as the track is separated", metronome?.why ?? "no box");
await screenshot("03-mixer.png");

// Play (CDP userGesture so the autoplay policy lets the AudioContext start).
await evaluate("document.querySelector('.btn-play').click()", { gesture: true });
await sleep(1500);
e = await engine();
check(e.playing && e.state === "running", "playback started", `position ${e.position.toFixed(2)} s`);
const sched = Object.values(e.tracks).map((t) => JSON.stringify(t.scheduled));
check(new Set(sched).size === 1 && sched[0] !== "null", "every source scheduled with the same start time and offset", sched[0]);
const p1 = e.position;
await sleep(1000);
const p2 = (await engine()).position;
check(Math.abs(p2 - p1 - 1) < 0.15, "playhead advances at 1x", `${(p2 - p1).toFixed(3)} s per 1 s`);

// Speed 0.5x applies to every source at once, with pitch correction 1/0.5 = 2.
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_speed', speed: 0.5})");
await sleep(300);
const q1 = await engine();
await sleep(1000);
const q2 = await engine();
const rates = Object.values(q2.tracks).map((t) => t.rate);
check(rates.every((r) => Math.abs(r - 0.5) < 1e-6), "all stems at playbackRate 0.5", rates.join(","));
check(Math.abs(q2.position - q1.position - 0.5) < 0.12, "playhead advances at 0.5x", `${(q2.position - q1.position).toFixed(3)} s per 1 s`);
check(Math.abs(q2.correctorRatio - 2) < 1e-6, "pitch corrector ratio is 1/speed", `${q2.correctorRatio}`);
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_keep_pitch', keepPitch: false})");
await sleep(100);
// The corrector keeps its last ratio when it is taken out of the sound path (since v0.2).
check((await engine()).correctorInPath === false, "keep pitch off -> corrector bypassed");
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_keep_pitch', keepPitch: true})");
await evaluate("window.__musicEncoderTest.dispatch({type: 'set_speed', speed: 1.25})");
await sleep(200);
check(Object.values((await engine()).tracks).every((t) => Math.abs(t.rate - 1.25) < 1e-6), "speed 1.25x applied to all stems");

// Solo the first stem, mute the second, turn the third down 6 dB.
const [a, b, c] = stems;
await evaluate(`(() => { const d = window.__musicEncoderTest.dispatch;
  d({type: 'toggle_solo', name: ${JSON.stringify(a)}});
  d({type: 'toggle_solo', name: ${JSON.stringify(c)}});
  d({type: 'toggle_mute', name: ${JSON.stringify(b)}});
  d({type: 'set_volume', name: ${JSON.stringify(c)}, db: -6}); })()`);
await sleep(250); // gains settle within ~15 ms (2 ms time constant)
e = await engine();
const g = Object.fromEntries(stems.map((k) => [k, e.tracks[k]?.gain ?? 0]));
check(Math.abs(g[a] - 1) < 0.01, `solo ${a} -> gain 1`, g[a].toFixed(3));
check(g[b] < 0.01, `mute ${b} -> silent`, g[b].toFixed(3));
check(Math.abs(g[c] - 0.501) < 0.01, `solo ${c} at -6 dB -> gain 0.501`, g[c].toFixed(3));
check(stems.slice(3).every((n) => g[n] < 0.01), "non-soloed stems silent");
await screenshot("04-mixer-playing.png");

// Seek while playing keeps every source on one schedule.
await evaluate("document.querySelector('.channel canvas').dispatchEvent(new MouseEvent('click', {clientX: document.querySelector('.channel canvas').getBoundingClientRect().left + document.querySelector('.channel canvas').getBoundingClientRect().width / 2, bubbles: true}))");
await sleep(300);
e = await engine();
const sched2 = Object.values(e.tracks).map((t) => JSON.stringify(t.scheduled));
check(new Set(sched2).size === 1, "after seeking, sources share one schedule", sched2[0]);
check(Math.abs(e.position - e.duration / 2) < 0.6, "seek to middle via waveform click", `${e.position.toFixed(2)} / ${e.duration.toFixed(2)}`);

await evaluate("document.querySelector('.btn-play').click()", { gesture: true });
await sleep(200);
check(!(await engine()).playing, "pause works");

// Sample-alignment test of the strategy, run inside WebView2's Web Audio:
// two sources of the same buffer, one inverted, scheduled the same way the
// app does (same when/offset, then a shared playbackRate change). If they are
// sample-aligned the sum is exactly silent.
const align = await evaluate(`(async () => {
  const sr = 44100, ctx = new OfflineAudioContext(1, sr * 2, sr);
  const buf = ctx.createBuffer(1, sr * 3, sr);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.sin(i * 0.05) * 0.5 + (((i * 7919) % 1000) / 1000 - 0.5) * 0.4;
  const inv = ctx.createGain(); inv.gain.value = -1; inv.connect(ctx.destination);
  const s1 = ctx.createBufferSource(), s2 = ctx.createBufferSource();
  s1.buffer = buf; s2.buffer = buf; s1.connect(ctx.destination); s2.connect(inv);
  for (const s of [s1, s2]) { s.start(0.05, 0.731); s.playbackRate.setValueAtTime(0.75, 0.6); }
  const out = (await ctx.startRendering()).getChannelData(0);
  let peak = 0, energy = 0; for (const v of out) { peak = Math.max(peak, Math.abs(v)); }
  // Same graph without the inverter, to prove the test signal was audible.
  const ctx2 = new OfflineAudioContext(1, sr * 2, sr);
  const s3 = ctx2.createBufferSource(); s3.buffer = buf; s3.connect(ctx2.destination); s3.start(0.05, 0.731);
  const ref = (await ctx2.startRendering()).getChannelData(0); for (const v of ref) energy = Math.max(energy, Math.abs(v));
  return { residualPeak: peak, signalPeak: energy };
})()`);
check(align.residualPeak < 1e-6 && align.signalPeak > 0.3, "Web Audio renders identically scheduled sources sample-aligned (inverted sum is silent)", JSON.stringify(align));

// Evidence for the speed-change design: playbackRate alone shifts pitch.
const hz = await evaluate(`(async () => {
  const sr = 44100, ctx = new OfflineAudioContext(1, sr, sr);
  const buf = ctx.createBuffer(1, sr * 2, sr), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.sin(2 * Math.PI * 440 * i / sr);
  const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = 0.5; s.connect(ctx.destination); s.start();
  const out = (await ctx.startRendering()).getChannelData(0);
  let z = 0; for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] >= 0) z++;
  return z;
})()`);
check(Math.abs(hz - 220) <= 3, "playbackRate 0.5 alone halves the pitch (440 Hz sine -> about 220 Hz)", `${hz} Hz`);

// ================= V2: keyboard shortcuts =================
// Back to a neutral mixer first (the checks above left solo, mute and a volume change).
await evaluate(`(() => { const d = window.__musicEncoderTest.dispatch;
  d({type: 'clear_solo'}); d({type: 'toggle_mute', name: ${JSON.stringify(b)}});
  d({type: 'set_volume', name: ${JSON.stringify(c)}, db: 0}); d({type: 'set_speed', speed: 1}); })()`);
await evaluate("document.activeElement?.blur()");
s = await state();
check(s.mixer.focused === stems[0], "first row is highlighted for the keyboard", s.mixer.focused);
// Up and Down move the highlight with the focus in the mixer; on the page itself they scroll
// (v0.3), so the first row takes the focus first, as Tab would give it.
await evaluate("document.querySelector('.channel').focus()");
await pressKey("ArrowDown");
check((await state()).mixer.focused === stems[1], "Down arrow moves the highlight to the next row", (await state()).mixer.focused);
await pressKey("m");
check((await state()).mixer.channels[1].muted === true, `M mutes the highlighted row (${stems[1]})`);
check((await state()).mixer.channels.filter((x) => x.muted).length === 1, "M touches no other row");
await pressKey("m");
check((await state()).mixer.channels[1].muted === false, "M again unmutes it");
await pressKey(" ");
await sleep(400);
check((await engine()).playing === true, "Space starts playback");
await pressKey("s");
check((await state()).mixer.channels[1].solo === true, `S solos the highlighted row (${stems[1]})`);
await sleep(250); // gains are smoothed on the audio clock, which only runs during playback
const soloTracks = (await engine()).tracks;
const soloGains = Object.fromEntries(stems.map((k) => [k, soloTracks[k]?.gain ?? 0]));
check(soloGains[stems[1]] > 0.99 && stems.filter((n) => n !== stems[1]).every((n) => soloGains[n] < 0.01), "the solo is audible in the audio graph");
await pressKey("s");
check((await state()).mixer.channels[1].solo === false, "S again clears the solo");
await pressKey("ArrowUp");
await pressKey("ArrowUp");
check((await state()).mixer.focused === stems[0], "Up arrow stops at the first row");
const rowClasses = await evaluate("[...document.querySelectorAll('.channel')].map(e => e.classList.contains('channel-focused'))");
check(rowClasses[0] === true && rowClasses.filter(Boolean).length === 1, "exactly the highlighted row is styled as focused");
await pressKey(" ");
await sleep(200);
check((await engine()).playing === false, "Space pauses playback");
// Space on a focused button belongs to the button, not to play/pause. The rows' Mute buttons are
// gone (v0.3): a part's chip in "Parts heard" takes it out of the mix.
await evaluate(`document.querySelector('[data-testid="chip-${stems[0]}"]').focus()`);
await pressKey(" ");
await sleep(200);
s = await state();
check((await engine()).playing === false && s.mixer.channels[0].muted === true, "Space on the focused part chip presses that chip (out of the mix) and does not start playback");
await dispatch({ type: "toggle_mute", name: stems[0] });
await evaluate("document.activeElement?.blur()");
await screenshot("06-shortcuts.png");

// ================= V2: model list in Settings =================
await clickButton("Settings");
await waitFor(`['ready','error'].includes(document.querySelector('[data-testid="model-field"]')?.dataset.state)`, 90000, "the engine's model list");
// v0.3: two radio cards with Speed and Quality gauges, the two 6-part models only (4-part and
// single-instrument models are no longer offered for a new run); a development build adds the
// development helpers that separate a whole track.
const PICKER = ["bs_roformer_sw", "htdemucs_6s"];
const engineList = (await evaluate("window.__musicEncoderTest.models()"))?.list ?? { models: [] };
const devOnly = new Set(engineList.models.filter((m) => m.development_only && !(m.sources?.length === 2 && m.sources.includes("other"))).map((m) => m.name));
const modelState = await evaluate(`document.querySelector('[data-testid="model-field"]').dataset.state`);
const cards = await modelCards();
check(modelState === "ready" && cards.length > 0, "Settings lists the engine's models", cards.map((o) => o.name).join(" | "));
const offered = cards.filter((o) => !devOnly.has(o.value)).map((o) => o.value);
check(offered.length > 0 && offered.every((v) => PICKER.includes(v)), "the picker offers only the two 6-part models", offered.join(", "));
check(await evaluate(`document.querySelectorAll('[data-testid="model-field"] .model-choice .gauge').length`) === 2 * offered.length, "each offered model has a Speed and a Quality gauge");
const defaultCard = cards.find((o) => /The default on this computer\./.test(o.text));
check(!!defaultCard && defaultCard.checked && !/_/.test(defaultCard.name), "with no choice saved the engine default is checked, named by its readable name", defaultCard?.name);
if (devOnly.size > 0) check(cards.some((o) => devOnly.has(o.value)), "development-only models are offered (this is a development build)");
// With a dialog open the mixer shortcuts are off.
await pressKey("m");
check((await state()).mixer.channels.every((x) => !x.muted), "shortcuts are disabled while a dialog is open");
const otherModel = cards.find((o) => !o.checked && !devOnly.has(o.value));
if (otherModel && defaultCard) {
  await pickModelRadio(otherModel.value);
  await waitFor(modelSaved(otherModel.value), 10000, "model choice saved");
  await screenshot("07-settings-model.png");
  await pickModelRadio(defaultCard.value);
  await waitFor(modelSaved(""), 10000, "model reset to default");
  check(true, "a model can be chosen and reset to the engine default", otherModel.name);
}
if (await isPreview()) {
  // An engine without the `models` command: a clear notice, not a broken dialog.
  await evaluate("window.__musicEncoderPreview.modelsUnsupported = true");
  await clickButton("Close");
  await sleep(100);
  await evaluate("window.__musicEncoderTest.reloadModels()");
  await clickButton("Settings");
  await waitFor(`document.querySelector('[data-testid="model-field"]')?.dataset.state === 'error'`, 10000, "model list error");
  const notice = await evaluate(`document.querySelector('[data-testid="model-field"]').textContent`);
  check(/cannot list its models/.test(notice), "an engine without the models command shows a clear notice", notice.slice(0, 90));
  await evaluate("window.__musicEncoderPreview.modelsUnsupported = false");
  // An engine on a machine without CUDA: another default, and the reason is shown.
  await evaluate("window.__musicEncoderPreview.noCuda = true");
  await evaluate("window.__musicEncoderTest.reloadModels()");
  await waitFor(`!!document.querySelector('[data-testid="model-list-note"]')`, 10000, "the engine's note about its default");
  const noCudaCard = (await modelCards()).find((o) => o.checked);
  const noCudaNote = await evaluate(`document.querySelector('[data-testid="model-list-note"]').textContent`);
  check(
    noCudaCard?.value === "htdemucs_6s" && /The default on this computer\./.test(noCudaCard.text) && /No CUDA/.test(noCudaNote),
    "without CUDA the engine default is the fast model and Settings says why",
    `${noCudaCard?.name} | ${noCudaNote.slice(0, 60)}`,
  );
  await evaluate("window.__musicEncoderPreview.noCuda = false");
  await evaluate("window.__musicEncoderTest.reloadModels()");
  await waitFor(`document.querySelector('[data-testid="model-field"]')?.dataset.state === 'ready' && !document.querySelector('[data-testid="model-list-note"]')`, 10000, "model list back to normal");
}
await clickButton("Close");
await sleep(150);

// ================= V2: export =================
s = await state();
const origin = await evaluate("location.origin");
const stemWavs = {};
for (const st of s.result.stems) stemWavs[st.name] = decodeWav(await stemBytes(st.path, origin));
const trackFrames = Math.max(...Object.values(stemWavs).map((w) => w.channels[0].length));
const unity = Object.fromEntries(stems.map((n) => [n, 1]));

async function exportMixWith(format) {
  await click('[data-testid="open-export"]');
  await waitFor(`!!document.querySelector('[data-testid="export-mix"]')`, 5000, "export dialog");
  await chooseOption(".export-panel select", format);
  await sleep(50);
  const t = Date.now();
  await click('[data-testid="export-mix"]');
  await sleep(100);
  const st = await waitExport(`mix export (${format})`);
  const ms = Date.now() - t;
  const saved = st.state === "done" ? st.lines[0].replace(/^Saved /, "") : null;
  return { status: st, path: saved, ms };
}

// 1. Every stem at unity, original speed, 32-bit float: the file must be the sum of the stems.
let ex = await exportMixWith("float32");
check(ex.status.state === "done", "mix export (float) finishes", `${ex.status.lines?.join(" / ")} in ${ex.ms} ms`);
if (ex.path) {
  const wav = decodeWav(await exportedBytes(ex.path));
  check(wav.sampleRate === s.result.audio.sample_rate && wav.format === "float32" && wav.channels.length === 2, "export is stereo float WAV at the stems' sample rate", `${wav.sampleRate} Hz`);
  check(wav.channels[0].length === trackFrames, "export has the track's length in samples", `${wav.channels[0].length}`);
  const diff = maxDiffToSum(wav, stemWavs, unity);
  check(diff < 1e-6, "export at unity equals the sum of the stems (max abs difference < 1e-6)", `max difference ${diff.toExponential(2)}, mix peak ${peakOf(wav).toFixed(3)}`);
}
await screenshot("08-export-done.png");
await clickButton("Close");

// 2. Volume, mute and solo are in the file; 16-bit is turned down only if it would clip.
await dispatch({ type: "set_volume", name: stems[0], db: -6 });
await dispatch({ type: "toggle_mute", name: stems[1] });
await sleep(100);
const mixGains = { ...unity, [stems[0]]: Math.pow(10, -6 / 20), [stems[1]]: 0 };
ex = await exportMixWith("pcm16");
check(ex.status.state === "done", "mix export (16-bit, -6 dB and a mute) finishes", ex.status.lines?.join(" / "));
if (ex.path) {
  const wav = decodeWav(await exportedBytes(ex.path));
  // What the float mix would peak at decides the gain the encoder applied.
  let peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    for (let i = 0; i < trackFrames; i++) {
      let v = 0;
      for (const [name, w] of Object.entries(stemWavs)) v += (mixGains[name] ?? 1) * (w.channels[ch][i] ?? 0);
      peak = Math.max(peak, Math.abs(v));
    }
  }
  const scale = peak > 1 ? 1 / peak : 1;
  const diff = maxDiffToSum(wav, stemWavs, mixGains, scale);
  check(wav.format === "pcm16" && diff < 1.5 / 32767, "16-bit export matches the weighted sum within one quantisation step", `max difference ${diff.toExponential(2)}, expected gain ${scale.toFixed(4)}`);
  check(/turned down/.test(ex.status.lines.join(" ")) === peak > 1, "the dialog says so exactly when a 16-bit export was turned down", `reference peak ${peak.toFixed(3)}`);
}
await clickButton("Close");

// 3. Speed: half speed without pitch correction doubles the length; with correction the length follows the speed.
await dispatch({ type: "set_speed", speed: 0.5 });
await dispatch({ type: "set_keep_pitch", keepPitch: false });
ex = await exportMixWith("float32");
if (ex.path) {
  const wav = decodeWav(await exportedBytes(ex.path));
  check(wav.channels[0].length === Math.ceil(trackFrames / 0.5), "0.5x export is twice as long", `${wav.channels[0].length} frames`);
  check(/-mix-0\.50x\.wav$/.test(ex.path), "the file name carries the speed", ex.path.split(/[\\/]/).pop());
} else check(false, "0.5x export finishes", ex.status.lines?.join(" / "));
await clickButton("Close");
await dispatch({ type: "set_speed", speed: 0.8 });
await dispatch({ type: "set_keep_pitch", keepPitch: true });
ex = await exportMixWith("float32");
if (ex.path) {
  const wav = decodeWav(await exportedBytes(ex.path));
  check(wav.channels[0].length === Math.ceil(trackFrames / 0.8) && peakOf(wav) > 0.01, "0.8x export with pitch kept has the expected length and is not silent", `${wav.channels[0].length} frames, peak ${peakOf(wav).toFixed(3)}, ${ex.ms} ms`);
} else check(false, "0.8x export with pitch kept finishes", ex.status.lines?.join(" / "));
await clickButton("Close");
await dispatch({ type: "set_speed", speed: 1 });

// 4. Nothing audible: the button is disabled and the dialog says why.
for (const n of stems) if (n !== stems[1]) await dispatch({ type: "toggle_mute", name: n });
await click('[data-testid="open-export"]');
await sleep(200);
const silent = await evaluate(`({ disabled: document.querySelector('[data-testid="export-mix"]').disabled, text: document.querySelector('[data-testid="mix-summary"]').textContent })`);
check(silent.disabled && /silent/.test(silent.text), "with every part muted the mix cannot be exported and the dialog says why", silent.text);
await screenshot("09-export-silent.png");
await clickButton("Close");
for (const n of stems) await dispatch({ type: "toggle_mute", name: n });
await dispatch({ type: "set_volume", name: stems[0], db: 0 });

// 5. Closing the save dialog is not an error (preview only: the native dialog cannot be driven).
if (await isPreview()) {
  const before = await evaluate("window.__musicEncoderPreview.exports.length");
  await evaluate("window.__musicEncoderPreview.dismissNextDialog = true");
  await click('[data-testid="open-export"]');
  await sleep(150);
  await click('[data-testid="export-mix"]');
  await sleep(100);
  // The parts may be read again first (another device rate): wait for the end, not a fixed time.
  const st = await waitExport("a dismissed save dialog");
  check(st.state === "idle" && (await evaluate("window.__musicEncoderPreview.exports.length")) === before, "closing the save dialog writes nothing and shows no error");
  await clickButton("Close");
}

// 6. Stems: the chosen parts are copied bit for bit.
await click('[data-testid="open-export"]');
await sleep(200);
await clickButton("Select none");
await evaluate(`[...document.querySelectorAll('.export-stems input')].slice(0, 2).forEach(i => i.click())`);
await sleep(100);
await click('[data-testid="export-stems"]');
await sleep(100);
const stemExport = await waitExport("stem export");
check(stemExport.state === "done" && /Saved 2 files/.test(stemExport.lines[0]), "two chosen parts are exported", stemExport.lines?.join(" / "));
if (stemExport.state === "done") {
  const folder = stemExport.lines[0].replace(/^Saved 2 files to /, "");
  let identical = 0;
  for (const [i, name] of stems.slice(0, 2).entries()) {
    const file = stemExport.lines[i + 1];
    const copy = await exportedBytes((await isPreview()) ? `${folder}/${file}` : join(folder, file));
    const original = await stemBytes(s.result.stems[i].path, origin);
    if (copy.length === original.length && Buffer.compare(Buffer.from(copy), Buffer.from(original)) === 0 && file.endsWith(`-${name}.wav`)) identical++;
  }
  check(identical === 2, "exported parts are byte-identical to the engine's stem files");
}
await screenshot("10-export-stems.png");
await clickButton("Close");
if (exportDir) console.log(`exports written to ${exportDir}`);

// Evidence for the export design: the exporter's speed change (linear interpolation)
// against Chromium's own playbackRate, rendered offline on the same samples.
const resample = await evaluate(`(async () => {
  const { addResampled, outputFrames } = await import('/src/mixer/exportMix.ts');
  const sr = 44100, n = sr * 2, src = new Float32Array(n);
  for (let i = 0; i < n; i++) src[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / sr) + 0.2 * Math.sin(2 * Math.PI * 3000 * i / sr);
  const out = {};
  for (const rate of [0.5, 0.75, 1.25, 1.5]) {
    const frames = outputFrames(n, rate);
    const ctx = new OfflineAudioContext(1, frames, sr);
    const buf = ctx.createBuffer(1, n, sr); buf.copyToChannel(src, 0);
    const node = ctx.createBufferSource(); node.buffer = buf; node.playbackRate.value = rate; node.connect(ctx.destination); node.start(0);
    const web = (await ctx.startRendering()).getChannelData(0);
    const mine = new Float32Array(frames); addResampled(mine, src, 1, rate, 0, frames);
    let worst = 0; for (let i = 0; i < frames - 2; i++) worst = Math.max(worst, Math.abs(web[i] - mine[i]));
    out[rate] = worst;
  }
  return out;
})()`).catch((e) => ({ error: String(e) }));
console.log(`export resampling vs Chromium playbackRate, max abs difference per speed: ${JSON.stringify(resample)}`);
if (!resample.error) check(Object.values(resample).every((d) => d < 1e-3), "export speed change matches Chromium's playbackRate rendering (max difference < 1e-3)", JSON.stringify(resample));

// ================= V2: the chosen model reaches the engine (desktop only) =================
if (pickModel && !(await isPreview())) {
  await clickButton("Settings");
  await waitFor(`document.querySelector('[data-testid="model-field"]')?.dataset.state === 'ready'`, 90000, "model list");
  if (!(await modelCards()).some((o) => o.value === pickModel)) throw new Error(`--pick-model ${pickModel} is not offered in Settings (v0.3 offers ${PICKER.join(" and ")})`);
  await pickModelRadio(pickModel);
  await waitFor(`document.querySelector(${JSON.stringify(`${MODEL_RADIO}[value="${pickModel}"]`)}).checked && !document.querySelector('[data-testid="model-field"]').hasAttribute('aria-busy')`, 10000, "model saved");
  await clickButton("Close");
  await dispatch({ type: "reset" });
  await sleep(200);
  await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
  await waitFor("['ready','error'].includes(window.__musicEncoderTest.state().phase)", 20 * 60_000, `run with model ${pickModel}`);
  s = await state();
  check(s.phase === "ready" && s.result.separator.name === pickModel, `the engine ran the model chosen in Settings (${pickModel})`, s.phase === "ready" ? `${s.result.separator.name}: ${s.result.stems.map((x) => x.name).join(", ")}` : JSON.stringify(s.error));
  await screenshot("11-picked-model.png");
  await clickButton("Settings");
  await waitFor(`document.querySelector('[data-testid="model-field"]')?.dataset.state === 'ready'`, 90000, "model list");
  const backTo = (await modelCards()).find((o) => /The default on this computer\./.test(o.text));
  if (backTo) await pickModelRadio(backTo.value);
  await waitFor(modelSaved(""), 10000, "model reset");
  await clickButton("Close");
}

// Cancel: start another run and cancel it mid-way.
await evaluate("window.__musicEncoderTest.dispatch({type: 'reset'})");
await sleep(200);
await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
await waitFor("window.__musicEncoderTest.state().progress.percent > 6", 60000, "second run to start");
const runDir = (await state()).runDir;
const tc = Date.now();
await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click()");
await waitFor("window.__musicEncoderTest.state().phase === 'idle'", 15000, "cancel to finish");
check(true, "cancel returns to the drop zone", `${Date.now() - tc} ms`);
console.log(`cancelled run folder (should be deleted): ${runDir}`);

// Missing input file -> error panel from the Rust side.
await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input) + ".missing")})`);
await waitFor("window.__musicEncoderTest.state().phase === 'error'", 10000, "error for a missing file");
s = await state();
check(s.error.kind === "invalid_input", "missing input shows an error", s.error.message);
const panel = await evaluate(`({ title: document.querySelector('.error-panel h2')?.textContent, buttons: [...document.querySelectorAll('.error-panel button')].map(b => b.textContent.trim()) })`);
check(panel.title === "This file cannot be used" && !panel.buttons.includes("Try again"), "the error panel names the problem and offers only actions that can help", `${panel.title} [${panel.buttons.join(", ")}]`);
await screenshot("05-error-missing-input.png");
await evaluate("window.__musicEncoderTest.dispatch({type: 'reset'})");

ws.close();
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
