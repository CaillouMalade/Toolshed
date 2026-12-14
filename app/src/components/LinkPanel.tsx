import { isMac } from "../zoom";
// The one field (next to "Choose a file…": a song's artist or title, or a link) and the card
// that shows what it found: songs to pick from; for a link, thumbnail, title, artist, length and
// source; for a Deezer track, the YouTube upload it was matched with and the other candidates;
// for an album or a playlist, its tracks to pick from; and, when the track was separated
// before, the way to open it from the library at once.

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LibraryEntry, MatchCandidate, ResolvedCollection, ResolvedTrack, SearchResults } from "../contract";
import { explainError } from "../errors";
import { formatCreated } from "../library";
import { candidateSummary, confidenceNote, formatDuration, looksLikeLink } from "../links";
import { backLabel, type LinkState } from "../linkState";
import { Icon } from "./Icon";
import { InfoTip } from "./InfoTip";
import { downloadSize, Notice } from "./Panels";
import { formatEstimate } from "../estimate";
import { isAndroidApp } from "../mobile/android";

export const TERMS_NOTE =
  "Downloading from YouTube and other sites may go against their terms of use. This is for personal use, with music you have the right to use.";

interface FieldProps {
  link: LinkState;
  label?: string;
  disabled: boolean;
  onText: (text: string) => void;
  onSubmit: (text: string) => void;
  onClear: () => void;
}

/** The field and its button. Enter searches (or looks a link up); Escape empties the field. */
/** What the search field's status region says: "Searching for “x”…", "12 songs found", or nothing. */
export function lookupWords(l: LinkState["lookup"]): string {
  if (l.status === "searching") return `Searching for “${l.query}”…`;
  if (l.status === "resolving") return "Looking up the link…";
  if (l.status === "results") {
    const n = l.found.results.length;
    return n === 0 ? `Nothing found for “${l.found.query}”` : `${n} ${n === 1 ? "song" : "songs"} found for “${l.found.query}”`;
  }
  if (l.status === "collection") return `${l.resolved.collection.title}: ${l.resolved.collection.total} tracks`;
  if (l.status === "track") return `Found: ${l.resolved.title}`;
  return "";
}

export function LinkField({ link, label = "Search for a song, or paste a link", disabled, onText, onSubmit, onClear }: FieldProps) {
  const busy = link.lookup.status === "resolving" || link.lookup.status === "searching";
  const failed = link.lookup.status === "error";
  // The button says what Enter will do: a link is looked up, anything else is searched for.
  const isLink = looksLikeLink(link.text);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (link.text.trim() && !busy) onSubmit(link.text);
  };
  return (
    <form className="link-form" onSubmit={submit} role="search" aria-label="Find a track">
      <label className="label" htmlFor="link-input">
        {label}
      </label>
      <div className="link-row">
        <input
          id="link-input"
          className={`input link-input${failed ? " input-error" : ""}`}
          type="text"
          value={link.text}
          placeholder="Artist and song, or a link"
          spellCheck={false}
          autoComplete="off"
          disabled={disabled}
          aria-invalid={failed || undefined}
          aria-describedby={failed ? "link-error link-hint" : "link-hint"}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && link.text) {
              e.preventDefault();
              onClear();
            }
          }}
        />
        {/* aria-disabled while it runs, not disabled: a disabled button drops the keyboard focus. */}
        <button type="submit" className="btn btn-secondary" disabled={disabled || (!busy && !link.text.trim())} aria-disabled={busy || undefined}>
          <Icon name={isLink ? "link" : "search"} size={18} />
          {busy ? (link.lookup.status === "searching" ? "Searching…" : "Looking up…") : isLink ? "Look up" : "Search"}
        </button>
        <InfoTip label="About downloading" testId="link-terms">{TERMS_NOTE}</InfoTip>
      </div>
      {/* The field's description, for screen readers; the placeholder says it on screen. */}
      <p className="visually-hidden" id="link-hint">
        An artist or a title, or a YouTube, SoundCloud, Bandcamp or Deezer link.{isAndroidApp() ? "" : ` ${isMac() ? "Cmd" : "Ctrl"}+V anywhere in the window pastes a link.`}
      </p>
      {/* One region, always there, says what the search is doing and what it found: the cards
          come and go, and a region that appears with its text is often not read. */}
      <p className="visually-hidden" role="status" data-testid="link-announce">
        {lookupWords(link.lookup)}
      </p>
    </form>
  );
}

export function Thumb({ data, size }: { data?: string | null; size: "cover" | "video" | "small" | "square" }) {
  // Only data: URIs are shown: the window never loads an image from the network itself.
  if (!data || !data.startsWith("data:image/")) return <span className={`thumb thumb-${size} thumb-empty`} aria-hidden />;
  return <img className={`thumb thumb-${size}`} src={data} alt="" />;
}

