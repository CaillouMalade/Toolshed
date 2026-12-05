// The link field and its card as one pure reducer: what was typed, the lookup in progress,
// what the engine found (a track, or an album to pick from), the upload chosen, or the error.
// Each lookup carries a number, so an answer that arrives after a newer paste is ignored.

import type { AppError, Resolved, ResolvedCollection, ResolvedTrack } from "./contract";
import { trackLabel } from "./links";

export type LinkLookup =
  | { status: "empty" }
  | { status: "resolving"; url: string; seq: number }
  | { status: "track"; url: string; resolved: ResolvedTrack; chosen: string }
  | { status: "collection"; url: string; resolved: ResolvedCollection }
  | { status: "error"; url: string; error: AppError };

export interface LinkState {
  /** What is in the field. */
  text: string;
  lookup: LinkLookup;
  /** Number of the latest lookup. */
  seq: number;
  /** The album or playlist a track was picked from, to go back to it. */
  from: ResolvedCollection | null;
}

export type LinkAction =
  | { type: "text"; text: string }
  | { type: "lookup_started"; url: string; seq: number; fromCollection?: boolean }
  | { type: "lookup_done"; seq: number; resolved: Resolved }
  | { type: "lookup_failed"; seq: number; error: AppError }
  | { type: "choose"; url: string }
  | { type: "back_to_collection" }
  | { type: "clear" };

export const initialLinkState: LinkState = { text: "", lookup: { status: "empty" }, seq: 0, from: null };

export function linkReducer(state: LinkState, action: LinkAction): LinkState {
  switch (action.type) {
    case "text":
      return { ...state, text: action.text };

    case "lookup_started": {
      const seq = action.seq;
      const from = action.fromCollection && state.lookup.status === "collection" ? state.lookup.resolved : action.fromCollection ? state.from : null;
      // A track picked from an album keeps the album's link in the field.
      const text = action.fromCollection ? state.text : action.url;
      return { ...state, text, seq, from, lookup: { status: "resolving", url: action.url, seq } };
    }

    case "lookup_done": {
      if (state.lookup.status !== "resolving" || action.seq !== state.seq) return state;
      const url = state.lookup.url;
      const r = action.resolved;
      if (r.kind === "choose_track") return { ...state, lookup: { status: "collection", url, resolved: r } };
      return { ...state, lookup: { status: "track", url, resolved: r, chosen: r.page_url } };
    }

    case "lookup_failed":
      if (state.lookup.status !== "resolving" || action.seq !== state.seq) return state;
      return { ...state, lookup: { status: "error", url: state.lookup.url, error: action.error } };

    case "choose": {
      if (state.lookup.status !== "track") return state;
      const r = state.lookup.resolved;
      const known = [r.page_url, ...(r.match ? [r.match.best.url, ...r.match.alternatives.map((a) => a.url)] : [])];
      return known.includes(action.url) ? { ...state, lookup: { ...state.lookup, chosen: action.url } } : state;
    }

    case "back_to_collection":
      if (!state.from) return state;
      return { ...state, lookup: { status: "collection", url: state.from.input_url, resolved: state.from }, from: null };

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
