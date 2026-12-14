// Mock of the engine's play-along commands (engine/CONTRACT.md, "Play along"), for the app's
// tests and the end-to-end scripts: `chords <run>`, `tab <run> --part guitar|bass`, `drums <run>`,
// `lyrics <run> [--artist A] [--title T] [--source ...]`. Same event stream, same files in
// `<run>/playalong/`. The content follows the mock track (Am F C G at 120 BPM, one bar each);
// the "lyrics" are invented placeholder words, never a real song's.
//
// Environment knobs:
//   MOCK_PLAYALONG_STEP_MS   delay between progress events (default 120)
//   MOCK_PLAYALONG_FAIL      set to 1: fail with an `input` error (no vocal part / no bass part)

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const BPM = 120;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
// Am F C G: root pitch class, quality, the notes the mock's "guitar" arpeggiates.
const CHORDS = [
  [9, "min", [57, 60, 64]],
  [5, "maj", [53, 57, 60]],
  [0, "maj", [48, 52, 55]],
  [7, "maj", [55, 59, 62]],
];
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const GUITAR = [40, 45, 50, 55, 59, 64];
const BASS = [28, 33, 38, 43];
const WORDS = ["la", "da", "na", "oh", "hey", "yeah", "mm", "doo"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function usage(msg) {
  process.stderr.write(`mock-engine: ${msg}\n`);
  process.exit(2);
}

function parse(argv) {
  const opts = { command: argv[0], run: null, part: null, artist: null, title: null, source: "auto", json: false, sheet: null, model: "none" };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--part") opts.part = argv[++i];
    else if (a === "--artist") opts.artist = argv[++i];
    else if (a === "--title") opts.title = argv[++i];
    else if (a === "--source") opts.source = argv[++i];
    else if (a === "--device") i++;
    else if (a === "--sheet" && argv[0] === "chords") opts.sheet = argv[++i];
    else if (a === "--model" && argv[0] === "chords") opts.model = argv[++i];
    else if (a.startsWith("--")) usage(`unknown option ${a}`);
    else if (opts.run === null) opts.run = a;
    else usage(`unexpected argument ${a}`);
  }
  if (!opts.run) usage("missing <run-dir>");
  if (!["none", "chordnet"].includes(opts.model)) usage("argument --model: invalid choice");
  if (opts.command === "tab" && !["guitar", "bass"].includes(opts.part)) usage("argument --part: invalid choice");
  if (!(opts.command === "tab" ? ["auto", "guitar", "other", "mix"] : ["auto", "lrclib", "transcribe"]).includes(opts.source)) usage("argument --source: invalid choice");
  return opts;
}

/** Where the open strings sit: the lowest fret, a playable answer for these simple notes. */
function place(midi, tuning) {
  let best = null;
  tuning.forEach((open, s) => {
    const fret = midi - open;
    if (fret >= 0 && fret <= 20 && (best === null || fret < best.fret)) best = { string: s, fret };
  });
  return best;
}

function durationOf(run) {
  try {
    return JSON.parse(readFileSync(join(run, "result.json"), "utf8")).audio?.duration_s ?? 24;
  } catch {
    return 24;
  }
}

