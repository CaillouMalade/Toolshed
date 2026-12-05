// The link field (next to "Choose a file…") and the card that shows what a link will fetch:
// thumbnail, title, artist, length and source; for a Deezer track, the YouTube upload it was
// matched with and the other candidates; for an album or a playlist, its tracks to pick from.

import { useEffect, useRef, type FormEvent } from "react";
import type { MatchCandidate, ResolvedCollection, ResolvedTrack } from "../contract";
import { explainError } from "../errors";
import { candidateSummary, confidenceNote, formatDuration } from "../links";
import type { LinkState } from "../linkState";
import { Icon } from "./Icon";
import { Notice } from "./Panels";

export const TERMS_NOTE =
  "Downloading from YouTube and other sites may go against their terms of use. This is for personal use, with music you have the right to use.";

interface FieldProps {
  link: LinkState;
  /** "Or paste a link" next to the file button; just "Link" in the dialog that is already about links. */
  label?: string;
  disabled: boolean;
  onText: (text: string) => void;
  onSubmit: (text: string) => void;
  onClear: () => void;
}

/** The field and its button. Enter looks the link up; Escape empties the field. */
export function LinkField({ link, label = "Or paste a link", disabled, onText, onSubmit, onClear }: FieldProps) {
  const busy = link.lookup.status === "resolving";
  const failed = link.lookup.status === "error";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (link.text.trim()) onSubmit(link.text);
  };
  return (
    <form className="link-form" onSubmit={submit} role="search" aria-label="Look up a link">
      <label className="label" htmlFor="link-input">
        {label}
      </label>
      <div className="link-row">
        <input
          id="link-input"
          className={`input link-input${failed ? " input-error" : ""}`}
          type="text"
          inputMode="url"
          value={link.text}
          placeholder="https://…"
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
        <button type="submit" className="btn btn-secondary" disabled={disabled || busy || !link.text.trim()}>
          <Icon name="link" size={18} />
          {busy ? "Looking up…" : "Look up"}
        </button>
      </div>
      <p className="hint" id="link-hint">
        Ctrl+V anywhere in the window pastes a link. Deezer tracks are found on YouTube, since Deezer's own audio is copy-protected.
      </p>
      <p className="hint link-terms" data-testid="link-terms">
        {TERMS_NOTE}
      </p>
    </form>
  );
}

function Thumb({ data, size }: { data?: string | null; size: "cover" | "video" | "small" }) {
  // Only data: URIs are shown: the window never loads an image from the network itself.
  if (!data || !data.startsWith("data:image/")) return <span className={`thumb thumb-${size} thumb-empty`} aria-hidden />;
  return <img className={`thumb thumb-${size}`} src={data} alt="" />;
}

interface CardProps {
  link: LinkState;
  onChoose: (url: string) => void;
  onStart: () => void;
  onPickTrack: (url: string) => void;
  onBackToCollection: () => void;
  onClear: () => void;
  /** Where focus goes when a lookup ends: the card's main button. */
  autoFocus?: boolean;
}

/** What the lookup found, or that it is under way, or why it failed. Nothing when the field is empty. */
export function LinkCard(props: CardProps) {
  const { link } = props;
  const l = link.lookup;
  if (l.status === "empty") return null;
  if (l.status === "resolving") {
    return (
      <div className="sketch card link-card link-card-busy" data-testid="link-card" data-state="resolving">
        <Notice tone="info" role="status">
          Looking up the link… (a few seconds)
        </Notice>
      </div>
    );
  }
  if (l.status === "error") {
    // The link's own reasons first (errors.ts asks links.ts), then the app's other errors
    // (no engine, an engine too old for links...), with the same titles as the error panel.
    const view = explainError(l.error);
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
  if (l.status === "collection") return <CollectionCard resolved={l.resolved} {...props} />;
  return <TrackCard resolved={l.resolved} chosen={l.chosen} {...props} />;
}

function TrackCard({ resolved: r, chosen, link, onChoose, onStart, onBackToCollection, onClear, autoFocus }: CardProps & { resolved: ResolvedTrack; chosen: string }) {
  const start = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus) start.current?.focus();
  }, [autoFocus, r]);
  const match = r.match;
  const duration = formatDuration(r.duration_s);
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

      <div className="actions">
        <button ref={start} type="button" className="btn btn-primary" onClick={onStart} data-testid="link-start">
          <Icon name="play" size={18} />
          Separate this track
        </button>
        {link.from && (
          <button type="button" className="btn" onClick={onBackToCollection}>
            Back to the {link.from.collection.type === "album" ? "album" : "playlist"}
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={onClear}>
          Clear
        </button>
      </div>
      <p className="hint link-page">
        Will fetch <span className="link-url">{chosen}</span>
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
          <h3 id="link-card-title" className="link-title">
            {c.title}
          </h3>
          <p className="link-facts">{[c.artist, `${c.total} tracks`].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      <p className="link-pick-prompt">The app separates one track at a time: pick one.</p>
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