interface CardProps {
  link: LinkState;
  onChoose: (url: string) => void;
  onStart: () => void;
  /** Open the library's copy of this track (`link.hit`). */
  onOpenHit: (entry: LibraryEntry) => void;
  onPickTrack: (url: string) => void;
  onBackToCollection: () => void;
  onClear: () => void;
  /** Where focus goes when a lookup ends: the card's main button. */
  autoFocus?: boolean;
  /** Seconds separating `durationS` seconds of music takes on this machine, or null when unknown. */
  estimateFor?: (durationS: number) => number | null;
  /** "up to" when that time is only a bound (estimate.ts, the Apple GPU). */
  estimateWording?: "about" | "up to";
  /** The separation model's weights still to download before the first run (MB), else null. */
  modelDownloadMb?: number | null;
}

/**
 * A lookup's card may take the focus when it ends, a few seconds after the search: only when the
 * focus is lost, or still on the search field, its form or a link card, never once the user has
 * moved on (into the library list, say).
 */
function focusIsFree(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || !!a.closest(".link-form, .link-card");
}

/** What the lookup found, or that it is under way, or why it failed. Nothing when the field is empty. */
export function LinkCard(outer: CardProps) {
  // Clear and "Back to the album" take away the button that was pressed: the focus goes to the
  // search field, or to the album's title, instead of dropping to the page.
  const focusAfter = (fn: () => void, selector: string) => () => {
    fn();
    requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus());
  };
  const props: CardProps = {
    ...outer,
    onClear: focusAfter(outer.onClear, "#link-input"),
    onBackToCollection: focusAfter(outer.onBackToCollection, "#link-card-title"),
  };
  const { link } = props;
  const l = link.lookup;
  // A song picked from the results or an album: its button went with the list. If the lookup
  // then fails, the focus goes back to the search field, which the error describes.
  useEffect(() => {
    if (l.status === "error" && (document.activeElement === document.body || !document.activeElement)) document.getElementById("link-input")?.focus();
  }, [l.status]);
  if (l.status === "empty") return null;
  if (l.status === "searching") {
    return (
      <div className="sketch card link-card link-card-busy" data-testid="link-card" data-state="searching">
        <Notice tone="info">
          Searching Deezer for “{l.query}”…
        </Notice>
      </div>
    );
  }
  if (l.status === "resolving") {
    // Already separated: it opens from the library at once, while the lookup carries on.
    if (link.hit) return <HitCard hit={link.hit} {...props} />;
    return (
      <div className="sketch card link-card link-card-busy" data-testid="link-card" data-state="resolving">
        <Notice tone="info">
          Looking up the link… (a few seconds)
        </Notice>
      </div>
    );
  }
  if (l.status === "error") {
    // The link's own reasons first (errors.ts asks links.ts), then the app's other errors
    // (no engine, an engine too old for links...), with the same titles as the error panel.
    const view =
      l.search && l.error.kind === "invalid_input"
        ? { title: "This search cannot be run", hint: "Type a few words of the artist's name or the title." }
        : explainError(l.error);
    return (
      <div className="link-error" id="link-error" role="alert" data-testid="link-card" data-state="error" data-reason={l.error.reason ?? undefined}>
        <Notice tone="danger">
          <strong>{view.title}.</strong> {view.hint ?? ""}
        </Notice>
        {/* The engine's own words, for the details (and for a bug report). */}
        <p className="hint link-error-detail">{l.error.message}</p>
      </div>
    );
  }
  if (l.status === "results") return <ResultsCard found={l.found} {...props} />;
  if (l.status === "collection") return <CollectionCard resolved={l.resolved} {...props} />;
  return <TrackCard resolved={l.resolved} chosen={l.chosen} {...props} />;
}

/** "Already in your library: separated 3 Dec 2026." */
function hitNote(hit: LibraryEntry): string {
  const date = formatCreated(hit.created_utc);
  return date ? `Already in your library: separated ${date}.` : "Already in your library.";
}

