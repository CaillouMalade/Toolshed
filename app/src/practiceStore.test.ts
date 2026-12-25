import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_LOOP } from "./mixer/practice";
import { toPractice, type PracticeMixer } from "./practiceMemory";
import { newDrill, toDrillsFile } from "./drills";
import { completePass } from "./mixer/drill";
import { DrillsSaver, drillsKey, FLUSH_EVENT, loadDrills, loadPractice, saveDrills, onWindowClosing, practiceKey, PracticeSaver, savePractice, SAVE_DELAY_MS, usesRunFolder } from "./practiceStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
const listen = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/event", () => ({ listen }));

/** A web view's storage, in memory; `refuse` makes every call throw (private profile, full disk). */
function fakeStorage(refuse = false) {
  const data = new Map<string, string>();
  const calls = { get: 0, set: 0, remove: 0 };
  const no = () => {
    throw new Error("SecurityError");
  };
  return {
    data,
    calls,
    getItem: (k: string) => (calls.get++, refuse ? no() : (data.get(k) ?? null)),
    setItem: (k: string, v: string) => (calls.set++, refuse ? no() : void data.set(k, v)),
    removeItem: (k: string) => (calls.remove++, refuse ? no() : void data.delete(k)),
  };
}

const mixer = (over: Partial<PracticeMixer> = {}): PracticeMixer => ({
  channels: [
    { name: "drums", volumeDb: 0, muted: false, solo: false },
    { name: "guitar", volumeDb: 0, muted: false, solo: false },
  ],
  speed: 1,
  keepPitch: true,
  transpose: 0,
  loop: NO_LOOP,
  ...over,
});

let storage: ReturnType<typeof fakeStorage>;
const flagOn = () => storage.data.set("musicEncoder.practiceMemory", "on");

beforeEach(() => {
  storage = fakeStorage();
  vi.stubGlobal("window", { localStorage: storage });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  invoke.mockReset();
  listen.mockReset();
});

