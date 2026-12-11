#!/usr/bin/env node
// The tuner in a real Chromium (the browser preview in Edge, or the desktop app's WebView2)
// with a generated sound as the microphone: real clicks on the Tuner box, the real
// getUserMedia, AnalyserNode and detector. Takes light-mode screenshots of the Utilities panel.
//
// 1. Make the microphone's sound (a WAV of generated plucked strings; keep it out of the repo):
//      node scripts/tuner-check.mjs --make-wav <file.wav>
//    It plays 1 s of 50 Hz hum alone, then A2 14 cents flat for 4 s, then E2 2 cents sharp for
//    4 s, the hum going on under them 30 dB down (so the tuner's mains notches go in), and loops.
// 2. Start Edge with that file as its microphone, then run the check:
//      msedge --remote-debugging-port=9333 --use-fake-ui-for-media-stream --use-fake-device-for-media-stream
//             --use-file-for-fake-audio-capture=<file.wav> --autoplay-policy=no-user-gesture-required
//             --user-data-dir=<empty dir> "http://localhost:1437/?preview=mock-output/preview"
//      node scripts/tuner-check.mjs <input-file> [--port 9333] [--out screenshots/tuner]
//
// Checks: ticking the box pauses playback and opens the microphone without voice processing;
// the readout names A2 about 14 cents flat, then E2 in tune; pressing play turns the tuner off
// and ends the microphone's track; unticking ends it too; a refused microphone shows the error.
// proto-tuner: in Drop D, E2 lights the D string at about +202 cents; in Guitar, A2 lights the A
// string at about -14.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { midiToHz } from "../src/tuner/pitch.ts";
import { hum, pluck } from "../src/tuner/tones.ts";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--port", "--out", "--make-wav"];
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

if (flag("--make-wav")) {
  const sr = 48000;
  const notes = [
    [45 - 0.14, 4], // A2, 14 cents flat
    [40 + 0.02, 4], // E2, 2 cents sharp
  ];
  const parts = [new Float32Array(sr), ...notes.map(([midi, s], k) => pluck(midiToHz(midi), sr, s, { inharmonicity: 8e-5, decay: 4, seed: k + 1, amp: 0.6 }))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  // The hum: 30 dB under a pluck's first second (about 0.1 RMS), with its harmonics.
  const h = hum(50, sr, total / sr, 0.1 * 10 ** (-30 / 20) * Math.SQRT2 * 2);
  let offset = 0;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) p[i] += h[offset + i];
    offset += p.length;
  }
  const pcm = Buffer.alloc(44 + total * 2);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(36 + total * 2, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20); // PCM
  pcm.writeUInt16LE(1, 22); // mono
  pcm.writeUInt32LE(sr, 24);
  pcm.writeUInt32LE(sr * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(total * 2, 40);
  let at = 44;
  for (const p of parts)
    for (const v of p) {
      pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), at);
      at += 2;
    }
  writeFileSync(flag("--make-wav"), pcm);
  console.log(`wrote ${flag("--make-wav")}: ${(total / sr).toFixed(1)} s`);
  process.exit(0);
}

const input = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));
const port = Number(flag("--port") || 9333) || 9333;
const outDir = resolve(flag("--out") ?? "screenshots/tuner");
if (!input) {
  console.error("usage: node scripts/tuner-check.mjs <input-file> [--port 9333] [--out dir]   (or --make-wav <file>)");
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
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(expr, timeoutMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evaluate(expr).catch(() => null);
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`timeout waiting for ${label}`);
}

/** A real mouse click in the middle of the first element matching `selector`. */
async function click(selector) {
  const box = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null;
    e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!box) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
  await sleep(150);
}

/** The Utilities panel alone, with a margin, as a PNG. */
async function cardShot(name) {
  // A window tall enough for the whole card, scrolled to the top, then back to 1440x900.
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 2000, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const r = await evaluate(`(() => { for (const e of [document.scrollingElement, ...document.querySelectorAll('*')]) if (e && e.scrollTop) e.scrollTop = 0;
    const b = document.querySelector('.utilities-panel').getBoundingClientRect();
    return { x: b.left - 24, y: b.top - 24, width: b.width + 48, height: b.height + 48 }; })()`);
  await sleep(200);
  const { data } = await send("Page.captureScreenshot", { format: "png", clip: { ...r, scale: 2 } });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  writeFileSync(join(outDir, name), Buffer.from(data, "base64"));
  console.log(`saved ${join(outDir, name)}`);
}

