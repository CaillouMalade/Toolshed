// The tuner's gauge (v0.5.0-beta.3): an analogue meter in SVG, drawn in the theme's colours
// (styles.css, .tuner-gauge). An arc from -50 to +50 cents with a tick every 5 cents, longer
// every 10 and 25, a mark at the centre, and behind the centre the in-tune zone (5 cents each
// way, the tracker's band). The needle swings from a pivot under the arc.
//
// The needle moves smoothly: each reading sets where it goes and it eases there frame by frame
// (an exponential approach, 90 ms to cover most of the way), so a change of a few cents glides
// instead of jumping. With nothing heard it goes back to the centre, slower. The readings are
// already steadied (pitch.ts: median, smoothing, whole cents), so the easing adds no lag of its
// own worth hearing. Under prefers-reduced-motion it goes straight to each reading.

import { useEffect, useRef, useState } from "react";

/** The needle's swing each way, in degrees, at ±50 cents. */
export const SWING_DEG = 58;
/** In tune within this many cents (pitch.ts TRACKER_DEFAULTS.inTuneCents). */
export const ZONE_CENTS = 5;

const CX = 150;
const CY = 142;
const R = 120;

/** The needle's angle for `cents` (pinned at the ends past ±50). */
export function needleAngle(cents: number): number {
  return (Math.max(-50, Math.min(50, cents)) / 50) * SWING_DEG;
}

const fix = (n: number) => n.toFixed(1);

/** The point `r` from the pivot at `deg` from upright (clockwise). */
function at(deg: number, r: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
}

function arc(r: number, from: number, to: number): string {
  const [x1, y1] = at(from, r);
  const [x2, y2] = at(to, r);
  return `M${fix(x1)} ${fix(y1)}A${r} ${r} 0 0 1 ${fix(x2)} ${fix(y2)}`;
}

/** A band between two radii, from one angle to another: the in-tune zone. */
function band(inner: number, outer: number, from: number, to: number): string {
  const [x1, y1] = at(from, outer);
  const [x2, y2] = at(to, outer);
  const [x3, y3] = at(to, inner);
  const [x4, y4] = at(from, inner);
  return `M${fix(x1)} ${fix(y1)}A${outer} ${outer} 0 0 1 ${fix(x2)} ${fix(y2)}L${fix(x3)} ${fix(y3)}A${inner} ${inner} 0 0 0 ${fix(x4)} ${fix(y4)}Z`;
}

const TICKS = Array.from({ length: 21 }, (_, i) => -50 + i * 5);
const tickKind = (c: number) => (c === 0 ? "centre" : c % 25 === 0 ? "major" : c % 10 === 0 ? "mid" : "minor");
const TICK_LENGTH = { centre: 30, major: 20, mid: 14, minor: 8 } as const;
const LABELS = [-50, -25, 25, 50];
const label = (c: number) => (c > 0 ? `+${c}` : `−${-c}`);

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const rotate = (deg: number) => `rotate(${deg.toFixed(2)} ${CX} ${CY})`;

/** How fast the needle follows, in seconds (the time to cover about two thirds of the way): to a
 *  reading, and back to the centre when nothing is heard. */
export const NEEDLE_TAU = { reading: 0.09, rest: 0.35 } as const;

/** One frame of the needle's easing: from `shown` toward `target` degrees after `dt` seconds.
 *  Within 0.05 degrees it lands; a long frame (a tab in the background) is counted as 0.1 s. */
export function easeStep(shown: number, target: number, dt: number, tau: number): number {
  const gap = target - shown;
  if (Math.abs(gap) < 0.05) return target;
  return shown + gap * (1 - Math.exp(-Math.min(0.1, Math.max(0, dt)) / tau));
}

/** Eases the needle (an SVG group) to `target` degrees, frame by frame; `tau` in seconds. */
function useNeedle(target: number, tau: number) {
  const needle = useRef<SVGGElement>(null);
  // React sets the first angle; after that only this effect moves the needle, so a render never
  // snaps it back to where the last render put it.
  const [first] = useState(target);
  const shown = useRef(first);
  useEffect(() => {
    const el = needle.current;
    if (!el) return;
    const draw = (deg: number) => el.setAttribute("transform", rotate(deg));
    if (reducedMotion() || typeof requestAnimationFrame !== "function") {
      shown.current = target;
      draw(target);
      return;
    }
    let frame = 0;
    let last = performance.now();
    const step = (now: number) => {
      shown.current = easeStep(shown.current, target, (now - last) / 1000, tau);
      last = now;
      draw(shown.current);
      if (shown.current !== target) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, tau]);
  return { needle, first };
}

/** `cents`: where the needle points, or null with nothing heard (it rests at the centre). */
export function TunerGauge({ cents }: { cents: number | null }) {
  const pinned = cents === null ? null : Math.max(-50, Math.min(50, cents));
  const { needle, first } = useNeedle(needleAngle(pinned ?? 0), pinned === null ? NEEDLE_TAU.rest : NEEDLE_TAU.reading);
  const zone = needleAngle(ZONE_CENTS);
  return (
    <svg className="tuner-gauge" viewBox="0 0 300 156" aria-hidden="true" focusable="false" data-needle={pinned ?? undefined} data-testid="tuner-gauge">
      <path className="tg-zone" d={band(R - 30, R, -zone, zone)} />
      <path className="tg-arc" d={arc(R, -SWING_DEG, SWING_DEG)} />
      {TICKS.map((c) => {
        const kind = tickKind(c);
        const [x1, y1] = at(needleAngle(c), R - TICK_LENGTH[kind]);
        const [x2, y2] = at(needleAngle(c), R);
        return <line key={c} className={`tg-tick tg-${kind}`} x1={fix(x1)} y1={fix(y1)} x2={fix(x2)} y2={fix(y2)} />;
      })}
      <path className="tg-mark" d={`M${CX - 6} ${CY - R - 15}L${CX + 6} ${CY - R - 15}L${CX} ${CY - R - 5}Z`} />
      {LABELS.map((c) => {
        const [x, y] = at(needleAngle(c), R + 15);
        return (
          <text key={c} className="tg-label" x={fix(x)} y={fix(y)} dy="0.35em">
            {label(c)}
          </text>
        );
      })}
      <text className="tg-sign tg-flat" x="30" y="128">
        {"♭"}
      </text>
      <text className="tg-sign tg-sharp" x="270" y="128">
        {"♯"}
      </text>
      <g ref={needle} className="tg-needle" transform={rotate(first)}>
        <line x1={CX} y1={CY + 9} x2={CX} y2={CY - R + 6} />
        <circle cx={CX} cy={CY} r="7" />
      </g>
    </svg>
  );
}
