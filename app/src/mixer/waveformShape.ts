// The outline of a mini waveform, drawn the way the rest of the app is drawn: one pencil
// line above the centre and one below, a little uneven (Pastel Hand-Drawn, Sienna Grit), or
// even (the crisp themes, `wobble` 0). Also the bars and LED cells some themes draw instead
// (themes-polish, 2026-12-12). Pure geometry (no canvas), so it is unit-tested; Waveform.tsx
// draws it.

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

/** The largest peak of `peaks` (0..1, anything else 0) around each of `count` points spread
 *  evenly from one end to the other. */
function sample(peaks: Float32Array | undefined, count: number): Float32Array {
  const raw = new Float32Array(count);
  const n = peaks?.length ?? 0;
  if (!peaks || n === 0) return raw;
  for (let i = 0; i < count; i++) {
    const at = count > 1 ? i / (count - 1) : 0.5;
    const half = count > 1 ? 0.5 / (count - 1) : 0.5;
    const from = Math.max(0, Math.floor((at - half) * n));
    const to = Math.min(n, Math.max(from + 1, Math.ceil((at + half) * n)));
    let peak = 0;
    for (let b = from; b < to; b++) {
      const v = peaks[b];
      if (v > peak) peak = v;
    }
    raw[i] = Number.isFinite(peak) ? Math.min(1, Math.max(0, peak)) : 0;
  }
  return raw;
}

/**
 * Reduces `peaks` (0..1 per bucket) to one point every `step` pixels: the largest peak near
 * that point, so short loud moments stay visible, then lightly smoothed so it reads as a
 * drawn contour and not as noise. `wobble` (0..1) is how much the hand strays: 1 for the pencil
 * themes, 0 for an even line.
 */
export function waveformShape(peaks: Float32Array | undefined, width: number, height: number, step = 3, wobble = 1): WaveformShape {
  const count = Math.max(2, Math.round(Math.max(0, width) / step) + 1);
  const xs = new Float32Array(count);
  for (let i = 0; i < count; i++) xs[i] = (i / (count - 1)) * Math.max(0, width);
  const raw = sample(peaks, count);
  const stray = WOBBLE * Math.min(1, Math.max(0, Number.isFinite(wobble) ? wobble : 1));

  const reach = Math.max(MIN_AMPLITUDE, height / 2 - WAVEFORM_MARGIN);
  const top = new Float32Array(count);
  const bottom = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const smooth = 0.25 * raw[Math.max(0, i - 1)] + 0.5 * raw[i] + 0.25 * raw[Math.min(count - 1, i + 1)];
    const amplitude = smooth * reach;
    // The wobble grows with the line's height: a silent part stays a calm pair of lines.
    const loose = Math.min(1, amplitude / 3) * stray;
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

/** The upper line alone, `inset` pixels inside the outline (towards the centre, never past it):
 *  a highlight along the top of a glossy waveform. */
export function traceTopEdge(target: PathTarget, shape: WaveformShape, mid: number, inset: number): void {
  const { xs, top } = shape;
  const last = xs.length - 1;
  const up = (i: number) => mid - Math.max(0, top[i] - inset);
  target.moveTo(xs[0], up(0));
  for (let i = 1; i < last; i++) target.quadraticCurveTo(xs[i], up(i), (xs[i] + xs[i + 1]) / 2, (up(i) + up(i + 1)) / 2);
  target.lineTo(xs[last], up(last));
}

/** One bar of a bar or LED-cell waveform: its left edge, its width and its height each way. */
export interface WaveformBar {
  x: number;
  width: number;
  /** Distance from the centre line to the bar's end, the same above and below, in CSS pixels. */
  reach: number;
}

export interface BarOptions {
  /** A bar's width and the gap after it, in CSS pixels (at least 1 and 0). */
  bar: number;
  gap: number;
  /** LED cells: each half of a bar is a whole number of cells this tall (with `gap` between
   *  them), and even silence lights one. 0 for plain bars. */
  cell?: number;
}

/**
 * The bars of a bar waveform (Analog-Digital) or an LED matrix (Ultramarine): one every
 * `bar + gap` pixels across `width`, each as tall as the loudest moment under it. Bars sit on
 * whole pixels so their edges stay sharp. A silent stretch keeps a sliver (or one cell) so the
 * lane still reads as a line.
 */
export function waveformBars(peaks: Float32Array | undefined, width: number, height: number, { bar, gap, cell = 0 }: BarOptions): WaveformBar[] {
  const w = Math.max(1, Math.round(Number.isFinite(bar) ? bar : 2));
  const g = Math.max(0, Math.round(Number.isFinite(gap) ? gap : 1));
  const pitch = w + g;
  const room = Math.max(0, Math.floor(width));
  const count = Math.max(0, Math.floor((room + g) / pitch));
  if (count === 0) return [];
  const raw = sample(peaks, count);
  const reach = Math.max(1, height / 2 - WAVEFORM_MARGIN / 2);
  const step = Math.max(0, Math.round(cell));
  const out: WaveformBar[] = [];
  // Centred: whatever does not fit a whole bar is shared between the two ends.
  const start = Math.floor((room - (count * pitch - g)) / 2);
  for (let i = 0; i < count; i++) {
    let r: number;
    if (step > 0) {
      const cells = Math.max(1, Math.round((raw[i] * reach + g) / (step + g)));
      const most = Math.max(1, Math.floor((reach + g) / (step + g)));
      r = Math.min(cells, most) * (step + g) - g;
    } else {
      r = Math.max(1, Math.round(raw[i] * reach));
    }
    out.push({ x: start + i * pitch, width: w, reach: r });
  }
  return out;
}
