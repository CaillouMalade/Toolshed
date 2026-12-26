// The moving parts of the play-along card: the chord strip, the tab and the lyrics. Each follows
// the playhead itself (playhead.ts): the strips and the tab move on
// every frame without React, and a list re-renders only when its current item changes. In
// v0.1 the whole card re-rendered on every frame. Speed, the A-B loop and seeking need nothing
// of their own: everything follows wherever the playhead goes.
//
// Time runs left to right on the strips, as in written music, whatever the page direction:
// their geometry is physical (`left`, translateX) on purpose.

import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { stemStyle } from "../describe";
import { useScheme } from "../design/scheme";
import { useTheme } from "../design/theme";
import { usePlayheadFrame, usePlayheadValue, type Playhead } from "../playhead";
import { drawTab, TAB_PX_PER_S, TAB_ROW_PX, type TabColours } from "./tabCanvas";
import { DRUM_PX_PER_S, DRUM_ROW_PX, DRUM_ROWS, DRUM_SHORT, drawDrums, placeHits } from "./drumSheet";
import { TEST_HOOKS } from "../testHooks";
import type { ChordSegment, DrumsResult, LyricLine, TabResult } from "./types";
import { chordKeyTarget, clock, indexAt, stripView, timeAtX, type WordWithChord } from "./timeline";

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

/** The index of the item playing at `t` (started, not ended), or -1. */
function activeIndex(items: readonly { start: number; end: number }[], t: number): number {
  const i = indexAt(items, t);
  return i >= 0 && t < items[i].end ? i : -1;
}

const CHORD_PX_PER_S = 70;
/** About how wide a chord name is drawn, in px (semibold, 15-17 px text). */
const labelWidth = (text: string) => 12 + 10 * text.length;

/**
 * The chord line: a box per chord, moving under a fixed playhead (or paged with reduced
 * motion). Every box is laid out once; playing only moves the line (a transform) and, when the
 * chord changes, marks the new one. One keyboard stop, a slider over the chords: ← and → play
 * from the chord before or after the one playing, Home and End from the first or the last, and a
 * screen reader hears the chord's full name and time (v0.2's list of every chord was cut).
 */
export const ChordStrip = memo(function ChordStrip({
  chords,
  playhead,
  name,
  onSeek,
  paged,
}: {
  chords: readonly ChordSegment[];
  playhead: Playhead;
  name: (c: ChordSegment) => string;
  onSeek: (t: number) => void;
  paged: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const trackRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  const shift = useRef(0);
  const lead = Math.min(160, width * 0.25);
  const now = usePlayheadValue(playhead, (t) => activeIndex(chords, t));
  usePlayheadFrame(playhead, (t) => {
    const view = stripView(t, CHORD_PX_PER_S, width, lead, paged);
    if (view.shift !== shift.current || !trackRef.current?.style.transform) {
      shift.current = view.shift;
      if (trackRef.current) trackRef.current.style.transform = `translateX(${-view.shift}px)`;
    }
    if (headRef.current) headRef.current.style.transform = `translateX(${view.playheadX}px)`;
  });
  const count = chords.filter((c) => c.label !== "N").length;
  const order = chords.slice(0, now + 1).filter((c) => c.label !== "N").length;
  const current = now >= 0 && chords[now].label !== "N" ? chords[now] : null;
  return (
    <div
      ref={ref}
      className="pa-strip chord-strip"
      role="slider"
      tabIndex={count > 0 ? 0 : -1}
      aria-label="Chord line"
      aria-valuemin={count > 0 ? 1 : 0}
      aria-valuemax={count}
      aria-valuenow={current ? order : 0}
      aria-valuetext={current ? `${name(current)}, ${clock(current.start)}, chord ${order} of ${count}` : "no chord"}
      title="Click to play from here; ← and → go chord by chord"
      onClick={(e: MouseEvent<HTMLElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onSeek(timeAtX(e.clientX - rect.left, { shift: shift.current }, CHORD_PX_PER_S));
      }}
      onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
        const to = chordKeyTarget(chords, playhead.get(), e.key);
        if (to === null) return;
        // The arrows here move along the chords, not the page or the player.
        e.preventDefault();
        e.stopPropagation();
        onSeek(chords[to].start);
      }}
      data-testid="chord-strip"
    >
      <div className="pa-strip-track" ref={trackRef} aria-hidden="true">
        {chords.map((c, i) => {
          if (c.label === "N") return null;
          const w = Math.max(8, (c.end - c.start) * CHORD_PX_PER_S - 4);
          const label = name(c);
          // A cut name reads as another chord (A#m as A): a box too short for its name says "…",
          // and the name shows when the pointer rests on it.
          const fits = w >= labelWidth(label);
          return (
            <span key={c.start} className={i === now ? "chord-box chord-box-now" : "chord-box"} style={{ left: c.start * CHORD_PX_PER_S, width: w }} title={fits ? undefined : label}>
              {fits ? label : "…"}
            </span>
          );
        })}
      </div>
      <span className="pa-playhead" ref={headRef} aria-hidden="true" />
    </div>
  );
});

