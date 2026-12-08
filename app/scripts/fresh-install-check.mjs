#!/usr/bin/env node
// A downloaded release, from the installer to separated tracks, as a new user would meet it:
// installs the NSIS installer silently into a fresh folder, starts the installed app with
// nothing on PATH but Windows' own folders (no Python, uv, FFmpeg or Node) and a fresh,
// empty folder for model weights, then drives the window through the WebView2 DevTools
// protocol with real clicks and key presses (a release build has no test hook):
//
//   1. the engine setup screen, its choice, Download and set up (and, with --cancel-once,
//      Cancel the setup during the libraries, then start again);
//   2. "The engine is ready" (time, sizes on disk, the setup log);
//   3. "Choose a file…": the Windows file dialog is answered with window messages (the path
//      in its File name box, then OK), the file is separated and the mixer opens;
//   4. "New track" (the right half of the top bar's split pill), a link typed into the field,
//      Look up, Separate (again), the mixer;
//   5. Play along on that track: Find the chords, Build the guitar tab (on the Tab view),
//      Transcribe the singing (the installed engine's onnxruntime, faster-whisper and their
//      first model downloads; the speech model's download is accepted when it is asked about).
//
// The app gets its own data folder (MUSIC_ENCODER_DATA_DIR, --data, by default next to
// --cache): the engine it sets up, its settings and its runs go there, so the engine already
// set up for the user's own copy of the app, and their library, are never touched.
//   node scripts/fresh-install-check.mjs --installer <setup.exe> --dir <new folder> --cache <new folder>
//        --file <audio file> --link <url> [--torch cuda|cpu] [--cancel-once] [--port 9223]
//        [--data <new folder>] [--out screenshots/fresh-install] [--cleanup] [--reuse]
//
// --reuse: the app is already installed in --dir and set up: start it again and do steps 3
// and 4 only (to finish a check that was interrupted after the setup).
//
// --cleanup deletes, at the end, the weights folder given with --cache, the WebView2 data
// folder and the data folder the script gave the app (its engine, settings and runs: all of
// them made by this check). The installed app stays. Windows only.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const installer = flag("--installer") && resolve(flag("--installer"));
const installDir = flag("--dir") && resolve(flag("--dir"));
const weightsDir = flag("--cache") && resolve(flag("--cache"));
const inputFile = flag("--file") && resolve(flag("--file"));
const link = flag("--link");
const torch = flag("--torch") ?? "cuda";
const cancelOnce = args.includes("--cancel-once");
const cleanup = args.includes("--cleanup");
const reuse = args.includes("--reuse");
const port = Number(flag("--port") || 9223);
const dataRoot = resolve(flag("--data") ?? `${weightsDir}-data`);
const outDir = resolve(flag("--out") ?? "screenshots/fresh-install");
if (!installer || !installDir || !weightsDir || !inputFile || !link) {
  console.error("usage: node scripts/fresh-install-check.mjs --installer <setup.exe> --dir <new folder> --cache <new folder> --file <audio> --link <url> [--torch cuda|cpu] [--cancel-once] [--cleanup]");
  process.exit(2);
}
if (!reuse && existsSync(installDir)) throw new Error(`${installDir} exists: give a new folder`);
if (!reuse && existsSync(weightsDir)) throw new Error(`${weightsDir} exists: give a new folder`);
if (!reuse && existsSync(dataRoot)) throw new Error(`${dataRoot} exists: give a new folder`);
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let failures = 0;
function check(cond, label, detail = "") {
  log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!cond) failures++;
}
function folderBytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    total += e.isDirectory() ? folderBytes(p) : statSync(p).size;
  }
  return total;
}
const mb = (b) => `${(b / 1e6).toFixed(0)} MB`;

