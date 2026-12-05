import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EngineStatus, SetupChoice, SetupStatus } from "../contract";
import { EngineSetup } from "./EngineSetup";
import { SettingsPanel } from "./Panels";

const choice = (torch: "cuda" | "cpu", download: number): SetupChoice => ({
  torch,
  download_bytes: download,
  disk_bytes: download * 2,
  packages: 58,
  parts: [{ step: "libraries", bytes: download }],
});

const status = (over: Partial<SetupStatus> = {}): SetupStatus => ({
  available: true,
  unavailable_reason: null,
  installed: null,
  update_available: false,
  gpu: { name: "NVIDIA GeForce RTX 4050 Laptop GPU", driver: "555.97", memory_mb: 6141 },
  recommended: "cuda",
  recommendation_note: null,
  choices: [choice("cuda", 2_896_000_000), choice("cpu", 415_000_000)],
  install_dir: "C:\Users\Me\AppData\Local\dev.musicencoder.app",
  free_bytes: 400_000_000_000,
  running: false,
  platform: "windows",
  ...over,
});

const nothing = () => {};
const render = (s: SetupStatus, mode: "setup" | "update" = "setup", later: string | null = null) =>
  renderToStaticMarkup(
    <EngineSetup status={s} mode={mode} onDone={nothing} onOpenSettings={nothing} onLater={later ? nothing : null} laterLabel={later ?? undefined} />,
  );

describe("engine setup screen", () => {
  it("offers both PyTorch builds on Windows with an NVIDIA card, the card's one picked and marked", () => {
    const html = render(status());
    expect(html).toContain("<h2");
    expect(html).toContain("Set up the engine");
    expect(html).toContain("<legend");
    expect(html).toMatch(/id="setup-choice-cuda"[^>]*checked=""/);
    expect(html).not.toMatch(/id="setup-choice-cpu"[^>]*checked=""/);
    expect(html).toContain("NVIDIA GeForce RTX 4050 Laptop GPU");
    expect(html.match(/setup-badge/g)).toHaveLength(1);
    expect(html).toContain("Download and set up");
    expect(html).toContain("Use an engine installed another way");
    expect(html).toContain("C:\Users\Me\AppData\Local\dev.musicencoder.app");
    expect(html).toContain("checked against a checksum");
    // The status region is there from the start, empty, so its first change is announced.
    expect(html).toContain('<p class="visually-hidden" role="status" data-testid="setup-announce"></p>');
  });

  it("without an NVIDIA card, picks the processor build and says why", () => {
    const html = render(status({ gpu: null, recommended: "cpu" }));
    expect(html).toMatch(/id="setup-choice-cpu"[^>]*checked=""/);
    expect(html).toContain("No NVIDIA graphics card was found");
  });

  it("shows the driver warning from the Rust side", () => {
    const note = "The graphics card driver is older than 528.33.";
    expect(render(status({ recommendation_note: note }))).toContain(note);
  });

  it("on a Mac there is one version, so no radio buttons, and FFmpeg is not downloaded", () => {
    const html = render(status({ platform: "macos", gpu: null, recommended: "cpu", choices: [choice("cpu", 400_000_000)] }));
    expect(html).not.toContain('type="radio"');
    expect(html).toContain("For Apple Silicon");
    expect(html).not.toContain("FFmpeg");
  });

  it("warns before a download that cannot fit", () => {
    const html = render(status({ free_bytes: 1_000_000_000 }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("This needs about 6.4 GB of free space");
  });

  it("an update can wait", () => {
    const html = render(status({ update_available: true }), "update", "Update later");
    expect(html).toContain("Update the engine");
    expect(html).toContain("Download and update");
    expect(html).toContain(">Update later</button>");
    expect(html).not.toContain("Use an engine installed another way");
  });

  it("without an engine there is no way back, only another engine; opened from Settings over a working one, there is", () => {
    const first = render(status());
    expect(first).not.toContain("Back to the start screen");
    expect(first).toContain("Use an engine installed another way");
    const again = render(status({ installed: null }), "setup", "Back to the start screen");
    expect(again).toContain(">Back to the start screen</button>");
    expect(again).toContain("Use an engine installed another way");
  });

  it("the detail of each choice is read once, as part of its label", () => {
    expect(render(status())).not.toContain("aria-describedby");
  });
});

describe("Set up the engine in Settings", () => {
  const engine: EngineStatus = {
    command: ["music-encoder-engine"],
    extra_args: [],
    model: null,
    source: "installed",
    saved_command: null,
    saved_extra_args: null,
    resolved_program: null,
    found: false,
    runs_dir: "C:\runs",
  };
  const panel = (onSetUpEngine: (() => void) | null, over: Partial<EngineStatus> = {}) =>
    renderToStaticMarkup(
      <SettingsPanel
        status={{ ...engine, ...over }}
        models={{ status: "ready", list: { default: "htdemucs_6s", models: [] } }}
        onSave={async () => {}}
        onChooseModel={async () => {}}
        onReloadModels={nothing}
        onClose={nothing}
        letterShortcuts={true}
        onLetterShortcuts={nothing}
        onSetUpEngine={onSetUpEngine}
      />,
    );

  it("offers the setup where the app can set its engine up, instead of the script instructions", () => {
    const html = panel(nothing);
    expect(html).toContain('data-testid="set-up-engine"');
    expect(html).toContain("Set up the engine");
    expect(html).not.toContain("install-for-app.ps1");
    expect(panel(nothing, { found: true })).toContain("Set up the engine again");
  });

  it("keeps the script instructions in a development build", () => {
    expect(panel(null)).not.toContain('data-testid="set-up-engine"');
  });
});
