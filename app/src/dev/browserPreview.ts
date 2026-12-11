// Development only: run the UI in a normal browser tab without the Rust core.
//
// Open http://localhost:1420/?preview=mock-output/<run> after creating that
// folder with the mock engine (npm run mock-engine -- process x --out mock-output/<run> --json).
// Tauri's mockIPC stands in for the Rust commands: start_run replays a fixed
// progress sequence and returns the folder's result.json, read_stem_pcm fetches the
// WAVs from the Vite dev server. Everything after that (reducer, description,
// Web Audio mixer) is the real code, so it can be checked in any Chromium
// browser (same engine as WebView2). Never bundled in production builds: it is
// only imported behind `import.meta.env.DEV`.

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";
import type { AppError, EngineResult, ModelList, RunMessage, SetupStatus } from "../contract";
import { computePeaks } from "../mixer/peaks";
import { preparePcm } from "../mixer/pcm";
import { decodeWav } from "../mixer/wav";

const STEPS: [string, number, string][] = [
  ["start", 0, "Arguments accepted (browser preview)"],
  ["decode", 5, "Decoded"],
  ["load_model", 10, "Separator ready"],
  ["separate", 30, "Separated chunk 1/4"],
  ["separate", 50, "Separated chunk 2/4"],
  ["separate", 70, "Separated chunk 3/4"],
  ["separate", 85, "Separated chunk 4/4"],
  ["write", 90, "Wrote stems"],
  ["describe", 99, "Description written"],
];

/** Stand-in for `setup_status` on a computer the engine was never set up on (`&setup=fresh`). */
const FRESH_SETUP: SetupStatus = {
  available: true,
  unavailable_reason: null,
  installed: null,
  update_available: false,
  gpu: { name: "NVIDIA GeForce RTX 4050 Laptop GPU (preview)", driver: "555.97", memory_mb: 6141 },
  recommended: "cuda",
  recommendation_note: null,
  choices: [
    { torch: "cuda", download_bytes: 2_896_000_000, disk_bytes: 5_792_000_000, packages: 58, parts: [{ step: "libraries", bytes: 2_896_000_000 }] },
    { torch: "cpu", download_bytes: 415_000_000, disk_bytes: 830_000_000, packages: 58, parts: [{ step: "libraries", bytes: 415_000_000 }] },
  ],
  install_dir: "C:\(browser preview)",
  free_bytes: 400_000_000_000,
  running: false,
  platform: "windows",
};

/** Stand-in for `<engine> models --json`, with a development-only entry and one the engine could not inspect. */
const PREVIEW_MODELS: ModelList = {
  default: "bs_roformer_sw",
  default_cpu: "htdemucs_6s",
  models: [
    { name: "bs_roformer_sw", default: true, sources: ["drums", "bass", "other", "vocals", "guitar", "piano"], uses_accelerator: true, development_only: false, description: "", label: "BS-RoFormer SW (6 parts, best quality)", download_mb: 699, licence: "Stand-in, nothing is downloaded." },
    { name: "htdemucs_6s", default: false, sources: ["drums", "bass", "other", "vocals", "guitar", "piano"], uses_accelerator: true, development_only: false, description: "", label: "HT Demucs (6 parts, fast)", download_mb: 55, licence: "Stand-in, nothing is downloaded." },
    { name: "preview-duo", default: false, sources: ["vocals", "other"], uses_accelerator: false, development_only: false, description: "Two parts (browser preview stand-in).", label: "Preview duo", download_mb: 1200, licence: "Stand-in, nothing is downloaded." },
    { name: "preview-dev", default: false, sources: ["drums", "bass", "other"], uses_accelerator: false, development_only: true, description: "Development-only entry." },
  ],
};

/** A file "saved" in the preview: kept in memory so a script can check its bytes. */
export interface PreviewExport {
  path: string;
  bytes: Uint8Array;
}

