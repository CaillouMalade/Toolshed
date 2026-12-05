import { describe, expect, it } from "vitest";
import { chosenUpload, initialLinkState, linkReducer, type LinkAction, type LinkState } from "./linkState";
import { deezerAlbum, deezerTrack, youtubeTrack } from "./test/linkFixtures";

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
    expect(s.from?.collection.title).toBe("Low Tide");
    s = linkReducer(s, { type: "lookup_done", seq: 2, resolved: deezerTrack() });
    expect(s.lookup.status).toBe("track");
    s = linkReducer(s, { type: "back_to_collection" });
    expect(s.lookup).toMatchObject({ status: "collection", url: "https://www.deezer.com/album/9000" });
  });

  it("clears everything but the lookup number", () => {
    const s = apply([{ type: "text", text: "abc" }, { type: "lookup_started", url: DEEZER, seq: 4 }, { type: "clear" }]);
    expect(s).toEqual({ ...initialLinkState, seq: 4 });
  });
});
