import { describe, expect, it } from "vitest";
import type { StemInfo } from "../contract";
import { asSentence, defaultPart, initialPlayAlong, jobForPart, jobWords, playAlongError, playAlongReducer, runningWords, shouldFetchLyrics, tabStem, transposeAdvice, type PlayAlongAction, type PlayAlongState } from "./state";
import type { SavedPlayAlong } from "./types";

const stem = (name: string, present = true) => ({ name, present }) as StemInfo;
const run = (actions: PlayAlongAction[], from: PlayAlongState = initialPlayAlong) => actions.reduce(playAlongReducer, from);
const saved: SavedPlayAlong = { chords: null, tab_guitar: null, tab_bass: null, lyrics: null, artist: "Some Artist", title: "Some Song" };

describe("play-along state", () => {
  it("opens a track and takes what was saved for it, ignoring a late answer for another track", () => {
    let s = run([{ type: "open", runDir: "a", part: "bass" }]);
    expect(s).toMatchObject({ runDir: "a", loaded: false, part: "bass" });
    s = run([{ type: "open", runDir: "b", part: "guitar" }, { type: "loaded", runDir: "a", saved }], s);
    expect(s.loaded).toBe(false); // the answer for "a" arrived after "b" opened
    s = run([{ type: "loaded", runDir: "b", saved }], s);
    expect(s).toMatchObject({ loaded: true, artist: "Some Artist", title: "Some Song" });
  });

  it("keeps the drum sheet beside the tabs: its job, its words, its saved file", () => {
    expect(jobForPart("drums")).toBe("drums");
    expect(jobWords("drums")).toBe("Building the drum sheet");
    expect(playAlongError("drums", { kind: "engine_failed", message: "this track has no drum part", engine_error_type: "input" })).toMatchObject({
      title: "The drum sheet could not be built", canRetry: false,
    });
    let s = run([{ type: "open", runDir: "a", part: "drums" }, { type: "loaded", runDir: "a", saved }]);
    expect(s.drums).toBeNull(); // an older app's answer has no drums at all
    const sheet = { kind: "drums", hits: [] } as unknown as NonNullable<SavedPlayAlong["drums"]>;
    s = run([{ type: "loaded", runDir: "a", saved: { ...saved, drums: sheet } }], s);
    expect(s.drums).toBe(sheet);
    s = run([{ type: "started", job: "drums" }, { type: "finished", job: "drums", value: { kind: "drums", hits: [{ t: 1 }] } }], s);
    expect(s.drums).toMatchObject({ hits: [{ t: 1 }] });
    expect(tabStem([stem("drums"), stem("other")], "drums")?.name).toBe("drums");
    expect(tabStem([stem("other")], "drums")).toBeNull();
  });

  it("runs one job: progress never goes back, a finished job stores its result", () => {
    let s = run([{ type: "open", runDir: "a", part: "guitar" }, { type: "started", job: "tab_guitar" }]);
    const ev = (percent: number, message: string) => ({ type: "event", event: { event: "progress", stage: "analyse", percent, message } }) as PlayAlongAction;
    s = run([ev(30, "Picking out the notes"), ev(20, "late")], s);
    expect(s.running).toMatchObject({ job: "tab_guitar", percent: 30, message: "late" });
    s = run([{ type: "finished", job: "tab_guitar", value: { kind: "tab", notes: [] } }], s);
    expect(s.running).toBeNull();
    expect(s.tabs.guitar).toBeNull(); // incomplete engine output
    expect(s.tabs.bass).toBeNull();
  });

  it("keeps an error per job, cleared when that job starts again; a stop is not an error", () => {
    let s = run([
      { type: "open", runDir: "a", part: "guitar" },
      { type: "started", job: "lyrics" },
      { type: "failed", job: "lyrics", error: { kind: "engine_failed", message: "x", engine_error_type: "source" } },
    ]);
    expect(s.errors.lyrics?.engine_error_type).toBe("source");
    s = run([{ type: "started", job: "lyrics" }], s);
    expect(s.errors.lyrics).toBeUndefined();
    s = run([{ type: "cancelling" }, { type: "failed", job: "lyrics", error: { kind: "cancelled", message: "Cancelled" } }], s);
    expect(s.running).toBeNull();
    expect(s.errors.lyrics).toBeUndefined();
  });
});

describe("which part a tab is made from", () => {
  it("uses the part's own stem, else Other for the guitar, never another for the bass", () => {
    expect(tabStem([stem("guitar"), stem("other")], "guitar")?.name).toBe("guitar");
    expect(tabStem([stem("other")], "guitar")?.name).toBe("other");
    expect(tabStem([stem("other")], "bass")).toBeNull();
  });

  it("starts on the guitar when one was heard, else on the bass", () => {
    expect(defaultPart([stem("guitar"), stem("bass")])).toBe("guitar");
    expect(defaultPart([stem("guitar", false), stem("bass")])).toBe("bass");
    expect(defaultPart([stem("drums"), stem("bass", false)])).toBe("bass");
    expect(defaultPart([stem("other")])).toBe("guitar");
  });
});