export async function playAlongCommand(argv) {
  const opts = parse(argv);
  const stepMs = Math.max(0, Number(process.env.MOCK_PLAYALONG_STEP_MS ?? 120));
  const t0 = Date.now();
  let last = 0;
  const emit = (event, stage, percent, message, extra = {}) => {
    last = Math.max(last, percent);
    const line = { event, stage, percent: last, message, ...extra };
    process.stdout.write((opts.json ? JSON.stringify(line) : `[${Math.round(last)}%] ${stage}: ${message}`) + "\n");
  };
  const run = resolve(opts.run);
  emit("progress", "start", 0, "Starting");
  const fail = (type, stage, message) => {
    process.stderr.write(`error: ${message}
`);
    emit("error", stage, last, message, { error_type: type });
    process.exit(1);
  };
  if (process.env.MOCK_PLAYALONG_FAIL === "1") {
    const message = opts.command === "lyrics" ? "this track has no vocal part to transcribe (its parts: drums, other)"
      : opts.command === "drums" ? "this track has no drum part (its parts: bass, other)" : `this track has no ${opts.part ?? "harmonic"} part to transcribe`;
    process.stderr.write(`error: ${message}\n`);
    emit("error", "start", 0, message, { error_type: "input" });
    process.exit(1);
  }
  const duration = durationOf(run);
  if (opts.command === "lyrics" && opts.source !== "transcribe" && opts.artist && opts.title) {
    emit("progress", "fetch", 2, `Looking for the lyrics of ${opts.artist} - ${opts.title} on lrclib.net`);
    await sleep(stepMs);
    emit("progress", "fetch", 10, "No lyrics found on lrclib.net");
  }
  if (opts.command !== "chords" && opts.command !== "drums") {
    emit("progress", "load_model", 10, "Loading the model");
    await sleep(stepMs);
    emit("progress", "load_model", 25, "Model ready");
  }
  for (let k = 1; k <= 5; k++) {
    await sleep(stepMs);
    emit("progress", "analyse", 25 + k * 14, "Listening");
  }
  const beats = [];
  for (let t = 0; t < duration; t += BEAT) beats.push(Math.round(t * 1000) / 1000);
  const header = { schema_version: 1, engine: { name: "music-encoder-engine-mock", version: "0.0.0" } };
  let name;
  let payload;
  if (opts.command === "chords" && opts.sheet !== null) {
    // `--sheet`: the sheet's chord names (C, Am, G7, F/A...), one per bar, in order and again.
    let text;
    try {
      text = readFileSync(opts.sheet, "utf8");
    } catch {
      fail("input", "analyse", `cannot read the chord sheet ${opts.sheet}`);
    }
    const names = text.match(/(?<![\w#])[A-G][#b]?(?:m(?!aj)|maj7|m7|7|sus[24]|dim|aug)?(?:\/[A-G][#b]?)?(?![\w#])/g) ?? [];
    if (names.length === 0) fail("input", "analyse", "no chord names in the sheet");
    const pc = (n) => (NAMES.indexOf(n.replace(/b$/, "")) - (n.endsWith("b") ? 1 : 0) + 12) % 12;
    const chords = [];
    for (let t = 0, i = 0; t < duration; t += BAR, i++) {
      const label = names[i % names.length];
      const [, root, suffix] = label.match(/^([A-G][#b]?)([^/]*)/);
      const quality = { "": "maj", m: "min", "7": "7", maj7: "maj7", m7: "min7", sus2: "sus2", sus4: "sus4", dim: "dim", aug: "aug" }[suffix] ?? "maj";
      chords.push({ start: t, end: Math.min(duration, t + BAR), root: pc(root), quality, label });
    }
    name = "chord-sheet.json";
    payload = { ...header, kind: "chord_sheet", method: "mock", capo: 0, shift: 0, fit: 0.8, sheet_chords: names.length,
      placed: Math.min(names.length, chords.length), key: { tonic: "A", mode: "minor", label: "A minor" }, spelling: "sharps",
      beats, duration_s: duration, chords, timings: { analyse_s: 0.1 } };
  } else if (opts.command === "chords") {
    const chords = [];
    for (let t = 0, i = 0; t < duration; t += BAR, i++) {
      const [root, quality] = CHORDS[i % 4];
      chords.push({ start: t, end: Math.min(duration, t + BAR), root, quality, label: NAMES[root] + (quality === "min" ? "m" : "") });
    }
    name = "chords.json";
    // With the chord model the mock hears the fourth chord as a seventh (a visible difference).
    if (opts.model === "chordnet") for (const c of chords) if (c.root === CHORDS[3][0]) Object.assign(c, { quality: "7", label: NAMES[c.root] + "7" });
    payload = { ...header, kind: "chords", method: opts.model === "chordnet" ? "mock+chordnet" : "mock", vocabulary: "major-minor-seventh",
      model: opts.model === "chordnet" ? { name: "chordnet-2e1d", licence: "mock" } : null, stems: ["bass", "guitar", "piano", "other"],
      bass_stem: "bass", key: { tonic: "A", mode: "minor", label: "A minor" }, spelling: "sharps", beats, tempo_bpm: BPM,
      duration_s: duration, chords, timings: { analyse_s: 0.1 } };
  } else if (opts.command === "tab") {
    const bass = opts.part === "bass";
    const tuning = bass ? BASS : GUITAR;
    const notes = [];
    for (let t = 0, i = 0; t < duration - 0.01; t += bass ? BEAT : BEAT / 2, i++) {
      const [, , triad] = CHORDS[Math.floor(t / BAR) % 4];
      const midi = bass ? triad[0] - 24 : triad[i % 3] + (i % 4 === 3 ? 12 : 0);
      const p = place(midi, tuning);
      if (p) notes.push({ start: Math.round(t * 1000) / 1000, end: Math.round((t + BEAT / 2) * 1000) / 1000, midi, ...p, velocity: 0.7 });
    }
    name = `tab-${opts.part}.json`;
    payload = { ...header, kind: "tab", part: opts.part, stem: opts.source === "auto" ? opts.part : opts.source, draft: true,
      instrument: { name: opts.part, tuning, string_names: bass ? ["E", "A", "D", "G"] : ["E", "A", "D", "G", "B", "e"], frets: bass ? 20 : 22, tuning_name: "standard" },
      transcriber: { name: "mock", version: "0", licence: "none" }, notes, beats, tempo_bpm: BPM, duration_s: duration,
      stats: { notes: notes.length, dropped: 0, hand_travel_frets: 0, highest_fret: Math.max(0, ...notes.map((n) => n.fret)), raw_notes: notes.length },
      timings: { load_model_s: 0, analyse_s: 0.1 } };
  } else if (opts.command === "drums") {
    // A rock beat: kick on 1 and 3 (and the "and" of 3 every other bar), snare on 2 and 4, hi-hat
    // on eighth notes, a snare fill on the last beat of every fourth bar.
    const grid = [...beats, Math.round((beats.length * BEAT) * 1000) / 1000];
    const hits = [];
    const steps = Math.floor(duration / (BEAT / 4));
    for (let step = 0; step < steps; step++) {
      const t = Math.round(step * (BEAT / 4) * 1000) / 1000;
      const inBar = step % 16;
      const bar = Math.floor(step / 16);
      const fill = bar % 4 === 3 && inBar >= 12;
      if (inBar === 0 || inBar === 8 || (bar % 2 === 1 && inBar === 10)) hits.push({ t, drum: "kick", velocity: 0.9, step });
      if (inBar === 4 || inBar === 12 || fill) hits.push({ t, drum: "snare", velocity: fill && inBar !== 12 ? 0.6 : 0.95, step });
      if (inBar % 2 === 0 && !fill) hits.push({ t, drum: "hihat", velocity: inBar % 4 === 0 ? 0.8 : 0.5, step });
    }
    const stats = { kick: 0, snare: 0, hihat: 0 };
    for (const h of hits) stats[h.drum]++;
    name = "drums.json";
    payload = { ...header, kind: "drums", stem: "drums", draft: true, method: "mock", drums: ["kick", "snare", "hihat"], hits,
      grid, subdivision: 4, beats_per_bar: 4, downbeat: 0, bars_from: "description", tempo_bpm: BPM, duration_s: duration,
      stats, timings: { load_s: 0, analyse_s: 0.1 } };
  } else if (opts.command === "lyrics") {
    const lines = [];
    for (let t = BAR, i = 0; t < duration - BAR / 2; t += BAR, i++) {
      const words = [];
      for (let w = 0; w < 4; w++) {
        const s = t + w * BEAT;
        words.push({ start: Math.round(s * 1000) / 1000, end: Math.round((s + BEAT * 0.8) * 1000) / 1000, text: WORDS[(i * 3 + w) % WORDS.length] });
      }
      lines.push({ start: words[0].start, end: words[3].end, text: words.map((w) => w.text).join(" "), words });
    }
    name = "lyrics.json";
    payload = { ...header, kind: "lyrics", artist: opts.artist, title: opts.title, duration_s: duration, source: "transcribed",
      instrumental: false, note: null, lrclib: null,
      transcriber: { name: "mock", model: "mock", device: "cpu", language: "en", language_probability: 1 }, lines, timings: { total_s: 0.1 } };
  } else {
    usage(`unknown command ${opts.command}`);
  }
  const dir = join(run, "playalong");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path + ".part", JSON.stringify(payload));
  renameSync(path + ".part", path);
  // Like the engine, the chords and the lyrics write the sections too: a fixed layout of 8-bar
  // parts (the real ones come from the lyrics' repeated lines, playalong/sections.py).
  if ((opts.command === "chords" && opts.sheet === null) || opts.command === "lyrics") {
    const plan = ["Intro", "Verse", "Chorus", "Verse", "Chorus", "Instrumental", "Chorus", "Outro"];
    const sections = [];
    for (let i = 0, t = 0; t < duration && i < plan.length; i++) {
      const end = i === plan.length - 1 ? duration : Math.min(duration, t + (i === 0 ? 2 : 8) * BAR);
      sections.push({ start: Math.round(t * 1000) / 1000, end: Math.round(end * 1000) / 1000, label: plan[i] });
      t = end;
    }
    const sectionsPath = join(dir, "sections.json");
    writeFileSync(sectionsPath + ".part", JSON.stringify({ ...header, kind: "sections", method: "mock", basis: "lyrics", confident: true, sections }));
    renameSync(sectionsPath + ".part", sectionsPath);
  }
  emit("progress", "write", 99, "Written");
  emit("done", "done", 100, `Finished in ${((Date.now() - t0) / 1000).toFixed(1)} s`, { result_path: path });
  process.exit(0);
}
