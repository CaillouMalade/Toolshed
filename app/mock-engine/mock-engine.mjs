#!/usr/bin/env node
// Mock of `music-encoder-engine` for developing and testing the app without
// Python, PyTorch or real music. It follows engine/CONTRACT.md (schema v1):
// same arguments, same --json event stream, same output layout, same
// result.json shape. It ignores the input's content and synthesises six
// "stems" from generated tones (an A minor loop at 120 BPM), so nothing
// copyrighted is ever produced. Output files are WAV, 44.1 kHz, stereo,
// 32-bit float, like the real engine.
//
// Usage: node mock-engine.mjs process <input-or-link> --out <dir> [--device d] [--model m] [--json]
//        node mock-engine.mjs models [--json]
//        node mock-engine.mjs resolve <link> [--json] [--no-thumbnails]
//        node mock-engine.mjs search [--json] [--limit n] [--no-thumbnails] [--] <words...>
//        node mock-engine.mjs version [--json]
//        node mock-engine.mjs rework <run folder> (--redo P --model M | --split P --model M |
//                                                  --bleed P --amount S | --undo | --reset) [--json]
//
// `rework` (engine/CONTRACT.md, "rework") follows the real rules (new files `stems/<p>.e<N>.wav`,
// `edits` with the stem list before each change, undo and reset, the parts' sum kept) with plain
// arithmetic instead of models: a redo keeps 80 % of the part, a split moves 40 % of the part to
// the specialist's target, a bleed setting moves up to 30 % between the part and the others.
//        node mock-engine.mjs chords|tab|drums|lyrics <run-dir> [...] [--json]   (play along: playalong.mjs)
//
// Links (engine/CONTRACT.md, "Links"): nothing is fetched and no network is used. `resolve`
// answers from invented metadata: a Deezer track link gets a "Matched on YouTube" answer with
// alternatives, a Deezer album or playlist a track list, any other http(s) link a plain track.
// Thumbnails are generated drawings. A link containing `mock-error=<reason>` (for example
// `https://www.youtube.com/watch?v=x&mock-error=private`) fails with that reason, in `resolve`
// and in `process`; Spotify and Apple Music links fail with `drm_site` as in the real engine.
// `search` answers with invented Deezer tracks (their links resolve like any Deezer track); a
// query containing "nothing" finds nothing, and one containing `mock-error=<reason>` fails.
//
// Models: `bs_roformer_sw` (the default, six stems) and `htdemucs_6s` (six stems; the
// default when the run is on the CPU, as in the real engine), `mock-duo` (two stems, to
// check that the model chosen in the app really reaches the engine) and `mock-dev`
// (marked development_only, to check that the app hides such models from users).
//
// Environment knobs (tests and manual checks):
//   MOCK_ENGINE_NO_MODELS set to 1: behave like an engine older than the `models` command (exit 2)
//   MOCK_ENGINE_NO_CUDA   set to 1: behave like a machine without CUDA (the default model
//                         becomes htdemucs_6s, `models` says why in `note`, and
//                         `--device cuda` fails with a `device` error)
//   MOCK_ENGINE_DOWNLOAD_MB  pretend the model's weights (that many MB) are downloaded first
//   MOCK_ENGINE_DURATION  track length in seconds (default 24)
//   MOCK_ENGINE_STEP_MS   delay between progress events (default 150)
//   MOCK_ENGINE_FAIL      stage name at which to fail with exit code 1 (e.g. "separate", or "fetch" for links)
//   MOCK_ENGINE_RESOLVE_MS   how long `resolve` takes (default 500)
//   MOCK_ENGINE_NO_RESOLVE   set to 1: behave like an engine older than `resolve` (exit 2)
//   MOCK_ENGINE_NO_SEARCH    set to 1: behave like an engine older than `search` (exit 2)
//   MOCK_ENGINE_CRASH     stage name at which to exit 3 without an error event
//   MOCK_ENGINE_AFTER_RESULT  "fail", "crash" or "hang" once result.json is saved (the real engine's
//                         chord step): exit 1 with an error event, exit 3 without, or wait to be stopped

import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import { playAlongCommand } from "./playalong.mjs";

const SR = 44100;
const BPM = 120;

// ---------- CLI ----------

function usage(msg) {
  process.stderr.write(`mock-engine: ${msg}\nusage: mock-engine process <input> --out <dir> [--device auto|cuda|cpu] [--model <name>] [--json]\n       mock-engine models [--json]\n`);
  process.exit(2);
}

// What `models --json` prints (engine/CONTRACT.md, "Listing the separators").
const SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"];
const DEFAULT_MODEL = "bs_roformer_sw";
const CPU_DEFAULT_MODEL = "htdemucs_6s";
const NO_CUDA = process.env.MOCK_ENGINE_NO_CUDA === "1";
/** Same rule as the real engine: the fast model when the run will be on the CPU. */
const defaultModel = (device) => (device === "cuda" || (device !== "cpu" && !NO_CUDA) ? DEFAULT_MODEL : CPU_DEFAULT_MODEL);
const MODELS = [
  { name: "bs_roformer_sw", sources: SIX, uses_accelerator: true, development_only: false, description: "", label: "BS-RoFormer SW (6 parts, best quality)", download_mb: 699, downloaded: true, licence: "Mock: generated tones, nothing is downloaded." },
  { name: "htdemucs_6s", sources: SIX, uses_accelerator: true, development_only: false, description: "", label: "HT Demucs (6 parts, fast)", download_mb: 55, licence: "Mock: generated tones, nothing is downloaded." },
  { name: "mock-duo", sources: ["vocals", "other"], uses_accelerator: false, development_only: false, description: "Two generated parts, to test choosing a model.", label: "Mock duo", download_mb: 43, licence: "Generated tones, no weights." },
  { name: "htdemucs_ft", sources: ["drums", "bass", "other", "vocals"], uses_accelerator: true, development_only: false, description: "", label: "HT Demucs fine-tuned (4 parts)", download_mb: 336, downloaded: false, licence: "Mock: generated tones, nothing is downloaded." },
  { name: "melband_guitar", sources: ["guitar", "other"], uses_accelerator: true, development_only: false, description: "", label: "Guitar only (guitar / everything else)", download_mb: 45, licence: "Mock: generated tones, nothing is downloaded." },
  { name: "mock-dev", sources: ["drums", "bass", "other"], uses_accelerator: false, development_only: true, description: "Development-only entry, hidden from users." },
];

