#!/usr/bin/env node
// Mock of `music-encoder-engine` for developing and testing the app without
// Python, PyTorch or real music. It follows engine/CONTRACT.md (schema v1):
// same arguments, same --json event stream, same output layout, same
// result.json shape. It ignores the input's content and synthesises six
// "stems" from generated tones (an A minor loop at 120 BPM), so nothing
// copyrighted is ever produced. Output files are WAV, 44.1 kHz, stereo,
// 32-bit float, like the real engine.
//
// Usage: node mock-engine.mjs process <input> --out <dir> [--device d] [--model m] [--json]
//        node mock-engine.mjs models [--json]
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
//   MOCK_ENGINE_FAIL      stage name at which to fail with exit code 1 (e.g. "separate")
//   MOCK_ENGINE_CRASH     stage name at which to exit 3 without an error event

import { mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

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
  { name: "bs_roformer_sw", sources: SIX, uses_accelerator: true, development_only: false, description: "", label: "BS-RoFormer SW (6 stems, best quality)", download_mb: 699, licence: "Mock: generated tones, nothing is downloaded." },
  { name: "htdemucs_6s", sources: SIX, uses_accelerator: true, development_only: false, description: "", label: "HT Demucs (6 stems, fast)", download_mb: 55, licence: "Mock: generated tones, nothing is downloaded." },
  { name: "mock-duo", sources: ["vocals", "other"], uses_accelerator: false, development_only: false, description: "Two generated parts, to test choosing a model.", label: "Mock duo", download_mb: 43, licence: "Generated tones, no weights." },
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
    if (chosen !== DEFAULT_MODEL) listing.note = "No CUDA graphics card was found, so the default is HT Demucs (6 stems, fast). (Mock engine.)";
    console.log(JSON.stringify(listing));
  } else {
    for (const m of models) console.log(`${m.name}${m.default ? " (default)" : ""}: ${m.sources.join(", ")}`);
  }
  process.exit(0);
}

function parseArgs(argv) {
  if (argv[0] === "models") listModels(argv.slice(1));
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

const opts = parseArgs(process.argv.slice(2));
// The device a real engine would report: the graphics card unless told otherwise or absent.
const usesAccelerator = MODELS.find((m) => m.name === opts.model).uses_accelerator;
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
const SOURCES = MODELS.find((m) => m.name === opts.model).sources.map((name) => ALL_SOURCES.find(([n]) => n === name));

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
  const input = resolve(opts.input);
  const out = resolve(opts.out);
  emit("progress", "start", 0, "Arguments accepted (mock engine)");
  if (!opts.modelGiven && opts.model !== DEFAULT_MODEL) {
    emit("progress", "start", 0, `No CUDA graphics card for this run: using ${opts.model}, because ${DEFAULT_MODEL} is very slow on a processor`);
  }
  checkpoint("start", 0);

  if (!existsSync(input) || !statSync(input).isFile()) {
    process.stderr.write(`mock-engine: input not found: ${input}\n`);
    emit("error", "decode", 0, `Input file not found: ${input}`, { error_type: "input" });
    process.exit(1);
  }

  const timings = {};
  let t = Date.now();
  emit("progress", "decode", 1, "Decoding input (mock: content ignored)");
  await sleep(stepMs);
  checkpoint("decode", 3);
  emit("progress", "decode", 5, `Decoded ${duration.toFixed(1)} s of audio`);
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
    input: { path: input, container: "mock", audio_codec: "mock", original_sample_rate: SR, original_channels: 2 },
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
  const resultPath = join(out, "result.json");
  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  emit("progress", "describe", 99, "Description written");
  emit("done", "done", 100, `Finished in ${timings.total_s.toFixed(1)} s`, { result_path: resultPath });
}

main().catch((err) => {
  process.stderr.write(`mock-engine: ${err?.stack ?? err}\n`);
  emit("error", "done", lastPercent, `Internal error: ${err?.message ?? err}`, { error_type: "internal" });
  process.exit(1);
});