describe("words for the player's transpose and for failures", () => {
  it("says to use a capo, play higher or tune down", () => {
    expect(transposeAdvice("guitar", 0)).toBeNull();
    expect(transposeAdvice("guitar", 3)).toContain("capo on fret 3");
    expect(transposeAdvice("bass", 1)).toContain("1 semitone higher");
    expect(transposeAdvice("bass", 1)).toContain("1 fret higher");
    expect(transposeAdvice("guitar", -2)).toContain("tune every string down 2 semitones");
  });

  it("turns the engine's words into a sentence and says what to do next", () => {
    expect(asSentence("no singing was found")).toBe("No singing was found.");
    expect(asSentence("lrclib.net has no lyrics for X")).toBe("lrclib.net has no lyrics for X.");
    expect(asSentence("Done.")).toBe("Done.");
    const input = playAlongError("chords", { kind: "engine_failed", message: "no harmonic part", engine_error_type: "input" });
    expect(input).toMatchObject({ title: "The chords could not be found", canRetry: false });
    const notFound = { kind: "engine_failed", message: "lrclib.net has no lyrics", engine_error_type: "source" } as const;
    expect(playAlongError("lyrics", notFound).hint).toContain("transcribe the singing");
    // The phone cannot transcribe: it does not suggest it.
    expect(playAlongError("lyrics", notFound, false).hint).toBe("Check the artist and the title.");
    const model = playAlongError("lyrics", { kind: "engine_failed", message: "download failed", engine_error_type: "model" });
    expect(model.hint).toContain("speech model");
    expect(playAlongError("tab_bass", { kind: "engine_not_found", message: "not found" }).hint).toContain("Settings");
  });
});

describe("the progress line", () => {
  it("says the job, then the engine's words unless they only repeat it", () => {
    expect(runningWords("lyrics", "Getting the lyrics")).toBe("Getting the lyrics");
    expect(runningWords("lyrics", "getting the lyrics…")).toBe("Getting the lyrics");
    expect(runningWords("chords", "")).toBe("Finding the chords");
    expect(runningWords("lyrics", "Transcribing the vocal part")).toBe("Getting the lyrics: Transcribing the vocal part");
  });
});

describe("the lyrics looked up by themselves", () => {
  const base = { ...initialPlayAlong, runDir: "d", loaded: true, artist: "A", title: "B", namesKnown: true };
  it("only for a track with a vocal part and its names, with nothing yet", () => {
    expect(shouldFetchLyrics(base, true)).toBe(true);
    expect(shouldFetchLyrics(base, false)).toBe(false);
    expect(shouldFetchLyrics({ ...base, loaded: false }, true)).toBe(false);
    expect(shouldFetchLyrics({ ...base, namesKnown: false }, true)).toBe(false);
    expect(shouldFetchLyrics({ ...base, running: { job: "chords", percent: 0, message: "", cancelling: false } }, true)).toBe(false);
    expect(shouldFetchLyrics({ ...base, errors: { lyrics: { kind: "engine_failed", message: "x" } } }, true)).toBe(false);
  });

  it("knows the names only when the saved results had both", () => {
    const loaded = (artist: string | null, title: string | null) =>
      playAlongReducer({ ...initialPlayAlong, runDir: "d" }, { type: "loaded", runDir: "d", saved: { chords: null, tab_guitar: null, tab_bass: null, lyrics: null, artist, title } }).namesKnown;
    expect(loaded("A", "B")).toBe(true);
    expect(loaded("A", null)).toBe(false);
    expect(loaded(" ", "B")).toBe(false);
  });

  it("marks a job started by itself, so it never takes the focus", () => {
    const s = playAlongReducer({ ...base }, { type: "started", job: "lyrics", auto: true });
    expect(s.running).toMatchObject({ job: "lyrics", auto: true });
    expect(playAlongReducer({ ...base }, { type: "started", job: "chords" }).running).not.toHaveProperty("auto");
  });
});

it("rejects incomplete saved tabs independently and mirrors the weak-guitar fallback", () => {
  const bad = { schema_version: 1, kind: "tab", notes: [] } as unknown as SavedPlayAlong["tab_guitar"];
  const s = run([{ type: "open", runDir: "d", part: "guitar" },
    { type: "loaded", runDir: "d", saved: { ...saved, tab_guitar: bad } }]);
  expect(s.tabs.guitar).toBeNull();
  expect(s.artist).toBe("Some Artist");
  expect(tabStem([{ ...stem("guitar"), energy_share: .0006 }, { ...stem("other"), energy_share: .4 }], "guitar")?.name).toBe("other");
});