function listModels(argv) {
  if (process.env.MOCK_ENGINE_NO_MODELS === "1") usage("argument command: invalid choice: 'models' (choose from 'process')");
  const unexpected = argv.find((a) => a !== "--json");
  if (unexpected) usage(`unexpected argument ${unexpected}`);
  // Default first, as in the real engine; `default` follows the machine.
  const chosen = defaultModel("auto");
  const models = MODELS.map((m) => ({ ...m, default: m.name === chosen })).sort((a, b) => Number(b.default) - Number(a.default));
  if (argv.includes("--json")) {
    const listing = { schema_version: 1, engine: { name: "music-encoder-engine-mock", version: "0.0.0" }, default: chosen, default_cpu: CPU_DEFAULT_MODEL, accelerator: NO_CUDA ? null : "cuda", models };
    if (chosen !== DEFAULT_MODEL) listing.note = "No CUDA graphics card was found, so the default is HT Demucs (6 parts, fast). (Mock engine.)";
    console.log(JSON.stringify(listing));
  } else {
    for (const m of models) console.log(`${m.name}${m.default ? " (default)" : ""}: ${m.sources.join(", ")}`);
  }
  process.exit(0);
}

// ---------- links (no network: invented answers) ----------

const LINK_ERRORS = {
  network: ["network", "No connection to www.youtube.com (the name could not be looked up). Check the internet connection."],
  private: ["source", "This video is private: only its owner can watch it, so it cannot be fetched."],
  unavailable: ["source", "This video or track is not available (it may have been removed)."],
  age_restricted: ["source", "This video is age-restricted: YouTube only plays it to signed-in adults, and the engine does not sign in."],
  geo_blocked: ["source", "This video is not available in your country."],
  login_required: ["source", "This site asked to sign in before it plays this, and the engine does not sign in."],
  drm_site: ["source", "Spotify streams are protected against copying (DRM), so they cannot be fetched. Paste a Deezer, YouTube, YouTube Music, SoundCloud or Bandcamp link instead."],
  unsupported: ["source", "This site is not supported: no audio was found at this link."],
  no_match: ["source", "No YouTube video matched Paper Lanterns - Sea Glass closely enough."],
  too_long: ["source", "This is 62 minutes long; links are limited to 30 minutes."],
  site_changed: ["source", "yt-dlp could not read this page. Sites change often: updating yt-dlp usually fixes this (in engine/: uv lock --upgrade-package yt-dlp --upgrade-package yt-dlp-ejs, then uv sync)."],
};
const FETCHER = { name: "yt-dlp", version: "0000.00.00 (mock)" };

const isLink = (t) => /^https?:\/\/\S+$/i.test(t.trim());

