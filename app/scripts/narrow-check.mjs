// Reflow at 320 CSS px (a 1280 px window at 400 % zoom, WCAG 1.4.10), in the running app:
// the start screen, a found link's card, search results, a picked result with its other uploads
// open (the YouTube match of a Deezer track), the mixer page, the Export dialog, and the same
// picked result inside the "New track" dialog.
// Fails on a sideways scroll, an element past the window's edge, or clipped text in a card or
// dialog. Needs the network (a CC link and a Deezer search) and the engine (one separation).
//   node scripts/narrow-check.mjs <port> <out dir> <audio file>
import { writeFileSync, mkdirSync } from "node:fs";
const [port, out, wav] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page");
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (expr, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(expr)) return true; await sleep(300); } return false; };
const overflow = () => ev(`(() => { const w = document.documentElement.clientWidth; const bad = []; for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.width > 0 && !el.closest('.waveform-wrap') && (r.right > w + 1 || r.left < -1)) bad.push(el.tagName + '.' + String(el.className?.baseVal ?? el.className).slice(0, 40) + ' ' + Math.round(r.left) + '-' + Math.round(r.right)); } const clipped = []; for (const el of document.querySelectorAll('dialog[open] *, .link-card *')) { if (el.children.length === 0 && !el.closest('.visually-hidden') && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible' && el.textContent.trim()) clipped.push(el.className + ': ' + el.textContent.trim().slice(0, 30)); } const box = document.querySelector('dialog[open] .dialog-scroll'); if (box) { const edge = box.getBoundingClientRect().right; for (const el of box.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width > 0 && !el.closest('.visually-hidden') && r.right > edge + 1) clipped.push('past the dialog: ' + String(el.className).slice(0, 30) + ' ' + Math.round(r.right - edge) + ' px'); } } return { w, sw: document.documentElement.scrollWidth, bad: bad.slice(0, 8), clipped: clipped.slice(0, 8) }; })()`);
const shot = async (name) => { const s = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${out}/${name}`, Buffer.from(s.result.data, "base64")); };
const type = (sel, text) => ev(`(() => { const i = document.querySelector('${sel}'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
let fails = 0;
const report = async (label) => { const o = await overflow(); const ok = o.sw <= o.w && o.bad.length === 0 && o.clipped.length === 0; if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(o)}`); };

await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 800, deviceScaleFactor: 1, mobile: false });
await ev(`window.__musicEncoderTest.dispatch({ type: 'reset' }); true`);
await sleep(800);
await report("start screen");
await shot("01-start.png");
// Lyric lines (the generated track has no singing): the app's own markup for a line with chords
// and one without, with the app's CSS, in a list placed on the page. The time must not overlap
// the words or chords, and the lines' words must start at the same place.
const lyrics = await ev(`(() => {
  const ul = document.createElement('ul');
  ul.className = 'seek-list lyric-list lyric-list-chords';
  ul.innerHTML = '<li><button type="button"><span class="seek-time">0:12</span><span class="lyric-words"><span class="lyric-word"><span class="lyric-chord" aria-hidden="true">Am</span>Words</span> <span class="lyric-word"><span class="lyric-chord" aria-hidden="true"> </span>on</span> <span class="lyric-word"><span class="lyric-chord" aria-hidden="true">F</span>a line</span></span></button></li>'
    + '<li><button type="button"><span class="seek-time">1:04</span><span class="lyric-words"><span class="lyric-word">Short</span></span></button></li>';
  document.querySelector('main').prepend(ul);
  const rows = [...ul.querySelectorAll('button')].map((b) => { const t = b.querySelector('.seek-time').getBoundingClientRect(); const w = b.querySelector('.lyric-words').getBoundingClientRect(); return { overlap: t.right > w.left + 1 && t.bottom > w.top + 1 && w.bottom > t.top + 1, left: Math.round(w.left) }; });
  ul.remove();
  return { rows, aligned: rows[0].left === rows[1].left };
})()`);
const lyricsOk = lyrics.rows.every((r) => !r.overlap) && lyrics.aligned;
if (!lyricsOk) fails++;
console.log(`${lyricsOk ? "PASS" : "FAIL"} lyric lines: time clear of the words, words aligned: ${JSON.stringify(lyrics)}`);
// A link: its card with the picture.
await type("#link-input", "https://soundcloud.com/naanmoons/rainy-day-free-download-creative-commons-attribution-copyleft");
await ev(`document.querySelector('.link-form').requestSubmit(); true`);
const found = await waitFor(`['track'].includes(document.querySelector('[data-testid=link-card]')?.dataset.state)`, 60000);
console.log(found ? "link card shown" : "link card NOT shown: " + (await ev(`document.querySelector('[data-testid=link-card]')?.dataset.state`)));
await sleep(500);
await ev(`document.querySelector('[data-testid=link-card]')?.scrollIntoView(); true`);
await report("found track card");
await shot("02-link-card.png");
// A search: its results.
await type("#link-input", "daft punk harder better faster");
await ev(`document.querySelector('.link-form').requestSubmit(); true`);
await waitFor(`document.querySelector('[data-testid=link-card]')?.dataset.state === 'results'`, 30000);
await sleep(500);
await ev(`document.querySelector('[data-testid=link-card]')?.scrollIntoView(); true`);
await report("search results");
await shot("03-results.png");
// A result picked: the Deezer track's YouTube match, with the other uploads to choose from.
const pickAndOpen = async (label, file) => {
  await ev(`document.querySelector('.result-pick')?.click(); true`);
  const matched = await waitFor(`document.querySelector('[data-testid=link-card]')?.dataset.state === 'track' && !!document.querySelector('.link-alternatives')`, 60000);
  if (!matched) { fails++; console.log(`FAIL ${label}: no match with other uploads (${await ev(`document.querySelector('[data-testid=link-card]')?.dataset.state`)})`); return; }
  await ev(`(() => { const d = document.querySelector('.link-alternatives'); d.open = true; d.scrollIntoView(); return true; })()`);
  await sleep(500);
  await report(label);
  await shot(file);
};
await pickAndOpen("a picked result with its other uploads", "03b-uploads.png");
await ev(`[...document.querySelectorAll('.link-card .btn-ghost')].find(b => b.textContent.trim() === 'Clear')?.click(); true`);
// The mixer page and the Export dialog.
await ev(`void window.__musicEncoderTest.separateFile(${JSON.stringify(wav)}); true`);
await waitFor(`window.__musicEncoderTest.state().phase === 'ready'`, 240000);
await sleep(1500);
await ev(`window.scrollTo(0, 0); true`);
await report("mixer page");
await shot("04-mixer-top.png");
await ev(`document.querySelector('[data-testid=open-export]').click(); true`);
await sleep(800);
await report("export dialog");
await shot("05-export.png");
await ev(`document.querySelector('dialog[open] .dialog-scroll')?.scrollTo(0, 99999); true`);
await shot("06-export-end.png");
await ev(`document.querySelector('dialog[open]')?.close(); true`);
await sleep(500);
// The same inside the "New track" dialog, where the card is clipped rather than scrolled
// (v0.3: the right half of the top bar's "Library | New track" pill; v0.2's "Open a track").
await ev(`document.querySelector('[data-testid=open-new]')?.click(); true`);
await waitFor(`!!document.querySelector('dialog[open] #link-input')`, 5000);
await type("dialog[open] #link-input", "daft punk harder better faster");
await ev(`document.querySelector('dialog[open] .link-form').requestSubmit(); true`);
await waitFor(`document.querySelector('dialog[open] [data-testid=link-card]')?.dataset.state === 'results'`, 30000);
await pickAndOpen("the same in the New track dialog", "07-dialog-uploads.png");
await ev(`[...document.querySelectorAll('dialog[open] .link-card .btn-ghost')].find(b => b.textContent.trim() === 'Clear')?.click(); document.querySelector('dialog[open]')?.close(); true`);
await send("Emulation.clearDeviceMetricsOverride");
console.log(fails ? `${fails} check(s) failed` : "all checks passed");
process.exit(fails ? 1 : 0);
