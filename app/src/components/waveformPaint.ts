// How a theme's waveform is drawn (themes-polish, 2026-12-12): read from the CSS custom
// properties of the canvas, so every theme says it in its own stylesheet, and drawn here. Until
// beta.4 every theme had the same pastel wash in a wobbly pencil line with hatching over what had
// played; those stay the default, so Pastel Hand-Drawn and Sienna Grit set nothing new.
//
//   --wave-mode        contour (default) | bars | cells (LED cells)
//   --wave-wobble      0..1, how far the contour strays like a hand (default 1; crisp themes 0)
//   --wave-fill        the fill (default --wash); --wave-fill-edge, if set, makes it a vertical
//                      gradient: the edge colour at the top and bottom, the fill at the centre
//   --wave-line        the contour's line (default --color-line); none for no line
//   --waveform-line    its width (default 1.5)
//   --wave-sheen       a highlight just inside the top of the contour (default none)
//   --wave-centre      a centre line under the drawing (default none)
//   --wave-bar, --wave-gap, --wave-cell   bars and cells: a bar's width, the gap, a cell's height
//   --wave-unplayed    solid (default) | dither: cells drawn as a checkerboard until played
//   --wave-played      hatch (default: hatching in --hatch) | fill: the same drawing again in
//                      --wave-played-fill (and -edge, -line, -bar for a wider bar)
//   --wave-dimmed      a part not heard: its line, bars or cells (default --color-ink-muted)
//
// A colour may be any CSS colour, var() and color-mix() included: it is resolved by the page
// (the canvas's own computed `color`) before the canvas sees it, so a canvas that does not parse
// newer colour syntax still gets plain RGB.

import { traceTopEdge, traceWaveform, waveformBars, waveformShape, type PathTarget, type WaveformBar, type WaveformShape } from "../mixer/waveformShape";

export type WaveMode = "contour" | "bars" | "cells";

export interface WaveStyle {
  mode: WaveMode;
  wobble: number;
  /** The wash's offset from the line (--wash-x-sm, --wash-y-sm). */
  dx: number;
  dy: number;
  fill: string;
  fillEdge: string | null;
  line: string | null;
  lineWidth: number;
  sheen: string | null;
  centre: string | null;
  bar: number;
  gap: number;
  cell: number;
  unplayed: "solid" | "dither";
  played: "hatch" | "fill";
  hatch: string;
  playedFill: string;
  playedEdge: string | null;
  playedLine: string | null;
  playedBar: number;
  dimmed: string;
}

/** What the paint reads: a computed style (or a stand-in in tests). */
export interface StyleSource {
  getPropertyValue(name: string): string;
}

const NONE = /^(none|transparent)?$/i;

/**
 * The waveform's style from the canvas's computed style. `colour` turns a CSS colour into one the
 * canvas takes (Waveform.tsx resolves it through the page); the identity in tests.
 */
