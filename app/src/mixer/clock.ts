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
}

export function stoppedAt(offset: number, rate = 1): ClockAnchor {
  return { ctxTime: 0, offset, rate, playing: false };
}

/** Track position (seconds) at AudioContext time `now`, clamped to [0, duration]. */
export function positionAt(anchor: ClockAnchor, now: number, duration: number): number {
  const raw = anchor.playing
    ? anchor.offset + Math.max(0, now - anchor.ctxTime) * anchor.rate
    : anchor.offset;
  return clamp(raw, 0, duration);
}

/** Re-anchor at `now` with a new rate so the position does not jump. */
export function withRate(
  anchor: ClockAnchor,
  now: number,
  rate: number,
  duration: number,
): ClockAnchor {
  return { ...anchor, ctxTime: now, offset: positionAt(anchor, now, duration), rate };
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