/** The reason a link should fail with, or null. */
function linkError(url) {
  const forced = /[?&#]mock-error=([a-z_]+)/.exec(url)?.[1];
  if (forced) return forced;
  if (/open\.spotify\.com|music\.apple\.com|tidal\.com/i.test(url)) return "drm_site";
  if (!isLink(url)) return "unsupported";
  return null;
}

/** A small drawing as a data: URI, so the app shows a thumbnail without any network. */
function thumb(seed, w = 320, h = 180) {
  const washes = ["#F9D0DC", "#FFD3BF", "#CFE5F7", "#CDEFD8", "#DED5F8", "#FFF0B3"];
  let x = 0;
  for (const ch of seed) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  const wash = washes[x % washes.length];
  const pts = Array.from({ length: 9 }, (_, i) => `${(i * w) / 8},${h / 2 + Math.sin(i + (x % 7)) * h * 0.22}`).join(" ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${wash}"/><polyline points="${pts}" fill="none" stroke="#4A4358" stroke-width="3" stroke-linecap="round"/><circle cx="${w * 0.78}" cy="${h * 0.3}" r="${h * 0.12}" fill="none" stroke="#4A4358" stroke-width="2.5"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function candidate(id, title, channel, duration, score, confidence, reasons, warnings, diff) {
  return { url: `https://www.youtube.com/watch?v=${id}`, title, channel, duration_s: duration, thumbnail_url: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    thumbnail_data: thumb(id), score, confidence, duration_diff_s: diff, reasons, warnings };
}

function resolveAnswer(url) {
  const deezer = /deezer\.(com|page\.link)/i.test(url) || /link\.deezer\.com/i.test(url);
  const collection = /deezer\.com\/(?:[a-z-]+\/)?(album|playlist)\/\d+/i.exec(url);
  if (collection) {
    const type = collection[1].toLowerCase();
    const titles = ["Harbour Lights", "Sea Glass", "Paper Boats", "Low Tide", "Lantern Song", "Night Ferry"];
    return { kind: "choose_track", source: { site: "deezer", name: "Deezer" },
      collection: { type, title: type === "album" ? "Harbour Lights" : "Evening walks", artist: "Paper Lanterns", page_url: url,
        thumbnail_url: "https://cdn-images.dzcdn.net/mock.jpg", thumbnail_data: thumb("album", 250, 250), total: titles.length,
        tracks: titles.map((t, i) => ({ index: i, title: t, artist: "Paper Lanterns", duration_s: 180 + 17 * i, url: `https://www.deezer.com/track/9000${i}` })) } };
  }
  if (deezer) {
    const best = candidate("mockTopic01", "Sea Glass", "Paper Lanterns - Topic", 214, 96.5, "high",
      ["same title", "same artist", "same length", "YouTube's official audio copy (Topic channel)"], [], 0);
    return { kind: "track", source: { site: "deezer", name: "Deezer" }, title: "Sea Glass", artist: "Paper Lanterns", duration_s: 214,
      thumbnail_url: "https://cdn-images.dzcdn.net/mock.jpg", thumbnail_data: thumb("cover", 250, 250), page_url: best.url,
      deezer: { id: 90001, title: "Sea Glass", title_short: "Sea Glass", title_version: "", artist: "Paper Lanterns", contributors: ["Paper Lanterns"],
        album: "Harbour Lights", duration_s: 214, isrc: "QZMOCK2600001", link: "https://www.deezer.com/track/90001", cover_url: "https://cdn-images.dzcdn.net/mock.jpg" },
      match: { site: "youtube", query: "Paper Lanterns - Sea Glass", best, alternatives: [
        candidate("mockVideo01", "Paper Lanterns - Sea Glass (Official Video)", "PaperLanternsVEVO", 231, 71.2, "low", ["same title", "same artist", "official video"], ["17 s longer"], 17),
        candidate("mockLyrics1", "Paper Lanterns - Sea Glass (Lyrics)", "Lyric Hub", 213, 77.4, "high", ["same title", "same artist", "same length"], [], 1),
        candidate("mockLive001", "Paper Lanterns - Sea Glass (Live at the Harbour Hall)", "Paper Lanterns", 262, 23.9, "low", ["same title", "same artist"], ["length differs by 48 s", "live version"], 48),
        candidate("mockCover01", "Sea Glass - Paper Lanterns (cover by Mia)", "Mia Sings", 205, 31.0, "low", ["same title", "same artist"], ["9 s shorter", "cover"], 9),
      ] } };
  }
  const site = /music\.youtube\.com/i.test(url) ? ["youtube_music", "YouTube Music"] : /youtu\.?be/i.test(url) ? ["youtube", "YouTube"]
    : /soundcloud\.com/i.test(url) ? ["soundcloud", "SoundCloud"] : /bandcamp\.com/i.test(url) ? ["bandcamp", "Bandcamp"] : ["other", "Generic"];
  return { kind: "track", source: { site: site[0], name: site[1] }, title: "Night Drive (Official Audio)", artist: "Kite Harbour", duration_s: 187,
    thumbnail_url: "https://i.ytimg.com/vi/mock/mqdefault.jpg", thumbnail_data: thumb(url), page_url: url, uploader: "Kite Harbour" };
}

async function resolveCommand(argv) {
  if (process.env.MOCK_ENGINE_NO_RESOLVE === "1") usage("argument command: invalid choice: 'resolve' (choose from 'process', 'models')");
  const link = argv.find((a) => !a.startsWith("--"));
  if (!link) usage("missing <link>");
  const json = argv.includes("--json");
  await new Promise((r) => setTimeout(r, Math.max(0, Number(process.env.MOCK_ENGINE_RESOLVE_MS ?? 500))));
  const reason = linkError(link);
  let out;
  if (reason) {
    const [error_type, message] = LINK_ERRORS[reason] ?? LINK_ERRORS.site_changed;
    out = { schema_version: 1, ok: false, error_type, reason, message, fetcher: FETCHER };
  } else {
    out = { schema_version: 1, ok: true, input_url: link.trim(), ...resolveAnswer(link.trim()), fetcher: FETCHER };
    if (argv.includes("--no-thumbnails")) {
      const strip = (o) => { if (o && typeof o === "object") { delete o.thumbnail_data; Object.values(o).forEach(strip); } };
      strip(out);
    }
  }
  if (json) console.log(JSON.stringify(out));
  else console.log(out.ok ? `${out.artist ?? ""} - ${out.title ?? out.collection?.title} (mock)` : `error (${out.reason}): ${out.message}`);
  process.exit(out.ok ? 0 : 1);
}

const SEARCH_TRACKS = [
  ["Sea Glass", "Paper Lanterns", "Harbour Lights", 214],
  ["Sea Glass (Live)", "Paper Lanterns", "Live at the Harbour Hall", 262],
  ["Paper Boats", "Paper Lanterns", "Harbour Lights", 197],
  ["Sea Glass", "Mia Sings", "Covers, Vol. 2", 205],
  ["Low Tide", "Kite Harbour", "Night Drive", 231],
  ["Lantern Song", "The Quiet Pines", "Lantern Song", 178],
];

async function searchCommand(argv) {
  if (process.env.MOCK_ENGINE_NO_SEARCH === "1") usage("argument command: invalid choice: 'search' (choose from 'process', 'models', 'resolve', 'version')");
  const words = [];
  let limit = 10;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { words.push(...argv.slice(i + 1)); break; }
    if (a === "--limit") limit = Number(argv[++i]);
    else if (!a.startsWith("--")) words.push(a);
  }
  const query = words.join(" ").split(/\s+/).filter(Boolean).join(" ");
  await new Promise((r) => setTimeout(r, Math.max(0, Number(process.env.MOCK_ENGINE_RESOLVE_MS ?? 500))));
  const forced = /mock-error=([a-z_]+)/.exec(query)?.[1];
  let out;
  if (!query) out = { schema_version: 1, ok: false, error_type: "source", reason: "unsupported", message: "Type an artist or a song title to search.", fetcher: FETCHER };
  else if (forced) {
    const [error_type, message] = LINK_ERRORS[forced] ?? LINK_ERRORS.site_changed;
    out = { schema_version: 1, ok: false, error_type, reason: forced, message, fetcher: FETCHER };
  } else {
    const found = /nothing/i.test(query) ? [] : SEARCH_TRACKS.slice(0, Math.max(1, Math.min(25, limit)));
    out = { schema_version: 1, ok: true, kind: "search", query, source: { site: "deezer", name: "Deezer" }, total: found.length,
      results: found.map(([title, artist, album, duration], i) => ({ index: i, title, artist, album, duration_s: duration,
        url: `https://www.deezer.com/track/9100${i}`, thumbnail_url: "https://cdn-images.dzcdn.net/mock.jpg",
        ...(argv.includes("--no-thumbnails") ? {} : { thumbnail_data: thumb(album, 120, 120) }) })) };
  }
  if (argv.includes("--json")) console.log(JSON.stringify(out));
  else console.log(out.ok ? out.results.map((r) => `${r.artist} - ${r.title}`).join("\n") : `error (${out.reason}): ${out.message}`);
  process.exit(out.ok ? 0 : 1);
}

function parseArgs(argv) {
  if (argv[0] === "models") listModels(argv.slice(1));
  if (argv[0] === "version") {
    console.log(JSON.stringify({ schema_version: 1, engine: { name: "music-encoder-engine-mock", version: "0.0.0" }, python: null,
      yt_dlp: { version: FETCHER.version, ejs_version: null, js_runtimes: [], update: "(mock engine: nothing to update)" } }));
    process.exit(0);
  }
  if (argv[0] === "resolve") return { resolve: argv.slice(1) };
  if (argv[0] === "search") return { search: argv.slice(1) };
  if (argv[0] === "rework") return parseRework(argv.slice(1));
  if (["chords", "tab", "drums", "lyrics"].includes(argv[0])) return { playAlong: argv };
  if (argv[0] !== "process") usage("expected the 'process' or 'models' command");
  const opts = { input: null, out: null, device: "auto", model: null, json: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--device") opts.device = argv[++i];
    else if (a === "--model") opts.model = argv[++i];
    else if (a.startsWith("--")) usage(`unknown option ${a}`);
    else if (opts.input === null) opts.input = a;
    else usage(`unexpected argument ${a}`);
  }
  if (!opts.input) usage("missing <input>");
  if (!opts.out) usage("missing --out <dir>");
  if (!["auto", "cuda", "cpu"].includes(opts.device)) usage(`bad --device ${opts.device}`);
  opts.modelGiven = opts.model !== null;
  opts.model ??= defaultModel(opts.device);
  if (!MODELS.some((m) => m.name === opts.model)) {
    usage(`argument --model: invalid choice: '${opts.model}' (choose from ${MODELS.map((m) => `'${m.name}'`).join(", ")})`);
  }
  return opts;
}

function parseRework(argv) {
  const o = { rework: true, run: null, action: null, part: null, model: null, amount: null, json: false, device: "auto" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (["--redo", "--split", "--bleed"].includes(a)) { if (o.action) usage("one action at a time"); o.action = a.slice(2); o.part = argv[++i]; }
    else if (a === "--undo" || a === "--reset") { if (o.action) usage("one action at a time"); o.action = a.slice(2); }
    else if (a === "--model") o.model = argv[++i];
    else if (a === "--amount") o.amount = Number(argv[++i]);
    else if (a === "--device") o.device = argv[++i];
    else if (a.startsWith("--")) usage(`unknown option ${a}`);
    else if (o.run === null) o.run = a;
    else usage(`unexpected argument ${a}`);
  }
  if (!o.run || !o.action) usage("rework needs a run folder and one action");
  if ((o.action === "redo" || o.action === "split") && !o.model) usage(`--${o.action} needs --model`);
  if (o.model && !MODELS.some((m) => m.name === o.model)) usage(`argument --model: invalid choice: '${o.model}'`);
  if (o.action === "bleed" && !(o.amount >= -1 && o.amount <= 1)) usage("--bleed needs --amount between -1 and 1");
  return o;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.resolve) await resolveCommand(opts.resolve);
if (opts.search) await searchCommand(opts.search);
if (opts.playAlong) await playAlongCommand(opts.playAlong);
// The device a real engine would report: the graphics card unless told otherwise or absent.
const usesAccelerator = opts.rework ? true : MODELS.find((m) => m.name === opts.model).uses_accelerator;
const runDevice = usesAccelerator && (opts.device === "cuda" || (opts.device === "auto" && !NO_CUDA)) ? "cuda" : "cpu";
const downloadMb = Math.max(0, Number(process.env.MOCK_ENGINE_DOWNLOAD_MB ?? 0));
const duration = Math.max(2, Number(process.env.MOCK_ENGINE_DURATION ?? 24));
const stepMs = Math.max(0, Number(process.env.MOCK_ENGINE_STEP_MS ?? 150));
const failAt = process.env.MOCK_ENGINE_FAIL ?? "";
const crashAt = process.env.MOCK_ENGINE_CRASH ?? "";
const t0 = Date.now();

let lastPercent = 0;
function emit(event, stage, percent, message, extra = {}) {
  lastPercent = Math.max(lastPercent, percent);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ event, stage, percent: lastPercent, message, ...extra }) + "\n");
  } else {
    process.stdout.write(`[${String(Math.round(lastPercent)).padStart(3)}%] ${stage}: ${message}\n`);
  }
}

