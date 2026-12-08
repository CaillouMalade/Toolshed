// The drum sheet: a drum tab of the kick, the snare and the hi-hat, read from drums.json
// (engine CONTRACT.md). Drawn like the guitar tab (tabCanvas.ts): a canvas, one row per drum,
// redrawn on every frame while playing (a few dozen shapes), so speed, seeking and the A-B
// loop need nothing of their own: it is wherever the playhead is.
//
// Rows follow drum-tab practice, cymbals on top: hi-hat, snare, kick. A hi-hat is a cross, a
// drum a dot; a quiet hit (a ghost note) is smaller and fainter. Hits are drawn on their
// sixteenth of the beat (what a drummer reads), not at the exact time they were heard; bar
// lines are darker than beat lines, and lighter than the playhead.

import { inWindow, type StripView } from "./timeline";
import type { Drum, DrumHit, DrumsResult } from "./types";
import type { TabColours, TabContext } from "./tabCanvas";

export const DRUM_PX_PER_S = 140;
export const DRUM_ROW_PX = 28;
/** Top to bottom. */
export const DRUM_ROWS: readonly Drum[] = ["hihat", "snare", "kick"];
/** Short names, as drum tabs write them. */
export const DRUM_SHORT: Record<Drum, string> = { hihat: "HH", snare: "SD", kick: "BD" };
export const DRUM_NAMES: Record<Drum, string> = { hihat: "Hi-hat", snare: "Snare", kick: "Kick" };
/** Below this velocity a hit is a ghost note: drawn small, written "g". */
export const GHOST_VELOCITY = 0.45;
/** How long a hit stays lit after it is struck, in seconds. */
const LIT_S = 0.12;

/** The time of a sixteenth `step` on the beat grid (between two beats, evenly). */
export function stepTime(result: Pick<DrumsResult, "grid" | "subdivision">, step: number): number {
  const { grid, subdivision } = result;
  const beat = Math.floor(step / subdivision);
  if (grid.length === 0) return 0;
  if (beat >= grid.length - 1) {
    const last = grid.length - 1;
    const period = last > 0 ? grid[last] - grid[last - 1] : 0.5;
    return grid[last] + (step / subdivision - last) * period;
  }
  const frac = (step - beat * subdivision) / subdivision;
  return grid[beat] + frac * (grid[beat + 1] - grid[beat]);
}

/** Where a hit is drawn: its sixteenth when it has one, else when it was heard. */
export function hitTime(result: Pick<DrumsResult, "grid" | "subdivision">, hit: DrumHit): number {
  return hit.step === null ? hit.t : stepTime(result, hit.step);
}

/** The bar lines: grid indexes where a bar starts. */
export function isBarStart(result: Pick<DrumsResult, "beats_per_bar" | "downbeat">, beatIndex: number): boolean {
  const n = result.beats_per_bar;
  return ((beatIndex - result.downbeat) % n + n) % n === 0;
}

export interface PlacedHit {
  /** Where it is drawn (its sixteenth), seconds. */
  start: number;
  end: number;
  drum: Drum;
  ghost: boolean;
}

/** The hits as drawn, sorted by time (for inWindow). */
export function placeHits(result: DrumsResult): PlacedHit[] {
  return result.hits
    .map((h) => {
      const start = hitTime(result, h);
      return { start, end: start + LIT_S, drum: h.drum, ghost: h.velocity < GHOST_VELOCITY };
    })
    .sort((a, b) => a.start - b.start);
}

function cross(ctx: TabContext, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(cx - r, cy - r);
  ctx.lineTo(cx + r, cy + r);
  ctx.moveTo(cx + r, cy - r);
  ctx.lineTo(cx - r, cy + r);
  ctx.stroke();
}

/** A dot, as a rounded square (arcTo, like the tab: no roundRect before Safari 16). */
function dot(ctx: TabContext, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(cx + r, cy);
  ctx.arcTo(cx + r, cy + r, cx, cy + r, r);
  ctx.arcTo(cx - r, cy + r, cx - r, cy, r);
  ctx.arcTo(cx - r, cy - r, cx, cy - r, r);
  ctx.arcTo(cx + r, cy - r, cx + r, cy, r);
  ctx.closePath();
  ctx.fill();
}

/**
 * Draw the drum sheet at time `t` into a canvas `width` CSS pixels wide and
 * DRUM_ROWS.length * DRUM_ROW_PX high (the context already scaled for the pixel density).
 */
