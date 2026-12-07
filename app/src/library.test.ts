import { describe, expect, it } from "vitest";
import { entryFacts, entryLabel, entryMeta, entryStorage, filterLibrary, formatBytes, formatCreated, repeatedTitles, trackCount } from "./library";
import { libraryEntry } from "./test/linkFixtures";

describe("library words", () => {
  it("writes sizes in decimal megabytes and gigabytes", () => {
    expect(formatBytes(480_000_000, "en")).toBe("480 MB");
    expect(formatBytes(1_430_000_000, "en")).toBe("1.4 GB");
    expect(formatBytes(23_400_000_000, "en")).toBe("23 GB");
    expect(formatBytes(2_500_000, "en")).toBe("2.5 MB");
    expect(formatBytes(300, "en")).toBe("0.1 MB");
    expect(formatBytes(0, "en")).toBe("0 MB");
  });

  it("writes the date in the reader's format, and nothing for an unknown one", () => {
    expect(formatCreated("2026-12-03T10:00:00Z", "en-GB")).toBe("3 Dec 2026");
    expect(formatCreated("2026-12-03T10:00:00Z", "en-US")).toBe("Dec 3, 2026");
    expect(formatCreated("", "en-GB")).toBe("");
    // With the time (local time zone, so only its shape is checked).
    expect(formatCreated("2026-12-03T10:00:00Z", "en-GB", true)).toMatch(/^\d{1,2} Dec 2026, \d{2}:\d{2}$/);
    expect(repeatedTitles([libraryEntry(), libraryEntry({ id: "b" }), libraryEntry({ id: "c", title: "Other" })])).toEqual(new Set(["Sea Glass"]));
  });

  it("puts the artist, length, tempo and key first, then when and how much space", () => {
    const e = libraryEntry();
    expect(entryFacts(e)).toBe("Paper Lanterns · 3:34 · 120 BPM · A minor");
    expect(entryFacts(libraryEntry({ artist: null, tempo_bpm: null, key: null }))).toBe("3:34");
    expect(entryStorage(e, "en-GB")).toBe("Separated 3 Dec 2026 with BS-RoFormer SW · 480 MB");
    expect(entryStorage(libraryEntry({ model: "htdemucs_6s" }), "en-GB")).toBe("Separated 3 Dec 2026 with HT Demucs 6 · 480 MB");
    expect(entryStorage(libraryEntry({ created_utc: "not a date" }), "en-GB")).toBe("Separated with BS-RoFormer SW · 480 MB");
    expect(entryStorage(libraryEntry({ model: "" }), "en-GB")).toBe("Separated 3 Dec 2026 · 480 MB");
  });

  it("names a link run after its song and keeps a file's own name", () => {
    expect(entryLabel(libraryEntry())).toBe("Paper Lanterns - Sea Glass");
    expect(entryLabel(libraryEntry({ is_link: false, title: "take five" }))).toBeNull();
    expect(entryMeta(libraryEntry())).toEqual({
      title: "Sea Glass",
      artist: "Paper Lanterns",
      source_url: "https://www.deezer.com/track/9000001",
      site: "Deezer",
      thumbnail_data: "data:image/svg+xml;base64,PHN2Zy8+",
    });
    expect(entryMeta(libraryEntry({ is_link: false }))).toBeNull();
  });

  it("counts tracks with the plural rules", () => {
    expect(trackCount(1)).toBe("1 track");
    expect(trackCount(0)).toBe("0 tracks");
    expect(trackCount(14)).toBe("14 tracks");
  });
});

describe("filterLibrary", () => {
  const entries = [
    libraryEntry({ id: "a", title: "Sea Glass", artist: "Paper Lanterns" }),
    libraryEntry({ id: "b", title: "Crazy in Love", artist: "Beyoncé" }),
    libraryEntry({ id: "c", title: "rehearsal-take-3", artist: null, is_link: false, input: "C:\\Music\\Band\\rehearsal-take-3.wav" }),
  ];
  const ids = (text: string) => filterLibrary(entries, text).map((e) => e.id);

  it("keeps everything for an empty field", () => {
    expect(ids("")).toEqual(["a", "b", "c"]);
    expect(ids("   ")).toEqual(["a", "b", "c"]);
  });

  it("needs every word, in any order, in the title, the artist or the file name", () => {
    expect(ids("lanterns sea")).toEqual(["a"]);
    expect(ids("SEA")).toEqual(["a"]);
    expect(ids("beyonce")).toEqual(["b"]);
    expect(ids("take-3 wav")).toEqual(["c"]);
    expect(ids("sea love")).toEqual([]);
  });

  it("does not match a folder name of a file's path", () => {
    expect(ids("band")).toEqual([]);
  });
});
