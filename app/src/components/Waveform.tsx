import { memo, useEffect, useRef, useState } from "react";
import { useScheme } from "../design/scheme";
import { useTheme } from "../design/theme";
import { usePlayheadFrame, type Playhead } from "../playhead";
import { paintLane, paintPlayed, readWaveStyle, waveGeometry } from "./waveformPaint";

interface Props {
  peaks: Float32Array | undefined;
  /** Where playback is: the waveform moves its playhead and hatching itself, without re-rendering. */
  playhead: Playhead;
  duration: number;
  /** The part is not heard right now (muted, or another part is soloed). */
  dimmed?: boolean;
  onSeekFraction?: (fraction: number) => void;
  label: string;
  /** The A-B loop as fractions of the track (b null = only A set), drawn as a band. */
  loop?: { a: number; b: number | null; on: boolean } | null;
}

/** A CSS colour as the canvas can take it: the page resolves var(), color-mix() and the rest
 *  through the canvas's own `color` (computed as rgb(), or color() for a mix), so a canvas whose
 *  parser knows less CSS than the page still gets the colour. */
function canvasColour(canvas: HTMLCanvasElement): (value: string) => string {
  const cache = new Map<string, string>();
  return (value) => {
    let out = cache.get(value);
    if (out !== undefined) return out;
    out = value;
    if (/\(/.test(value) && !/^(rgba?|hsla?)\(/i.test(value)) {
      const before = canvas.style.color;
      canvas.style.color = value;
      const computed = getComputedStyle(canvas).color;
      canvas.style.color = before;
      if (computed) out = computed;
    }
    cache.set(value, out);
    return out;
  };
}

/**
 * Mini waveform: by default in pencil (a drawn outline, the part's wash coloured in slightly off
 * the lines, hatching over what has already been played); each theme says how it draws it in its
 * stylesheet (waveformPaint.ts: a crisp contour, bars, LED cells, what marks the played part).
 * The colours come from the CSS custom properties of the row (--wash, --hatch, --deep:
 * describe.ts) and the theme, so the canvas follows the design tokens. Both canvases are drawn
 * once per size, state, theme or light/dark; the playhead and the reveal of the played part only
 * move with transforms (set straight on the elements, on their own compositor layers), so a frame
 * of playback re-renders and repaints nothing.
 */
export const Waveform = memo(function Waveform({ peaks, playhead, duration, dimmed, onSeekFraction, label, loop }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const playedRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const lastPx = useRef(-1);
  const lineRef = useRef<HTMLCanvasElement>(null);
  const shadeRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Light or night paper: the tokens the canvases are drawn with change with it.
  const scheme = useScheme();
  const theme = useTheme();

  // Follow the element's size (window resizes, the layout switching to one column).
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const measure = () => {
      const width = wrap.clientWidth;
      const height = wrap.clientHeight;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const line = lineRef.current;
    const shade = shadeRef.current;
    const { width, height } = size;
    if (!line || !shade || width <= 0 || height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const style = readWaveStyle(getComputedStyle(line), canvasColour(line));
    const geometry = waveGeometry(style, peaks, width, height);

    const prepare = (canvas: HTMLCanvasElement) => {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      return ctx;
    };

    // Canvas 1: the waveform as it is before it plays. Canvas 2: as it is once played, over it.
    const ctx = prepare(line);
    if (ctx) paintLane(ctx, style, geometry, !!dimmed);
    const shadeCtx = prepare(shade);
    if (shadeCtx) paintPlayed(shadeCtx, style, geometry, !!dimmed);
  }, [peaks, dimmed, size, scheme, theme]);

  // Move the playhead and the played part: only when it moves by a pixel or more on screen.
  const width = size.width;
  const place = (t: number) => {
    const f = duration > 0 && Number.isFinite(t) ? Math.min(1, Math.max(0, t / duration)) : 0;
    const px = Math.round(f * width * 2) / 2;
    if (px === lastPx.current) return;
    lastPx.current = px;
    const hidden = width - px;
    if (playedRef.current) playedRef.current.style.transform = `translateX(${-hidden}px)`;
    if (shadeRef.current) shadeRef.current.style.transform = `translateX(${hidden}px)`;
    if (headRef.current) headRef.current.style.transform = `translateX(${px}px)`;
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  usePlayheadFrame(playhead, place);
  // A new size or duration places them again at once, where the playhead is now (before the
  // first measure the width is 0, and nothing else would move them until playback did).
  useEffect(() => {
    lastPx.current = -1;
    placeRef.current(playhead.get());
  }, [width, duration, playhead]);

  return (
    <div
      ref={wrapRef}
      className={dimmed ? "waveform-wrap waveform-dimmed" : "waveform-wrap"}
      role="img"
      aria-label={label}
      onClick={(e) => {
        if (!onSeekFraction) return;
        const rect = e.currentTarget.getBoundingClientRect();
        onSeekFraction(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)));
      }}
    >
      <canvas ref={lineRef} className="waveform" />
      {/* Two opposite shifts: the outer box slides in from the left, the canvas inside stays put. */}
      <div className="waveform-played" ref={playedRef} style={{ transform: "translateX(-100%)" }}>
        <canvas ref={shadeRef} className="waveform-shade" style={{ transform: "translateX(100%)" }} />
      </div>
      {loop && (
        <div
          className={`loop-band${loop.b === null ? " loop-band-start" : ""}${loop.on ? "" : " loop-band-off"}`}
          style={{ left: `${loop.a * 100}%`, width: loop.b === null ? 0 : `${Math.max(0, loop.b - loop.a) * 100}%` }}
        />
      )}
      <div className="playhead" ref={headRef} />
    </div>
  );
});