function checkpoint(stage, percent) {
  if (crashAt === stage) {
    process.stderr.write(`mock-engine: simulated crash in ${stage}\n`);
    process.exit(3);
  }
  if (failAt === stage) {
    process.stderr.write(`mock-engine: simulated failure in ${stage}\nTraceback (most recent call last):\n  (mock)\n`);
    emit("error", stage, percent, `Simulated failure during ${stage}`, { error_type: stage === "decode" ? "decode" : "internal" });
    process.exit(1);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- synthesis ----------

// Deterministic PRNG so the stems are identical run to run.
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const beat = 60 / BPM;
const bar = beat * 4;
// Am - F - C - G, one bar each.
const CHORDS = [
  [57, 60, 64],
  [53, 57, 60],
  [48, 52, 55],
  [55, 59, 62],
];
const chordAt = (t) => CHORDS[Math.floor(t / bar) % CHORDS.length];

function makeStem(fn) {
  const n = Math.round(duration * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  fn(L, R, n);
  return [L, R];
}

function synthDrums(L, R, n) {
  const rnd = prng(7);
  const eighth = beat / 2;
  for (let k = 0; k * eighth < duration; k++) {
    const start = Math.round(k * eighth * SR);
    const beatIdx = k / 2;
    const isBeat = k % 2 === 0;
    const kick = isBeat && (beatIdx % 4 === 0 || beatIdx % 4 === 2);
    const snare = isBeat && (beatIdx % 4 === 1 || beatIdx % 4 === 3);
    const len = Math.round(0.25 * SR);
    for (let i = 0; i < len && start + i < n; i++) {
      const t = i / SR;
      let v = 0;
      if (kick) v += 0.9 * Math.sin(2 * Math.PI * (50 + 80 * Math.exp(-t * 30)) * t) * Math.exp(-t * 12);
      if (snare) v += 0.45 * (rnd() * 2 - 1) * Math.exp(-t * 18);
      v += 0.12 * (rnd() * 2 - 1) * Math.exp(-t * 90); // hi-hat on every eighth
      L[start + i] += v * 0.9;
      R[start + i] += v;
    }
  }
}

function synthBass(L, R, n) {
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const root = midiHz(chordAt(t)[0] - 24);
    const inBeat = (t % beat) / beat;
    const env = Math.exp(-inBeat * 2.5);
    const v = 0.5 * env * (Math.sin(2 * Math.PI * root * t) + 0.3 * Math.sin(4 * Math.PI * root * t));
    L[i] = v;
    R[i] = v;
  }
}

function synthGuitar(L, R, n) {
  const sixteenth = beat / 2;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const k = Math.floor(t / sixteenth);
    const chord = chordAt(t);
    const note = chord[k % 3] + 12 * (k % 4 === 3 ? 1 : 0);
    const f = midiHz(note);
    const tt = t - k * sixteenth;
    const env = Math.exp(-tt * 9);
    // A few harmonics with falling brightness: a plucked-string-like tone.
    let v = 0;
    for (let h = 1; h <= 5; h++) v += Math.sin(2 * Math.PI * f * h * t) / (h * h);
    L[i] = 0.28 * env * v;
    R[i] = 0.18 * env * v;
  }
}

function synthVocals(L, R, n) {
  // A sung-like line (sine + vibrato), only in some sections so active_ranges is interesting.
  const melody = [69, 72, 71, 67, 69, 64, 67, 69];
  const sections = [
    [bar * 2, bar * 6],
    [bar * 8, duration - bar],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const on = sections.some(([a, b]) => t >= a && t < b);
    if (!on) continue;
    const f = midiHz(melody[Math.floor(t / (beat * 2)) % melody.length]) * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * t));
    const v = 0.3 * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t));
    L[i] = v;
    R[i] = v;
  }
}

