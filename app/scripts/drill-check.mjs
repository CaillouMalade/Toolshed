#!/usr/bin/env node
// "Build up speed" checked in the native app: real clicks and keys, the real drills.json written
// by the Rust commands, the window really closed and opened again. No audio is written: the
// track's parts are generated in the page, in place of the answer to `read_stem_pcm`.
//
//   npm run dev                                       (the debug app loads this server)
//   node scripts/drill-check.mjs <app.exe> <empty folder> [--port 9222] [--shots <dir>] [--render-only]
//
// The app runs muted, on its own data folder, cache and web view profile, all in <empty folder>.
// Windows only: the window is closed with taskkill (WM_CLOSE), as its close button does.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, sleep } from "./cdp.mjs";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const [exe, root] = args.slice(0, 2).map((p) => p && resolve(p));
const port = Number(flag("--port") ?? 9222);
const shots = flag("--shots") && resolve(flag("--shots"));
if (!exe || !root || (existsSync(root) && readdirSync(root).length > 0)) {
  console.error("usage: node scripts/drill-check.mjs <app.exe> <empty folder> [--port 9222] [--shots dir] [--render-only]");
  process.exit(2);
}
let failures = 0;
function check(ok, label, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail === "" ? "" : ` - ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

// ---------- Three tracks: result.json, and parts that hold no audio ----------
const DURATION = 30;
const beats = Array.from({ length: DURATION * 2 }, (_, i) => i * 0.5);
function makeRun(id, title, drills) {
  const dir = join(root, "runs", id);
  mkdirSync(join(dir, "stems"), { recursive: true });
  const stems = ["drums", "bass"].map((name) => {
    writeFileSync(join(dir, "stems", `${name}.wav`), "placeholder, not audio\n");
    return { name, path: `stems/${name}.wav`, present: true, energy_share: 0.5, rms_dbfs: -18, active_seconds: DURATION, active_ranges: [[0, DURATION]] };
  });
  const result = {
    schema_version: 1,
    engine: { name: "music-encoder-engine", version: "0.5.2" },
    input: { path: `C:\\generated\\${title}.wav`, container: "wav", audio_codec: "pcm_s16le" },
    audio: { sample_rate: 44100, channels: 2, sample_format: "float32", duration_s: DURATION, num_samples: DURATION * 44100 },
    separator: { name: "generated", device: "cpu", sources: ["drums", "bass"] },
    stems,
    description: { duration_s: DURATION, sample_rate: 44100, tempo_bpm: 120, beat_count: beats.length, beats, meter: { beats_per_bar: 4, label: "4/4", confidence: 1, first_downbeat_s: 0 }, key: null, loudness_lufs: -18, peak_dbfs: -6, summary: "Generated tones." },
  };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result));
  if (drills !== undefined) writeFileSync(join(dir, "drills.json"), drills);
  return join(dir, "drills.json");
}
const NEWER = '{ "schema_version": 2,\r\n  "kind": "drills", "drills": [], "from": "a later version" }\n';
const BROKEN = '{"schema_version":1,"kind":"drills","drills":[{"id":"d1","sta';
const good = makeRun("20261225-060000-tones", "Drill tones");
const newer = makeRun("20261225-050000-newer", "Newer file", NEWER);
const broken = makeRun("20261225-040000-broken", "Broken file", BROKEN);
if (shots) mkdirSync(shots, { recursive: true });

// ---------- The app ----------
const here = dirname(fileURLToPath(import.meta.url));
let app;
let page;
let exited;
async function open() {
  app = spawn(exe, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      MUSIC_ENCODER_DATA_DIR: root,
      MUSIC_ENCODER_CACHE: join(root, "cache"),
      MUSIC_ENCODER_ENGINE: `node ${resolve(here, "../mock-engine/mock-engine.mjs")}`,
      WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --mute-audio --autoplay-policy=no-user-gesture-required`,
    },
  });
  exited = new Promise((r) => app.once("exit", r));
  page = await connect(port);
  await page.send("Page.enable");
  await page.waitFor("window.__musicEncoderTest && window.__TAURI_INTERNALS__");
  // The parts, made here instead of read: a tone with a bump on each beat, at the rate asked for.
  await page.evaluate(`(async () => {
    const { encodePcm } = await import("/src/mixer/pcm.ts");
    const { computePeaks } = await import("/src/mixer/peaks.ts");
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (!/^(http:\\/\\/ipc\\.localhost|ipc:\\/\\/localhost)\\/read_stem_pcm/.test(url)) return real(input, init);
      window.__madeParts = (window.__madeParts ?? 0) + 1;
      const { path, targetRate } = JSON.parse(init.body);
      const rate = targetRate ?? 44100, hz = path.includes("drums") ? 330 : 110;
      const one = Float32Array.from({ length: ${DURATION} * rate }, (_, i) => 0.2 * Math.sin(2 * Math.PI * hz * i / rate) * (0.4 + 0.6 * Math.exp(-((i / rate) % 0.5) * 8)));
      return new Response(encodePcm([one, one], rate, 44100, computePeaks([one], 600)), { headers: { "Tauri-Response": "ok", "content-type": "application/octet-stream" } });
    };
  })()`);
}
/** Close the window as its close button does, and wait until the app is gone. */
async function close() {
  page.close();
  execFileSync("taskkill", ["/PID", String(app.pid)], { stdio: "ignore" });
  const gone = await Promise.race([exited.then(() => true), sleep(15000).then(() => false)]);
  check(gone, "the window closes");
  if (!gone) execFileSync("taskkill", ["/F", "/T", "/PID", String(app.pid)], { stdio: "ignore" });
  await sleep(500);
}

