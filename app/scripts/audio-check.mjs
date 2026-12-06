// Renders the mix offline through the app's real mixer graph (an OfflineAudioContext at 44.1 and
// 48 kHz, from the start and after a seek to an odd time) and saves what came out, so
// scripts/audio-compare.py can compare it with the parts it was made from.
//
//   node scripts/audio-check.mjs --url <http://host:port/> --stems <url path of the parts folder>
//        --names bass,drums,... [--port 9222] [--seconds 12] --out <folder>
//
// The page must be a development build or a production build made with VITE_TEST_HOOKS=1
// (src/dev/audioCheck.ts), served together with the parts, in a Chromium browser (Edge)
// started with --remote-debugging-port.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback = null) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const port = Number(flag("--port", 9222));
const url = flag("--url");
const stemsPath = flag("--stems");
const names = (flag("--names") ?? "").split(",").filter(Boolean);
const seconds = Number(flag("--seconds", 12));
const out = flag("--out");
if (!url || !stemsPath || names.length === 0 || !out) {
  console.error("usage: node scripts/audio-check.mjs --url <page> --stems <url path> --names a,b,c --out <folder> [--port 9222] [--seconds 12]");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const { send, evaluate, waitFor, close } = await connect(port);
await send("Runtime.enable");
// Mark the page shown now, so the wait below cannot be answered by it before it goes.
await evaluate("window.__oldPage = true").catch(() => undefined);
await send("Page.navigate", { url });
await waitFor("!window.__oldPage && document.readyState === 'complete' && window.__toolshedAudioCheck", 30000);

const stems = names.map((n) => `${stemsPath.replace(/\/$/, "")}/${n}.wav`);
// At 0.4 the parts' sum stays under the limiter's threshold, so the mix must be their plain sum;
// the last case plays them as separated, where it may go over and the limiter rounds it off.
const cases = [
  { name: "44100-start", rate: 44100, gain: 0.4 },
  { name: "44100-seek", rate: 44100, gain: 0.4, seekTo: 7.123457 },
  { name: "48000-start", rate: 48000, gain: 0.4 },
  { name: "48000-seek", rate: 48000, gain: 0.4, seekTo: 7.123457 },
  { name: "44100-full", rate: 44100, gain: 1 },
];
const CHUNK = 1 << 20;
const summary = { url, stems: names, seconds, cases: [] };
for (const c of cases) {
  const req = { rate: c.rate, stems, seconds, seekTo: c.seekTo, gain: c.gain };
  // The samples stay in the page and come out in pieces: one message of several megabytes
  // closes the DevTools connection.
  const r = await evaluate(`window.__toolshedAudioCheck.renderMix(${JSON.stringify(req)}).then((r) => {
    window.__audioOut = r.channels;
    return { ...r, channels: r.channels.map((b) => b.length) };
  })`);
  for (let ch = 0; ch < r.channels.length; ch++) {
    let b64 = "";
    for (let at = 0; at < r.channels[ch]; at += CHUNK) b64 += await evaluate(`window.__audioOut[${ch}].slice(${at}, ${at + CHUNK})`);
    writeFileSync(join(out, `${c.name}.ch${ch}.f32`), Buffer.from(b64, "base64"));
  }
  const meta = { ...c, scheduled: r.scheduled, correctorInPath: r.correctorInPath, limiter: r.limiter, sampleRate: r.sampleRate, partFrames: r.partFrames };
  summary.cases.push(meta);
  console.log(JSON.stringify(meta));
}
writeFileSync(join(out, "cases.json"), JSON.stringify(summary, null, 2));
close();