/** A link being looked up that was separated before: open it now. */
function HitCard({ hit, onOpenHit, onClear, autoFocus }: CardProps & { hit: LibraryEntry }) {
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus && focusIsFree()) open.current?.focus();
  }, [autoFocus, hit]);
  // Filled after the card shows, so that a screen reader reads it as news.
  const [still, setStill] = useState("");
  useEffect(() => setStill("Still looking up the link, in case you want to separate it again."), []);
  return (
    <section className="sketch card link-card" aria-labelledby="link-card-title" data-testid="link-card" data-state="in-library">
      <div className="link-card-main">
        <Thumb data={hit.thumbnail_data} size="cover" />
        <div className="link-card-text">
          <h3 id="link-card-title" className="link-title">
            {hit.title}
          </h3>
          <p className="link-facts">{[hit.artist, formatDuration(hit.duration_s)].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      <Notice tone="success">{hitNote(hit)}</Notice>
      <div className="actions">
        <button ref={open} type="button" className="btn btn-primary" onClick={() => onOpenHit(hit)} data-testid="link-open-hit">
          <Icon name="play" size={18} />
          Open from your library
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClear}>
          Clear
        </button>
      </div>
      <p className="hint" role="status">
        {still}
      </p>
    </section>
  );
}

function TrackCard({ resolved: r, chosen, link, onChoose, onStart, onOpenHit, onBackToCollection, onClear, autoFocus, estimateFor, estimateWording, modelDownloadMb }: CardProps & { resolved: ResolvedTrack; chosen: string }) {
  const start = useRef<HTMLButtonElement>(null);
  const hit = link.hit;
  // Once per lookup: choosing another upload or a late library answer must not move the focus.
  useEffect(() => {
    if (autoFocus && focusIsFree()) start.current?.focus();
  }, [autoFocus, r]);
  // A library answer swaps the main button; only then, and only if the focus was on the old one.
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (autoFocus && hit && lost) start.current?.focus();
  }, [autoFocus, hit]);
  const match = r.match;
  const duration = formatDuration(r.duration_s);
  // The length of what will really be fetched: the chosen upload's when it says.
  const fetchedS = [r.match ? [r.match.best, ...r.match.alternatives].find((c) => c.url === chosen)?.duration_s : null, r.duration_s].find(
    (d): d is number => typeof d === "number" && d > 0,
  );
  const takes = fetchedS && estimateFor ? estimateFor(fetchedS) : null;
  const candidates = match ? [match.best, ...match.alternatives] : [];
  const picked = candidates.find((c) => c.url === chosen) ?? match?.best;
  const isBest = !match || chosen === match.best.url;
  return (
    <section className="sketch card link-card" aria-labelledby="link-card-title" data-testid="link-card" data-state="track">
      <div className="link-card-main">
        <Thumb data={r.thumbnail_data} size={r.source.site === "deezer" ? "cover" : "video"} />
        <div className="link-card-text">
          <p className="link-source">
            <span className="mark">From {r.source.name}</span>
          </p>
          <h3 id="link-card-title" className="link-title">
            {r.title}
          </h3>
          <p className="link-facts">
            {[r.artist, duration, r.deezer?.album].filter(Boolean).join(" · ")}
          </p>
        </div>
      </div>

      {match && picked && (
        <div className="link-match" data-testid="link-match">
          <h4 className="link-match-title">{isBest ? "Matched on YouTube" : "Your choice on YouTube"}</h4>
          <CandidateRow c={picked} />
          <Notice tone={isBest ? confidenceNote(picked).tone : "info"}>
            {isBest ? confidenceNote(picked).text : "You picked this upload instead of the best match."}
          </Notice>
          {match.alternatives.length > 0 && (
            <details className="link-alternatives" open={picked.confidence === "low" || undefined}>
              <summary>Not the right recording? Choose another upload ({candidates.length})</summary>
              <fieldset className="candidates">
                <legend className="visually-hidden">Upload to fetch</legend>
                {candidates.map((c, i) => (
                  <label key={c.url} className={`candidate${c.url === chosen ? " candidate-chosen" : ""}`}>
                    <input type="radio" name="link-candidate" value={c.url} checked={c.url === chosen} onChange={() => onChoose(c.url)} />
                    <CandidateRow c={c} best={i === 0} />
                  </label>
                ))}
              </fieldset>
            </details>
          )}
        </div>
      )}

      {hit && (
        <Notice tone="success" testId="link-hit">
          {hitNote(hit)}
        </Notice>
      )}
      <div className="actions">
        {hit ? (
          <>
            <button ref={start} type="button" className="btn btn-primary" onClick={() => onOpenHit(hit)} data-testid="link-open-hit">
              <Icon name="play" size={18} />
              Open from your library
            </button>
            <button type="button" className="btn" onClick={onStart} data-testid="link-start">
              Separate again
            </button>
          </>
        ) : (
          <button ref={start} type="button" className="btn btn-primary" onClick={onStart} data-testid="link-start">
            <Icon name="play" size={18} />
            Separate this track
          </button>
        )}
        {link.from && (
          <button type="button" className="btn" onClick={onBackToCollection}>
            {backLabel(link.from)}
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={onClear}>
          Clear
        </button>
      </div>
      <p className="hint link-page">
        Will fetch <span className="link-url">{chosen}</span>.
        {takes !== null && !hit ? <span className="link-takes"> Separating it takes {formatEstimate(takes, estimateWording)} after the download.</span> : null}
        {modelDownloadMb && !hit ? (
          <span className="link-takes"> The separation model downloads first, once ({downloadSize(modelDownloadMb)}).</span>
        ) : null}
      </p>
    </section>
  );
}

function CandidateRow({ c, best }: { c: MatchCandidate; best?: boolean }) {
  const facts = [c.channel, formatDuration(c.duration_s)].filter(Boolean).join(" · ");
  return (
    <span className="candidate-row">
      <Thumb data={c.thumbnail_data} size="small" />
      <span className="candidate-text">
        <span className="candidate-title">
          {c.title}
          {best && <span className="candidate-best"> (best match)</span>}
        </span>
        <span className="candidate-facts">{facts}</span>
        {candidateSummary(c) && (
          <span className={`candidate-why${c.warnings.length ? " candidate-why-warn" : ""}`}>{candidateSummary(c)}</span>
        )}
      </span>
    </span>
  );
}

/** Songs found by artist or title: pick one, and it is looked up like a pasted Deezer link. */
function ResultsCard({ found, onPickTrack, onClear, autoFocus }: CardProps & { found: SearchResults }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus && focusIsFree()) first.current?.focus();
  }, [autoFocus, found]);
  const n = found.results.length;
  return (
    <section className="sketch card link-card" aria-labelledby="link-card-title" data-testid="link-card" data-state="results">
      <p className="link-source">
        <span className="mark">Songs on {found.source.name}</span>
      </p>
      <h3 id="link-card-title" className="link-title results-title">
        {n === 0 ? `Nothing found for “${found.query}”` : `Results for “${found.query}”`}
      </h3>
      {n === 0 ? (
        <p className="results-empty">Check the spelling, or try the artist's name alone. A link or a file works too.</p>
      ) : (
        <>
          <ul className="track-list result-list" aria-label={`Songs found for ${found.query}`}>
            {found.results.map((t, i) => (
              <li key={`${t.index}-${t.url}`}>
                <button ref={i === 0 ? first : undefined} type="button" className="track-pick result-pick" onClick={() => onPickTrack(t.url)}>
                  <Thumb data={t.thumbnail_data} size="square" />
                  <span className="result-text">
                    <span className="result-title">{t.title}</span>
                    <span className="track-artist">{[t.artist, t.album].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="track-time">{formatDuration(t.duration_s) ?? ""}</span>
                </button>
              </li>
            ))}
          </ul>
          {found.total > n && <p className="hint">The {n} best of {found.total}.</p>}
        </>
      )}
      <div className="actions">
        <button type="button" className="btn btn-ghost" onClick={onClear}>
          Clear
        </button>
      </div>
    </section>
  );
}