export function drawDrums(ctx: TabContext, result: DrumsResult, hits: readonly PlacedHit[], t: number, view: StripView, width: number, colours: TabColours): void {
  const height = DRUM_ROWS.length * DRUM_ROW_PX;
  const rowY = (d: Drum) => DRUM_ROWS.indexOf(d) * DRUM_ROW_PX + DRUM_ROW_PX / 2;
  const x = (seconds: number) => seconds * DRUM_PX_PER_S - view.shift;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = colours.well;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = colours.string;
  for (const d of DRUM_ROWS) ctx.fillRect(0, Math.round(rowY(d)) - 1, width, 1);

  // Beats faint, bars in a softer ink than the playhead (the one pencil line on the sheet).
  result.grid.forEach((b, i) => {
    if (b < view.from || b > view.to) return;
    const bar = isBarStart(result, i);
    ctx.fillStyle = bar ? colours.inkMuted : colours.beat;
    ctx.globalAlpha = bar ? 0.55 : 1;
    ctx.fillRect(Math.round(x(b)) - (bar ? 1 : 0), bar ? 0 : 3, bar ? 2 : 1, bar ? height : height - 6);
  });
  ctx.globalAlpha = 1;

  for (const h of inWindow(hits, view.from, view.to)) {
    const cx = x(h.start);
    const cy = rowY(h.drum);
    const lit = h.start <= t && t < h.end;
    const past = h.end <= t;
    const r = h.ghost ? 4 : 6.5;
    if (lit) {
      ctx.fillStyle = colours.wash;
      dot(ctx, cx, cy, r + 5);
    }
    ctx.globalAlpha = h.ghost ? 0.6 : 1;
    const ink = past ? colours.inkMuted : colours.ink;
    if (h.drum === "hihat") {
      ctx.strokeStyle = ink;
      ctx.lineWidth = h.ghost ? 1.5 : 2.2;
      cross(ctx, cx, cy, r - 1);
    } else {
      ctx.fillStyle = ink;
      dot(ctx, cx, cy, r);
    }
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = colours.line;
  ctx.beginPath();
  ctx.moveTo(view.playheadX - 1, 0);
  ctx.lineTo(view.playheadX + 2, 0);
  ctx.lineTo(view.playheadX + 2, height);
  ctx.lineTo(view.playheadX - 1, height);
  ctx.closePath();
  ctx.fill();
}

const SYMBOL: Record<Drum, string> = { hihat: "x", snare: "o", kick: "o" };

/**
 * The drum sheet as a text drum tab, four bars to a line:
 *   HH|x-x-x-x-x-x-x-x-|...
 *   SD|----o-------o---|...
 *   BD|o-------o-------|...
 * "x" a hi-hat, "o" a drum, "g" a ghost note. A first bar that starts before the music is
 * written from its first beat. Empty when there is no beat grid.
 */
export function drumsAsText(result: DrumsResult, barsPerLine = 4): string {
  const { subdivision: sub, beats_per_bar: perBar } = result;
  const steps = (result.grid.length - 1) * sub;
  if (steps <= 0 || result.hits.every((h) => h.step === null)) return "";
  const cell = new Map<string, string>();
  for (const h of result.hits) {
    if (h.step === null) continue;
    const key = `${h.drum}:${h.step}`;
    const mark = h.velocity < GHOST_VELOCITY && h.drum !== "hihat" ? "g" : SYMBOL[h.drum];
    if (cell.get(key) !== "o") cell.set(key, mark);
  }
  const lastHit = Math.max(...result.hits.map((h) => h.step ?? 0));
  const barSteps = perBar * sub;
  // The first bar line at or before step 0, then bars until the last hit.
  let start = result.downbeat * sub;
  while (start > 0) start -= barSteps;
  const bars: number[] = [];
  for (let b = start; b <= lastHit; b += barSteps) bars.push(b);
  const blocks: string[] = [];
  for (let i = 0; i < bars.length; i += barsPerLine) {
    const group = bars.slice(i, i + barsPerLine);
    const lines = DRUM_ROWS.map((d) => {
      const cells = group.map((b) => {
        let s = "";
        for (let k = 0; k < barSteps; k++) {
          const step = b + k;
          s += step < 0 ? " " : cell.get(`${d}:${step}`) ?? "-";
        }
        return s;
      });
      return `${DRUM_SHORT[d]}|${cells.join("|")}|`;
    });
    blocks.push(lines.join("\n"));
  }
  const legend = `${DRUM_SHORT.hihat} hi-hat, ${DRUM_SHORT.snare} snare, ${DRUM_SHORT.kick} kick. x hi-hat, o drum, g ghost note. ${perBar}/4, sixteenth notes. A draft: check it by ear.`;
  return `${legend}\n\n${blocks.join("\n\n")}\n`;
}
