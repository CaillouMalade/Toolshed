// The one field and its card as one pure reducer: what was typed, the search or the lookup in
// progress, what the engine found (songs to pick from, a track, or an album to pick from), the
// upload chosen, whether that track is already in the library, or the error.
// Each search or lookup carries a number, so an answer that arrives after a newer one is ignored.

import type { AppError, LibraryEntry, Resolved, ResolvedCollection, ResolvedTrack, RunMeta, SearchResults } from "./contract";
import { trackLabel } from "./links";

export type LinkLookup =
  | { status: "empty" }
  | { status: "searching"; query: string; seq: number }
  | { status: "results"; query: string; found: SearchResults }
  | { status: "resolving"; url: string; seq: number }
  | { status: "track"; url: string; resolved: ResolvedTrack; chosen: string }
  | { status: "collection"; url: string; resolved: ResolvedCollection }
  | { status: "error"; url: string; error: AppError; search?: boolean };

/** A list a track was picked from: an album or playlist, or search results. */
export type PickedFrom = ResolvedCollection | SearchResults;

export interface LinkState {
  /** What is in the field. */
  text: string;
  lookup: LinkLookup;
  /** Number of the latest search or lookup. */
  seq: number;
  /** The album, playlist or search results a track was picked from, to go back to them. */
  from: PickedFrom | null;
  /** The newest run of this link already in the library, if any (found while the lookup runs). */
  hit: LibraryEntry | null;
}

export type LinkAction =
  | { type: "text"; text: string }
  | { type: "search_started"; query: string; seq: number }
  | { type: "search_done"; seq: number; found: SearchResults }
  | { type: "lookup_started"; url: string; seq: number; fromCollection?: boolean }
  | { type: "lookup_done"; seq: number; resolved: Resolved }
  | { type: "lookup_failed"; seq: number; error: AppError }
  | { type: "library_hit"; seq: number; entry: LibraryEntry | null }
  | { type: "choose"; url: string }
  | { type: "back_to_collection" }
  | { type: "clear" };

export const initialLinkState: LinkState = { text: "", lookup: { status: "empty" }, seq: 0, from: null, hit: null };

export function linkReducer(state: LinkState, action: LinkAction): LinkState {
  switch (action.type) {
    case "text":
      return { ...state, text: action.text };

    case "search_started": {
      const seq = action.seq;
      return { ...state, text: action.query, seq, from: null, hit: null, lookup: { status: "searching", query: action.query, seq } };
    }

    case "search_done":
      if (state.lookup.status !== "searching" || action.seq !== state.seq) return state;
      return { ...state, lookup: { status: "results", query: state.lookup.query, found: action.found } };

    case "lookup_started": {
      const seq = action.seq;
      const l = state.lookup;
      const list = l.status === "collection" ? l.resolved : l.status === "results" ? l.found : null;
      const from = action.fromCollection ? (list ?? state.from) : null;
      // A track picked from an album or from search results keeps the album's link or the words in the field.
      const text = action.fromCollection ? state.text : action.url;
      return { ...state, text, seq, from, hit: null, lookup: { status: "resolving", url: action.url, seq } };
    }

    case "lookup_done": {
      if (state.lookup.status !== "resolving" || action.seq !== state.seq) return state;
      const url = state.lookup.url;
      const r = action.resolved;
      if (r.kind === "choose_track") return { ...state, lookup: { status: "collection", url, resolved: r } };
      return { ...state, lookup: { status: "track", url, resolved: r, chosen: r.page_url } };
    }

    case "lookup_failed": {
      const l = state.lookup;
      if (action.seq !== state.seq) return state;
      if (l.status === "resolving") return { ...state, lookup: { status: "error", url: l.url, error: action.error } };
      if (l.status === "searching") return { ...state, lookup: { status: "error", url: l.query, error: action.error, search: true } };
      return state;
    }

    case "library_hit":
      // A miss never hides an earlier hit for the same lookup (the second check asks with more links).
      if (action.seq !== state.seq || (action.entry === null && state.hit)) return state;
      return { ...state, hit: action.entry };

    case "choose": {
      if (state.lookup.status !== "track") return state;
      const r = state.lookup.resolved;
      const known = [r.page_url, ...(r.match ? [r.match.best.url, ...r.match.alternatives.map((a) => a.url)] : [])];
      return known.includes(action.url) ? { ...state, lookup: { ...state.lookup, chosen: action.url } } : state;
    }

    case "back_to_collection": {
      const from = state.from;
      if (!from) return state;
      if (from.kind === "search") return { ...state, lookup: { status: "results", query: from.query, found: from }, from: null, hit: null };
      return { ...state, lookup: { status: "collection", url: from.input_url, resolved: from }, from: null, hit: null };
    }

    case "clear":
      return { ...initialLinkState, seq: state.seq };
  }
}

/** The upload that "Separate this track" will fetch, with the name of the run. */
export function chosenUpload(state: LinkState): { url: string; title: string } | null {
  if (state.lookup.status !== "track") return null;
  const r = state.lookup.resolved;
  return { url: state.lookup.chosen, title: trackLabel(r) };
}

/** What the library keeps about the chosen track: its title, artist, picture and the link looked up. */
export function chosenMeta(state: LinkState): RunMeta | null {
  if (state.lookup.status !== "track") return null;
  const r = state.lookup.resolved;
  return {
    title: r.title,
    artist: r.artist ?? null,
    source_url: state.lookup.url,
    site: r.source.name,
    thumbnail_data: r.thumbnail_data ?? null,
  };
}

/** The words of the list a track was picked from, for "Back to …". */
export function backLabel(from: PickedFrom): string {
  if (from.kind === "search") return "Back to the results";
  return from.collection.type === "album" ? "Back to the album" : "Back to the playlist";
}
