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

  it("is not there on the desktop", async () => {
    vi.stubGlobal("window", {});
    const { isAndroidApp } = await import("./android");
    expect(isAndroidApp()).toBe(false);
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
    const { UtilitiesCard } = await import("../components/UtilitiesCard");
    return renderToStaticMarkup(
      <>
        <AppearanceField value="system" onChange={() => {}} />
        <InterfaceSizeField value={1} onChange={() => {}} />
        <UtilitiesCard mixer={initialState.mixer} dispatch={() => {}} pitchCorrectionAvailable hasBeats={false} playing={false} onListen={() => {}} />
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
