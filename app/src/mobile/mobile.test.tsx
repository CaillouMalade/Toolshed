import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Mixer } from "../components/Mixer";
import { fixedPlayhead } from "../playhead";
import { initialState, reducer, type Action } from "../state";
import { sampleResult } from "../test/fixtures";
import type { Player } from "../usePlayer";
import { predictPosition } from "./useNativePlayer";

describe("the playhead between two answers of the native player", () => {
  const last = { position: 10, at: 1000, playing: true };

  it("moves at the speed", () => {
    expect(predictPosition(last, 2000, 1, 100, null)).toBeCloseTo(11);
    expect(predictPosition(last, 3000, 0.5, 100, null)).toBeCloseTo(11);
  });

  it("stays put while paused", () => {
    expect(predictPosition({ ...last, playing: false }, 5000, 1, 100, null)).toBe(10);
  });

  it("goes back to A past B, and stops at the end", () => {
    expect(predictPosition(last, 4000, 1, 100, { start: 8, end: 12 })).toBeCloseTo(9);
    expect(predictPosition({ ...last, position: 99.5 }, 3000, 1, 100, null)).toBe(100);
  });
});

describe("the Android shell's events", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("hands over what came before the page listened, then what comes after", async () => {
    const win: Record<string, unknown> = {
      ToolshedAndroid: { ready: () => JSON.stringify([{ type: "file", path: "/cache/a.m4a", name: "a" }]) },
    };
    vi.stubGlobal("window", win);
    const { onAndroidEvent, isAndroidApp } = await import("./android");
    expect(isAndroidApp()).toBe(true);
    const seen: string[] = [];
    onAndroidEvent((ev) => seen.push(ev.type));
    await Promise.resolve();
    expect(seen).toEqual(["file"]);
    (win.__toolshedAndroid as (e: unknown) => void)({ type: "text", text: "https://youtu.be/x" });
    expect(seen).toEqual(["file", "text"]);
  });

  it("delivers an update offer without installing it until requested", async () => {
    const installUpdate = vi.fn();
    const offer = { type: "update", version: "0.5.1", state: "ready" };
    const win = {
      __toolshedAndroid: (_event: unknown) => {},
      ToolshedAndroid: {
        ready: () => "[]",
        checkUpdate: () => win.__toolshedAndroid(offer),
        installUpdate,
      },
    };
    vi.stubGlobal("window", win);
    const { androidBridge, onAndroidEvent } = await import("./android");
    const seen = vi.fn();
    const off = onAndroidEvent(seen);
    androidBridge()?.checkUpdate?.();
    expect(seen).toHaveBeenCalledWith(offer);
    expect(installUpdate).not.toHaveBeenCalled();
    androidBridge()?.installUpdate?.();
    expect(installUpdate).toHaveBeenCalledOnce();
    off();
  });

  it("is not there on the desktop", async () => {
    vi.stubGlobal("window", {});
    const { isAndroidApp, tellShellTheme, openAndroidAppSettings } = await import("./android");
    expect(isAndroidApp()).toBe(false);
    // Nothing to tell, nothing to open, nothing thrown.
    tellShellTheme("sienna");
    openAndroidAppSettings();
  });

  it("is told the theme, for the system bars, and opens Android's settings for Toolshed", async () => {
    const told: string[] = [];
    let opened = 0;
    vi.stubGlobal("window", { ToolshedAndroid: { ready: () => "[]", pickFile: () => {}, setTheme: (t: string) => told.push(t), openAppSettings: () => opened++ } });
    const { tellShellTheme, openAndroidAppSettings } = await import("./android");
    tellShellTheme("sienna");
    tellShellTheme("default");
    openAndroidAppSettings();
    expect(told).toEqual(["sienna", "default"]);
    expect(opened).toBe(1);
  });

  it("an older shell without them: nothing breaks", async () => {
    vi.stubGlobal("window", { ToolshedAndroid: { ready: () => "[]", pickFile: () => {} } });
    const { tellShellTheme, openAndroidAppSettings } = await import("./android");
    expect(() => tellShellTheme("sienna")).not.toThrow();
    expect(() => openAndroidAppSettings()).not.toThrow();
  });
});

