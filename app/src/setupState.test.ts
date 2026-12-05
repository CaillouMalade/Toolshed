import { describe, expect, it } from "vitest";
import type { SetupChoice, SetupEvent, SetupStatus } from "./contract";
import {
  choiceText,
  defaultChoice,
  formatBytes,
  formatElapsed,
  initialSetup,
  lacksSpace,
  overallFraction,
  setupMode,
  setupReducer,
  type SetupView,
} from "./setupState";

const cuda: SetupChoice = {
  torch: "cuda",
  download_bytes: 2_896_000_000,
  disk_bytes: 5_792_000_000,
  packages: 58,
  parts: [
    { step: "tools", bytes: 15_567_875 },
    { step: "ffmpeg", bytes: 82_792_900 },
    { step: "libraries", bytes: 2_796_000_000 },
  ],
};
const cpu: SetupChoice = { ...cuda, torch: "cpu", download_bytes: 415_000_000, disk_bytes: 830_000_000, parts: [
  { step: "tools", bytes: 15_567_875 },
  { step: "ffmpeg", bytes: 82_792_900 },
  { step: "libraries", bytes: 317_000_000 },
] };

const windowsStatus = (over: Partial<SetupStatus> = {}): SetupStatus => ({
  available: true,
  unavailable_reason: null,
  installed: null,
  update_available: false,
  gpu: { name: "NVIDIA GeForce RTX 4050 Laptop GPU", driver: "555.97", memory_mb: 6141 },
  recommended: "cuda",
  recommendation_note: null,
  choices: [cuda, cpu],
  install_dir: "C:\\Users\\Me\\AppData\\Local\\dev.musicencoder.app",
  free_bytes: 400_000_000_000,
  running: false,
  platform: "windows",
  ...over,
});

function run(events: SetupEvent[], choice: SetupChoice = cuda): SetupView {
  let s = setupReducer(initialSetup, { type: "start", choice, now: 1000 });
  for (const event of events) s = setupReducer(s, { type: "event", event });
  return s;
}

describe("setup progress", () => {
  const plan: SetupEvent = { kind: "plan", steps: ["tools", "ffmpeg", "libraries", "engine", "check"] };

  it("walks the steps in order and weighs them by what they download", () => {
    let s = run([plan, { kind: "step_started", step: "tools", total_bytes: 15_567_875 }]);
    expect(s.steps.map((x) => x.state)).toEqual(["active", "todo", "todo", "todo", "todo"]);
    expect(overallFraction(s)).toBe(0);
    s = run([plan, { kind: "step_started", step: "tools", total_bytes: 1 }, { kind: "step_done", step: "tools" },
      { kind: "step_started", step: "ffmpeg", total_bytes: 1 }, { kind: "step_done", step: "ffmpeg" },
      { kind: "step_started", step: "libraries", total_bytes: 1 },
      { kind: "progress", step: "libraries", fraction: 0.5, done_bytes: null, message: "Downloading torch (2.4GiB)" }]);
    expect(s.message).toBe("Downloading torch (2.4GiB)");
    // uv and FFmpeg are 3 % of the whole; half the libraries brings it near half.
    expect(overallFraction(s)).toBeGreaterThan(0.48);
    expect(overallFraction(s)).toBeLessThan(0.52);
    // A progress line without a fraction keeps the last one.
    s = setupReducer(s, { type: "event", event: { kind: "progress", step: "libraries", fraction: null, done_bytes: null, message: "Installed 58 packages" } });
    expect(s.fraction).toBe(0.5);
    s = setupReducer(s, { type: "done" });
    expect(overallFraction(s)).toBe(1);
    expect(s.steps.every((x) => x.state === "done")).toBe(true);
  });

  it("keeps the log short", () => {
    const lines: SetupEvent[] = Array.from({ length: 400 }, (_, i) => ({ kind: "log", line: `line ${i}` }));
    const s = run([plan, ...lines]);
    expect(s.log).toHaveLength(300);
    expect(s.log.at(-1)).toBe("line 399");
  });

  it("a failure keeps the steps and the reason; a cancel goes back to the choice, saying so", () => {
    const s = run([plan, { kind: "step_started", step: "libraries", total_bytes: 1 }]);
    const failed = setupReducer(s, { type: "failed", error: { kind: "setup_failed", reason: "network", message: "The download stopped..." } });
    expect(failed.phase).toBe("failed");
    expect(failed.error?.reason).toBe("network");
    expect(failed.steps).toEqual(s.steps);
    const cancelled = setupReducer(s, { type: "failed", error: { kind: "cancelled", reason: "cancelled", message: "Setup cancelled." } });
    expect(cancelled).toMatchObject({ phase: "choose", cancelled: true, torch: "cuda" });
    expect(setupReducer(failed, { type: "back" }).phase).toBe("choose");
  });

  it("ignores events once the setup is not running", () => {
    expect(setupReducer(initialSetup, { type: "event", event: plan })).toBe(initialSetup);
  });
});