// src-tauri/src/config.rs `data_dirs`: with MUSIC_ENCODER_DATA_DIR, the engine goes to
// <data>/local and the runs to <data>/runs.
const dataDir = join(dataRoot, "local");
const runsDir = join(dataRoot, "runs");
const runFolders = () => (existsSync(runsDir) ? readdirSync(runsDir).filter((n) => /^\d{8}-\d{6}-/.test(n)) : []);
const runsBefore = new Set(runFolders());

// ---------- a fresh machine, as far as the app can tell ----------
if (!reuse) for (const part of ["engine", "python", "tools", "ffmpeg", "engine-project", "setup.json"]) {
  check(!existsSync(join(dataDir, part)), `no ${part} in ${dataDir} before the install`);
}
const running = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
if (/music.encoder/i.test(running)) log("note: another copy of the app is running; this one gets its own WebView2 data folder");

// ---------- install ----------
const installerBytes = statSync(installer).size;
log(`installer ${basename(installer)}: ${mb(installerBytes)} (${installerBytes} bytes)`);
if (!reuse) {
  const t = performance.now();
  // NSIS: /D= must come last and unquoted.
  const inst = spawnSync(installer, ["/S", `/D=${installDir}`], { windowsVerbatimArguments: true, stdio: "inherit" });
  check(inst.status === 0, "silent install", `exit ${inst.status}, ${((performance.now() - t) / 1000).toFixed(1)} s`);
}
const exe = readdirSync(installDir).find((n) => n.endsWith(".exe") && !/^uninstall/i.test(n));
check(!!exe, "the app is installed", `${join(installDir, exe ?? "?")}, ${mb(folderBytes(installDir))} on disk`);
check(existsSync(join(installDir, "engine-bundle", "manifest.json")), "the installer carries the engine bundle");

// ---------- start it as a new user would: no developer tools on PATH ----------
const env = {};
for (const [k, v] of Object.entries(process.env)) {
  if (/^(UV_|VIRTUAL_ENV|CONDA|PYTHON|MUSIC_ENCODER|NODE|NPM|PIP_|WEBVIEW2_|HF_|HUGGINGFACE_)/i.test(k)) continue;
  env[k] = v;
}
const win = process.env.SystemRoot ?? "C:\\Windows";
env.PATH = [join(win, "System32"), win, join(win, "System32", "Wbem"), join(win, "System32", "WindowsPowerShell", "v1.0")].join(";");
env.MUSIC_ENCODER_CACHE = weightsDir;
env.MUSIC_ENCODER_DATA_DIR = dataRoot;
// The Demucs models (the default without an NVIDIA card) come through the Hugging Face cache,
// not MUSIC_ENCODER_CACHE: point it into the same fresh folder, or a model already in the
// developer's own cache would be used and its first download never tried.
env.HF_HOME = join(weightsDir, "huggingface");
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${port}`;
// A fresh WebView2 profile, as a new user has (and apart from any other copy of the app).
const webviewDir = `${weightsDir}-webview2`;
env.WEBVIEW2_USER_DATA_FOLDER = webviewDir;
const app = spawn(join(installDir, exe), [], { env, detached: true, stdio: "ignore" });
app.unref();
log(`started ${exe} (pid ${app.pid}) with PATH=${env.PATH}`);

// ---------- CDP plumbing ----------
async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((x) => x.type === "page" && !x.url.startsWith("devtools"));
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // not up yet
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
ws.onclose = () => {
  // The window closed (or the app was stopped): fail what is waiting instead of hanging.
  for (const { rej } of pending.values()) rej(new Error("the app's window closed"));
  pending.clear();
};
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    if (ws.readyState !== WebSocket.OPEN) return rej(new Error("the app's window closed"));
    const id = nextId++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
async function evaluate(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function waitFor(expr, timeoutMs, label, onTick) {
  const t0 = performance.now();
  let lastTick = 0;
  while (performance.now() - t0 < timeoutMs) {
    if (ws.readyState !== WebSocket.OPEN) throw new Error(`the app's window closed while waiting for ${label}`);
    const v = await evaluate(expr).catch(() => null);
    if (v) return { value: v, ms: performance.now() - t0 };
    if (onTick && performance.now() - lastTick > 30000) {
      lastTick = performance.now();
      await onTick().catch(() => {});
    }
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${label}`);
}
async function shot(name) {
  await sleep(500);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = join(outDir, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  log(`saved ${file}`);
}
async function clickAt(selector) {
  const r = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error(`nothing matches ${selector}`);
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(200);
}
async function clickButton(text, scope = "document") {
  const ok = await evaluate(`(() => { document.querySelectorAll('[data-fc]').forEach(e => e.removeAttribute('data-fc'));
    const root = ${scope === "document" ? "document" : `document.querySelector(${JSON.stringify(scope)})`};
    const b = root && [...root.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)});
    if (b) b.setAttribute('data-fc', '1'); return !!b; })()`);
  if (!ok) throw new Error(`no button "${text}" in ${scope}`);
  await clickAt("[data-fc]");
}
async function pressEnter() {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(200);
}
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? null`);
const setupMessage = () => text('[data-testid="engine-setup"] .progress-message');
const mixerOpen = `!!document.querySelector('[data-testid="open-export"]')`;
const currentFile = () => text(".current-file");
const errorShown = `(document.querySelector('.alert-danger')?.innerText ?? null)`;