function synthOther(L, R, n) {
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v = 0;
    for (const m of chordAt(t)) v += Math.sin(2 * Math.PI * midiHz(m) * t);
    L[i] = 0.06 * v;
    R[i] = 0.07 * v;
  }
}

function synthSilence() {
  // "piano": present in the separator's output but judged absent, like the real engine does.
}

// htdemucs_6s source order.
const ALL_SOURCES = [
  ["drums", synthDrums],
  ["bass", synthBass],
  ["other", synthOther],
  ["vocals", synthVocals],
  ["guitar", synthGuitar],
  ["piano", synthSilence],
];
// The chosen model decides which stems are written, in the order it lists them.
const SOURCES = (MODELS.find((m) => m.name === opts.model)?.sources ?? []).map((name) => ALL_SOURCES.find(([n]) => n === name));

// ---------- analysis (simple versions of what the engine reports) ----------

function energy([L, R]) {
  let e = 0;
  for (let i = 0; i < L.length; i++) e += L[i] * L[i] + R[i] * R[i];
  return e;
}

function rmsDbfs(stem) {
  const ms = energy(stem) / (2 * stem[0].length);
  return ms <= 1e-12 ? -120 : 10 * Math.log10(ms);
}

function activeRanges([L, R], thresholdDb = -45, win = 0.5) {
  const w = Math.round(win * SR);
  const ranges = [];
  let start = null;
  for (let s = 0; s < L.length; s += w) {
    let e = 0;
    const end = Math.min(L.length, s + w);
    for (let i = s; i < end; i++) e += L[i] * L[i] + R[i] * R[i];
    const db = 10 * Math.log10(e / (2 * (end - s)) + 1e-12);
    const t = s / SR;
    if (db > thresholdDb && start === null) start = t;
    if (db <= thresholdDb && start !== null) {
      ranges.push([round(start, 2), round(t, 2)]);
      start = null;
    }
  }
  if (start !== null) ranges.push([round(start, 2), round(L.length / SR, 2)]);
  return ranges;
}

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

// ---------- WAV writer: 32-bit IEEE float, stereo ----------

function wavFloat32([L, R]) {
  const frames = L.length;
  const dataBytes = frames * 2 * 4;
  const header = 12 + 26 + 12 + 8; // RIFF + fmt(18) + fact + data header
  const buf = Buffer.alloc(header + dataBytes);
  let o = 0;
  const str = (s) => { buf.write(s, o, "ascii"); o += 4; };
  const u32 = (v) => { buf.writeUInt32LE(v, o); o += 4; };
  const u16 = (v) => { buf.writeUInt16LE(v, o); o += 2; };
  str("RIFF"); u32(buf.length - 8); str("WAVE");
  str("fmt "); u32(18); u16(3 /* WAVE_FORMAT_IEEE_FLOAT */); u16(2); u32(SR); u32(SR * 8); u16(8); u16(32); u16(0);
  str("fact"); u32(4); u32(frames);
  str("data"); u32(dataBytes);
  for (let i = 0; i < frames; i++) {
    buf.writeFloatLE(L[i], o); o += 4;
    buf.writeFloatLE(R[i], o); o += 4;
  }
  return buf;
}