function CollectionCard({ resolved: r, onPickTrack, onClear }: CardProps & { resolved: ResolvedCollection }) {
  const c = r.collection;
  const kind = c.type === "album" ? "album" : "playlist";
  return (
    <section className="sketch card link-card" aria-labelledby="link-card-title" data-testid="link-card" data-state="collection">
      <div className="link-card-main">
        <Thumb data={c.thumbnail_data} size="cover" />
        <div className="link-card-text">
          <p className="link-source">
            <span className="mark">
              {kind === "album" ? "Album" : "Playlist"} from {r.source.name}
            </span>
          </p>
          <h3 id="link-card-title" className="link-title" tabIndex={-1}>
            {c.title}
          </h3>
          <p className="link-facts">{[c.artist, `${c.total} tracks`].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      <ol className="track-list" aria-label={`Tracks of this ${kind}`}>
        {c.tracks.map((t) => (
          <li key={`${t.index}-${t.url}`}>
            <button type="button" className="track-pick" onClick={() => onPickTrack(t.url)}>
              <span className="track-no">{t.index + 1}</span>
              <span className="track-name">
                {t.title}
                {t.artist && t.artist !== c.artist ? <span className="track-artist"> · {t.artist}</span> : null}
              </span>
              <span className="track-time">{formatDuration(t.duration_s) ?? ""}</span>
            </button>
          </li>
        ))}
      </ol>
      {c.total > c.tracks.length && <p className="hint">Showing the first {c.tracks.length} of {c.total} tracks.</p>}
      <div className="actions">
        <button type="button" className="btn btn-ghost" onClick={onClear}>
          Clear
        </button>
      </div>
    </section>
  );
}
