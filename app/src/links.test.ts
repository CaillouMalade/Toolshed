import { describe, expect, it } from "vitest";
import type { AppError } from "./contract";
import { candidateSummary, confidenceNote, formatDuration, linkErrorView, linkFromText, looksLikeLink, trackLabel } from "./links";
import { candidate } from "./test/linkFixtures";

describe("linkFromText", () => {
  it("takes a plain link as it is", () => {
    expect(linkFromText("https://www.deezer.com/track/3135556")).toBe("https://www.deezer.com/track/3135556");
    expect(linkFromText("  http://youtu.be/abc  ")).toBe("http://youtu.be/abc");
    expect(linkFromText("<https://soundcloud.com/a/b>")).toBe("https://soundcloud.com/a/b");
  });

  it("adds https:// to known hosts pasted without it", () => {
    expect(linkFromText("youtu.be/abc")).toBe("https://youtu.be/abc");
    expect(linkFromText("www.youtube.com/watch?v=abc")).toBe("https://www.youtube.com/watch?v=abc");
    expect(linkFromText("someone.bandcamp.com/track/x")).toBe("https://someone.bandcamp.com/track/x");
    expect(linkFromText("example.com/x")).toBeNull();
  });

  it("finds the link inside share text and drops trailing punctuation", () => {
    expect(linkFromText("Listen to Sea Glass on Deezer: https://deezer.page.link/abc123.")).toBe("https://deezer.page.link/abc123");
    expect(linkFromText("(see https://youtu.be/xyz)")).toBe("https://youtu.be/xyz");
  });

  it("refuses text with no link, and file paths", () => {
    expect(linkFromText("")).toBeNull();
    expect(linkFromText("just some words")).toBeNull();
    expect(linkFromText(String.raw`C:\music\song.mp3`)).toBeNull();
    expect(looksLikeLink("/home/me/song.mp3")).toBe(false);
    expect(looksLikeLink("https://youtu.be/a")).toBe(true);
  });
});

describe("link card words", () => {
  it("formats durations and leaves unknown ones out", () => {
    expect(formatDuration(226)).toBe("3:46");
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(0)).toBeNull();
  });

  it("says how sure a match is, in a tone that fits", () => {
    expect(confidenceNote(candidate())).toMatchObject({ tone: "success" });
    expect(confidenceNote(candidate({ confidence: "medium" })).text).toMatch(/Probably/);
    expect(confidenceNote(candidate({ confidence: "low" }))).toMatchObject({ tone: "warning" });
  });

  it("lists reasons then warnings", () => {
    expect(candidateSummary(candidate({ reasons: ["same title"], warnings: ["live version"] }))).toBe("same title · live version");
    expect(candidateSummary(candidate({ reasons: [], warnings: [] }))).toBe("");
  });

  it("names a run Artist - Title", () => {
    expect(trackLabel({ title: "Sea Glass", artist: "Paper Lanterns" })).toBe("Paper Lanterns - Sea Glass");
    expect(trackLabel({ title: "Untitled", artist: null })).toBe("Untitled");
    expect(trackLabel({ title: "Paper Lanterns - Sea Glass (Official Audio)", artist: "Paper Lanterns" })).toBe("Paper Lanterns - Sea Glass (Official Audio)");
  });
});

describe("linkErrorView", () => {
  const e = (over: Partial<AppError>): AppError => ({ kind: "engine_failed", message: "m", ...over });

  it("has a title and a hint for every reason the engine sends", () => {
    const reasons = ["network", "private", "unavailable", "age_restricted", "geo_blocked", "login_required", "drm", "drm_site", "unsupported",
      "live", "too_long", "not_found", "no_match", "collection", "rate_limited", "site_changed"];
    for (const reason of reasons) {
      const view = linkErrorView(e({ reason, engine_error_type: "source" }));
      expect(view?.title, reason).toBeTruthy();
      expect(view?.hint, reason).toBeTruthy();
    }
  });

  it("lets retry only where trying again can help", () => {
    expect(linkErrorView(e({ reason: "network", engine_error_type: "network" }))?.retry).toBe(true);
    expect(linkErrorView(e({ reason: "private", engine_error_type: "source" }))?.retry).toBe(false);
  });

  it("falls back by error type, and ignores errors that are not about links", () => {
    expect(linkErrorView(e({ engine_error_type: "network" }))?.title).toBe("No connection");
    expect(linkErrorView(e({ engine_error_type: "source", reason: "something_new" }))?.title).toBe("The page could not be read");
    expect(linkErrorView(e({ engine_error_type: "decode" }))).toBeNull();
  });
});
