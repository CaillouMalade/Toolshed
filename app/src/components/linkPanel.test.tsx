import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Resolved } from "../contract";
import { initialLinkState, linkReducer, type LinkState } from "../linkState";
import { deezerAlbum, deezerTrack, libraryEntry, searchResults, youtubeTrack } from "../test/linkFixtures";
import { LinkCard, LinkField, lookupWords, TERMS_NOTE } from "./LinkPanel";

const noop = () => {};
const card = (link: LinkState) =>
  renderToStaticMarkup(
    <LinkCard link={link} onChoose={noop} onStart={noop} onOpenHit={noop} onPickTrack={noop} onBackToCollection={noop} onClear={noop} />,
  );
const looked = (resolved: Resolved) =>
  linkReducer(linkReducer(initialLinkState, { type: "lookup_started", url: resolved.input_url, seq: 1 }), { type: "lookup_done", seq: 1, resolved });

describe("LinkField", () => {
  it("is a labelled field with the terms note next to it", () => {
    const html = renderToStaticMarkup(<LinkField link={initialLinkState} disabled={false} onText={noop} onSubmit={noop} onClear={noop} />);
    expect(html).toContain('<label class="label" for="link-input">Search for a song, or paste a link</label>');
    expect(html).toContain('aria-describedby="link-hint"');
    expect(html).toContain(TERMS_NOTE);
    // Nothing typed yet: the button waits.
    expect(html).toMatch(/<button type="submit"[^>]*disabled/);
  });

  it("marks the field invalid and points at the error when the lookup failed", () => {
    const failed = [
      { type: "lookup_started" as const, url: "https://x.example/a", seq: 1 },
      { type: "lookup_failed" as const, seq: 1, error: { kind: "engine_failed" as const, message: "Not supported.", reason: "unsupported" } },
    ].reduce(linkReducer, initialLinkState);
    const html = renderToStaticMarkup(<LinkField link={failed} disabled={false} onText={noop} onSubmit={noop} onClear={noop} />);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="link-error link-hint"');
    expect(card(failed)).toMatch(/role="alert"[^>]*data-reason="unsupported"/);
    expect(card(failed)).toContain("This link is not supported");
    expect(card(failed)).toContain('<p class="hint link-error-detail">Not supported.</p>');
  });
});

describe("LinkCard", () => {
  it("names a missing engine like the error panel does", () => {
    const failed = [
      { type: "lookup_started" as const, url: "https://youtu.be/a", seq: 1 },
      { type: "lookup_failed" as const, seq: 1, error: { kind: "engine_not_found" as const, message: "Engine not found: 'music-encoder-engine'." } },
    ].reduce(linkReducer, initialLinkState);
    expect(card(failed)).toContain("The engine was not found");
  });

  it("shows nothing for an empty field and a status line while looking up, announced by the field", () => {
    expect(card(initialLinkState)).toBe("");
    const busy = linkReducer(initialLinkState, { type: "lookup_started", url: "https://youtu.be/a", seq: 1 });
    expect(card(busy)).toContain("Looking up the link");
    // The card's line is not a live region of its own: the field's one region says it.
    expect(card(busy)).not.toContain('role="status"');
    const field = renderToStaticMarkup(<LinkField link={busy} disabled={false} onText={noop} onSubmit={noop} onClear={noop} />);
    expect(field).toMatch(/role="status" data-testid="link-announce">Looking up the link…</);
  });

  it("shows a Deezer track with its YouTube match and the other uploads to choose from", () => {
    const html = card(looked(deezerTrack()));
    expect(html).toContain("From Deezer");
    expect(html).toContain("Sea Glass");
    expect(html).toContain("Paper Lanterns · 3:34 · Low Tide");
    expect(html).toContain("Matched on YouTube");
    expect(html).toContain("Choose another upload (3)");
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).toContain("(best match)");
    expect(html).toContain("live version");
    expect(html).toContain('data-testid="link-start"');
    expect(html).toContain("Will fetch <span class=\"link-url\">https://www.youtube.com/watch?v=mockTopic01</span>");
  });

  it("says so when the user picked another upload than the best", () => {
    const picked = linkReducer(looked(deezerTrack()), { type: "choose", url: "https://www.youtube.com/watch?v=mockLive02" });
    const html = card(picked);
    expect(html).toContain("Your choice on YouTube");
    expect(html).toContain("You picked this upload instead of the best match.");
  });

  it("shows a direct YouTube link without a match section, and no image it cannot show", () => {
    const html = card(looked(youtubeTrack()));
    expect(html).toContain("From YouTube");
    expect(html).not.toContain("Matched on YouTube");
    expect(html).toContain("thumb-empty");
    expect(html).not.toContain("<img");
  });

  it("never shows a thumbnail that is not a data: image", () => {
    const r = youtubeTrack();
    r.thumbnail_data = "https://i.ytimg.com/vi/x/mqdefault.jpg";
    expect(card(looked(r))).not.toContain("<img");
  });

  it("lists an album's tracks as buttons", () => {
    const html = card(looked(deezerAlbum()));
    expect(html).toContain("Album from Deezer");
    expect(html.match(/class="track-pick"/g)).toHaveLength(3);
    expect(html).toContain("Guest Singer");
    expect(html).toContain("3 tracks");
  });
});