// ---------- run ----------

async function main() {
  const link = isLink(opts.input) ? opts.input.trim() : null;
  const input = link ?? resolve(opts.input);
  const out = resolve(opts.out);
  emit("progress", "start", 0, "Arguments accepted (mock engine)");
  if (!opts.modelGiven && opts.model !== DEFAULT_MODEL) {
    emit("progress", "start", 0, `No CUDA graphics card for this run: using ${opts.model}, because ${DEFAULT_MODEL} is very slow on a processor`);
  }
  checkpoint("start", 0);

  const timings = {};
  let linkInfo = null;
  if (link) {
    // The fetch stage of a link (0 to 4 %); nothing is downloaded, the tones are generated as for a file.
    const t = Date.now();
    const answer = linkError(link) ? null : resolveAnswer(link);
    emit("progress", "fetch", 0, /deezer/i.test(link) ? "Reading the track's details from Deezer" : "Reading the page (mock)");
    await sleep(stepMs);
    const reason = linkError(link) ?? (failAt === "fetch" ? "private" : answer?.kind === "choose_track" ? "collection" : null);
    if (reason) {
      const [error_type, message] = reason === "collection" ? ["source", "This Deezer link is an album: choose one track first."] : (LINK_ERRORS[reason] ?? LINK_ERRORS.site_changed);
      process.stderr.write(`mock-engine: simulated fetch failure (${reason})\n`);
      emit("error", "fetch", lastPercent, message, { error_type, reason });
      process.exit(1);
    }
    if (answer.match) emit("progress", "fetch", 0.2, `Matched on YouTube: ${answer.match.best.title} (${answer.match.best.channel})`);
    for (let step = 1; step <= 4; step++) {
      await sleep(stepMs);
      emit("progress", "fetch", 0.2 + 0.95 * step, `Downloading audio: ${(0.98 * step).toFixed(1)} of 3.9 MB`);
    }
    emit("progress", "fetch", 4, "Fetched 3.9 MB of audio (mock: nothing was downloaded)");
    timings.fetch_s = (Date.now() - t) / 1000;
    linkInfo = { url: link, page_url: answer.page_url, site: answer.match ? "youtube" : answer.source.site, title: answer.match?.best.title ?? answer.title,
      artist: answer.match?.best.channel ?? answer.artist, duration_s: duration, format: "251", audio_codec: "opus", fetcher: FETCHER, fetch_s: timings.fetch_s,
      ...(answer.deezer ? { matched_from: { site: "deezer", deezer: answer.deezer, confidence: answer.match.best.confidence } } : {}) };
  } else if (!existsSync(input) || !statSync(input).isFile()) {
    process.stderr.write(`mock-engine: input not found: ${input}\n`);
    emit("error", "decode", 0, `Input file not found: ${input}`, { error_type: "input" });
    process.exit(1);
  }

  let t = Date.now();
  emit("progress", "decode", Math.max(lastPercent, 1), "Decoding input (mock: content ignored)");
  await sleep(stepMs);
  checkpoint("decode", 3);
  emit("progress", "decode", 5, `Decoded ${duration.toFixed(1)} s of audio`, { duration_s: duration });
  timings.decode_s = (Date.now() - t) / 1000;

  t = Date.now();
  emit("progress", "load_model", 5, `Loading separator ${opts.model} (mock)`);
  if (opts.device === "cuda" && NO_CUDA) {
    process.stderr.write("mock-engine: no CUDA device\n");
    emit("error", "load_model", 5, "--device cuda was requested but CUDA is not available", { error_type: "device" });
    process.exit(1);
  }
  // A first run of the real engine downloads the weights here, one message per step.
  for (let step = 1; downloadMb > 0 && step <= 4; step++) {
    await sleep(stepMs);
    emit("progress", "load_model", 5 + step, `Downloading ${opts.model}.ckpt: ${Math.round((downloadMb * step) / 4)} of ${Math.round(downloadMb)} MB`);
  }
  await sleep(stepMs);
  checkpoint("load_model", 7);
  emit("progress", "load_model", 10, `Separator ready on ${runDevice} (mock)`);
  timings.load_model_s = (Date.now() - t) / 1000;

  t = Date.now();
  const stems = [];
  const chunks = 8;
  for (let c = 0; c < chunks; c++) {
    await sleep(stepMs);
    if (c === 3) checkpoint("separate", 10 + (75 * c) / chunks);
    emit("progress", "separate", 10 + (75 * (c + 1)) / chunks, `Separated chunk ${c + 1}/${chunks}`);
  }
  for (const [name, fn] of SOURCES) stems.push({ name, data: makeStem(fn) });
  timings.separate_s = (Date.now() - t) / 1000;

  t = Date.now();
  mkdirSync(join(out, "stems"), { recursive: true });
  for (let i = 0; i < stems.length; i++) {
    checkpoint("write", 85);
    writeFileSync(join(out, "stems", `${stems[i].name}.wav`), wavFloat32(stems[i].data));
    emit("progress", "write", 85 + (5 * (i + 1)) / stems.length, `Wrote ${stems[i].name}.wav`);
  }
  timings.write_s = (Date.now() - t) / 1000;

  t = Date.now();
  emit("progress", "describe", 90, "Measuring tempo, key and loudness (mock)");
  await sleep(stepMs);
  checkpoint("describe", 95);
  const energies = stems.map((s) => energy(s.data));
  const total = energies.reduce((a, b) => a + b, 0) || 1;
  const stemInfos = stems.map((s, i) => {
    const ranges = activeRanges(s.data);
    const active = ranges.reduce((a, [x, y]) => a + (y - x), 0);
    return {
      name: s.name,
      path: `stems/${s.name}.wav`,
      present: energies[i] / total > 0.01 && ranges.length > 0,
      energy_share: round(energies[i] / total, 3),
      rms_dbfs: round(rmsDbfs(s.data), 1),
      active_seconds: round(active, 2),
      active_ranges: ranges,
    };
  });
  // Mix: sum of stems (the real engine measures the decoded input instead).
  const n = stems[0].data[0].length;
  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  let peak = 0;
  for (const s of stems) for (let i = 0; i < n; i++) { mixL[i] += s.data[0][i]; mixR[i] += s.data[1][i]; }
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(mixL[i]), Math.abs(mixR[i]));
  // Not real BS.1770 loudness (no K-weighting or gating): an RMS stand-in, good enough for a mock.
  const loudness = round(rmsDbfs([mixL, mixR]) - 0.691, 1);
  const present = stemInfos.filter((s) => s.present);
  const absent = stemInfos.filter((s) => !s.present);
  const mm = Math.floor(duration / 60);
  const ss = String(Math.floor(duration % 60)).padStart(2, "0");
  const summary =
    `${mm}:${ss} long, about ${BPM} BPM, probably A minor. Loudness ${loudness} LUFS. ` +
    `Parts detected: ${present.map((s) => `${s.name} (${Math.round(s.energy_share * 100)}% of the energy)`).join(", ")}. ` +
    (absent.length ? `Not detected: ${absent.map((s) => s.name).join(", ")}. ` : "") +
    `(Mock engine: generated test tones, not your file.)`;
  timings.describe_s = (Date.now() - t) / 1000;
  timings.total_s = (Date.now() - t0) / 1000;

  const result = {
    schema_version: 1,
    engine: { name: "music-encoder-engine-mock", version: "0.0.0" },
    input: { path: input, container: "mock", audio_codec: "mock", original_sample_rate: SR, original_channels: 2, ...(linkInfo ? { link: linkInfo } : {}) },
    audio: { sample_rate: SR, channels: 2, sample_format: "float32", duration_s: round(n / SR, 3), num_samples: n },
    separator: {
      name: opts.model,
      device: runDevice,
      segment_s: 7.8,
      overlap: 0.25,
      batch_size: 1,
      // Model-specific settings differ, as in the real engine: band-split models report a
      // precision and no shifts.
      ...(opts.model === DEFAULT_MODEL ? { shifts: null, precision: runDevice === "cuda" ? "fp16" : "fp32" } : { shifts: 0 }),
      sources: SOURCES.map(([name]) => name),
    },
    stems: stemInfos,
    description: {
      duration_s: round(n / SR, 3),
      sample_rate: SR,
      tempo_bpm: BPM,
      beat_count: Math.floor(duration / beat),
      // Since engine 0.3.0: the beat times (the metronome's clicks) and what the key came from.
      beats: Array.from({ length: Math.floor(duration / beat) }, (_, i) => round(i * beat, 3)),
      key_source: "pitched_parts",
      // Since engine 0.3.2: the time signature (null when the engine cannot tell).
      meter: { beats_per_bar: 4, label: "4/4", confidence: 0.82, first_downbeat_s: 0 },
      key: {
        tonic: "A",
        mode: "minor",
        label: "A minor",
        correlation: 0.81,
        confidence: 0.07,
        runner_up: { label: "C major", correlation: 0.74 },
      },
      loudness_lufs: loudness,
      peak_dbfs: round(20 * Math.log10(peak || 1e-6), 1),
      summary,
    },
    timings,
    resources: { peak_vram_mb: null },
  };
  // The decoded original, kept next to the parts (here the parts' sum).
  writeFileSync(join(out, "mix.wav"), wavFloat32([mixL, mixR]));
  result.mix = { path: "mix.wav" };
  const resultPath = join(out, "result.json");
  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  emit("progress", "describe", 98, "Finding the chords");
  const after = process.env.MOCK_ENGINE_AFTER_RESULT ?? "";
  if (after === "crash") process.exit(3);
  if (after === "fail") {
    emit("error", "describe", 98, "Simulated failure after the result", { error_type: "internal" });
    process.exit(1);
  }
  if (after === "hang") await sleep(60_000);
  emit("progress", "describe", 99, "Description written");
  emit("done", "done", 100, `Finished in ${timings.total_s.toFixed(1)} s`, { result_path: resultPath });
}

