// Development only: run the UI in a normal browser tab without the Rust core.
//
// Open http://localhost:1420/?preview=mock-output/<run> after creating that
// folder with the mock engine (npm run mock-engine -- process x --out mock-output/<run> --json).
// Tauri's mockIPC stands in for the Rust commands: start_run replays a fixed
// progress sequence and returns the folder's result.json, read_stem fetches the
// WAVs from the Vite dev server. Everything after that (reducer, description,
// Web Audio mixer) is the real code, so it can be checked in any Chromium
// browser (same engine as WebView2). Never bundled in production builds: it is
// only imported behind `import.meta.env.DEV`.

import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";
import type { AppError, EngineResult, RunMessage } from "../contract";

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

export function installBrowserPreview(runFolder: string): void {
  const base = `/${runFolder.replace(/^\/+|\/+$/g, "")}`;
  let cancelled = false;

  mockWindows("main");
  mockIPC(async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case "engine_status":
        return {
          command: ["(browser preview)"],
          extra_args: [],
          source: "default",
          resolved_program: null,
          found: true,
          runs_dir: base,
        };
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
        send({ kind: "engine", event: { event: "done", stage: "done", percent: 100, message: "Finished" } });
        return { run_dir: base, result };
      }
      case "cancel_run":
        cancelled = true;
        return true;
      case "read_stem": {
        const res = await fetch(String(a.path));
        if (!res.ok) throw { kind: "io", message: `HTTP ${res.status} for ${a.path}` } satisfies AppError;
        return res.arrayBuffer();
      }
      default:
        // Event plugin (drag-drop listener) and anything else: no-op.
        return null;
    }
  });
}