describe("where the file is kept (step 1: the web view's storage)", () => {
  it("one key per track, the run folder's name, whatever the separators", () => {
    expect(practiceKey("C:\\Music\\runs\\20261209-abc")).toBe("musicEncoder.practice.20261209-abc");
    expect(practiceKey("/Users/x/Library/runs/20261209-abc/")).toBe("musicEncoder.practice.20261209-abc");
    expect(practiceKey("/a/one")).not.toBe(practiceKey("/a/two"));
  });

  it("saves and reads back", async () => {
    flagOn();
    const file = toPractice(mixer({ speed: 0.7 }), 12);
    expect(await savePractice("/runs/one", file)).toBe(true);
    expect(await loadPractice("/runs/one")).toEqual({ status: "ok", file });
    expect(await loadPractice("/runs/two")).toEqual({ status: "none" });
  });

  it("a file it cannot read is reported, and left where it is", async () => {
    flagOn();
    storage.data.set(practiceKey("/runs/one"), '{"schema_version":1,"kind":"pra');
    expect(await loadPractice("/runs/one")).toEqual({ status: "invalid" });
    expect(storage.data.get(practiceKey("/runs/one"))).toBe('{"schema_version":1,"kind":"pra');
    expect(storage.calls.remove).toBe(0);
  });

  it("storage that throws: nothing read, nothing kept, nothing thrown", async () => {
    storage = fakeStorage(true);
    vi.stubGlobal("window", { localStorage: storage });
    vi.stubEnv("VITE_PRACTICE_MEMORY", "1");
    try {
      await expect(loadPractice("/runs/one")).resolves.toEqual({ status: "invalid" });
      await expect(savePractice("/runs/one", toPractice(mixer(), 0))).resolves.toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("the flag off: nothing read, nothing written", async () => {
    vi.stubEnv("VITE_PRACTICE_MEMORY", "0");
    const before = { ...storage.calls };
    expect(await loadPractice("/runs/one")).toEqual({ status: "none" });
    expect(await savePractice("/runs/one", toPractice(mixer(), 0))).toBe(false);
    // The only reads are of the flag itself.
    expect(storage.calls.set).toBe(before.set);
    expect([...storage.data.keys()]).toEqual([]);
  });
});

describe("when it is saved (measurement 3, fake timers)", () => {
  const saving = () => {
    vi.useFakeTimers();
    const saves: string[] = [];
    const saver = new PracticeSaver((_, file) => saves.push(JSON.stringify(file)));
    return { saver, saves };
  };

  it("60 seconds of playback without a click: no save", () => {
    const { saver, saves } = saving();
    const m = mixer({ speed: 0.7 });
    saver.begin("/runs/one", toPractice(m, 30));
    // The app re-renders while it plays (the play button, the sections); the file it would
    // write keeps the position of the last pause, so it does not change.
    for (let frame = 0; frame < 60 * 60; frame++) {
      saver.change(toPractice(m, 30));
      vi.advanceTimersByTime(1000 / 60);
    }
    console.log(`saves during 60 s of playback: ${saves.length}`);
    expect(saves).toHaveLength(0);
  });

  it("one drag of a volume slider: one save, half a second after it ends", () => {
    const { saver, saves } = saving();
    saver.begin("/runs/one", null);
    // A drag from 0 to -20 dB over a second, an input event every 16 ms.
    for (let i = 0; i <= 60; i++) {
      const db = -Math.round((i / 60) * 200) / 10;
      saver.change(toPractice(mixer({ channels: [{ name: "drums", volumeDb: db, muted: false, solo: false }] }), 0));
      vi.advanceTimersByTime(16);
    }
    expect(saves).toHaveLength(0);
    vi.advanceTimersByTime(SAVE_DELAY_MS);
    console.log(`saves for one slider drag: ${saves.length}`);
    expect(saves).toHaveLength(1);
    expect(JSON.parse(saves[0]).channels[0].volume_db).toBe(-20);
    vi.advanceTimersByTime(10_000);
    expect(saves).toHaveLength(1);
  });

  it("leaving the track: one save at once, with where the playhead is", () => {
    const { saver, saves } = saving();
    const m = mixer({ speed: 0.7 });
    saver.begin("/runs/one", toPractice(m, 30));
    saver.end(toPractice(m, 95.5));
    console.log(`saves on leaving: ${saves.length}`);
    expect(saves).toHaveLength(1);
    expect(JSON.parse(saves[0]).position_s).toBe(95.5);
    // Nothing after it, even for a late change.
    saver.change(toPractice(m, 1));
    vi.advanceTimersByTime(10_000);
    expect(saves).toHaveLength(1);
  });

  it("leaving with nothing changed writes nothing; a change undone before the delay writes nothing", () => {
    const { saver, saves } = saving();
    const m = mixer();
    saver.begin("/runs/one", toPractice(m, 0));
    saver.change(toPractice(mixer({ transpose: 2 }), 0));
    saver.change(toPractice(m, 0));
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    saver.end(toPractice(m, 0));
    expect(saves).toHaveLength(0);
  });

  it("a change waiting when another track opens goes to its own track", () => {
    vi.useFakeTimers();
    const saves: [string, number][] = [];
    const saver = new PracticeSaver((dir, file) => saves.push([dir, file.transpose]));
    saver.begin("/runs/one", null);
    saver.change(toPractice(mixer({ transpose: 3 }), 0));
    saver.begin("/runs/two", null);
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    expect(saves).toEqual([["/runs/one", 3]]);
  });

  it("before a track is begun (a file it cannot read), nothing is ever written", () => {
    const { saver, saves } = saving();
    saver.change(toPractice(mixer({ transpose: 3 }), 0));
    saver.end(toPractice(mixer({ transpose: 4 }), 10));
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    expect(saves).toHaveLength(0);
  });
});

describe("in the desktop app: practice.json in the run folder, through the commands (step 2)", () => {
  const desktop = (extra: Record<string, unknown> = {}) => vi.stubGlobal("window", { localStorage: storage, __TAURI_INTERNALS__: {}, ...extra });
  const file = toPractice(mixer({ speed: 0.7 }), 12);

  it("reads and writes through practice_load and practice_save, not the web view's storage", async () => {
    desktop();
    flagOn();
    expect(usesRunFolder()).toBe(true);
    invoke.mockResolvedValueOnce({ status: "ok", file });
    expect(await loadPractice("/runs/one")).toEqual({ status: "ok", file });
    invoke.mockResolvedValueOnce(null);
    expect(await savePractice("/runs/one", file)).toBe(true);
    expect(invoke.mock.calls).toEqual([
      ["practice_load", { runDir: "/runs/one" }],
      ["practice_save", { runDir: "/runs/one", file }],
    ]);
    expect([...storage.data.keys()]).toEqual(["musicEncoder.practiceMemory"]);
  });

  it("passes on none and invalid; a file the command read but the app cannot use is invalid", async () => {
    desktop();
    flagOn();
    invoke.mockResolvedValueOnce({ status: "none" });
    expect(await loadPractice("/runs/one")).toEqual({ status: "none" });
    invoke.mockResolvedValueOnce({ status: "invalid" });
    expect(await loadPractice("/runs/one")).toEqual({ status: "invalid" });
    invoke.mockResolvedValueOnce({ status: "ok", file: { ...file, kind: "other" } });
    expect(await loadPractice("/runs/one")).toEqual({ status: "invalid" });
  });

  it("a command that fails: the load counts as invalid (nothing written this visit), the save as not kept", async () => {
    desktop();
    flagOn();
    invoke.mockRejectedValueOnce({ kind: "invalid_input", message: "Not a track in the library" });
    expect(await loadPractice("/runs/one")).toEqual({ status: "invalid" });
    invoke.mockRejectedValueOnce({ kind: "io", message: "disk full" });
    expect(await savePractice("/runs/one", file)).toBe(false);
  });

  it("the browser preview, which mocks the Tauri internals, keeps using the web view's storage", async () => {
    desktop({ __musicEncoderPreview: {} });
    flagOn();
    expect(usesRunFolder()).toBe(false);
    expect(await savePractice("/runs/one", file)).toBe(true);
    expect(await loadPractice("/runs/one")).toEqual({ status: "ok", file });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("the flag off: no command is called", async () => {
    vi.stubEnv("VITE_PRACTICE_MEMORY", "0");
    desktop();
    expect(await loadPractice("/runs/one")).toEqual({ status: "none" });
    expect(await savePractice("/runs/one", file)).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("the window closing", () => {
  it("in the desktop app: asks to be told, writes on the app's event, then lets the window go", async () => {
    vi.stubGlobal("window", { localStorage: storage, __TAURI_INTERNALS__: {} });
    invoke.mockResolvedValue(null);
    let handler: ((event: { payload: number }) => Promise<void>) | null = null;
    const unlisten = vi.fn();
    listen.mockImplementation(async (name: string, h: () => Promise<void>) => {
      expect(name).toBe(FLUSH_EVENT);
      handler = h;
      return unlisten;
    });
    const order: string[] = [];
    const stop = onWindowClosing(async () => {
      await Promise.resolve();
      order.push("written");
    });
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith("practice_watch_close");
    invoke.mockImplementation(async (cmd: string) => void order.push(cmd));
    await handler!({ payload: 1 });
    // The app is told only once the write is done.
    expect(order).toEqual(["written", "practice_flushed"]);
    stop();
    expect(unlisten).toHaveBeenCalled();
  });

  it("reports failure so the desktop can offer to keep the window open", async () => {
    vi.stubGlobal("window", { localStorage: storage, __TAURI_INTERNALS__: {} });
    invoke.mockResolvedValue(null);
    let handler: ((event: { payload: number }) => Promise<void>) | null = null;
    listen.mockImplementation(async (_: string, h: () => Promise<void>) => ((handler = h), () => {}));
    onWindowClosing(() => Promise.reject(new Error("disk full")));
    await Promise.resolve();
    await handler!({ payload: 1 }).catch(() => {});
    expect(invoke).toHaveBeenLastCalledWith("practice_flushed", { attempt: 1, failed: true });
  });

  it("in the browser preview: the page's own events, no command", () => {
    const events = new Map<string, () => void>();
    vi.stubGlobal("window", {
      localStorage: storage,
      __TAURI_INTERNALS__: {},
      __musicEncoderPreview: {},
      addEventListener: (k: string, f: () => void) => events.set(k, f),
      removeEventListener: (k: string) => events.delete(k),
    });
    const write = vi.fn(() => Promise.resolve());
    const stop = onWindowClosing(write);
    expect([...events.keys()].sort()).toEqual(["beforeunload", "pagehide"]);
    events.get("pagehide")!();
    expect(write).toHaveBeenCalledTimes(1);
    stop();
    expect(events.size).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("flush resolves once the file is written", async () => {
    let done!: () => void;
    const saver = new PracticeSaver(() => new Promise<void>((r) => (done = r)));
    saver.begin("/runs/one", null);
    saver.change(toPractice(mixer({ transpose: 1 }), 0));
    let resolved = false;
    const flushed = saver.flush().then(() => (resolved = true));
    await Promise.resolve();
    expect(resolved).toBe(false);
    done();
    await flushed;
    expect(resolved).toBe(true);
    await expect(saver.flush()).resolves.toBeUndefined();
  });
});

it("retries rejected and refused snapshots and waits for in-flight writes", async () => {
  const save = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("full")).mockResolvedValue(true);
  const report = vi.fn();
  const saver = new PracticeSaver(save, 500, report);
  saver.begin("a", null);
  saver.change(toPractice(mixer(), 3));
  await saver.flush();
  await saver.flush();
  expect(report).toHaveBeenLastCalledWith(true);
  await saver.flush();
  await saver.flush();
  expect(save).toHaveBeenCalledTimes(3);
  expect(report).toHaveBeenLastCalledWith(false);
});

it("serializes a restore behind an unfinished save, including on close", async () => {
  let finish!: () => void;
  const save = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(true);
  const saver = new PracticeSaver(save);
  const original = toPractice(mixer(), 0);
  saver.begin("one", original);
  saver.change(toPractice(mixer(), 9));
  const first = saver.flush();
  saver.end(original);
  const closing = saver.flush();
  expect(save).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([first, closing]);
  expect(save).toHaveBeenLastCalledWith("one", original);
});

it("keeps an invalid browser save even if the file changes after load", async () => {
  flagOn();
  storage.data.set(practiceKey("/runs/bad"), "{");
  expect(await savePractice("/runs/bad", toPractice(mixer(), 10))).toBe(false);
  expect(storage.data.get(practiceKey("/runs/bad"))).toBe("{");
});

it("lets the close handler distinguish a failed snapshot from a successful retry", async () => {
  const saver = new PracticeSaver(vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true));
  saver.begin("one", null);
  expect(await saver.close(toPractice(mixer(), 5))).toBe(false);
  expect(await saver.close()).toBe(true);
});

describe("drills.json, the speed ladders", () => {
  const drill = { ...newDrill(10, 20, 1), updated_utc: "2026-12-25T06:40:00Z" };
  const file = toDrillsFile([drill]);

  it("a file of its own: its commands in the desktop app, its key in the preview", async () => {
    flagOn();
    expect(await saveDrills("/runs/one", file)).toBe(true);
    expect([...storage.data.keys()]).toContain(drillsKey("/runs/one"));
    expect(await loadDrills("/runs/one")).toEqual({ status: "ok", file });
    expect(await loadPractice("/runs/one")).toEqual({ status: "none" });

    vi.stubGlobal("window", { localStorage: storage, __TAURI_INTERNALS__: {} });
    invoke.mockResolvedValueOnce({ status: "ok", file }).mockResolvedValueOnce(null);
    expect(await loadDrills("/runs/one")).toEqual({ status: "ok", file });
    expect(await saveDrills("/runs/one", file)).toBe(true);
    expect(invoke.mock.calls).toEqual([
      ["drills_load", { runDir: "/runs/one" }],
      ["drills_save", { runDir: "/runs/one", file }],
    ]);
  });

  it("a newer or broken file is invalid, and stays byte for byte as it was", async () => {
    flagOn();
    for (const text of ['{"schema_version":2,"kind":"drills","drills":[]}', '{"schema_version":1,"kind":"dri', JSON.stringify(toDrillsFile([{ ...drill, step: 9 }]))]) {
      storage.data.set(drillsKey("/runs/one"), text);
      const saver = new DrillsSaver();
      expect(await saver.load("/runs/one")).toEqual({ status: "invalid" });
      // As the app does: nothing begun, so nothing a drill does is written; nor by a direct save.
      saver.change(file);
      await saver.close(file);
      expect(await saveDrills("/runs/one", file)).toBe(false);
      expect(storage.data.get(drillsKey("/runs/one"))).toBe(text);
    }
  });

  it("passes that come faster than the delay are still saved, at most once in half a second", async () => {
    vi.useFakeTimers();
    const saves: { at: number; passes: number }[] = [];
    const saver = new DrillsSaver((_, f) => void saves.push({ at: Date.now(), passes: f.drills[0].passes_at_speed }));
    saver.begin("/runs/one", toDrillsFile([]));
    let d = { ...drill, passes_per_step: 16 };
    const first = Date.now();
    for (let i = 0; i < 12; i++) {
      saver.change(toDrillsFile([(d = completePass(d))]));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(saves[0].at - first).toBe(SAVE_DELAY_MS);
    for (let i = 1; i < saves.length; i++) expect(saves[i].at - saves[i - 1].at).toBeGreaterThanOrEqual(SAVE_DELAY_MS);
    expect(saves.length).toBeGreaterThanOrEqual(5);
    expect(await saver.close(toDrillsFile([d]))).toBe(true);
    expect(saves.at(-1)?.passes).toBe(12);
  });

  it("a track without a ladder gets no file", () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const saver = new DrillsSaver(save);
    saver.begin("/runs/one", toDrillsFile([]));
    saver.change(toDrillsFile([]));
    vi.advanceTimersByTime(SAVE_DELAY_MS * 2);
    saver.end(toDrillsFile([]));
    expect(save).not.toHaveBeenCalled();
  });
});