/** The design tokens the tab is drawn with, read from the page (so it follows the theme). */
function tabColours(el: Element): { colours: TabColours; font: string } {
  const css = getComputedStyle(el);
  // A token the page lacks falls back to the canvas's own text colour, which follows the theme.
  const token = (name: string, fallback = "currentcolor") => css.getPropertyValue(name).trim() || fallback;
  return {
    colours: {
      well: token("--color-paper-sunken"),
      string: token("--color-line-faint"),
      beat: token("--color-rule"),
      wash: token("--wash"),
      ink: token("--color-ink"),
      inkMuted: token("--color-ink-muted"),
      line: token("--color-line"),
    },
    font: token("--font-hand", "sans-serif"),
  };
}

/** One keyboard stop per timeline. Simultaneous notes share a single stop. */
function useEventSlider(label: string, events: { start: number; text: string }[], playhead: Playhead, onSeek: (t: number) => void) {
  const stops = useMemo(() => {
    const grouped = new Map<number, string[]>();
    for (const { start, text } of events) {
      const group = grouped.get(start) ?? [];
      group.push(text);
      grouped.set(start, group);
    }
    return [...grouped].sort(([a], [b]) => a - b).map(([start, words]) => ({ start, text: words.join(", ") }));
  }, [events]);
  const index = usePlayheadValue(playhead, t => indexAt(stops, t));
  const item = stops[index];
  return {
    role: "slider", tabIndex: stops.length ? 0 : -1, "aria-label": label,
    "aria-valuemin": 0, "aria-valuemax": stops.length, "aria-valuenow": index + 1,
    "aria-valuetext": item ? `${clock(item.start)}, ${item.text}` : "Before first note",
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      const i = indexAt(stops, playhead.get());
      const to = ({ ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1,
        Home: 0, End: stops.length - 1 } as Record<string, number>)[e.key];
      if (to === undefined || !stops.length) return;
      e.preventDefault();
      e.stopPropagation();
      onSeek(stops[Math.max(0, Math.min(to, stops.length - 1))].start);
    },
  };
}

/**
 * The tab: one line per string (highest on top), fret numbers where notes start, how long each
 * rings, beats faint; drawn on a canvas (tabCanvas.ts) on every frame while playing.
 */
export const TabView = memo(function TabView({ tab, playhead, onSeek, paged }: { tab: TabResult; playhead: Playhead; onSeek: (t: number) => void; paged: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strings = tab.instrument.string_names.length;
  const events = useMemo(() => tab.notes.map(n => ({ start: n.start,
    text: `string ${strings - n.string}, fret ${n.fret}` })), [tab, strings]);
  const slider = useEventSlider(`${tab.part} tab`, events, playhead, onSeek);
  const height = strings * TAB_ROW_PX;
  const lead = Math.min(140, width * 0.2);
  const style = useRef<{ colours: TabColours; font: string } | null>(null);
  const shift = useRef(0);

  const draw = useCallback(
    (t: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || width <= 0) return;
      style.current ??= tabColours(canvas);
      const view = stripView(t, TAB_PX_PER_S, width, lead, paged);
      shift.current = view.shift;
      drawTab(ctx, tab, t, view, width, style.current.colours, style.current.font);
      // For scripts/playalong-check.mjs: where the drawing is, which no element shows any more.
      // Test builds only (compiled out of a release).
      if (TEST_HOOKS) {
        canvas.dataset.shift = String(view.shift);
        canvas.dataset.playheadX = String(view.playheadX);
      }
    },
    [tab, width, lead, paged],
  );

  const scheme = useScheme();
  const theme = useTheme();

  // A new size, tab, pixel density or scheme: size the canvas for the screen, read the colours again.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
    style.current = null;
    draw(playhead.get());
    // The hand font may still be loading on the first draw.
    let gone = false;
    document.fonts?.ready.then(() => !gone && draw(playhead.get()));
    return () => {
      gone = true;
    };
  }, [width, height, draw, playhead, scheme, theme]);
  usePlayheadFrame(playhead, draw);

  return (
    <div className="tab-view" style={{ ...stemStyle(tab.stem), "--tab-rows": strings } as CSSProperties}>
      <ol className="tab-names" aria-hidden="true">
        {[...tab.instrument.string_names].reverse().map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ol>
      <div
        ref={ref}
        className="pa-strip tab-strip"
        {...slider}
        title="Click to play from here or use the arrow keys"
        onClick={(e: MouseEvent<HTMLElement>) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onSeek(timeAtX(e.clientX - rect.left, { shift: shift.current }, TAB_PX_PER_S));
        }}
        data-testid="tab-strip"
      >
        <canvas ref={canvasRef} className="tab-canvas" style={{ width: "100%", height }} />
      </div>
    </div>
  );
});

