// The outline of a mini waveform, drawn the way the rest of the app is drawn: one pencil
// line above the centre and one below, a little uneven. Pure geometry (no canvas), so it is
// unit-tested; Waveform.tsx strokes it.

export interface WaveformShape {
  /** x of every point in CSS pixels, from 0 to `width`. */
  xs: Float32Array;
  /** Distance above the centre line of the upper pencil line at each point, in CSS pixels. */
  top: Float32Array;
  /** Distance below the centre line of the lower pencil line at each point. */
  bottom: Float32Array;
}

/** Room kept at the top and bottom for the line's own thickness and the wash that sits off it. */
export const WAVEFORM_MARGIN = 4;
/** A silent stretch is still a visible pair of lines. */
const MIN_AMPLITUDE = 0.9;
/** How far the hand strays from the true height, in pixels at most. */
const WOBBLE = 0.7;

/** The same "random" number for the same point every time, so the line never shimmers between redraws. */
function steady(index: number, seed: number): number {
  let h = Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(seed + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 0xffffffff;
}

/**
 * Reduces `peaks` (0..1 per bucket) to one point every `step` pixels: the largest peak near
 * that point, so short loud moments stay visible, then lightly smoothed so it reads as a
 * drawn contour and not as noise.
 */
export function waveformShape(peaks: Float32Array | undefined, width: number, height: number, step = 3): WaveformShape {
  const count = Math.max(2, Math.round(Math.max(0, width) / step) + 1);
  const xs = new Float32Array(count);
  const raw = new Float32Array(count);
  const n = peaks?.length ?? 0;
  for (let i = 0; i < count; i++) {
    xs[i] = (i / (count - 1)) * Math.max(0, width);
    if (!peaks || n === 0) continue;
    const from = Math.max(0, Math.floor(((i - 0.5) / (count - 1)) * n));
    const to = Math.min(n, Math.max(from + 1, Math.ceil(((i + 0.5) / (count - 1)) * n)));
    let peak = 0;
    for (let b = from; b < to; b++) {
      const v = peaks[b];
      if (v > peak) peak = v;
    }
    raw[i] = Number.isFinite(peak) ? Math.min(1, Math.max(0, peak)) : 0;
  }

  const reach = Math.max(MIN_AMPLITUDE, height / 2 - WAVEFORM_MARGIN);
  const top = new Float32Array(count);
  const bottom = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const smooth = 0.25 * raw[Math.max(0, i - 1)] + 0.5 * raw[i] + 0.25 * raw[Math.min(count - 1, i + 1)];
    const amplitude = smooth * reach;
    // The wobble grows with the line's height: a silent part stays a calm pair of lines.
    const loose = Math.min(1, amplitude / 3) * WOBBLE;
    top[i] = Math.min(reach, Math.max(MIN_AMPLITUDE, amplitude + (steady(i, 1) - 0.5) * 2 * loose));
    bottom[i] = Math.min(reach, Math.max(MIN_AMPLITUDE, amplitude + (steady(i, 2) - 0.5) * 2 * loose));
  }
  return { xs, top, bottom };
}

/** The drawing calls of a 2D canvas that the outline needs (a real context or a test double). */
export interface PathTarget {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  closePath(): void;
}

/**
 * Traces the closed outline: along the upper line left to right, back along the lower one.
 * Points are joined through their midpoints with curves, which rounds the corners the way a
 * pencil does. `dx`, `dy` move the whole shape (the wash is drawn a few pixels off the lines).
 */
export function traceWaveform(target: PathTarget, shape: WaveformShape, mid: number, dx = 0, dy = 0): void {
  const { xs, top, bottom } = shape;
  const last = xs.length - 1;
  const x = (i: number) => xs[i] + dx;
  const up = (i: number) => mid - top[i] + dy;
  const down = (i: number) => mid + bottom[i] + dy;

  target.moveTo(x(0), up(0));
  for (let i = 1; i < last; i++) target.quadraticCurveTo(x(i), up(i), (x(i) + x(i + 1)) / 2, (up(i) + up(i + 1)) / 2);
  target.lineTo(x(last), up(last));
  target.lineTo(x(last), down(last));
  for (let i = last - 1; i > 0; i--) target.quadraticCurveTo(x(i), down(i), (x(i) + x(i - 1)) / 2, (down(i) + down(i - 1)) / 2);
  target.lineTo(x(0), down(0));
  target.closePath();
}