describe("the Utilities panel and Settings on the phone (v0.5.0-beta.3)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("the panel has a dimmed page behind it on the phone, which closes it when tapped; none on the desktop", async () => {
    const { UtilitiesPanel } = await import("../components/UtilitiesPanel");
    const phone = renderToStaticMarkup(<UtilitiesPanel playing={false} onListen={() => {}} onClose={() => {}} phone />);
    expect(phone).toMatch(/^<div class="utilities-scrim" aria-hidden="true" data-testid="utilities-scrim"><\/div><aside id="utilities-panel"/);
    const desktop = renderToStaticMarkup(<UtilitiesPanel playing={false} onListen={() => {}} onClose={() => {}} />);
    expect(desktop).not.toContain("utilities-scrim");
    expect(desktop).toMatch(/^<aside id="utilities-panel"/);
  });

  it("Settings offers Theme on the phone too", async () => {
    vi.stubGlobal("window", { ToolshedAndroid: { ready: () => "[]" } });
    const { SettingsPanel } = await import("../components/Panels");
    const nothing = async () => {};
    const html = renderToStaticMarkup(
      <SettingsPanel
        status={null}
        models={{ status: "idle" }}
        onSave={nothing}
        onChooseModel={nothing}
        onReloadModels={() => {}}
        onClose={() => {}}
        letterShortcuts
        onLetterShortcuts={() => {}}
        phone
      />,
    );
    expect(html).toContain('data-testid="theme"');
    expect(html).toContain("Sienna Grit");
    expect(html).not.toContain("Letter keys as mixer shortcuts");
  });
});

describe("the mixer on the phone", () => {
  const player: Player = {
    playing: false,
    playhead: fixedPlayhead(0),
    cue: fixedPlayhead(0),
    duration: 60,
    peaks: {},
    pitchCorrectionAvailable: true,
    hasOriginal: false,
    loaded: 0,
    toggle: () => {},
    seek: () => {},
    stop: () => {},
    skip: () => {},
    audioForExport: async () => null,
  };
  const state = ([
    { type: "run_requested", inputPath: "x" },
    { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
    { type: "audio_loaded" },
  ] as Action[]).reduce(reducer, initialState);

  it("has no export button without an export", () => {
    const html = renderToStaticMarkup(<Mixer stems={state.result!.stems} mixer={state.mixer} player={player} dispatch={() => {}} fix={null} />);
    expect(html).not.toContain("open-export");
    expect(html).toContain("chip-");
  });
});

describe("the words on the phone", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function render(androidShell: boolean) {
    vi.stubGlobal("window", androidShell ? { ToolshedAndroid: { ready: () => "[]" } } : {});
    const { AppearanceField, InterfaceSizeField } = await import("../components/Panels");
    const { PracticeCard } = await import("../components/PracticeCard");
    return renderToStaticMarkup(
      <>
        <AppearanceField value="system" onChange={() => {}} />
        <InterfaceSizeField value={1} onChange={() => {}} />
        <PracticeCard mixer={initialState.mixer} dispatch={() => {}} pitchCorrectionAvailable hasBeats={false} />
      </>,
    );
  }

  it("speak of the phone, without keyboard shortcuts or advice it cannot follow", async () => {
    const html = await render(true);
    expect(html).toContain("your phone&#x27;s light or dark setting");
    expect(html).not.toContain("Shortcuts:");
    // The chords are found on the phone too, so the desktop's advice holds.
    expect(html).toContain("no beat times for this track: separate it again, or find its chords");
  });

  it("stay the desktop's on the desktop", async () => {
    const html = await render(false);
    expect(html).toContain("your computer&#x27;s light or dark setting");
    expect(html).toContain("Shortcuts:");
    expect(html).toContain("no beat times for this track: separate it again, or find its chords");
  });
});