// ---------- rework ----------

/** Read a 32-bit float stereo WAV (the layout this mock and the real engine write). */
function readWav(path) {
  const buf = readFileSync(path);
  let o = 12;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "data") {
      const frames = Math.floor(size / 8);
      const L = new Float32Array(frames);
      const R = new Float32Array(frames);
      for (let i = 0; i < frames; i++) { L[i] = buf.readFloatLE(o + 8 + i * 8); R[i] = buf.readFloatLE(o + 12 + i * 8); }
      return [L, R];
    }
    o += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${path}`);
}

function describeStem(name, path, data, total) {
  const ranges = activeRanges(data);
  const e = energy(data);
  return { name, path, present: e / (total || 1) > 0.01 && ranges.length > 0, energy_share: round(e / (total || 1), 3),
    rms_dbfs: round(rmsDbfs(data), 1), active_seconds: round(ranges.reduce((a, [x, y]) => a + (y - x), 0), 2), active_ranges: ranges };
}

/** Move `fraction` of `from` into `to` (both [L, R]), in place: the sum stays the same. */
function move(from, to, fraction) {
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < from[ch].length; i++) { const v = from[ch][i] * fraction; from[ch][i] -= v; to[ch][i] += v; }
}

async function reworkCommand(o) {
  const fail = (message, error_type = "input", stage = "start") => {
    process.stderr.write(`mock-engine: ${message}\n`);
    emit("error", stage, lastPercent, message, { error_type });
    process.exit(1);
  };
  const run = resolve(o.run);
  const resultPath = join(run, "result.json");
  if (!existsSync(resultPath)) fail(`no result.json in ${run}: not a finished run`);
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  const edits = result.edits ?? [];
  emit("progress", "start", 0, `Changing the parts of ${run} (mock engine)`);
  checkpoint("start", 0);
  const finish = () => {
    result.edits = edits;
    writeFileSync(resultPath + ".tmp", JSON.stringify(result, null, 2));
    renameSync(resultPath + ".tmp", resultPath);
    const keep = new Set([...result.stems.map((s) => s.path), ...edits.flatMap((e) => e.previous_stems.map((s) => s.path))]);
    for (const f of readdirSync(join(run, "stems"))) if (/\.e\d+\.wav$/.test(f) && !keep.has(`stems/${f}`)) unlinkSync(join(run, "stems", f));
    emit("progress", "describe", 99, "Parts measured");
    emit("done", "done", 100, "Finished (mock engine)", { result_path: resultPath });
    process.exit(0);
  };
  if (o.action === "undo" || o.action === "reset") {
    if (!edits.length) fail("nothing to undo: these are the parts as first separated");
    result.stems = (o.action === "reset" ? edits[0] : edits[edits.length - 1]).previous_stems;
    edits.splice(o.action === "reset" ? 0 : edits.length - 1);
    finish();
  }
  const names = result.stems.map((s) => s.name);
  if (!names.includes(o.part)) fail(`this track has no part called '${o.part}' (it has: ${names.join(", ")})`);
  if (o.action === "bleed" && edits.at(-1)?.action === "bleed" && edits.at(-1)?.part === o.part) result.stems = edits.pop().previous_stems;
  if (o.action === "bleed" && o.amount === 0) finish();
  const previous = result.stems.map((s) => ({ ...s }));
  const parts = new Map(result.stems.map((s) => [s.name, readWav(join(run, s.path))]));
  emit("progress", "decode", 5, "Read the parts");
  const target = parts.get(o.part);
  const others = names.filter((n) => n !== o.part);
  const changed = new Set();
  let model = null;
  if (o.action === "bleed") {
    const into = others.includes("other") ? "other" : others[0];
    if (o.amount < 0) move(target, parts.get(into), -o.amount * 0.3);
    else move(parts.get(into), target, o.amount * 0.3);
    changed.add(o.part).add(into);
  } else {
    model = o.model;
    emit("progress", "load_model", 5, `Loading ${model} (mock)`);
    for (let step = 1; downloadMb > 0 && step <= 4; step++) {
      await sleep(stepMs);
      emit("progress", "load_model", 5 + step, `Downloading ${model}.ckpt: ${Math.round((downloadMb * step) / 4)} of ${Math.round(downloadMb)} MB`);
    }
    checkpoint("load_model", 7);
    const sources = MODELS.find((m) => m.name === model).sources;
    for (let c = 1; c <= 4; c++) {
      await sleep(stepMs);
      if (c === 2) checkpoint("separate", 30);
      emit("progress", "separate", 10 + 75 * (c / 4), `Separating (mock): chunk ${c}/4`);
    }
    if (o.action === "redo") {
      if (!sources.includes(o.part)) fail(`${model} has no ${o.part} part (it outputs: ${sources.join(", ")})`, "input", "separate");
      move(target, parts.get(others.includes("other") ? "other" : others[0]), 0.2);
      changed.add(o.part).add(others.includes("other") ? "other" : others[0]);
    } else {
      // As the engine (rework.py split_targets): a whole-track model moves only the parts the run lacks.
      const found = sources.filter((x) => x !== "other" && x !== o.part && (sources.length <= 2 || !parts.has(x)));
      if (!found.length) fail(`the model found nothing to move out of ${o.part}`, "input", "separate");
      for (const name of found) {
        if (!parts.has(name)) { parts.set(name, [new Float32Array(target[0].length), new Float32Array(target[0].length)]); result.stems.push({ name, path: "" }); }
        move(target, parts.get(name), 0.4 / found.length);
        changed.add(name);
      }
      changed.add(o.part);
    }
  }
  const id = Math.max(0, ...edits.map((e) => e.id), ...readdirSync(join(run, "stems")).map((f) => Number(/\.e(\d+)\.wav$/.exec(f)?.[1] ?? 0))) + 1;
  const files = [];
  for (const name of changed) {
    checkpoint("write", 85);
    const rel = `stems/${name}.e${id}.wav`;
    writeFileSync(join(run, rel), wavFloat32(parts.get(name)));
    files.push(rel);
    result.stems.find((s) => s.name === name).path = rel;
    emit("progress", "write", 88, `Wrote ${rel}`);
  }
  emit("progress", "describe", 90, "Measuring the parts (mock)");
  const total = [...parts.values()].reduce((a, d) => a + energy(d), 0);
  result.stems = result.stems.map((s) => describeStem(s.name, s.path, parts.get(s.name), total));
  const words = o.part === "other" ? "the rest" : `the ${o.part}`;
  const label = o.action === "bleed" ? `${words[0].toUpperCase()}${words.slice(1)}: ${o.amount < 0 ? "less bleed" : "more complete"} (${Math.round(Math.abs(o.amount) * 100)}%)`
    : o.action === "redo" ? `${words[0].toUpperCase()}${words.slice(1)} redone with ${model}` : `Parts found in ${words} with ${model}`;
  edits.push({ id, action: o.action, part: o.part, model, amount: o.action === "bleed" ? o.amount : null, label, changed: [...changed], files,
    seconds: (Date.now() - t0) / 1000, previous_stems: previous });
  finish();
}

// `rework` exits when it is done; it runs here, once everything above is defined.
if (opts.rework) await reworkCommand(opts);

main().catch((err) => {
  process.stderr.write(`mock-engine: ${err?.stack ?? err}\n`);
  emit("error", "done", lastPercent, `Internal error: ${err?.message ?? err}`, { error_type: "internal" });
  process.exit(1);
});