const powershell = (script) =>
  spawnSync(join(win, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });

/** Answer the Windows "Choose a video or audio file" dialog with window messages: the path
 *  into its File name box (WM_SETTEXT), then OK (WM_COMMAND IDOK). No simulated keystrokes or
 *  focus, so it also works while the screen is locked. Returns once the dialog has closed. */
function answerFileDialog(path) {
  const r = powershell(`
Add-Type -Namespace W -Name U -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr d, int id);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, string l);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, int m, IntPtr w, IntPtr l);
'@
$title = 'Choose a video or audio file'
$dlg = [IntPtr]::Zero
for ($i = 0; $i -lt 60 -and $dlg -eq [IntPtr]::Zero; $i++) {
  $dlg = [W.U]::FindWindow('#32770', $title)
  if ($dlg -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 250 }
}
if ($dlg -eq [IntPtr]::Zero) { exit 3 }
Start-Sleep -Milliseconds 800
$cbex = [W.U]::GetDlgItem($dlg, 1148)
$edit = [IntPtr]::Zero
if ($cbex -ne [IntPtr]::Zero) {
  $combo = [W.U]::FindWindowEx($cbex, [IntPtr]::Zero, 'ComboBox', $null)
  if ($combo -ne [IntPtr]::Zero) { $edit = [W.U]::FindWindowEx($combo, [IntPtr]::Zero, 'Edit', $null) }
}
if ($edit -eq [IntPtr]::Zero) { exit 5 }
[void][W.U]::SendMessage($edit, 0x000C, [IntPtr]::Zero, '${path.replace(/'/g, "''")}')
Start-Sleep -Milliseconds 300
[void][W.U]::PostMessage($dlg, 0x0111, [IntPtr]1, [W.U]::GetDlgItem($dlg, 1))
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  if ([W.U]::FindWindow('#32770', $title) -eq [IntPtr]::Zero) { exit 0 }
}
exit 4`);
  if (r.status !== 0) {
    const why = { 3: "it never opened", 4: "it is still open", 5: "no File name box" }[r.status] ?? `exit ${r.status}`;
    throw new Error(`the file dialog was not answered (${why}) ${r.stderr ?? ""}`);
  }
}

let lastSetupLog = "";
async function grabSetupLog() {
  const l = await evaluate(`[...document.querySelectorAll('[data-testid="engine-setup"] details.log pre')].map(p => p.innerText).join('\\n')`).catch(() => "");
  if (l) lastSetupLog = l;
}
const made = () => runFolders().filter((n) => !runsBefore.has(n));
const results = { installer_bytes: installerBytes, torch };

