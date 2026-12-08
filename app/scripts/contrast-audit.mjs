// Contrast as rendered, in light and in dark: every visible text element against the colour
// actually behind it (its own background, or the wash a .sketch or .btn paints on ::after,
// walking up to the page), on the main screens. Text in a disabled control is left out (WCAG
// 1.4.3 exempts inactive components), as is text faded by opacity and text not rendered (a closed
// <details>). Large text (24 px, or 18.66 px bold) needs 3:1, the rest 4.5:1.
//
//   node scripts/contrast-audit.mjs --url <http://host:port/?preview=<run>> [--port 9222] [--out result.json]
//
// Browser preview and development hooks, as theme-shots.mjs; the system setting is emulated.
// Exits 1 if any text is below AA.
import { writeFileSync } from "node:fs";
import { connect, sleep } from "./cdp.mjs";
const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = flag("--url"), out = flag("--out");
if (!base) {
  console.error("usage: node scripts/contrast-audit.mjs --url <page url> [--port 9222] [--out file]");
  process.exit(2);
}
const { send, evaluate, waitFor, close } = await connect(Number(flag("--port", 9222)));
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const auditPage = (() => {
  const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const ratio = (a, b) => { const [x, y] = [L(a), L(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const mix = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const paper = parse(getComputedStyle(document.body).backgroundColor);
  const behind = (el) => {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const own = parse(getComputedStyle(n).backgroundColor);
      if (own && own.a >= 0.5) return { c: own.a < 1 ? mix(own, paper) : own, from: n.className || n.tagName };
      const after = parse(getComputedStyle(n, "::after").backgroundColor);
      const content = getComputedStyle(n, "::after").content;
      if (after && after.a >= 0.5 && content !== "none") return { c: after, from: (n.className || n.tagName) + "::after" };
    }
    return { c: paper, from: "page" };
  };
  const rows = [];
  for (const el of document.querySelectorAll("body *")) {
    if (![...el.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim())) continue;
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none") continue; if (el.checkVisibility && !el.checkVisibility()) continue;
    if (el.closest(".visually-hidden,[aria-hidden=true]")) continue;
    if (el.closest(":disabled,[aria-disabled=true],.part-absent")) continue; // inactive: exempt (1.4.3)
    let op = 1; for (let n = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
    if (op < 0.99) continue;
    const fg = parse(cs.color); const bg = behind(el);
    const c = ratio(fg.a < 1 ? mix(fg, bg.c) : fg, bg.c);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    rows.push({ text: el.textContent.trim().slice(0, 40), cls: el.className, bg: bg.from, ratio: +c.toFixed(2), need });
  }
  return rows;
});
const AUDIT = `(${auditPage.toString()})()`;
const results = {};
async function audit(name) {
  for (const s of ["light", "dark"]) {
    await scheme(s); await sleep(600);
    const rows = await evaluate(AUDIT);
    const fails = rows.filter((r) => r.ratio < r.need);
    const min = rows.reduce((m, r) => (r.ratio < m.ratio ? r : m), { ratio: 99 });
    results[`${name}/${s}`] = { n: rows.length, fails, min };
    console.log(`${name} ${s}: ${rows.length} text elements, lowest ${min.ratio} (${min.text} on ${min.bg}), ${fails.length} below AA`);
    for (const f of fails.slice(0, 8)) console.log("   ", JSON.stringify(f));
  }
}
const load = async (u) => { await scheme("light"); await send("Page.navigate", { url: u }); await waitFor("!!window.__musicEncoderTest", 30000); await sleep(1200); };
await load(`${base}${base.includes("?") ? "&" : "?"}setup=fresh`); await audit("onboarding");
await load(base); await audit("start");
await evaluate(`void window.__musicEncoderTest.separateFile("x.wav"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "running" && window.__musicEncoderTest.state().progress.percent >= 40`, 30000);
await audit("processing");
await waitFor(`window.__musicEncoderTest.state().phase === "ready"`, 180000); await sleep(1500);
const names = (await evaluate("window.__musicEncoderTest.state()")).mixer.channels.map((c) => c.name);
await evaluate(`window.__musicEncoderTest.dispatch({type:"focus_channel", name: ${JSON.stringify(names[1])}}), true`);
await audit("results (mixer, about, practice, play along on chords, player bar)");
await evaluate(`document.querySelector('[data-testid="playalong-tab"]')?.scrollIntoView({ block: 'start' }), true`);
await waitFor(`!!document.querySelector("canvas.tab-canvas")`, 15000); await sleep(300);
await audit("play along on tab");
await evaluate(`document.querySelector('[data-testid="playalong"]')?.scrollIntoView({ block: 'start' }), true`);
await evaluate(`window.__musicEncoderTest.dispatch({type:"toggle_mute", name: ${JSON.stringify(names[2])}}), true`);
await audit("mixer with a part muted");
const esc = () => send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
const closed = () => waitFor(`!document.querySelector("dialog[open]")`, 5000);
await evaluate(`document.querySelector('[data-testid="open-export"]').click(), true`); await sleep(500); await audit("export dialog");
await evaluate(`[...document.querySelectorAll("button")].find(b => b.textContent.trim()==="Close").click(), true`);
await evaluate(`[...document.querySelectorAll("button")].find(b => b.textContent.trim()==="Settings").click(), true`); await sleep(1200); await audit("settings dialog (engine picker)");
await evaluate(`[...document.querySelectorAll("button")].find(b => b.textContent.trim()==="Close").click(), true`);
await evaluate(`document.querySelector('[data-testid="fix-menu"]').click(), true`);
await waitFor(`!!document.querySelector('[role="menu"]')`, 5000); await audit("fix menu");
await evaluate(`document.querySelector('[data-testid="fix-part"]').click(), true`);
await waitFor(`!!document.querySelector("dialog[open].fix-dialog")`, 5000); await sleep(300);
// The first part, then the first answer: the question and the less-bleed repair are both on screen.
await evaluate(`document.querySelector("dialog[open].fix-dialog .part-choice input")?.click(), true`); await sleep(200);
await evaluate(`document.querySelector('dialog[open].fix-dialog input[name$="-problem"]')?.click(), true`); await sleep(300);
await audit("fix dialog (one part)");
await esc(); await closed();
await evaluate(`document.querySelector('[data-testid="open-new"]').click(), true`);
await waitFor(`!!document.querySelector("dialog[open]")`, 5000); await sleep(300); await audit("new track dialog");
await esc(); await closed();
await evaluate(`document.querySelector('[data-testid="open-library"]').click(), true`);
await waitFor(`!!document.querySelector("dialog[open]")`, 5000); await sleep(300); await audit("library dialog");
await esc(); await closed();
await evaluate(`void window.__musicEncoderTest.separateFile("missing.wav.missing"), true`);
await waitFor(`window.__musicEncoderTest.state().phase === "error"`, 30000); await audit("error");
await scheme("light");
if (out) writeFileSync(out, JSON.stringify(results, null, 1));
close();
const failing = Object.values(results).reduce((n, r) => n + r.fails.length, 0);
console.log(failing ? `${failing} text element(s) below AA` : "all text meets WCAG AA in both schemes");
process.exit(failing ? 1 : 0);
