// A word scribbled out in pencil: what the mixer draws over a part the engine did not find in
// the track (v0.3.2), so it reads at a glance as "not there", unlike a part the user muted (its
// name struck through once, its waveform dashed). Like the outlines (wobble.ts), the scribble is
// a plain path computed once, here at load: no live SVG filter, nothing redrawn per frame. It is
// stretched over the word (preserveAspectRatio="none") with a stroke that does not scale, so
// one path fits every label.

/** The box the paths are drawn in; the SVG stretches it over the word. */
export const SCRIBBLE_BOX = { width: 100, height: 20 } as const;

/** A small deterministic generator (mulberry32): the same scribble at every start. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fmt = (v: number) => String(Math.round(v * 10) / 10);

/**
 * The hand's back-and-forth over a word: tight strokes leaning forward, each a little off the
 * last in height and spacing, across the box and back once, the return pass looser and lower.
 * A quadratic curve per stroke rounds the turns as a pencil does.
 */
export function scribblePath(seed = 11): string {
  const r = random(seed);
  const { width: W, height: H } = SCRIBBLE_BOX;
  let x = -2;
  let up = false;
  let d = `M${fmt(x)} ${fmt(H * 0.75)}`;
  const pass = (dir: 1 | -1, top: number, bottom: number, step: number) => {
    const end = dir > 0 ? W + 2 : -2;
    while (dir > 0 ? x < end : x > end) {
      const nx = x + dir * step * (0.75 + r() * 0.5);
      const y = up ? top + r() * 3 : bottom - r() * 3;
      // The turn bulges past the stroke's end, as a quick wrist movement does.
      const cx = (x + nx) / 2 + dir * step * 0.35;
      d += `Q${fmt(cx)} ${fmt(y + (up ? -1.5 : 1.5))} ${fmt(nx)} ${fmt(y)}`;
      x = nx;
      up = !up;
    }
  };
  // Loose enough that the word still reads underneath: the name is crossed out, not hidden.
  pass(1, 3, H - 4, 8);
  pass(-1, 6, H - 2, 12);
  return d;
}

/** Computed once: every scribbled label shares it. */
export const SCRIBBLE_PATH = scribblePath();