try {
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  if (reuse) {
    await waitFor(`!!document.querySelector('[data-testid="drop-zone"], .dropzone') || [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Choose a file…')`, 60000, "the start screen");
    check(!(await evaluate(`!!document.querySelector('[data-testid="engine-setup"]')`)), "once set up, the app opens on the start screen");
    await shot("04b-start-again.png");
  } else {
  // ---------- 1. the setup screen ----------
  await waitFor(`!!document.querySelector('[data-testid="engine-setup"]')`, 60000, "the engine setup screen");
  check((await text("#setup-title")) === "Set up the engine", "first launch shows the engine setup");
  const radios = await evaluate(`[...document.querySelectorAll('input[name="setup-choice"]')].map(r => ({ v: r.value, checked: r.checked, label: r.closest('label')?.innerText.replace(/\\s+/g, ' ').trim() }))`);
  log("choices:", JSON.stringify(radios));
  check(radios.length > 0 && radios.every((r) => r.label), "every choice has a label");
  await shot("01-setup-choose.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 400, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  check(await evaluate(`document.documentElement.scrollWidth <= 400`), "400 px wide: no sideways scrolling");
  await shot("01b-setup-choose-400px.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  if (radios.length > 1) await clickAt(`label[for="setup-choice-${torch}"]`);
  check(await evaluate(`document.querySelector('#setup-choice-${torch}')?.checked ?? ${radios.length === 1}`), `the ${torch} version is picked`);

  // ---------- 2. setting up ----------
  const startedAt = performance.now();
  await clickButton("Download and set up");
  await waitFor(`document.querySelector('#setup-title')?.innerText === "Setting up the engine"`, 10000, "the setup to start");
  check(await evaluate(`document.activeElement?.id === "setup-title"`), "the focus moves to the new heading");
  const librariesActive = `!!document.querySelector('.setup-steps .stage-active') && document.querySelector('.setup-steps .stage-active').innerText.includes('Python')`;
  await waitFor(librariesActive, 15 * 60 * 1000, "the libraries step", async () => log("setup:", await setupMessage()));
  await sleep(15000);
  await shot("02-setup-running.png");
  if (cancelOnce) {
    await clickButton("Cancel the setup");
    await waitFor(`document.querySelector('[data-testid="engine-setup"]')?.innerText.includes('Setup cancelled')`, 60000, "the cancelled notice");
    check(true, "Cancel the setup goes back to the choice, saying so", `${((performance.now() - startedAt) / 1000).toFixed(0)} s in`);
    await shot("03-setup-cancelled.png");
    if (radios.length > 1) await clickAt(`label[for="setup-choice-${torch}"]`);
    await clickButton("Download and set up");
  }
  const done = await waitFor(
    `(document.querySelector('[data-testid="setup-done"]') || document.querySelector('#setup-title')?.innerText === "The engine is ready") ? 'done' : (document.querySelector('#setup-title')?.innerText.match(/stopped|damaged|space|written|download stopped|not supported/i) ? 'failed' : null)`,
    120 * 60 * 1000,
    "the end of the setup",
    async () => {
      log("setup:", await setupMessage());
      await grabSetupLog();
    },
  );
  await grabSetupLog();
  const setupSeconds = (performance.now() - startedAt) / 1000;
  if (done.value === "failed") {
    await shot("04-setup-failed.png");
    throw new Error(`setup failed: ${await text('[data-testid="engine-setup"]')}`);
  }
  results.setup_seconds = Math.round(setupSeconds);
  check(true, "the engine was set up", `${(setupSeconds / 60).toFixed(1)} min from the first click (including the cancelled try, if any)`);
  await waitFor(`!!document.querySelector('[data-testid="setup-done"]')`, 60000, "the start screen saying the engine is ready");
  await shot("04-setup-done.png");
  const sizes = {};
  for (const part of ["engine", "python", "tools", "ffmpeg", "engine-project", "setup-cache", "setup-downloads"]) sizes[part] = folderBytes(join(dataDir, part));
  results.disk = sizes;
  log("on disk:", Object.entries(sizes).map(([k, v]) => `${k} ${mb(v)}`).join(", "));
  check(sizes["setup-cache"] === 0 && sizes["setup-downloads"] === 0, "the setup removed its downloads and cache");
  const record = JSON.parse(execFileSync("cmd", ["/c", "type", join(dataDir, "setup.json")], { encoding: "utf8" }));
  results.record = record;
  log("setup.json:", JSON.stringify(record));
  }

  // ---------- 3. a file ----------
  let t0 = performance.now();
  await clickButton("Choose a file…");
  answerFileDialog(inputFile);
  await waitFor(`${mixerOpen} || ${errorShown}`, 30 * 60 * 1000, "the mixer for the file", async () => log("run:", await text(".progress-message")));
  check(await evaluate(mixerOpen), "the file was separated and the mixer opened", `${((performance.now() - t0) / 1000).toFixed(1)} s from the dialog to the mixer (includes the model's first download)`);
  results.file_seconds = Math.round((performance.now() - t0) / 1000);
  await shot("05-mixer-file.png");
  const fileLabel = await currentFile();

  // ---------- 4. a link ----------
  await clickButton("New track");
  await waitFor(`document.activeElement?.id === "link-input"`, 10000, "the New track dialog, its field focused");
  await clickAt("dialog[open] #link-input");
  await send("Input.insertText", { text: link });
  await pressEnter();
  const card = await waitFor(
    `['track', 'in-library', 'error'].includes(document.querySelector('dialog[open] [data-testid="link-card"]')?.dataset.state) && document.querySelector('dialog[open] [data-testid="link-card"]').dataset.state`,
    120000,
    "the link card",
  );
  check(card.value !== "error", "the link was looked up", `${card.value}, ${(card.ms / 1000).toFixed(1)} s`);
  await shot("06-link-card.png");
  t0 = performance.now();
  await clickAt('dialog[open] [data-testid="link-start"]');
  await waitFor(`(${mixerOpen} && document.querySelector('.current-file')?.innerText !== ${JSON.stringify(fileLabel)} && !document.querySelector('dialog[open]')) || ${errorShown}`, 30 * 60 * 1000, "the mixer for the link", async () => log("run:", await text(".progress-message")));
  check(await evaluate(mixerOpen), "the link was separated and the mixer opened", `${((performance.now() - t0) / 1000).toFixed(1)} s from Separate to the mixer`);
  results.link_seconds = Math.round((performance.now() - t0) / 1000);
  await shot("07-mixer-link.png");

  // ---------- 5. play along on the link's track ----------
  const PA = '[data-testid^="playalong"]';
  await waitFor(`!!document.querySelector('${PA}')`, 20000, "the Play along card");
  results.playalong = {};
  const buttonState = (button) => evaluate(`(() => { const b = [...document.querySelectorAll('${PA} button')].find(b => b.textContent.trim() === ${JSON.stringify(button)});
    return b ? (b.disabled || b.getAttribute('aria-disabled') === 'true' ? 'disabled' : 'enabled') : 'missing'; })()`);
  // v0.3: the card has two views, Chords (the chords and the lyrics) and Tab; a job's button is
  // on its view. The lyrics of a named track are looked up by themselves when it opens, and
  // "Transcribe the singing" then waits under "Wrong lyrics?".
  // v0.4.1: Chords and Tab are two cards, both always shown.
  const showView = async (view) => {
    await evaluate(`document.querySelector('[data-testid="${view === "tab" ? "playalong-tab" : "playalong"}"]')?.scrollIntoView({ block: "start" }), true`);
  };
  const job = async (button, done, error, label, view) => {
    await showView(view);
    await evaluate(`(() => { const b = [...document.querySelectorAll('${PA} button')].find(b => b.textContent.trim() === ${JSON.stringify(button)});
      const d = b?.closest('details:not([open])'); if (d) d.open = true; })()`);
    // A job waits for the one before it (the button is disabled meanwhile). A button still
    // disabled after that has a reason on the card, such as no singing heard in the vocal
    // part: say so and skip it rather than wait for a result that cannot come.
    let state = await buttonState(button);
    for (let i = 0; i < 600 && state === "disabled"; i++) {
      await sleep(100);
      state = await buttonState(button);
    }
    if (state !== "enabled") {
      const notes = ((await text(PA)) ?? "").split("\n").filter((l) => /^No |first/.test(l));
      log(`skipped play along: ${label} - the button "${button}" is ${state}; the card says: ${notes.join(" / ")}`);
      results.playalong[label] = null;
      return;
    }
    const t = performance.now();
    await clickButton(button, PA);
    // The speech model is downloaded only once asked: say yes.
    await sleep(500);
    if (await evaluate(`!!document.querySelector('${PA} [data-testid="speech-download"]')`)) {
      log(`${label}: the speech model's download is asked about; accepted`);
      await clickAt(`${PA} [data-testid="speech-download"] .btn-primary`);
    }
    // Its progress first: a result already on the card (lyrics looked up) is not this job's.
    await waitFor(`!!document.querySelector('${PA} [data-testid^="progress-"]') || !!document.querySelector('${error}')`, 30000, `${label} to start`).catch(() => null);
    await waitFor(`!!document.querySelector('${done}') || !!document.querySelector('${error}') || /No notes were found/.test(document.querySelector('${PA}').textContent)`,
      30 * 60 * 1000, label, async () => log(`${label}:`, await text(`${PA} [role="progressbar"]`)));
    const seconds = (performance.now() - t) / 1000;
    const failed = await evaluate(`document.querySelector('${error}')?.innerText ?? null`);
    check(!failed, `play along: ${label}`, failed ? failed : `${seconds.toFixed(1)} s (includes the model's first download)`);
    results.playalong[label] = Math.round(seconds * 10) / 10;
  };
  await job("Find the chords", '[data-testid="chord-strip"]', '[data-testid="error-chords"]', "the chords", "chords");
  await job("Build the guitar tab", '[data-testid="tab-strip"]', '[data-testid="error-tab_guitar"]', "the guitar tab", "tab");
  await job("Transcribe the singing", '[data-testid="lyrics-source"]', '[data-testid="error-lyrics"]', "the lyrics, transcribed", "chords");
  await shot("08-play-along.png");
} catch (err) {
  failures++;
  log(`FAIL ${err.message}`);
  await shot("99-failure.png").catch(() => {});
} finally {
  results.runs_made = made().map((name) => {
    let source = null;
    try {
      const track = JSON.parse(execFileSync("cmd", ["/c", "type", join(runsDir, name, "track.json")], { encoding: "utf8" }));
      source = track.file?.name ?? track.source_url ?? track.input ?? null;
    } catch {
      // no track.json (yet)
    }
    return { name, source };
  });
  results.weights = folderBytes(weightsDir);
  log(`new run folders (in the check's own data folder): ${results.runs_made.map((r) => `${r.name} from ${r.source}`).join("; ") || "none"}; weights downloaded: ${mb(results.weights)}`);
  writeFileSync(join(outDir, "results.json"), JSON.stringify(results, null, 2));
  await grabSetupLog().catch(() => {});
  if (lastSetupLog) writeFileSync(join(outDir, "setup-log.txt"), lastSetupLog);
  ws.close();
  spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  if (cleanup) {
    await sleep(2000); // let WebView2 let go of its folder
    for (const dir of [weightsDir, webviewDir, dataRoot]) {
      rmSync(dir, { recursive: true, force: true });
      log(`deleted ${dir}`);
    }
  }
  log(failures ? `${failures} check(s) failed` : "all checks passed");
  process.exit(failures ? 1 : 0);
}
