import { useEffect, useRef } from "react";

interface Props {
  peaks: Float32Array | undefined;
  colour: string;
  /** 0..1 playhead position. */
  progress: number;
  dimmed?: boolean;
  onSeekFraction?: (fraction: number) => void;
  label: string;
}

/** Mini waveform drawn on a canvas: played part in colour, rest in grey, plus a playhead. */
export function Waveform({ peaks, colour, progress, dimmed, onSeekFraction, label }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    const mid = h / 2;
    const n = peaks?.length ?? 0;
    const playedX = progress * w;
    if (n > 0 && peaks) {
      const barW = w / n;
      for (let i = 0; i < n; i++) {
        const x = i * barW;
        const amp = Math.max(dpr * 0.5, peaks[i] * (mid - dpr));
        ctx.fillStyle = x < playedX ? colour : "rgba(150,160,175,0.35)";
        ctx.globalAlpha = dimmed ? 0.45 : 1;
        ctx.fillRect(x, mid - amp, Math.max(1, barW - dpr * 0.3), amp * 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(Math.min(w - dpr, playedX), 0, dpr * 1.5, h);
  }, [peaks, colour, progress, dimmed]);

  return (
    <canvas
      ref={ref}
      className="waveform"
      role="img"
      aria-label={label}
      onClick={(e) => {
        if (!onSeekFraction) return;
        const rect = e.currentTarget.getBoundingClientRect();
        onSeekFraction((e.clientX - rect.left) / rect.width);
      }}
    />
  );
}
