import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Resolved } from "../contract";
import { initialLinkState, linkReducer, type LinkState } from "../linkState";
import { deezerAlbum, deezerTrack, youtubeTrack } from "../test/linkFixtures";
import { LinkCard, LinkField, TERMS_NOTE } from "./LinkPanel";

const noop = () => {};
const card = (link: LinkState) =>
  renderToStaticMarkup(<LinkCard link={link} onChoose={noop} onStart={noop} onPickTrack={noop} onBackToCollection={noop} onClear={noop} />);
const looked = (resolved: Resolved) =>
  linkReducer(linkReducer(initialLinkState, { type: "lookup_started", url: resolved.input_url, seq: 1 }), { type: "lookup_done", seq: 1, resolved });

describe("LinkField", () => {
  it("is a labelled field with the terms note next to it", () => {
    const html = renderToStaticMarkup(<LinkField link={initialLinkState} disabled={false} onText={noop} onSubmit={noop} onClear={noop} />);
    expect(html).toContain('<label class="label" for="link-input">Or paste a link</label>');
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

  it("shows nothing for an empty field and a status line while looking up", () => {
    expect(card(initialLinkState)).toBe("");
    const busy = linkReducer(initialLinkState, { type: "lookup_started", url: "https://youtu.be/a", seq: 1 });
    expect(card(busy)).toContain('role="status"');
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