export function installBrowserPreview(runFolder: string): void {
  const base = `/${runFolder.replace(/^\/+|\/+$/g, "")}`;
  const freshSetup = new URLSearchParams(window.location.search).get("setup") === "fresh";
  // The page as the Android app shows it, for layout checks in a desktop browser: a script puts a
  // stand-in for MainActivity's bridge (window.ToolshedAndroid) on the page before it loads, as
  // the shell does (scripts/phone-shots.mjs), and the phone's native player (src-tauri/src/mobile)
  // is answered below from the run's parts: their peaks, and a clock for the position. Nothing
  // is heard.
  const nativePlayer = { playing: false, from: 0, at: 0, duration: 0 };
  // The page's back-button listeners (Tauri's app plugin), by channel, the latest last.
  const backListeners = new Map<number, Channel<unknown>>();
  const nativePosition = () =>
    Math.min(nativePlayer.duration, nativePlayer.from + (nativePlayer.playing ? (performance.now() - nativePlayer.at) / 1000 : 0));
  let cancelled = false;
  let model: string | null = null;
  let pending: { path: string; chunks: Uint8Array[] } | null = null;
  // Knobs and results for scripts/e2e-cdp.mjs: what the Rust side and the dialogs would do.
  const preview = {
    /** Files written by export_finish / export_stems, newest last. */
    exports: [] as PreviewExport[],
    /** Set true to make the next save/folder dialog behave as if the user closed it. */
    dismissNextDialog: false,
    /** Set true to make `engine_models` fail like an engine without the command. */
    modelsUnsupported: false,
    /** Set true to make `engine_models` answer like an engine on a machine without CUDA. */
    noCuda: false,
    /** Every command the UI called, in order, with the time since the page started (ms). */
    calls: [] as { cmd: string; t: number }[],
    /** Android's back button (mobile/back.ts): true if the page listened and was told. */
    pressBack: (): boolean => {
      const listener = [...backListeners.values()].pop();
      listener?.onmessage({ canGoBack: false });
      return listener !== undefined;
    },
  };
  (window as unknown as Record<string, unknown>).__musicEncoderPreview = preview;
  const status = () => ({
    command: ["(browser preview)"],
    extra_args: [],
    model,
    source: "default",
    saved_command: null,
    saved_extra_args: null,
    resolved_program: null,
    // `&setup=fresh` in the URL: a computer the engine was never set up on (the first-launch screen).
    found: !freshSetup,
    runs_dir: base,
  });

  let appearance = "system";
  mockWindows("main");
  mockIPC(async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    preview.calls.push({ cmd, t: Math.round(performance.now()) });
    switch (cmd) {
      case "engine_status":
      case "set_engine_command":
        return status();
      case "set_engine_model":
        model = typeof a.model === "string" && a.model.trim() ? a.model.trim() : null;
        return status();
      case "engine_models":
        await new Promise((r) => setTimeout(r, 300));
        if (preview.modelsUnsupported) {
          throw { kind: "engine_failed", message: "This engine cannot list its models (it predates the `models` command). The default model will be used." } satisfies AppError;
        }
        if (preview.noCuda) {
          // What the engine does without CUDA: the fast model is the default and comes first.
          const models = PREVIEW_MODELS.models.map((m) => ({ ...m, default: m.name === "htdemucs_6s" }));
          models.sort((a, b) => Number(b.default) - Number(a.default));
          return { default: "htdemucs_6s", default_cpu: "htdemucs_6s", note: "No CUDA graphics card was found, so the default is HT Demucs (6 parts, fast). (Browser preview.)", models } satisfies ModelList;
        }
        return PREVIEW_MODELS;
      case "export_begin": {
        if (preview.dismissNextDialog) {
          preview.dismissNextDialog = false;
          return null;
        }
        pending = { path: `(browser preview)/${String(a.suggestedName)}`, chunks: [] };
        return { path: pending.path };
      }
      case "export_chunk": {
        if (!pending) throw { kind: "invalid_input", message: "No export is in progress." } satisfies AppError;
        const chunk = args as unknown as Uint8Array;
        pending.chunks.push(chunk.slice());
        return pending.chunks.reduce((n, c) => n + c.length, 0);
      }
      case "export_finish": {
        if (!pending) throw { kind: "invalid_input", message: "No export is in progress." } satisfies AppError;
        const bytes = new Uint8Array(pending.chunks.reduce((n, c) => n + c.length, 0));
        let offset = 0;
        for (const c of pending.chunks) {
          bytes.set(c, offset);
          offset += c.length;
        }
        const done = { path: pending.path, bytes: bytes.length };
        preview.exports.push({ path: pending.path, bytes });
        pending = null;
        return done;
      }
      case "export_abort": {
        const had = pending !== null;
        pending = null;
        return had;
      }
      case "export_stems": {
        if (preview.dismissNextDialog) {
          preview.dismissNextDialog = false;
          return null;
        }
        const files: string[] = [];
        for (const stem of a.stems as { name: string; path: string }[]) {
          const res = await fetch(stem.path);
          if (!res.ok) throw { kind: "io", message: `copying the ${stem.name} part: HTTP ${res.status}` } satisfies AppError;
          const path = `(browser preview)/${String(a.baseName)}-${stem.name}.wav`;
          preview.exports.push({ path, bytes: new Uint8Array(await res.arrayBuffer()) });
          files.push(path);
        }
        return { folder: "(browser preview)", files };
      }
      case "start_run": {
        const input = String(a.input);
        if (input.endsWith(".missing")) {
          throw { kind: "invalid_input", message: `Not a file: ${input}` } satisfies AppError;
        }
        cancelled = false;
        const channel = a.onEvent as Channel<RunMessage>;
        const send = (m: RunMessage) => channel.onmessage(m);
        send({ kind: "started", run_dir: base, command: "(browser preview)" });
        for (const [stage, percent, message] of STEPS) {
          await new Promise((r) => setTimeout(r, 250));
          if (cancelled) throw { kind: "cancelled", message: "Cancelled" } satisfies AppError;
          send({ kind: "engine", event: { event: "progress", stage, percent, message } });
        }
        const result = (await (await fetch(`${base}/result.json`)).json()) as EngineResult;
        result.stems = result.stems.map((s) => ({ ...s, path: `${base}/${s.path}` }));
        if (result.mix?.path) result.mix = { ...result.mix, path: `${base}/${result.mix.path}` };
        send({ kind: "engine", event: { event: "done", stage: "done", percent: 100, message: "Finished" } });
        return { run_dir: base, result };
      }
      case "cancel_run":
        cancelled = true;
        return true;
      // The phone's native player (with the stand-in bridge).
      case "player_open": {
        const result = (await (await fetch(`${base}/result.json`)).json()) as EngineResult;
        const peaks: Record<string, number[]> = {};
        let duration = 0;
        for (const s of result.stems) {
          const decoded = decodeWav(new Uint8Array(await (await fetch(`${base}/${s.path}`)).arrayBuffer()));
          peaks[s.name] = Array.from(computePeaks(decoded.channels, Number(a.buckets) || 0));
          duration = Math.max(duration, (decoded.channels[0]?.length ?? 0) / decoded.sampleRate);
        }
        Object.assign(nativePlayer, { playing: false, from: 0, at: performance.now(), duration });
        return { duration_s: duration, peaks, original: false };
      }
      case "player_play":
        Object.assign(nativePlayer, { from: nativePosition(), at: performance.now(), playing: true });
        return null;
      case "player_pause":
      case "player_close":
        Object.assign(nativePlayer, { from: nativePosition(), at: performance.now(), playing: false });
        return null;
      case "player_seek":
        Object.assign(nativePlayer, { from: Number(a.seconds) || 0, at: performance.now() });
        return null;
      case "player_status":
        return { playing: nativePlayer.playing, ended: false, position_s: nativePosition(), duration_s: nativePlayer.duration, failed: false };
      case "player_set_listen":
        return false;
      case "mobile_resumable":
        return [];
      case "plugin:app|register_listener":
        if (a.event === "back-button") {
          const channel = a.handler as Channel<unknown>;
          backListeners.set(channel.id, channel);
        }
        return null;
      case "plugin:app|remove_listener":
        backListeners.delete(Number(a.channelId));
        return null;
      case "read_stem_pcm": {
        // What toolshed-pcm does in the app, in TypeScript (src/mixer/pcm.ts).
        const res = await fetch(String(a.path));
        if (!res.ok) throw { kind: "io", message: `HTTP ${res.status} for ${a.path}` } satisfies AppError;
        const target = typeof a.targetRate === "number" ? a.targetRate : null;
        return preparePcm(new Uint8Array(await res.arrayBuffer()), target, Number(a.buckets) || 0);
      }
      // The library and the play-along files, read from the run folder the preview serves
      // (the mock engine's `chords`, `tab` and `lyrics` commands write them in <run>/playalong).
      case "library_list":
        return { entries: [], unfinished: [], total_bytes: 0, dir: base };
      case "library_find":
        return null;
      case "setup_status":
        return freshSetup ? FRESH_SETUP : null;
      case "playalong_load": {
        const read = async (name: string) => {
          const res = await fetch(`${base}/playalong/${name}`);
          return res.ok ? res.json().catch(() => null) : null;
        };
        const [chords, tabGuitar, tabBass, drums, lyrics, sections, chordSheet, chordEdits] = await Promise.all(
          ["chords.json", "tab-guitar.json", "tab-bass.json", "drums.json", "lyrics.json", "sections.json", "chord-sheet.json", "chord-edits.json"].map(read),
        );
        return { chords, tab_guitar: tabGuitar, tab_bass: tabBass, drums, lyrics, sections, chord_sheet: chordSheet, chord_edits: chordEdits, artist: null, title: null };
      }
      // A pasted sheet and the chords fixed by hand: kept for the page only (nothing is written).
      case "chord_sheet_save":
      case "chord_edits_save":
        return null;
      case "playalong_cancel":
        return false;
      // Changing the parts runs the engine on real files: not in the preview. Said as a failure
      // (a null outcome blanked the page).
      case "rework_track":
      case "separate_again":
        throw { kind: "engine_failed", message: "Changing the parts needs the desktop app; the browser preview has no engine." } satisfies AppError;
      case "speech_model_ready":
        // As on a computer that has never transcribed: the download is asked about first.
        return false;
      // Settings, Appearance: kept for the page only. The browser's own setting (or the CDP
      // emulation the screenshot scripts use) decides the colours; the shell is what follows it.
      case "get_appearance":
        return appearance;
      case "set_appearance":
        appearance = a.appearance === "light" || a.appearance === "dark" ? a.appearance : "system";
        return appearance;
      // The activity log: as if saved where the user picked.
      case "activity_save":
        return "~/Desktop/toolshed-activity-preview.txt";
      case "activity_note":
        return null;
      default:
        // Event plugin (drag-drop listener) and anything else: no-op.
        return null;
    }
  });
}