describe("setup choices", () => {
  it("picks the recommended version, or the one installed before", () => {
    expect(defaultChoice(windowsStatus(), null)?.torch).toBe("cuda");
    expect(defaultChoice(windowsStatus({ recommended: "cpu", gpu: null }), null)?.torch).toBe("cpu");
    expect(defaultChoice(windowsStatus(), "cpu")?.torch).toBe("cpu");
    expect(defaultChoice(windowsStatus({ choices: [] }), null)).toBeNull();
  });

  it("describes each version with its download and disk sizes", () => {
    const st = windowsStatus();
    expect(choiceText(cuda, st)).toEqual({
      title: "NVIDIA graphics card (NVIDIA GeForce RTX 4050 Laptop GPU)",
      detail: expect.stringContaining("Download 2.9 GB, about 5.8 GB on disk."),
    });
    expect(choiceText(cpu, st).title).toBe("Processor only");
    expect(choiceText(cpu, st).detail).toContain("Download 415 MB");
    expect(choiceText(cpu, windowsStatus({ platform: "macos" })).detail).toContain("Apple GPU");
  });

  it("knows when the disk is too small", () => {
    expect(lacksSpace(cuda, windowsStatus({ free_bytes: 1_000_000_000 }))).toBe(true);
    expect(lacksSpace(cpu, windowsStatus({ free_bytes: 1_000_000_000 }))).toBe(false);
    // 10 % above the measured size, as the Rust side asks.
    expect(lacksSpace(cpu, windowsStatus({ free_bytes: 900_000_000 }))).toBe(true);
    expect(lacksSpace(cuda, windowsStatus({ free_bytes: null }))).toBe(false);
  });

  it("formats sizes and times", () => {
    expect(formatBytes(2_896_000_000)).toMatch(/^2[.,]9 GB$/);
    expect(formatBytes(415_000_000)).toBe("415 MB");
    expect(formatElapsed(45_000)).toBe("45 s");
    expect(formatElapsed(185_000)).toBe("3 min 05 s");
    expect(formatElapsed(3_720_000)).toBe("1 h 02 min");
  });
});

describe("when the start screen shows the setup", () => {
  const base = { setup: windowsStatus(), engineFound: false, engineSource: "default", idle: true, asked: false, updateLater: false };

  it("on first launch of an installed app", () => {
    expect(setupMode(base)).toBe("setup");
  });

  it("not over an engine the user configured, nor in a build that cannot set itself up", () => {
    expect(setupMode({ ...base, engineSource: "settings" })).toBeNull();
    expect(setupMode({ ...base, engineSource: "env" })).toBeNull();
    expect(setupMode({ ...base, setup: windowsStatus({ available: false }) })).toBeNull();
    expect(setupMode({ ...base, setup: null })).toBeNull();
    expect(setupMode({ ...base, engineFound: null })).toBeNull();
    expect(setupMode({ ...base, engineFound: true, engineSource: "dev_venv" })).toBeNull();
  });

  it("never over a track being separated or in the mixer", () => {
    expect(setupMode({ ...base, idle: false })).toBeNull();
    expect(setupMode({ ...base, idle: false, asked: true })).toBeNull();
  });

  it("when asked from Settings, and to offer an update that can wait", () => {
    expect(setupMode({ ...base, engineFound: true, engineSource: "installed", asked: true })).toBe("setup");
    const updated = { ...base, setup: windowsStatus({ update_available: true }), engineFound: true, engineSource: "installed" };
    expect(setupMode(updated)).toBe("update");
    expect(setupMode({ ...updated, updateLater: true })).toBeNull();
  });
});
