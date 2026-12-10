import { memo, useEffect, useRef, useState } from "react";
import { useScheme } from "../design/scheme";
import { useTheme } from "../design/theme";
import { traceWaveform, waveformShape } from "../mixer/waveformShape";
import { usePlayheadFrame, type Playhead } from "../playhead";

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

/** How far the wash sits off the pencil outline, in CSS pixels: --wash-x-sm and --wash-y-sm, read
 *  from the page (Sienna Grit puts its flat colour inside the line), these when the page has none. */
const WASH_DX = 3;
const WASH_DY = 2;

/**
 * Mini waveform in pencil: a drawn outline, the part's wash coloured in slightly off the
 * lines, and hatching over what has already been played. The colours come from the CSS
 * custom properties --wash and --hatch of the row (tokens.css), so the canvas follows the
 * design tokens. Both canvases are drawn once per size or state; the playhead and the
 * hatching reveal only move with transforms (set straight on the elements, on their own
 * compositor layers), so a frame of playback re-renders and repaints nothing.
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
    const styles = getComputedStyle(line);
    // A token the page lacks falls back to the canvas's own text colour, which follows the theme.
    const token = (name: string, fallback = "currentcolor") => styles.getPropertyValue(name).trim() || fallback;
    const offset = (name: string, fallback: number) => {
      const v = Number.parseFloat(styles.getPropertyValue(name));
      return Number.isFinite(v) ? v : fallback;
    };
    const dx = offset("--wash-x-sm", WASH_DX);
    const dy = offset("--wash-y-sm", WASH_DY);
    const shape = waveformShape(peaks, width - dx, height);
    const mid = height / 2 - dy / 2;

    const prepare = (canvas: HTMLCanvasElement) => {
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      return ctx;
    };

    // Canvas 1: the wash, then the pencil outline over it.
    const ctx = prepare(line);
    if (ctx) {
      if (!dimmed) {
        ctx.beginPath();
        traceWaveform(ctx, shape, mid, dx, dy);
        ctx.fillStyle = token("--wash");
        ctx.fill();
      }
      ctx.beginPath();
      traceWaveform(ctx, shape, mid);
      ctx.lineWidth = offset("--waveform-line", 1.5);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      // A part that is not heard loses its colour and its line is dashed. The line stays dark
      // enough to read (the muted ink, 5.3:1 on the card): where the part plays is still worth seeing.
      ctx.strokeStyle = dimmed ? token("--color-ink-muted") : token("--color-line");
      ctx.setLineDash(dimmed ? [5, 4] : []);
      ctx.stroke();
    }

    // Canvas 2: hatching over the whole wash; only the played part of it is shown.
    const shadeCtx = prepare(shade);
    if (shadeCtx && !dimmed) {
      shadeCtx.beginPath();
      traceWaveform(shadeCtx, shape, mid, dx, dy);
      shadeCtx.clip();
      shadeCtx.beginPath();
      // Strokes leaning like the pack's hatching (-55deg), 7px apart.
      const lean = height / Math.tan((55 * Math.PI) / 180);
      for (let x = -lean; x < width + lean; x += 7) {
        shadeCtx.moveTo(x, height);
        shadeCtx.lineTo(x + lean, 0);
      }
      shadeCtx.lineWidth = 1.6;
      shadeCtx.lineCap = "round";
      shadeCtx.strokeStyle = token("--hatch");
      shadeCtx.stroke();
    }
  }, [peaks, dimmed, size, scheme, theme]);

  // Move the playhead and the hatching: only when it moves by a pixel or more on screen.
  const width = size.width;
  usePlayheadFrame(playhead, (t) => {
    const f = duration > 0 && Number.isFinite(t) ? Math.min(1, Math.max(0, t / duration)) : 0;
    const px = Math.round(f * width * 2) / 2;
    if (px === lastPx.current) return;
    lastPx.current = px;
    const hidden = width - px;
    if (playedRef.current) playedRef.current.style.transform = `translateX(${-hidden}px)`;
    if (shadeRef.current) shadeRef.current.style.transform = `translateX(${hidden}px)`;
    if (headRef.current) headRef.current.style.transform = `translateX(${px}px)`;
  });
  // A new size or duration places them again at once.
  useEffect(() => {
    lastPx.current = -1;
  }, [width, duration]);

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
