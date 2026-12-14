// The playhead, outside React state. During playback it moves every frame; if it were React
// state, every frame would re-render the whole app (v0.1 did: 4,000 DOM changes a second while
// playing). Instead the player owns one of these and the few things that move subscribe to it:
// they either draw straight into the page (a transform, a canvas) or turn the time into
// something that changes rarely (the second shown, the current lyric line) and re-render only
// when that changes.

import { useEffect, useRef, useState } from "react";

export type PlayheadListener = (seconds: number) => void;

export interface Playhead {
  /** Where the sound being heard is, in seconds. */
  get(): number;
  /** Called on every frame while playing, and once after each jump. Returns the unsubscribe. */
  subscribe(listener: PlayheadListener): () => void;
}

/** A playhead driven by its owner (the player): `set` tells every listener. */
export class PlayheadStore implements Playhead {
  private time = 0;
  private readonly listeners = new Set<PlayheadListener>();

  get(): number {
    return this.time;
  }

  set(seconds: number): void {
    this.time = seconds;
    for (const listener of this.listeners) listener(seconds);
  }

  subscribe(listener: PlayheadListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

/** A playhead that stays at one place (tests, and screens without a player). */
export function fixedPlayhead(seconds: number): Playhead {
  return { get: () => seconds, subscribe: () => () => {} };
}

/**
 * A value worked out from the playhead (the second to show, the current line), re-rendering
 * the component only when it changes. `select` should be cheap: it runs every frame.
 */
export function usePlayheadValue<T>(playhead: Playhead, select: (seconds: number) => T): T {
  const selectRef = useRef(select);
  selectRef.current = select;
  const [value, setValue] = useState(() => select(playhead.get()));
  useEffect(() => {
    const update = (t: number) => {
      const next = selectRef.current(t);
      setValue((prev) => (Object.is(prev, next) ? prev : next));
    };
    update(playhead.get());
    return playhead.subscribe(update);
  }, [playhead]);
  // A new `select` (other data) applies at once, not at the next frame.
  const now = select(playhead.get());
  return Object.is(now, value) ? value : now;
}

/** Run `onFrame` with the time on every frame and after each jump (drawing that bypasses React). */
export function usePlayheadFrame(playhead: Playhead, onFrame: PlayheadListener): void {
  const ref = useRef(onFrame);
  ref.current = onFrame;
  useEffect(() => {
    const call = (t: number) => ref.current(t);
    call(playhead.get());
    return playhead.subscribe(call);
  }, [playhead]);
}

/**
 * How far ahead of the sound Play along runs while playing: a chord, a note, a drum hit or a
 * lyric lights up this much before it is heard, the way a reader looks a little ahead. The lead is
 * in wall-clock seconds and wraps at B just as playback does.
 */
export const PLAY_ALONG_LEAD_S = 0.06;

/**
 * `playhead` moved `lead` seconds ahead while `playing()` says the music plays (paused, it is the
 * playhead itself, so a stopped highlight is exactly where play will start).
 */
export function leadingPlayhead(playhead: Playhead, playing: () => boolean, lead = PLAY_ALONG_LEAD_S,
  transport?: () => { rate: number; loopRegion: { start: number; end: number } | null } | null): Playhead {
  const at = (t: number) => {
    if (!playing()) return t;
    const engine = transport?.();
    const ahead = t + lead * (engine?.rate ?? 1);
    const loop = engine?.loopRegion;
    return loop && loop.end > loop.start && ahead >= loop.end
      ? loop.start + ((ahead - loop.start) % (loop.end - loop.start))
      : ahead;
  };
  return {
    get: () => at(playhead.get()),
    subscribe: (listener) => playhead.subscribe((t) => listener(at(t))),
  };
}
