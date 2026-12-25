// The library: every track already separated, newest first, to open again at once or delete.
// Nothing is deleted without the user asking and confirming (src-tauri/src/library.rs).

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Library, LibraryEntry } from "../contract";
import { entryFacts, entryStorage, filterLibrary, formatBytes, formatCreated, repeatedTitles, trackCount } from "../library";
import { thisDevice } from "../mobile/android";
import { Icon } from "./Icon";
import { Thumb } from "./LinkPanel";
import { Modal } from "./Modal";
import { Notice } from "./Panels";

/** Where the tracks are kept, in the library's words. */
const device = thisDevice;

/** What the library shows: not read yet, read, or why it could not be read. */
export type LibraryState = { status: "loading" } | { status: "ready"; library: Library } | { status: "error"; message: string };

/** What the confirmation dialog is about: one track, one that cannot be opened, or every unfinished run. */
type Pending =
  | { kind: "entry"; entry: LibraryEntry }
  | { kind: "damaged"; id: string; title: string; bytes: number }
  | { kind: "unfinished"; count: number; bytes: number };

interface Props {
  state: LibraryState;
  /** The words in the search field narrow the list (a link or empty text shows everything). */
  filter: string;
  /** The run folder of the track in the mixer, marked "In the mixer". */
  openRunDir: string | null;
  onOpen: (entry: LibraryEntry) => void;
  /** Delete run folders; resolves once they are gone, rejects with a message. */
  /** `unfinishedOnly`: keep any of them that has finished since the list was read. */
  onDelete: (ids: string[], unfinishedOnly?: boolean) => Promise<void>;
  /** Where the heading sits in the outline: 2 on the start screen, 3 inside the dialog. */
  headingLevel?: 2 | 3;
  /** A find field of its own, under the heading (the Library dialog, where no search field is). */
  find?: ReactNode;
  /** Why the last track could not be opened, shown here, where the user clicked. */
  problem?: string | null;
}

/** How long the typing has to pause before the number of matches is read out. */
const ANNOUNCE_DELAY_MS = 500;