export function readWaveStyle(styles: StyleSource, colour: (value: string) => string = (v) => v): WaveStyle {
  const raw = (name: string) => styles.getPropertyValue(name).trim();
  const num = (name: string, fallback: number) => {
    const v = Number.parseFloat(raw(name));
    return Number.isFinite(v) ? v : fallback;
  };
  const paint = (name: string, fallback: string) => colour(raw(name) || fallback);
  const optional = (name: string) => {
    const v = raw(name);
    return NONE.test(v) ? null : colour(v);
  };
  const modeRaw = raw("--wave-mode");
  const mode: WaveMode = modeRaw === "bars" || modeRaw === "cells" ? modeRaw : "contour";
  const lineRaw = raw("--wave-line");
  const wash = raw("--wash") || "currentcolor";
  const fill = paint("--wave-fill", wash);
  const hatch = paint("--hatch", "currentcolor");
  const bar = Math.max(1, num("--wave-bar", 2));
  return {
    mode,
    wobble: Math.min(1, Math.max(0, num("--wave-wobble", 1))),
    dx: num("--wash-x-sm", 3),
    dy: num("--wash-y-sm", 2),
    fill,
    fillEdge: optional("--wave-fill-edge"),
    line: lineRaw === "" ? paint("--color-line", "currentcolor") : NONE.test(lineRaw) ? null : colour(lineRaw),
    lineWidth: Math.max(0, num("--waveform-line", 1.5)),
    sheen: optional("--wave-sheen"),
    centre: optional("--wave-centre"),
    bar,
    gap: Math.max(0, num("--wave-gap", 1)),
    cell: Math.max(1, num("--wave-cell", 3)),
    unplayed: raw("--wave-unplayed") === "dither" ? "dither" : "solid",
    played: raw("--wave-played") === "fill" ? "fill" : "hatch",
    hatch,
    playedFill: raw("--wave-played-fill") ? paint("--wave-played-fill", hatch) : hatch,
    playedEdge: optional("--wave-played-edge"),
    playedLine: optional("--wave-played-line"),
    playedBar: Math.max(1, num("--wave-played-bar", bar)),
    dimmed: paint("--wave-dimmed", raw("--color-ink-muted") || "currentcolor"),
  };
}

/** The drawing calls the paint needs (a real 2D context or a recording double in tests). */
export interface PaintTarget extends PathTarget {
  beginPath(): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  save(): void;
  restore(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  setLineDash(segments: number[]): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): { addColorStop(offset: number, color: string): void };
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineJoin: CanvasLineJoin;
  lineCap: CanvasLineCap;
}

/** The geometry of one waveform at one size: computed once, drawn on both canvases. */
export type WaveGeometry =
  | { mode: "contour"; shape: WaveformShape; mid: number; width: number; height: number }
  | { mode: "bars" | "cells"; bars: WaveformBar[]; mid: number; width: number; height: number };

export function waveGeometry(style: WaveStyle, peaks: Float32Array | undefined, width: number, height: number): WaveGeometry {
  if (style.mode === "contour") {
    return { mode: "contour", shape: waveformShape(peaks, width - style.dx, height, 3, style.wobble), mid: height / 2 - style.dy / 2, width, height };
  }
  const bars = waveformBars(peaks, width, height, { bar: style.bar, gap: style.gap, cell: style.mode === "cells" ? style.cell : 0 });
  return { mode: style.mode, bars, mid: Math.round(height / 2), width, height };
}

/** A flat colour, or a vertical gradient from `edge` (top and bottom) to `fill` (centre). */
function brush(ctx: PaintTarget, fill: string, edge: string | null, height: number): unknown {
  if (!edge) return fill;
  const g = ctx.createLinearGradient(0, 0, 0, height);
  g.addColorStop(0, edge);
  g.addColorStop(0.5, fill);
  g.addColorStop(1, edge);
  return g;
}

function centreLine(ctx: PaintTarget, style: WaveStyle, g: WaveGeometry) {
  if (!style.centre) return;
  ctx.fillStyle = style.centre;
  ctx.fillRect(0, Math.round(g.mid) - 0.5, g.width, 1);
}

/** The LED cells of one bar: whole cells out from the centre, a gap between them. */
function forEachCell(b: WaveformBar, mid: number, cell: number, gap: number, draw: (y: number, row: number) => void) {
  const count = Math.max(1, Math.round((b.reach + gap) / (cell + gap)));
  const up = Math.ceil(gap / 2);
  const down = Math.floor(gap / 2);
  for (let j = 0; j < count; j++) {
    draw(mid - up - (j + 1) * cell - j * gap, j);
    draw(mid + down + j * (cell + gap), j);
  }
}

