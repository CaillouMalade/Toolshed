// Pure transport clock. The audio itself is driven by AudioBufferSourceNodes
// started at one shared AudioContext time; this module only answers "where is
// the playhead?" from that shared time, so every stem and the UI agree.

export interface ClockAnchor {
  /** AudioContext time at which `offset` was (or will be) the playing position. */
  ctxTime: number;
  /** Track position in seconds at `ctxTime`. */
  offset: number;
  /** Playback rate in effect since `ctxTime`. */
  rate: number;
  playing: boolean;
  /** While looping: playback wraps from `end` back to `start` (both in track seconds). */
  loop?: { start: number; end: number } | null;
  /** What takes over at context time `at`, already scheduled (the next pass of a drill). Until its
   * own `ctxTime`, a count-in, the position waits at its `offset`. */
  queued?: { at: number; anchor: ClockAnchor } | null;
}

export function stoppedAt(offset: number, rate = 1): ClockAnchor {
  return { ctxTime: 0, offset, rate, playing: false };
}

/** Track position (seconds) at AudioContext time `now`, clamped to [0, duration]. */
export function positionAt(anchor: ClockAnchor, now: number, duration: number): number {
  if (anchor.playing && anchor.queued && now >= anchor.queued.at) return positionAt(anchor.queued.anchor, now, duration);
  let raw = anchor.playing
    ? anchor.offset + Math.max(0, now - anchor.ctxTime) * anchor.rate
    : anchor.offset;
  const loop = anchor.playing ? anchor.loop : null;
  if (loop && loop.end > loop.start && raw >= loop.end) {
    // The sources loop on the audio thread; the playhead follows the same wrap.
    raw = loop.start + ((raw - loop.start) % (loop.end - loop.start));
  }
  return clamp(raw, 0, duration);
}

/**
 * Re-anchor at `now` with a new rate so the position does not jump. Before a scheduled
 * start (play is scheduled a few milliseconds ahead), the start time stays: the music has not
 * begun moving yet.
 */
export function withRate(
  anchor: ClockAnchor,
  now: number,
  rate: number,
  duration: number,
): ClockAnchor {
  return { ...anchor, ctxTime: Math.max(now, anchor.ctxTime), offset: positionAt(anchor, now, duration), rate };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** "m:ss" (or "h:mm:ss") for display. */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