describe("searching and the library", () => {
  const field = (link: LinkState) => renderToStaticMarkup(<LinkField link={link} disabled={false} onText={noop} onSubmit={noop} onClear={noop} />);

  it("the button says Search for words and Look up for a link", () => {
    expect(field({ ...initialLinkState, text: "sea glass" })).toMatch(/<button type="submit"[^>]*>.*Search<\/button>/);
    expect(field({ ...initialLinkState, text: "youtu.be/abc" })).toMatch(/<button type="submit"[^>]*>.*Look up<\/button>/);
    const searching = linkReducer(initialLinkState, { type: "search_started", query: "sea glass", seq: 1 });
    expect(field(searching)).toContain("Searching…");
    expect(card(searching)).toContain("Searching Deezer for “sea glass”…");
  });

  it("lists the songs found as buttons, with how many more there are", () => {
    const found = linkReducer(linkReducer(initialLinkState, { type: "search_started", query: "sea glass", seq: 1 }), {
      type: "search_done",
      seq: 1,
      found: searchResults("sea glass", 3),
    });
    const html = card(found);
    expect(html).toContain("Results for “sea glass”");
    expect(html.match(/class="track-pick result-pick"/g)).toHaveLength(3);
    expect(html).toContain("Paper Lanterns · Low Tide");
    expect(html).toContain("The 3 best of 40.");
    expect(html).not.toContain("Add a word");
  });

  it("says what to try when nothing was found", () => {
    const none = linkReducer(linkReducer(initialLinkState, { type: "search_started", query: "zzz", seq: 1 }), {
      type: "search_done",
      seq: 1,
      found: searchResults("zzz", 0),
    });
    const html = card(none);
    expect(html).toContain("Nothing found for “zzz”");
    expect(html).toContain("Check the spelling");
    expect(html).not.toContain("track-pick");
  });

  it("a failed search is about the search, not about a file", () => {
    const failed = [
      { type: "search_started" as const, query: "x".repeat(300), seq: 1 },
      { type: "lookup_failed" as const, seq: 1, error: { kind: "invalid_input" as const, message: "That search is too long." } },
    ].reduce(linkReducer, initialLinkState);
    expect(card(failed)).toContain("This search cannot be run");
    expect(card(failed)).not.toContain("file");
  });

  it("offers the library's copy at once while the link is still being looked up", () => {
    const s = linkReducer(linkReducer(initialLinkState, { type: "lookup_started", url: "https://www.deezer.com/track/9000001", seq: 1 }), {
      type: "library_hit",
      seq: 1,
      entry: libraryEntry(),
    });
    const html = card(s);
    expect(html).toContain('data-state="in-library"');
    expect(html).toContain("Open from your library");
    expect(html).toMatch(/Already in your library: separated .*2026\./);
  });

  it("makes opening the library's copy the main action once the link is found, and separating again the second", () => {
    const s = linkReducer(looked(deezerTrack()), { type: "library_hit", seq: 1, entry: libraryEntry() });
    const html = card(s);
    expect(html).toMatch(/class="btn btn-primary"[^>]*data-testid="link-open-hit"/);
    expect(html).toMatch(/class="btn"[^>]*data-testid="link-start"[^>]*>Separate again/);
    expect(html).not.toContain("Separate this track");
  });
});

describe("ErrorPanel after a failed link run", () => {
  it("offers to go back to the link, and a file instead", async () => {
    const { ErrorPanel } = await import("./Panels");
    const html = renderToStaticMarkup(
      <ErrorPanel
        error={{ kind: "engine_failed", message: "Video unavailable (stage: fetch)", engine_error_type: "source", reason: "unavailable" }}
        onRetry={noop}
        onNewFile={noop}
        onOpenSettings={noop}
        onBackToLink={noop}
      />,
    );
    expect(html).toContain("This video or track is not available");
    expect(html).toContain("Back to the link");
    expect(html).toContain("Choose a file instead");
    // Retrying an unavailable video cannot help: going back to the card is the main action.
    expect(html).not.toContain("Try again");
    expect(html).toMatch(/class="btn btn-primary"[^>]*>.*Back to the link/);
  });
});

describe("LinkCard: how long it takes", () => {
  it("says the separation's time, and the model's first download when it is still to come", () => {
    const link = looked(youtubeTrack());
    const html = (mb: number | null) =>
      renderToStaticMarkup(
        <LinkCard link={link} onChoose={noop} onStart={noop} onOpenHit={noop} onPickTrack={noop} onBackToCollection={noop} onClear={noop} estimateFor={() => 40} modelDownloadMb={mb} />,
      );
    expect(html(null)).toContain("Separating it takes about 40 s after the download.");
    expect(html(null)).not.toContain("model downloads first");
    expect(html(699)).toContain("The separation model downloads first, once (699 MB).");
  });
});

describe("the search field's status region", () => {
  it("says what the search does and what it found, in one region", () => {
    const results = (n: number) =>
      ({ status: "results", found: { query: "rainy day", source: { name: "Deezer" }, results: Array.from({ length: n }, () => ({})) } }) as unknown as LinkState["lookup"];
    expect(lookupWords({ status: "searching", query: "rainy day" } as LinkState["lookup"])).toBe("Searching for “rainy day”…");
    expect(lookupWords(results(0))).toBe("Nothing found for “rainy day”");
    expect(lookupWords(results(1))).toBe("1 song found for “rainy day”");
    expect(lookupWords(results(12))).toBe("12 songs found for “rainy day”");
    expect(lookupWords({ status: "empty" } as LinkState["lookup"])).toBe("");
  });
});