const readout = () =>
  evaluate(`(() => { const r = document.querySelector('[data-testid="tuner-readout"]'); if (!r) return null;
    return { state: r.dataset.state, held: !!r.dataset.held, note: r.querySelector('.tuner-note').textContent, cents: r.querySelector('.tuner-cents-value')?.textContent ?? null,
      needle: r.querySelector('.tuner-gauge')?.dataset.needle ?? null, target: r.querySelector('.tuner-target')?.textContent ?? null,
      hz: r.querySelector('.tuner-hz')?.textContent ?? null }; })()`);
const playing = () => evaluate(`document.querySelector('button[aria-label="Pause"]') !== null`);
const tunerTicked = () => evaluate(`document.querySelector('[data-testid="tuner-toggle"]').checked`);
const tracks = () => evaluate(`(window.__tunerStreams || []).map((s) => s.getAudioTracks().map((t) => t.readyState).join(","))`);

await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
// A fresh page: an earlier run leaves its getUserMedia stand-ins behind.
await send("Page.reload", { ignoreCache: true });
await sleep(1500);
await waitFor("!!window.__musicEncoderTest", 30000, "the app's test hook (is this a dev build?)");
await evaluate("document.fonts.ready.then(() => true)");
await evaluate(`void window.__musicEncoderTest.separateFile(${JSON.stringify(resolve(input))})`);
await waitFor(`window.__musicEncoderTest.state().phase === "ready" && !!document.querySelector('.practice-card')`, 120000, "the mixer");
// v0.5: the tuner is in the Utilities panel, opened from the top bar.
await click('[data-testid="open-utilities"]');
await waitFor(`!!document.querySelector('[data-testid="utilities-panel"]')`, 5000, "the Utilities panel");
// Keep the streams the page opens, to see them end.
await evaluate(`(() => { const md = navigator.mediaDevices; const real = md.getUserMedia.bind(md); window.__tunerStreams = []; window.__tunerAsked = [];
  md.getUserMedia = async (c) => { window.__tunerAsked.push(c); const s = await real(c); window.__tunerStreams.push(s); return s; }; return true; })()`);

check(await evaluate(`document.querySelector('#utilities-title')?.textContent === "Utilities" && document.querySelector('#tuner-title')?.textContent === "Tuner"`), "the tuner is in the Utilities panel");
check(!(await tunerTicked()), "the tuner starts off");
await cardShot("01-utilities-tuner-off.png");

// Play, then tick the box: playback pauses and the microphone opens.
await click('button[aria-label="Play"]');
await waitFor("document.querySelector('button[aria-label=\"Pause\"]') !== null", 5000, "playback");
await click('[data-testid="tuner-toggle"]');
await waitFor(`!!document.querySelector('[data-testid="tuner-readout"]')`, 5000, "the readout");
check(!(await playing()), "ticking the Tuner pauses playback");
const asked = await evaluate("window.__tunerAsked[0]");
check(asked?.audio?.echoCancellation === false && asked?.audio?.noiseSuppression === false && asked?.audio?.autoGainControl === false, "the microphone is opened raw", JSON.stringify(asked));

// The sound loops A2 (-14 cents) then E2 (+2 cents), 4 s each.
const t0 = Date.now();
const a2 = await waitFor(`(() => { const r = document.querySelector('[data-testid="tuner-readout"]'); return r && r.querySelector('.tuner-note').textContent === "A2" && !r.dataset.held ? r.querySelector('.tuner-cents-value').textContent : null; })()`, 12000, "A2");
const a2Cents = Number(a2.replace("−", "-"));
check(Math.abs(a2Cents + 14) <= 2, "A2 reads about 14 cents flat", `${a2} cents`);
{
  const r = await readout();
  const hz = Number.parseFloat(r.hz);
  check(Math.abs(hz - 110 * 2 ** (a2Cents / 1200)) < 0.3 && Number(r.needle) === a2Cents, "the Hz and the needle agree with the cents", `${r.hz}, needle ${r.needle}`);
}
await sleep(1200);
const a2Steady = [];
for (let i = 0; i < 20; i++) {
  a2Steady.push(await readout());
  await sleep(50);
}
check(a2Steady.every((r) => r.note === "A2"), "A2 stays A2 for a second", a2Steady.map((r) => `${r.note} ${r.cents}`).join(" | "));
await cardShot("02-utilities-tuner-a2-flat.png");
const e2 = await waitFor(`(() => { const r = document.querySelector('[data-testid="tuner-readout"]'); return r && r.querySelector('.tuner-note').textContent === "E2" && r.dataset.state === "in-tune" ? r.querySelector('.tuner-cents-value').textContent : null; })()`, 12000, "E2 in tune");
check(Math.abs(Number(e2.replace("−", "-")) - 2) <= 2, "E2 reads in tune, about 2 cents sharp", `${e2} cents`);
await sleep(800);
await cardShot("03-utilities-tuner-e2-in-tune.png");
console.log(`(the readout reached A2 and E2 within ${((Date.now() - t0) / 1000).toFixed(1)} s of a looping file)`);

