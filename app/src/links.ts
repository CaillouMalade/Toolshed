// Links instead of files: recognising one in typed, pasted or dropped text, and the words the
// link card and the error panel use. Pure, so every rule is unit-tested (links.test.ts).
// The engine does the real work (engine/CONTRACT.md, "Links").

import type { AppError, MatchCandidate, ResolvedTrack } from "./contract";
import { formatTime } from "./mixer/clock";

/** Hosts accepted without "https://" in front ("youtu.be/abc" is how people paste them). */
const BARE_HOSTS = /^(?:www\.|m\.)?(?:music\.youtube\.com|youtube\.com|youtu\.be|deezer\.com|deezer\.page\.link|link\.deezer\.com|dzr\.page\.link|soundcloud\.com|on\.soundcloud\.com|[\w-]+\.bandcamp\.com|bandcamp\.com|open\.spotify\.com|music\.apple\.com)\//i;

/** The link in some text: the text itself if it is one, else the first http(s) URL inside it. */
export function linkFromText(text: string): string | null {
  const t = text.trim().replace(/^<|>$/g, "").replace(/^["']|["']$/g, "").trim();
  if (!t) return null;
  if (/^https?:\/\/\S+$/i.test(t)) return t;
  if (!/\s/.test(t) && BARE_HOSTS.test(t)) return `https://${t}`;
  // A paste like "Listen to Sea Glass on Deezer: https://deezer.page.link/abc" (a share sheet).
  const inside = /https?:\/\/[^\s<>"']+/i.exec(t);
  return inside ? inside[0].replace(/[.,;:!?)\]]+$/, "") : null;
}

export function looksLikeLink(text: string): boolean {
  return linkFromText(text) !== null;
}

/** "3:46", or null when unknown. */
export function formatDuration(seconds: number | null | undefined): string | null {
  return typeof seconds === "number" && seconds > 0 ? formatTime(seconds) : null;
}

/** What the card says about how sure the match is, and in which tone. */
export function confidenceNote(c: MatchCandidate): { tone: "success" | "warning"; text: string } {
  if (c.confidence === "high") return { tone: "success", text: "Same recording, as far as the title, the artist and the length tell." };
  if (c.confidence === "medium") return { tone: "warning", text: "Probably the same recording: listen to the first seconds to check." };
  return { tone: "warning", text: "Not sure this is the same recording: check it, or pick another one below." };
}

/** "same title · same length · official audio" (the reasons, then the warnings). */
export function candidateSummary(c: MatchCandidate): string {
  return [...c.reasons, ...c.warnings].join(" · ");
}

/** The run's name: "Artist - Title", without naming the artist twice when the upload's title
 * already starts with it ("Daft Punk - Harder, Better..." uploaded by Daft Punk). */
export function trackLabel(r: Pick<ResolvedTrack, "title" | "artist">): string {
  if (!r.artist) return r.title;
  if (r.title.toLowerCase().startsWith(`${r.artist.toLowerCase()} - `)) return r.title;
  return `${r.artist} - ${r.title}`;
}

/** What the error panel says for a link failure: a title and one hint. `retry` when trying again can help. */
const LINK_ERRORS: Record<string, { title: string; hint: string; retry: boolean }> = {
  network: { title: "No connection", hint: "Check the internet connection, then try again.", retry: true },
  private: { title: "This video is private", hint: "Only its owner can watch it. Try another upload of the same song.", retry: false },
  unavailable: { title: "This video or track is not available", hint: "It may have been removed. Try another upload of the same song.", retry: false },
  age_restricted: {
    title: "This video is age-restricted",
    hint: "YouTube only plays it to signed-in adults, and the app does not sign in. Try another upload of the same song.",
    retry: false,
  },
  geo_blocked: { title: "Not available in your country", hint: "Try another upload of the same song.", retry: false },
  login_required: { title: "The site asked to sign in", hint: "The app does not sign in to sites. Try later, or another upload of the same song.", retry: true },
  drm: { title: "This is copy-protected", hint: "It cannot be fetched. Try another upload, or a file you have.", retry: false },
  drm_site: { title: "This site's music is copy-protected", hint: "Paste a Deezer, YouTube, YouTube Music, SoundCloud or Bandcamp link instead.", retry: false },
  unsupported: { title: "This link is not supported", hint: "Paste a Deezer, YouTube, YouTube Music, SoundCloud or Bandcamp link, or choose a file.", retry: false },
  live: { title: "This is a live stream", hint: "Only finished videos can be fetched.", retry: false },
  too_long: { title: "This is too long", hint: "Links are limited to 30 minutes. A longer recording can still be used as a file.", retry: false },
  not_found: { title: "Nothing was found at this link", hint: "Check that the link is complete (copy it again from the share button).", retry: false },
  no_match: { title: "No matching video on YouTube", hint: "Paste a YouTube link of the song directly, or choose a file.", retry: false },
  collection: { title: "This is an album or a playlist", hint: "Paste the link again and pick one track.", retry: false },
  rate_limited: { title: "The site is refusing requests for now", hint: "Wait a minute, then try again.", retry: true },
  site_changed: {
    title: "The page could not be read",
    hint: "Sites change often; updating yt-dlp in the engine usually fixes this (engine/README.md, \"Keeping yt-dlp up to date\").",
    retry: true,
  },
};

/** The phone's yt-dlp comes with the app: a newer app is what updates it. */
const PHONE_SITE_CHANGED_HINT = "Sites change often; a newer version of the app usually fixes this.";

export function linkErrorView(error: AppError, phone = false): { title: string; hint: string; retry: boolean } | null {
  const isLinkError = error.reason || error.engine_error_type === "network" || error.engine_error_type === "source";
  if (!isLinkError) return null;
  const view = LINK_ERRORS[error.reason ?? ""] ?? (error.engine_error_type === "network" ? LINK_ERRORS.network : LINK_ERRORS.site_changed);
  return phone && view === LINK_ERRORS.site_changed ? { ...view, hint: PHONE_SITE_CHANGED_HINT } : view;
}
