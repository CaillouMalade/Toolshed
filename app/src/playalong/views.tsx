// The moving parts of the play-along card: the chord strip, the tab strip, and lists that
// seek (lyric lines, every chord). Each is drawn from the playback time `t` alone, so speed,
// the A-B loop and seeking need nothing of their own: the strips follow wherever `t` goes.
//
// Time runs left to right on the strips, as in written music, whatever the page direction:
// their geometry is physical (`left`, translateX) on purpose.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { stemStyle } from "../describe";
import type { ChordSegment, TabResult } from "./types";
import { activeAt, inWindow, stripView, timeAtX } from "./timeline";

const isBrowser = typeof window !== "undefined";
const useIsoLayoutEffect = isBrowser ? useLayoutEffect : useEffect;

/** The user's reduced-motion setting, followed live. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => isBrowser && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const update = () => setReduced(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** The width of an element, kept up to date (a fallback until it has been measured). */
function useWidth<T extends HTMLElement>(fallback: number): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth || fallback);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fallback]);
  return [ref, width];
}

/** Click on a strip: seek to the time under the pointer. */
function seekHandler(shift: number, pxPerSecond: number, onSeek: (t: number) => void) {
  return (e: MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    onSeek(timeAtX(e.clientX - rect.left, { shift }, pxPerSecond));
  };
}

const CHORD_PX_PER_S = 70;
/** About how wide a chord name or fret number is drawn, in px (semibold, 15-17 px text). */
const labelWidth = (text: string) => 12 + 10 * text.length;

/**
 * The chord line: a box per chord, moving under a fixed playhead (or paged with reduced
 * motion). Pointer only: the keyboard way to the same places is the list of every chord.
 */