/**
 * The drum sheet: one row per drum (hi-hat, snare, kick), a cross or a dot on each hit's
 * sixteenth, bar lines in pencil; drawn on a canvas (drumSheet.ts) on every frame while playing.
 */
export const DrumView = memo(function DrumView({ result, playhead, onSeek, paged }: { result: DrumsResult; playhead: Playhead; onSeek: (t: number) => void; paged: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>(720);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const height = DRUM_ROWS.length * DRUM_ROW_PX;
  const lead = Math.min(140, width * 0.2);
  const style = useRef<{ colours: TabColours; font: string } | null>(null);
  const shift = useRef(0);
  const hits = useMemo(() => placeHits(result), [result]);
  const events = useMemo(() => result.hits.map(h => ({ start: h.t, text: h.drum })), [result]);
  const slider = useEventSlider("Drum sheet", events, playhead, onSeek);

  const draw = useCallback(
    (t: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || width <= 0) return;
      style.current ??= tabColours(canvas);
      const view = stripView(t, DRUM_PX_PER_S, width, lead, paged);
      shift.current = view.shift;
      drawDrums(ctx, result, hits, t, view, width, style.current.colours);
      if (TEST_HOOKS) {
        canvas.dataset.shift = String(view.shift);
        canvas.dataset.playheadX = String(view.playheadX);
      }
    },
    [result, hits, width, lead, paged],
  );

  const scheme = useScheme();
  const theme = useTheme();
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
    style.current = null;
    draw(playhead.get());
  }, [width, height, draw, playhead, scheme, theme]);
  usePlayheadFrame(playhead, draw);

  return (
    <div className="tab-view drum-view" style={{ ...stemStyle(result.stem), "--tab-rows": DRUM_ROWS.length, "--tab-row": `${DRUM_ROW_PX}px` } as CSSProperties}>
      <ol className="tab-names" aria-hidden="true">
        {DRUM_ROWS.map((d) => (
          <li key={d}>{DRUM_SHORT[d]}</li>
        ))}
      </ol>
      <div
        ref={ref}
        className="pa-strip tab-strip"
        {...slider}
        title="Click to play from here or use the arrow keys"
        onClick={(e: MouseEvent<HTMLElement>) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onSeek(timeAtX(e.clientX - rect.left, { shift: shift.current }, DRUM_PX_PER_S));
        }}
        data-testid="drum-strip"
      >
        <canvas ref={canvasRef} className="tab-canvas" style={{ width: "100%", height }} />
      </div>
    </div>
  );
});

/**
 * A list of places in the song (lyric lines, chords): each is a button that plays from there.
 * One tab stop for the whole list (the current item); the arrows, Home, End and the page keys
 * move between items, and those keys stop here so they do not also move the mixer's highlighted
 * row or seek. A click plays from the item without taking the keyboard focus, so Space goes on
 * playing and pausing (in v0.1 it pressed the clicked line again).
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
            onMouseDown={(e) => e.preventDefault()}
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
  const items = list ? (Array.from(list.children) as HTMLElement[]) : [];
  if (items.length < 2) return 1;
  const top = items[0].offsetTop;
  let n = 1;
  while (n < items.length && items[n].offsetTop === top) n++;
  return n;
}

/** Time of the last line, word or chord reached. Changes only on a cue, not on every frame. */
function lyricPosition(lines: readonly LyricLine[], placed: readonly WordWithChord[][], t: number): number {
  const i = indexAt(lines, t);
  if (i < 0) return -1;
  let position = lines[i].start;
  for (const w of placed[i]) {
    if (w.start <= t) position = Math.max(position, w.start);
    if (w.chordStart !== undefined && w.chordStart <= t) position = Math.max(position, w.chordStart);
  }
  return position;
}

/**
 * The lyrics, line by line with the chords over the words, the current line marked and its
 * words still to come paler. While following, the list scrolls smoothly with the music: the
 * current line glides towards a third of the way down as the song moves from it to the next
 * (with reduced motion, it moves a line at a time). A click on a line plays from there and keeps
 * following; scrolling the list by hand stops following until a line is clicked or the box is
 * ticked again.
 */