// proto-tuner: the tuning select. Drop D: E2 is the D string, two semitones sharp.
const chooseTuning = (id) =>
  evaluate(`(() => { const s = document.querySelector('[data-testid="tuner-tuning"]'); if (!s) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${JSON.stringify(id)});
    s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
// The lit string is a reference note's button since utilities-v2: its name and octave ("D2").
const lit = () => evaluate(`document.querySelector('.tuner-string[data-on]')?.textContent ?? null`);
check(await chooseTuning("drop-d"), "the tuning select is there while listening");
const dropE2 = await waitFor(`(() => { const r = document.querySelector('[data-testid="tuner-readout"]'); return r && r.querySelector('.tuner-note').textContent === "E2" && !r.dataset.held ? r.querySelector('.tuner-cents-value').textContent : null; })()`, 12000, "E2 in drop D");
check((await lit()) === "D2" && Math.abs(Number(dropE2.replace("−", "-")) - 202) <= 3, "in Drop D, E2 lights the D string about 202 cents sharp", `${await lit()} ${dropE2}`);
check((await readout()).needle === "50", "and the needle is pinned sharp", (await readout()).needle);
check((await readout()).target === "D2 string", "and the gauge names the string it tunes to", (await readout()).target);
await cardShot("04-utilities-tuner-drop-d.png");
await chooseTuning("guitar");
const stdA2 = await waitFor(`(() => { const r = document.querySelector('[data-testid="tuner-readout"]'); return r && r.querySelector('.tuner-note').textContent === "A2" && !r.dataset.held ? r.querySelector('.tuner-cents-value').textContent : null; })()`, 12000, "A2 in standard");
await sleep(600);
check((await lit()) === "A2" && Math.abs(Number(stdA2.replace("−", "-")) + 14) <= 2, "in Guitar, A2 lights the A string about 14 cents flat", `${await lit()} ${stdA2}`);
await cardShot("05-utilities-tuner-guitar-a2.png");
await chooseTuning("chromatic");

// Play turns the tuner off and lets the microphone go.
await click('button[aria-label="Play"]');
await waitFor("document.querySelector('button[aria-label=\"Pause\"]') !== null", 5000, "playback again");
await sleep(300);
check(!(await tunerTicked()), "pressing play turns the tuner off");
check((await tracks()).every((s) => s === "ended"), "and the microphone's track has ended", JSON.stringify(await tracks()));
await click('button[aria-label="Pause"]');

// Tick, then untick: the second stream ends too.
await click('[data-testid="tuner-toggle"]');
await waitFor(`window.__tunerStreams.length === 2`, 5000, "a second microphone stream");
await sleep(500);
check((await tracks())[1] === "live", "ticked again: the microphone is live");
await click('[data-testid="tuner-toggle"]');
await sleep(300);
check((await tracks()).every((s) => s === "ended"), "unticking ends the microphone's track", JSON.stringify(await tracks()));
check(!(await evaluate(`!!document.querySelector('[data-testid="tuner-readout"]')`)), "and the readout goes away");

// A refused microphone: the plain error, the box unticked.
await evaluate(`navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")); true`);
await click('[data-testid="tuner-toggle"]');
const error = await waitFor(`document.querySelector('[data-testid="tuner-error"]')?.textContent`, 5000, "the error");
check(/^No microphone access\./.test(error), "a refused microphone says so plainly", error);
check(!(await tunerTicked()), "and the box is unticked");
await cardShot("06-utilities-tuner-refused.png");

console.log(failures ? `${failures} check(s) failed` : "all tuner checks passed");
ws.close();
process.exit(failures ? 1 : 0);