function paintBars(ctx: PaintTarget, style: WaveStyle, g: Extract<WaveGeometry, { mode: "bars" | "cells" }>, colour: unknown, opts: { dither: boolean; skipOdd: boolean; width: number }) {
  ctx.fillStyle = colour;
  g.bars.forEach((b, i) => {
    if (opts.skipOdd && i % 2 === 1) return;
    if (g.mode === "cells") {
      forEachCell(b, g.mid, style.cell, style.gap, (y, row) => {
        if (opts.dither && (i + row) % 2 === 1) return;
        ctx.fillRect(b.x, y, opts.width, style.cell);
      });
    } else {
      ctx.fillRect(b.x, g.mid - b.reach, opts.width, b.reach * 2);
    }
  });
}

/** Canvas 1: the whole waveform as it looks before it is played (or greyed when not heard). */
export function paintLane(ctx: PaintTarget, style: WaveStyle, g: WaveGeometry, dimmed: boolean): void {
  centreLine(ctx, style, g);
  if (g.mode !== "contour") {
    if (dimmed) paintBars(ctx, style, g, style.dimmed, { dither: g.mode === "cells", skipOdd: g.mode === "bars", width: style.bar });
    else paintBars(ctx, style, g, brush(ctx, style.fill, style.fillEdge, g.height), { dither: style.unplayed === "dither", skipOdd: false, width: style.bar });
    return;
  }
  if (!dimmed) {
    ctx.beginPath();
    traceWaveform(ctx, g.shape, g.mid, style.dx, style.dy);
    ctx.fillStyle = brush(ctx, style.fill, style.fillEdge, g.height);
    ctx.fill();
  }
  const line = dimmed ? style.dimmed : style.line;
  if (line && style.lineWidth > 0) {
    ctx.beginPath();
    traceWaveform(ctx, g.shape, g.mid);
    ctx.lineWidth = style.lineWidth;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // A part that is not heard loses its colour and its line is dashed. The line stays dark
    // enough to read (the muted ink): where the part plays is still worth seeing.
    ctx.strokeStyle = line;
    ctx.setLineDash(dimmed ? [5, 4] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (!dimmed && style.sheen) sheen(ctx, style, g);
}

function sheen(ctx: PaintTarget, style: WaveStyle, g: Extract<WaveGeometry, { mode: "contour" }>) {
  ctx.beginPath();
  traceTopEdge(ctx, g.shape, g.mid, Math.max(1, style.lineWidth));
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = style.sheen;
  ctx.stroke();
}

/** Canvas 2: what has been played, drawn over the whole waveform (Waveform.tsx shows only the
 *  played part of it). Nothing for a part not heard. */
export function paintPlayed(ctx: PaintTarget, style: WaveStyle, g: WaveGeometry, dimmed: boolean): void {
  if (dimmed) return;
  if (g.mode !== "contour") {
    const colour = style.played === "fill" ? brush(ctx, style.playedFill, style.playedEdge, g.height) : style.hatch;
    paintBars(ctx, style, g, colour, { dither: false, skipOdd: false, width: style.playedBar });
    return;
  }
  if (style.played === "fill") {
    ctx.beginPath();
    traceWaveform(ctx, g.shape, g.mid, style.dx, style.dy);
    ctx.fillStyle = brush(ctx, style.playedFill, style.playedEdge, g.height);
    ctx.fill();
    const line = style.playedLine ?? style.line;
    if (line && style.lineWidth > 0) {
      ctx.beginPath();
      traceWaveform(ctx, g.shape, g.mid);
      ctx.lineWidth = style.lineWidth;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.strokeStyle = line;
      ctx.stroke();
    }
    if (style.sheen) sheen(ctx, style, g);
    return;
  }
  // Hatching over the whole wash, strokes leaning like the pack's (-55deg), 7px apart.
  ctx.save();
  ctx.beginPath();
  traceWaveform(ctx, g.shape, g.mid, style.dx, style.dy);
  ctx.clip();
  ctx.beginPath();
  const lean = g.height / Math.tan((55 * Math.PI) / 180);
  for (let x = -lean; x < g.width + lean; x += 7) {
    ctx.moveTo(x, g.height);
    ctx.lineTo(x + lean, 0);
  }
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.strokeStyle = style.hatch;
  ctx.stroke();
  ctx.restore();
}