export function LyricsList({
  lines,
  placed,
  withChords,
  playhead,
  onSeek,
  follow,
  onFollow,
  reduced,
  time,
  lineName,
  sectionOf,
  pointer,
}: {
  lines: readonly LyricLine[];
  placed: readonly WordWithChord[][];
  withChords: boolean;
  playhead: Playhead;
  onSeek: (t: number) => void;
  follow: boolean;
  onFollow: (on: boolean) => void;
  reduced: boolean;
  time: (s: number) => string;
  lineName: (line: LyricLine, i: number) => string;
  /** The name of the section a line opens ("Chorus"), shown over it; null for the others. */
  sectionOf?: (i: number) => string | null;
  pointer: ReactNode;
}) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const pos = usePlayheadValue(playhead, (t) => lyricPosition(lines, placed, t));
  const current = indexAt(lines, pos);
  useFollowScroll(listRef, lines, playhead, follow, reduced);

  const items = useMemo(() => lines.map((line, i) => ({ line, i, start: line.start })), [lines]);
  return (
    <div
      className="lyric-scroll"
      onWheel={() => onFollow(false)}
      onTouchMove={() => onFollow(false)}
      onPointerDown={(e) => {
        // On the scroll bar (the list itself, not a line): reading ahead by hand.
        if (e.target === listRef.current) onFollow(false);
      }}
    >
      <SeekList
        listRef={listRef}
        className={`seek-list lyric-list${withChords ? " lyric-list-chords" : ""}`}
        items={items}
        current={current}
        label="Lyrics: choose a line to play from there"
        onSeek={(t) => {
          onFollow(true);
          onSeek(t);
        }}
        itemLabel={(item) => lineName(item.line, item.i)}
        render={(item) => (
          <LyricLineView
            words={placed[item.i]}
            at={time(item.line.start)}
            position={item.i === current ? pos : null}
            withChords={withChords}
            pointer={pointer}
            section={sectionOf?.(item.i) ?? null}
          />
        )}
      />
    </div>
  );
}

const LyricLineView = memo(function LyricLineView({
  words,
  at,
  position,
  withChords,
  pointer,
  section,
}: {
  words: readonly WordWithChord[];
  at: string;
  /** Last cue reached on the current line, null on other lines. */
  position: number | null;
  withChords: boolean;
  pointer: ReactNode;
  section: string | null;
}) {
  return (
    <>
      {section && (
        <span className="lyric-section" aria-hidden="true">
          {section}
        </span>
      )}
      {position !== null && pointer}
      <span className="seek-time">{at}</span>
      <span className="lyric-words">
        {words.map((w, j) => (
          <Fragment key={j}>
            {j > 0 && w.text && " "}
            <span className={`lyric-word${w.text ? "" : " lyric-pause"}${position !== null && w.start > position ? " lyric-word-ahead" : ""}`}>
              {withChords && (
                <span className={`lyric-chord${position !== null && w.chord && (w.chordStart ?? w.start) > position ? " lyric-chord-ahead" : ""}`} aria-hidden="true">
                  {w.chord ?? " "}
                </span>
              )}
              {w.text && <span>{w.text}</span>}
            </span>
          </Fragment>
        ))}
      </span>
    </>
  );
});

/**
 * Scroll a list of timed lines with the music, on every frame, without React: between the
 * start of one line and the next, the scroll moves from one to the other in proportion to the
 * time, so it never jumps. Line positions are measured when the list or its size changes, not
 * per frame. With reduced motion it moves once per line.
 */
function useFollowScroll(listRef: RefObject<HTMLOListElement | null>, lines: readonly LyricLine[], playhead: Playhead, follow: boolean, reduced: boolean) {
  const centres = useRef<number[]>([]);
  useIsoLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const items = Array.from(list.children) as HTMLElement[];
      const top = list.getBoundingClientRect().top - list.scrollTop;
      centres.current = items.map((el) => {
        const r = el.getBoundingClientRect();
        return r.top - top + r.height / 2;
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [listRef, lines]);

  usePlayheadFrame(playhead, (t) => {
    const list = listRef.current;
    const ys = centres.current;
    if (!list || !follow || ys.length === 0) return;
    // While the keyboard is in the list, it decides what is in view.
    const active = document.activeElement;
    if (active && list.contains(active) && active.matches?.(":focus-visible")) return;
    const i = indexAt(lines, t);
    let y = 0;
    if (i >= 0) {
      y = ys[i];
      if (!reduced && i + 1 < lines.length) {
        const span = lines[i + 1].start - lines[i].start;
        const f = span > 0 ? Math.min(1, Math.max(0, (t - lines[i].start) / span)) : 0;
        y += f * (ys[i + 1] - ys[i]);
      }
    }
    const max = list.scrollHeight - list.clientHeight;
    const target = Math.max(0, Math.min(max, y - list.clientHeight / 3));
    if (Math.abs(list.scrollTop - target) >= 0.5) list.scrollTop = target;
  });
}
