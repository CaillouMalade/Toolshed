import { describe, expect, it } from "vitest";
import { backLabel, chosenMeta, chosenUpload, initialLinkState, linkReducer, type LinkAction, type LinkState } from "./linkState";
import { deezerAlbum, deezerTrack, libraryEntry, searchResults, youtubeTrack } from "./test/linkFixtures";

const apply = (actions: LinkAction[], from: LinkState = initialLinkState) => actions.reduce(linkReducer, from);
const DEEZER = "https://www.deezer.com/track/9000001";

describe("linkReducer", () => {
  it("shows a lookup in progress, then the track with the best match chosen", () => {
    let s = apply([{ type: "lookup_started", url: DEEZER, seq: 1 }]);
    expect(s.lookup).toMatchObject({ status: "resolving", url: DEEZER });
    expect(s.text).toBe(DEEZER);
    s = linkReducer(s, { type: "lookup_done", seq: 1, resolved: deezerTrack() });
    expect(s.lookup).toMatchObject({ status: "track", chosen: "https://www.youtube.com/watch?v=mockTopic01" });
    expect(chosenUpload(s)).toEqual({ url: "https://www.youtube.com/watch?v=mockTopic01", title: "Paper Lanterns - Sea Glass" });
  });

  it("ignores an answer to an older lookup", () => {
    const s = apply([
      { type: "lookup_started", url: DEEZER, seq: 1 },
      { type: "lookup_started", url: "https://youtu.be/mockNight1", seq: 2 },
      { type: "lookup_done", seq: 1, resolved: deezerTrack() },
    ]);
    expect(s.lookup.status).toBe("resolving");
    const done = linkReducer(s, { type: "lookup_done", seq: 2, resolved: youtubeTrack() });
    expect(chosenUpload(done)?.title).toBe("Kite Harbour - Night Drive");
    // A late failure of the first lookup changes nothing either.
    expect(linkReducer(done, { type: "lookup_failed", seq: 1, error: { kind: "io", message: "x" } })).toBe(done);
  });

  it("keeps the error with the link that failed", () => {
    const s = apply([
      { type: "lookup_started", url: DEEZER, seq: 1 },
      { type: "lookup_failed", seq: 1, error: { kind: "engine_failed", message: "offline", reason: "network" } },
    ]);
    expect(s.lookup).toMatchObject({ status: "error", url: DEEZER, error: { reason: "network" } });
    expect(chosenUpload(s)).toBeNull();
  });

  it("lets the user pick another candidate, but only one the engine offered", () => {
    const s = apply([{ type: "lookup_started", url: DEEZER, seq: 1 }, { type: "lookup_done", seq: 1, resolved: deezerTrack() }]);
    const picked = linkReducer(s, { type: "choose", url: "https://www.youtube.com/watch?v=mockVideo03" });
    expect(chosenUpload(picked)?.url).toBe("https://www.youtube.com/watch?v=mockVideo03");
    expect(linkReducer(picked, { type: "choose", url: "https://evil.example/x" })).toBe(picked);
  });

  it("goes from an album to one of its tracks and back", () => {
    let s = apply([
      { type: "lookup_started", url: "https://www.deezer.com/album/9000", seq: 1 },
      { type: "lookup_done", seq: 1, resolved: deezerAlbum() },
    ]);
    expect(s.lookup.status).toBe("collection");
    s = linkReducer(s, { type: "lookup_started", url: DEEZER, seq: 2, fromCollection: true });
    // The field keeps the album's link while the track is looked up.
    expect(s.text).toBe("https://www.deezer.com/album/9000");
    expect(s.from?.kind === "choose_track" && s.from.collection.title).toBe("Low Tide");
    s = linkReducer(s, { type: "lookup_done", seq: 2, resolved: deezerTrack() });
    expect(s.lookup.status).toBe("track");
    s = linkReducer(s, { type: "back_to_collection" });
    expect(s.lookup).toMatchObject({ status: "collection", url: "https://www.deezer.com/album/9000" });
  });

  it("clears everything but the lookup number", () => {
    const s = apply([{ type: "text", text: "abc" }, { type: "lookup_started", url: DEEZER, seq: 4 }, { type: "clear" }]);
    expect(s).toEqual({ ...initialLinkState, seq: 4 });
  });

  it("searches, picks a song from the results, and goes back to them", () => {
    let s = apply([{ type: "search_started", query: "sea glass", seq: 1 }]);
    expect(s.lookup).toEqual({ status: "searching", query: "sea glass", seq: 1 });
    s = linkReducer(s, { type: "search_done", seq: 1, found: searchResults() });
    expect(s.lookup).toMatchObject({ status: "results", query: "sea glass" });
    s = linkReducer(s, { type: "lookup_started", url: "https://www.deezer.com/track/9100000", seq: 2, fromCollection: true });
    // The words stay in the field while the song is looked up.
    expect(s.text).toBe("sea glass");
    expect(s.from && backLabel(s.from)).toBe("Back to the results");
    s = linkReducer(s, { type: "lookup_done", seq: 2, resolved: deezerTrack() });
    expect(chosenMeta(s)).toEqual({
      title: "Sea Glass",
      artist: "Paper Lanterns",
      source_url: "https://www.deezer.com/track/9100000",
      site: "Deezer",
      thumbnail_data: "data:image/svg+xml;base64,PHN2Zy8+",
    });
    s = linkReducer(s, { type: "back_to_collection" });
    expect(s.lookup).toMatchObject({ status: "results", query: "sea glass" });
    expect(s.from).toBeNull();
  });

  it("ignores late search answers and keeps a failed search's words", () => {
    let s = apply([
      { type: "search_started", query: "sea glass", seq: 1 },
      { type: "search_started", query: "low tide", seq: 2 },
      { type: "search_done", seq: 1, found: searchResults("sea glass") },
    ]);
    expect(s.lookup.status).toBe("searching");
    s = linkReducer(s, { type: "lookup_failed", seq: 2, error: { kind: "engine_failed", message: "offline", reason: "network" } });
    expect(s.lookup).toMatchObject({ status: "error", url: "low tide", search: true });
  });

  it("remembers a library hit for the current lookup only, and a miss never hides a hit", () => {
    let s = apply([{ type: "lookup_started", url: DEEZER, seq: 3 }]);
    s = linkReducer(s, { type: "library_hit", seq: 2, entry: libraryEntry() });
    expect(s.hit).toBeNull();
    s = linkReducer(s, { type: "library_hit", seq: 3, entry: libraryEntry() });
    expect(s.hit?.id).toBe("20261203-100000-Sea_Glass");
    s = linkReducer(s, { type: "library_hit", seq: 3, entry: null });
    expect(s.hit).not.toBeNull();
    s = linkReducer(s, { type: "lookup_started", url: "https://youtu.be/mockNight1", seq: 4 });
    expect(s.hit).toBeNull();
  });

  it("names the way back after an album or a playlist", () => {
    expect(backLabel(deezerAlbum())).toBe("Back to the album");
    expect(backLabel({ ...deezerAlbum(), collection: { ...deezerAlbum().collection, type: "playlist" } })).toBe("Back to the playlist");
  });
});