export function ChordStrip({ chords, t, name, onSeek, paged }: { chords: readonly ChordSegment[]; t: number; name: (c: ChordSegment) => string; onSeek: (t: number) => void; paged: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const view = stripView(t, CHORD_PX_PER_S, width, Math.min(160, width * 0.25), paged);
  const now = activeAt(chords, t);
  return (
    <div ref={ref} className="pa-strip chord-strip" aria-hidden="true" title="Click to play from here" onClick={seekHandler(view.shift, CHORD_PX_PER_S, onSeek)} data-testid="chord-strip">
      <div className="pa-strip-track" style={{ transform: `translateX(${-view.shift}px)` }}>
        {inWindow(chords, view.from, view.to).map((c) => {
          if (c.label === "N") return null;
          const width = Math.max(8, (c.end - c.start) * CHORD_PX_PER_S - 4);
          const label = name(c);
          // A cut name reads as another chord (A#m as A): a box too short for its name says "…".
          return (
            <span key={c.start} className={c === now ? "chord-box chord-box-now" : "chord-box"} style={{ left: c.start * CHORD_PX_PER_S, width }}>
              {width >= labelWidth(label) ? label : "…"}
            </span>
          );
        })}
      </div>
      <span className="pa-playhead" style={{ left: view.playheadX }} />
    </div>
  );
}

const TAB_PX_PER_S = 140;
const ROW_PX = 26;

/** The tab: one line per string (highest on top), fret numbers where notes start, beats faint. */
export function TabStrip({ tab, t, onSeek, paged }: { tab: TabResult; t: number; onSeek: (t: number) => void; paged: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const view = stripView(t, TAB_PX_PER_S, width, Math.min(140, width * 0.2), paged);
  const strings = tab.instrument.string_names.length;
  const rowTop = (s: number) => (strings - 1 - s) * ROW_PX + ROW_PX / 2;
  const notes = inWindow(tab.notes, view.from, view.to);
  const beats = tab.beats.filter((b) => b >= view.from && b <= view.to);
  const lastEnd: Record<number, number> = {};
  return (
    <div className="tab-view" style={{ ...stemStyle(tab.stem), "--tab-rows": strings } as CSSProperties}>
      <ol className="tab-names" aria-hidden="true">
        {[...tab.instrument.string_names].reverse().map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ol>
      <div ref={ref} className="pa-strip tab-strip" aria-hidden="true" title="Click to play from here" onClick={seekHandler(view.shift, TAB_PX_PER_S, onSeek)} data-testid="tab-strip">
        <div className="pa-strip-track" style={{ transform: `translateX(${-view.shift}px)` }}>
          {beats.map((b) => (
            <span key={b} className="tab-beat" style={{ left: b * TAB_PX_PER_S }} />
          ))}
          {notes.map((n) => {
            const state = n.start <= t && t < n.end ? " tab-note-on" : n.end <= t ? " tab-note-past" : "";
            // Two notes on one string closer than a number's width: the later number moves
            // right just enough to stay readable (its ringing band stays at its true time).
            const x = n.start * TAB_PX_PER_S;
            const nudge = Math.max(0, (lastEnd[n.string] ?? -Infinity) - x);
            lastEnd[n.string] = x + nudge + labelWidth(String(n.fret)) - 6;
            return (
              <span key={`${n.start}-${n.string}`} className={`tab-note${state}`} style={{ left: x, top: rowTop(n.string) }}>
                <span className="tab-sustain" style={{ width: Math.max(0, (n.end - n.start) * TAB_PX_PER_S) }} />
                <span className="tab-fret" style={nudge > 0 ? { marginLeft: nudge } : undefined}>
                  {n.fret}
                </span>
              </span>
            );
          })}
        </div>
        <span className="pa-playhead" style={{ left: view.playheadX }} />
      </div>
    </div>
  );
}

/**
 * A list of places in the song (lyric lines, chords): each is a button that plays from there.
 * One tab stop for the whole list (the current item); the arrows, Home, End and the page keys move between
 * items, and those keys stop here so they do not also move the mixer's highlighted row.
 */
export function SeekList<T extends { start: number }>({
  items,
  current,
  label,
  render,
  onSeek,
  className,
  listRef,
  itemLabel,
}: {
  items: readonly T[];
  current: number;
  label: string;
  render: (item: T, index: number) => ReactNode;
  /** Each button's spoken name, when what it shows does not read well as text (lyrics with chords over the words). */
  itemLabel?: (item: T, index: number) => string;
  onSeek: (t: number) => void;
  className?: string;
  listRef?: RefObject<HTMLOListElement | null>;
}) {
  const ownRef = useRef<HTMLOListElement | null>(null);
  const ref = listRef ?? ownRef;
  const [focused, setFocused] = useState<number | null>(null);
  const tabbable = focused ?? Math.max(0, current);

  const moveTo = (i: number) => {
    const next = Math.max(0, Math.min(items.length - 1, i));
    setFocused(next);
    ref.current?.querySelector<HTMLButtonElement>(`[data-index="${next}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLOListElement>) => {
    const at = focused ?? Math.max(0, current);
    // In a list laid out in columns (the chords), Up and Down move a row, Left and Right one item.
    const cols = columnsOf(ref.current);
    const moves: Record<string, number> = {
      ArrowDown: at + cols,
      ArrowUp: at - cols,
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      Home: 0,
      End: items.length - 1,
      PageDown: at + 5 * cols,
      PageUp: at - 5 * cols,
    };
    if (!(e.key in moves) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    moveTo(moves[e.key]);
  };

  return (
    <ol
      ref={ref}
      className={className}
      aria-label={label}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
      }}
    >
      {items.map((item, i) => (
        <li key={i}>
          <button
            type="button"
            data-index={i}
            tabIndex={i === tabbable ? 0 : -1}
            aria-current={i === current ? "true" : undefined}
            aria-label={itemLabel?.(item, i)}
            onFocus={() => setFocused(i)}
            onClick={() => onSeek(item.start)}
          >
            {render(item, i)}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** How many items share the first row of a list (1 for a plain list). */
function columnsOf(list: HTMLOListElement | null): number {
  const items = list ? Array.from(list.children) as HTMLElement[] : [];
  if (items.length < 2) return 1;
  const top = items[0].offsetTop;
  let n = 1;
  while (n < items.length && items[n].offsetTop === top) n++;
  return n;
}

/**
 * Keep the current item of a scrolling list in view: about a third of the way down, so the
 * lines to come show. It scrolls the list itself (never the page), only when following is
 * on and the keyboard is not inside the list, and jumps instead of gliding with reduced motion.
 */
export function useFollow(listRef: RefObject<HTMLElement | null>, current: number, follow: boolean, reduced: boolean) {
  useEffect(() => {
    const list = listRef.current;
    if (!list || !follow || current < 0) return;
    if (list.contains(document.activeElement)) return;
    const item = list.querySelector<HTMLElement>(`[data-index="${current}"]`);
    if (!item) return;
    const top = list.scrollTop + item.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
    list.scrollTo({ top: Math.max(0, top), behavior: reduced ? "auto" : "smooth" });
  }, [listRef, current, follow, reduced]);
}
