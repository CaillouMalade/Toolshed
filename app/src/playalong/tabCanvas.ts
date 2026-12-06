// The tab, drawn on a canvas. In v0.1 every fret number was an element that React re-rendered
// on every frame while playing (thousands of DOM changes a second, and the tab "very laggy").
// Here a frame clears the canvas and draws what is in view: the strings, the beats, each
// note's ringing band and fret number, the playhead. That is a few dozen shapes, well under a
// millisecond, and nothing else on the page is touched.
//
// The look follows the v0.1 tab exactly: same sizes, same colours (read from the design
// tokens), same rule for moving a fret number that would overlap the one before it.

import { inWindow, type StripView } from "./timeline";
import type { TabResult } from "./types";

export const TAB_PX_PER_S = 140;
export const TAB_ROW_PX = 26;

export interface TabColours {
  /** The canvas background (--color-paper-sunken). */
  well: string;
  /** The strings (--color-line-faint). */
  string: string;
  /** The beat lines (--color-rule). */
  beat: string;
  /** The part's colour (--wash). */
  wash: string;
  ink: string;
  inkMuted: string;
  /** The pencil line: the playhead and the outline of the note being played (--color-line). */
  line: string;
}

/** The fret label's font: the app's hand font at the tab's size and weight. */
export function tabFont(weight: number, family: string): string {
  return `${weight} 15px ${family}`;
}

/** About how wide a fret number is drawn, in px (as in the v0.1 tab, so numbers move the same way). */
export const labelWidth = (text: string) => 12 + 10 * text.length;

/** The minimal 2D context the drawing uses (a real one, or a recording one in tests). */
export type TabContext = Pick<
  CanvasRenderingContext2D,
  | "clearRect"
  | "fillRect"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "stroke"
  | "fill"
  | "fillText"
  | "measureText"
  | "arcTo"
  | "closePath"
  | "save"
  | "restore"
> & {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  font: string;
  textBaseline: CanvasTextBaseline;
  globalAlpha: number;
};

/** A rounded rectangle path (arcTo: CanvasRenderingContext2D.roundRect needs Safari 16). */
function roundedRect(ctx: TabContext, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * Draw the tab at time `t` into a canvas of `width` x `height` CSS pixels (the context is
 * already scaled for the screen's pixel density).
 */
export function drawTab(
  ctx: TabContext,
  tab: TabResult,
  t: number,
  view: StripView,
  width: number,
  colours: TabColours,
  fontFamily: string,
): void {
  const strings = tab.instrument.string_names.length;
  const height = strings * TAB_ROW_PX;
  const rowY = (s: number) => (strings - 1 - s) * TAB_ROW_PX + TAB_ROW_PX / 2;
  const x = (seconds: number) => seconds * TAB_PX_PER_S - view.shift;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = colours.well;
  ctx.fillRect(0, 0, width, height);

  // One line per string, through the middle of its row.
  ctx.fillStyle = colours.string;
  for (let s = 0; s < strings; s++) ctx.fillRect(0, Math.round(rowY(s)) - 1, width, 1.5);

  // The beats, faint.
  ctx.fillStyle = colours.beat;
  for (const b of tab.beats) {
    if (b < view.from || b > view.to) continue;
    ctx.fillRect(Math.round(x(b)), 2, 1, height - 4);
  }

  // Each note: how long it rings (a band of the part's colour), then its fret number on a well.
  const notes = inWindow(tab.notes, view.from, view.to);
  const lastEnd: Record<number, number> = {};
  ctx.textBaseline = "middle";
  for (const n of notes) {
    const nx = x(n.start);
    const y = rowY(n.string);
    const on = n.start <= t && t < n.end;
    const past = n.end <= t;
    const sustain = Math.max(0, (n.end - n.start) * TAB_PX_PER_S);
    if (sustain > 0) {
      ctx.globalAlpha = 0.8;
      ctx.fillStyle = colours.wash;
      roundedRect(ctx, nx, y - 4, sustain, 8, 4);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // Two notes on one string closer than a number's width: the later number moves right just
    // enough to stay readable (its ringing band stays at its true time).
    const text = String(n.fret);
    const nudge = Math.max(0, (lastEnd[n.string] ?? -Infinity) - (n.start * TAB_PX_PER_S));
    lastEnd[n.string] = n.start * TAB_PX_PER_S + nudge + labelWidth(text) - 6;
    ctx.font = tabFont(on ? 800 : 600, fontFamily);
    const textW = ctx.measureText(text).width;
    const boxX = nx + nudge;
    const boxW = textW + 6;
    const boxH = 19;
    ctx.fillStyle = on ? colours.wash : colours.well;
    roundedRect(ctx, boxX, y - boxH / 2, boxW, boxH, 6);
    ctx.fill();
    if (on) {
      ctx.strokeStyle = colours.line;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.fillStyle = past ? colours.inkMuted : colours.ink;
    ctx.fillText(text, boxX + 3, y + 1);
  }

  // The playhead.
  ctx.fillStyle = colours.line;
  roundedRect(ctx, view.playheadX - 1, 0, 3, height, 2);
  ctx.fill();
}