export function LibraryPanel({ state, filter, openRunDir, onOpen, onDelete, headingLevel = 2, problem = null, find = null }: Props) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  // After a delete: the position of the row that went, so the focus lands on its neighbour.
  const focusAfterDelete = useRef<number | null>(null);
  const Heading = headingLevel === 2 ? "h2" : "h3";

  const ready = state.status === "ready" ? state.library : null;
  const shown = ready ? filterLibrary(ready.entries, filter) : [];
  const total = ready?.entries.length ?? 0;
  const countText =
    shown.length === total ? "" : shown.length === 0 ? `No track in your library matches “${filter.trim()}”.` : `${shown.length} of ${total} match “${filter.trim()}”.`;
  // The list narrows at every key; the count is read out once the typing pauses.
  const [announced, setAnnounced] = useState(countText);
  useEffect(() => {
    const t = window.setTimeout(() => setAnnounced(countText), ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [countText]);

  useEffect(() => {
    const at = focusAfterDelete.current;
    if (at === null || pending) return;
    focusAfterDelete.current = null;
    const opens = section.current?.querySelectorAll<HTMLButtonElement>(".library-item .library-open");
    // The next row's Open button (the previous one after the last row), else the heading.
    const next = at >= 0 && opens && opens.length > 0 ? opens[Math.min(at, opens.length - 1)] : null;
    if (next) next.focus();
    else {
      const heading = section.current?.querySelector<HTMLElement>("#library-title");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
  });

  if (state.status === "loading") return null;
  if (state.status === "error") {
    return (
      <section className="library" aria-labelledby="library-title">
        <Heading id="library-title">Your library</Heading>
        <Notice tone="danger">The library could not be read: {state.message}</Notice>
      </section>
    );
  }

  const { entries, unfinished, damaged = [], total_bytes } = state.library;
  const twice = repeatedTitles(entries);
  const unfinishedBytes = unfinished.reduce((sum, u) => sum + u.bytes, 0);

  const confirm = async () => {
    if (!pending) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      if (pending.kind === "unfinished") await onDelete(unfinished.map((u) => u.id), true);
      else await onDelete([pending.kind === "entry" ? pending.entry.id : pending.id]);
      focusAfterDelete.current = pending.kind === "entry" ? Math.max(0, shown.findIndex((e) => e.id === pending.entry.id)) : -1;
      setPending(null);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e));
    } finally {
      setDeleting(false);
    }
  };

  const cancel = () => {
    setPending(null);
    setDeleteError(null);
  };

  return (
    <section ref={section} className="library" aria-labelledby="library-title" data-testid="library">
      <div className="library-head">
        <Heading id="library-title">
          <Icon name="shelf" size={22} />
          Your library
        </Heading>
        {entries.length > 0 && (
          <p className="hint library-total">
            {trackCount(entries.length)} · {formatBytes(total_bytes)} on this {device()}
          </p>
        )}
      </div>

      {entries.length > 0 && find}

      {problem && (
        <Notice tone="danger" role="alert">
          {problem}
        </Notice>
      )}

      {entries.length === 0 ? (
        <p className="library-empty">Nothing here yet.</p>
      ) : (
        <>
          {/* Always in the page, so that a change of count is read out without moving the focus. */}
          <p className="hint library-filter-count" role="status">
            {announced}
          </p>
          {shown.length > 0 && (
            <ul className="library-list" aria-label="Tracks in your library">
              {shown.map((e) => (
                <LibraryRow
                  key={e.id}
                  entry={e}
                  repeated={twice.has(e.title)}
                  isOpen={e.run_dir === openRunDir}
                  onOpen={onOpen}
                  onDelete={() => setPending({ kind: "entry", entry: e })}
                />
              ))}
            </ul>
          )}
        </>
      )}

      {damaged.map((d) => (
        <p key={d.id} className="hint library-unfinished">
          “{d.title}” cannot be opened: some of its files are missing or cannot be read. What is left ({formatBytes(d.bytes)}) is in the folder {d.id}.{" "}
          <button type="button" className="link" aria-label={`Delete ${d.title}, ${d.id}`} onClick={() => setPending({ kind: "damaged", ...d })}>
            Delete it
          </button>
        </p>
      ))}

      {unfinished.length > 0 && (
        <p className="hint library-unfinished">
          {unfinished.length === 1
            ? `1 run that did not finish takes ${formatBytes(unfinishedBytes)}.`
            : `${unfinished.length} runs that did not finish take ${formatBytes(unfinishedBytes)}.`}{" "}
          <button type="button" className="link" onClick={() => setPending({ kind: "unfinished", count: unfinished.length, bytes: unfinishedBytes })}>
            {unfinished.length === 1 ? "Remove the unfinished run" : "Remove the unfinished runs"}
          </button>
        </p>
      )}

      {pending && (
        <Modal
          titleId="delete-title"
          closeLabel="Cancel"
          className="confirm-dialog"
          canClose={!deleting}
          onClose={cancel}
        >
          <h2 id="delete-title">{pending.kind === "unfinished" ? "Remove the unfinished runs?" : `Delete “${pending.kind === "entry" ? pending.entry.title : pending.title}”?`}</h2>
          <p>
            {pending.kind === "entry"
              ? `Its separated parts (${formatBytes(pending.entry.bytes)}) are removed from this ${device()}.${pending.entry.is_link ? "" : " The original file is not touched."}`
              : pending.kind === "damaged"
              ? `Everything left of this track (${formatBytes(pending.bytes)}) is removed, with its practice notes and chord changes.`
              : `What they left behind (${formatBytes(pending.bytes)}) is removed. Nothing in your library is touched.`}
          </p>
          {deleteError && (
            <Notice tone="danger" role="alert">
              {deleteError}
            </Notice>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn btn-danger" onClick={deleting ? undefined : () => void confirm()} aria-disabled={deleting || undefined} data-testid="confirm-delete">
              <Icon name="trash" size={18} />
              {deleting ? "Deleting…" : pending.kind === "unfinished" ? "Remove runs" : "Delete track"}
            </button>
            <button type="button" className="btn" onClick={deleting ? undefined : cancel} aria-disabled={deleting || undefined}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

interface RowProps {
  entry: LibraryEntry;
  /** Another track has the same title: the date and time tell them apart, in the names too. */
  repeated: boolean;
  isOpen: boolean;
  onOpen: (e: LibraryEntry) => void;
  onDelete: () => void;
}

function LibraryRow({ entry: e, repeated, isOpen, onOpen, onDelete }: RowProps) {
  const when = repeated ? formatCreated(e.created_utc, undefined, true) : "";
  const name = when ? `${e.title}, separated ${when}` : e.title;
  return (
    <li className={`library-item${isOpen ? " library-item-open" : ""}`} data-id={e.id}>
      {e.thumbnail_data ? (
        <Thumb data={e.thumbnail_data} size="square" />
      ) : (
        <span className="thumb thumb-square library-file" aria-hidden>
          <Icon name={e.is_link ? "link" : "folder"} size={22} />
        </span>
      )}
      <div className="library-text">
        <p className="library-title">{e.title}</p>
        <p className="library-facts">{entryFacts(e)}</p>
        <p className="library-storage">{entryStorage(e, undefined, repeated)}</p>
      </div>
      <div className="library-actions">
        {isOpen ? (
          <span className="mark library-open-now">In the mixer</span>
        ) : (
          <>
            <button type="button" className="btn btn-sm library-open" onClick={() => onOpen(e)} aria-label={`Open ${name}`}>
              Open
            </button>
            <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onDelete} aria-label={`Delete ${name}`} title="Delete">
              <Icon name="trash" size={18} />
            </button>
          </>
        )}
      </div>
    </li>
  );
}