const js = JSON.stringify;
/** A real mouse click in the middle of the first element that matches and shows `text`, if given. */
async function click(selector, text = null) {
  const look = () => page.evaluate(`(() => {
    const el = [...document.querySelectorAll(${js(selector)})].find((e) => ${js(text)} === null || e.textContent.trim() === ${js(text)});
    if (!el) return null;
    const seen = el.getBoundingClientRect();
    if (seen.top < 0 || seen.bottom > innerHeight - 140) el.closest(".player-bar") || el.scrollIntoView({ block: "center", behavior: "instant" });
    const b = el.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    return { x, y, clear: el.contains(document.elementFromPoint(x, y)) };
  })()`);
  // Where it is once the page has settled: the start screen still moves as the engine is found.
  let at = await look();
  for (let before = null; at && (before?.x !== at.x || before?.y !== at.y); at = await look()) {
    before = at;
    await sleep(120);
  }
  if (!at) throw new Error(`nothing to click: ${selector} ${text ?? ""}`);
  if (!at.clear) throw new Error(`covered: ${selector} ${text ?? ""}`);
  for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
  await sleep(100);
}
const KEYS = { d: ["KeyD", 68, "d"], " ": ["Space", 32, " "], ArrowLeft: ["ArrowLeft", 37], "+": ["Equal", 187, "+"], Enter: ["Enter", 13, "\r"] };
async function press(key) {
  const [code, windowsVirtualKeyCode, text] = KEYS[key];
  await page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode, text });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
  await sleep(80);
}
/** Pick an option of one of the panel's lists, as a choice in it does. */
const pick = (label, value) =>
  page.evaluate(`(() => {
    const s = document.querySelector('[data-testid="drill-panel"] select[aria-label=${js(label)}]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${js(String(value))});
    s.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
async function shot(name) {
  if (!shots) return;
  await sleep(300);
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, name), Buffer.from(data, "base64"));
}
const testid = (id) => `[data-testid="${id}"]`;
const text = (id) => page.evaluate(`document.querySelector(${js(testid(id))})?.textContent.trim() ?? null`);
const mixer = () => page.evaluate("(() => { const m = window.__musicEncoderTest.state().mixer; return { speed: m.speed, loop: m.loop, keptLoops: m.keptLoops, drills: m.drills, drill: m.drill ?? null }; })()");
const engine = () => page.evaluate("(() => { const s = window.__musicEncoderEngine.debugSnapshot(); return { playing: s.playing, drill: s.drill, position: s.heardPosition, speed: s.rate, now: window.__musicEncoderEngine.ctx.currentTime }; })()");
const dispatch = (action) => page.evaluate(`window.__musicEncoderTest.dispatch(${js(action)})`);
const onDisk = () => JSON.parse(readFileSync(good, "utf8"));
const PASSES = "window.__musicEncoderTest.state().mixer.drill?.drill.passes_at_speed";

async function openTrack(title) {
  await page.waitFor(`document.querySelector('button[aria-label=${js(`Open ${title}`)}]')`, 30000);
  await click(`button[aria-label=${js(`Open ${title}`)}]`);
  await page.waitFor(`window.__musicEncoderTest.state().phase === "ready"`, 30000);
  await page.waitFor(`window.__musicEncoderTest.state().mixer.drills`);
  await sleep(300);
}
async function setLoop(a, b) {
  await dispatch({ type: "set_loop_point", which: "a", time: a, duration: DURATION });
  await dispatch({ type: "set_loop_point", which: "b", time: b, duration: DURATION });
  await sleep(150);
}

let crashed = null;
try {
  await open();
  if (args.includes("--render-only")) {
    // ---------- Rendered offline in the app's web view, through the real corrector ----------
    const run = (call) => page.evaluate(`import("/src/dev/drillCheck.ts").then((m) => m.${call})`);
    for (const keep of [false, true]) {
      const r = await run(`alignment(${keep})`);
      const of = keep ? "keep pitch on" : "keep pitch off, four parts";
      // The corrector on its own, without a drill, puts a tone burst up to 1.8 ms early below
      // 1.00x (docs/justification/app.md, section 54): the plan is not what is off there.
      const most = keep ? 2 : 1;
      const { bySpeed: _, ...sum } = r;
      check(r.passes === 100 && r.musicMs <= most, `100 passes, ${of}: the music within ${most} ms of the plan`, sum);
      check(r.clicks === 400 && r.clickMs <= 1, `100 passes, ${of}: every click within 1 ms of the plan`, `${r.clickMs.toFixed(3)} ms`);
      if (!keep) check(r.partsSamples < 0.5, "every part on the same sample", `${r.partsSamples.toFixed(4)} of a sample apart`);
    }
    for (const hz of [82, 440, 3000]) {
      const r = await run(`toneSweep(${hz})`);
      check(r.changes === 20 && r.gapDb < -60, `${hz} Hz, 0.50x to 1.50x: under -60 dBFS whenever the speed changes`, r);
      check(r.pitchOffPercent < 1, `${hz} Hz: the pitch holds up to the end of each pass`, `${r.pitchOffPercent.toFixed(3)} %`);
    }
  } else {
    // ---------- Start, count, pause, back, by hand ----------
    await openTrack("Drill tones");
    check((await page.evaluate("window.__madeParts")) === 2, "the two parts were generated in memory");
    check(!existsSync(good), "no drills.json before the first drill");
    check((await page.evaluate(`getComputedStyle(document.querySelector('${testid("pb-drill-start")}')).visibility`)) === "hidden", "no Build up speed without a loop");
    await setLoop(4, 5);
    await shot("1-loop.png");
    await click(testid("pb-drill-start"));
    await page.waitFor(`window.__musicEncoderEngine.debugSnapshot().drill`);
    let [m, e] = [await mixer(), await engine()];
    check(m.keptLoops.length === 1 && m.keptLoops[0].speed === 0.7 && m.drill.saved, "Build up speed keeps the loop and starts at 0.70x", m.keptLoops);
    check(e.playing && e.drill.phase === "counting" && e.drill.passes[0].clicksAt.length === 4 && e.drill.passes.length === 2, "four clicks first, and the next pass is scheduled", e.drill.phase);
    check((await text("pb-drill-words")) === "0.70x · pass 1 of 4", "the bar says 0.70x · pass 1 of 4", await text("pb-drill-words"));
    await shot("2-counting.png");
    await press(" ");
    e = await engine();
    check(!e.playing && e.drill.phase === "paused" && e.drill.passes.length === 0, "Space in the count-in pauses, with nothing left scheduled");
    await press(" ");
    e = await engine();
    check(e.playing && e.drill.phase === "counting", "Space again starts a new count-in");
    await page.waitFor(`window.__musicEncoderEngine.drillPhase === "playing"`);
    await sleep(500);
    await press("ArrowLeft");
    e = await engine();
    check(e.drill.phase === "counting" && Math.abs(e.position - 4) < 0.01 && (await mixer()).drill.drill.passes_at_speed === 0, "← goes back to A and starts the pass over, uncounted");
    await page.waitFor(`${PASSES} === 1`, 15000);
    check((await text("pb-drill-words")) === "0.70x · pass 2 of 4", "a pass heard from A to B counts");
    await sleep(900);
    check(existsSync(good) && onDisk().drills[0].passes_at_speed === 1, "drills.json has the pass", existsSync(good) ? onDisk().drills[0] : "no file");
    await press("+");
    m = await mixer();
    check(m.drill.override && m.speed === 0.75, "+ makes the ladder wait and keeps playing at 0.75x", m.speed);
    check((await engine()).playing && (await engine()).drill === null, "the loop plays on");
    await shot("3-by-hand.png");
    await click(testid("pb-drill-back"));
    m = await mixer();
    check(!m.drill.override && m.speed === 0.7 && m.drill.drill.passes_at_speed === 1, "Back to 0.70x climbs again from where it stood");
    await press("+");
    await click(testid("pb-drill-continue"));
    m = await mixer();
    check(m.drill.drill.current_speed === 0.75 && m.drill.drill.passes_at_speed === 0, "Continue from 0.75x climbs from there");
    await press("d");
    m = await mixer();
    e = await engine();
    check(m.drill === null && e.playing && e.drill === null && m.loop.on, "D stops building up; the loop plays on");

    // ---------- The card ----------
    if ((await page.evaluate(`document.querySelector('${testid("repeat-toggle")}').getAttribute("aria-expanded")`)) === "false") await click(testid("repeat-toggle"));
    await click('button[aria-label="Build up speed, 0:04 to 0:05"]');
    check((await text("drill-words")) === "0.75x · pass 1 of 4", "the loop's own settings open under it", await text("drill-words"));
    await shot("4-card.png");
    await pick("From speed", 0.9);
    await pick("Passes at each speed", 1);
    await click(testid("drill-start"));
    m = await mixer();
    check(m.drill.drill.current_speed === 0.9 && m.drill.drill.passes_per_step === 1, "Start plays the settings chosen", m.drill.drill);
    check(await page.evaluate(`[...document.querySelectorAll('${testid("drill-panel")} select')].every((s) => s.disabled)`), "the settings wait while it climbs");
    await page.waitFor(`document.querySelector('${testid("pb-drill-words")}')?.textContent === "Reached 1.00x"`, 40000);
    e = await engine();
    m = await mixer();
    check(e.playing && e.drill.phase === "done" && m.drill.drill.best_speed === 1, "0.90, 0.95 and 1.00x: Reached 1.00x, and the loop goes on");
    check((await text("pb-drill-said")) === "Reached 1.00x" && (await text("pb-speed-said")) === "Speed 1.00x", "said to screen readers: the speed and the end");
    await shot("5-reached.png");
    await press("d");
    // Written by the close itself: the change is younger than the half second it waits.
    await pick("To speed", 1.2);
    await pick("Speed added each time", 0.1);
    await close();
    check(onDisk().drills[0].to_speed === 1.2 && onDisk().drills[0].step === 0.1, "a change made just before closing is on disk", onDisk().drills[0]);

    // ---------- Another day ----------
    await open();
    await openTrack("Drill tones");
    if ((await page.evaluate(`document.querySelector('${testid("repeat-toggle")}').getAttribute("aria-expanded")`)) === "false") await click(testid("repeat-toggle"));
    await click('button[aria-label="Build up speed, 0:04 to 0:05"]');
    const kept = onDisk().drills[0];
    check((await text("drill-words")) === `${kept.current_speed.toFixed(2)}x · pass 1 of 1`, "opened again, the ladder is where it was left", await text("drill-words"));
    await click(testid("drill-start"));
    await page.waitFor(`window.__musicEncoderEngine.debugSnapshot().drill`);
    e = await engine();
    check(e.drill.passes[0].speed === kept.current_speed, "and starts from there", e.drill.passes[0].speed);
    await press("d");
    await click('button[aria-label="Remove this loop"]');
    await sleep(900);
    check(onDisk().drills.length === 0 && (await mixer()).keptLoops.length === 0, "removing the loop removes its ladder");
    await shot("6-removed.png");
    await click(testid("loop-undo"));
    await sleep(900);
    check(onDisk().drills.length === 1 && onDisk().drills[0].id === kept.id && (await mixer()).keptLoops.length === 1, "one Undo brings both back");
    await close();

    // ---------- Files it cannot read ----------
    for (const [title, path, bytes] of [["Newer file", newer, NEWER], ["Broken file", broken, BROKEN]]) {
      await open();
      await openTrack(title);
      check(await page.evaluate(`document.body.textContent.includes("Build up speed file unreadable")`), `${title}: the app says so`);
      await setLoop(4, 5);
      await press("d");
      await page.waitFor(`${PASSES} === 1`, 20000);
      await sleep(900);
      await shot(`7-${title.split(" ")[0].toLowerCase()}.png`);
      await close();
      check(readFileSync(path, "utf8") === bytes, `${title}: byte for byte as it was after opening, a drill and closing`);
    }
  }
} catch (err) {
  crashed = err;
  await shot("failed.png").catch(() => {});
} finally {
  if (app && app.exitCode === null) {
    try {
      execFileSync("taskkill", ["/F", "/T", "/PID", String(app.pid)], { stdio: "ignore" });
    } catch {
      // gone already
    }
  }
}
if (crashed) console.error(crashed);
console.log(failures || crashed ? `${failures} failed${crashed ? ", and stopped early" : ""}` : "all passed");
process.exit(failures || crashed ? 1 : 0);
