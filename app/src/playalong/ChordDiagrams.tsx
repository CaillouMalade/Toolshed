// The shape of every chord in the song, in the order they first come, drawn as guitar chord
// diagrams (standard tuning): which fret each finger goes on, which strings ring open and which
// are not played. The chord being played is marked as the song goes.

import { memo, useMemo } from "react";
import { usePlayheadValue, type Playhead } from "../playhead";
import { chordShape, withBass, DIAGRAM_FRETS, type ChordShape } from "./chordShapes";
import { indexAt } from "./timeline";
import type { ChordSegment } from "./types";

const STRING_NAMES = ["low E", "A", "D", "G", "B", "high E"];

/** A chord's identity after the transpose: pitch class and quality. */
const chordKey = (c: Pick<ChordSegment, "root" | "quality" | "bass">, transpose: number) =>
  c.root === null || c.quality === null ? null : `${(((c.root + transpose) % 12) + 12) % 12}${c.quality}/${c.bass ?? ""}`;

/** The chords of the song, once each, in the order they first come. */
export function distinctChords(chords: readonly ChordSegment[], transpose: number): ChordSegment[] {
  const seen = new Set<string>();
  const out: ChordSegment[] = [];
  for (const c of chords) {
    const key = chordKey(c, transpose);
    if (key === null || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/** What a diagram shows, in words: "low E 3, A 2, D open, G open, B open, high E 3". */
export function shapeWords(shape: ChordShape): string {
  return shape.frets.map((f, s) => `${STRING_NAMES[s]} ${f < 0 ? "not played" : f === 0 ? "open" : `fret ${f}`}`).join(", ");
}

export const ChordShapes = memo(function ChordShapes({
  chords,
  transpose,
  name,
  playhead,
}: {
  chords: readonly ChordSegment[];
  transpose: number;
  name: (c: ChordSegment) => string;
  playhead: Playhead;
}) {
  const shapes = useMemo(() => distinctChords(chords, transpose), [chords, transpose]);
  const now = usePlayheadValue(playhead, (t) => {
    const i = indexAt(chords, t);
    return i >= 0 && t < chords[i].end ? chordKey(chords[i], transpose) : null;
  });
  if (shapes.length === 0) return null;
  return (
    <ul className="chord-shapes" aria-label="How to play each chord, standard tuning">
      {shapes.map((c) => {
        const base = chordShape(c.root! + transpose, c.quality!);
        const shape = c.bass == null ? base : withBass(base, c.bass + transpose);
        if (!shape) return null; // keep the slash chord on the line, never label a different voicing as it
        const label = name(c);
        const current = chordKey(c, transpose) === now;
        return (
          <li key={chordKey(c, transpose)} className={current ? "chord-shape chord-shape-now" : "chord-shape"} aria-current={current ? "true" : undefined}>
            <span className="chord-shape-name" aria-hidden="true">{label}</span>
            <ChordDiagram shape={shape} label={`${label}: ${shapeWords(shape)}`} />
          </li>
        );
      })}
    </ul>
  );
});

const LEFT = 20; // room for a two-digit fret number at 12px
const TOP = 16;
const STRING_GAP = 11;
const FRET_GAP = 14;
const WIDTH = LEFT + 5 * STRING_GAP + 14;
const HEIGHT = TOP + DIAGRAM_FRETS * FRET_GAP + 6;

/** One chord diagram: strings upright (low E on the left), frets across, the nut on top. */
export function ChordDiagram({ shape, label }: { shape: ChordShape; label: string }) {
  const x = (s: number) => LEFT + s * STRING_GAP;
  const y = (fret: number) => TOP + (fret - shape.baseFret + 0.5) * FRET_GAP;
  const nut = shape.baseFret === 1;
  return (
    <svg className="chord-diagram" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} role="img" aria-label={label}>
      {/* frets, then strings */}
      {Array.from({ length: DIAGRAM_FRETS + 1 }, (_, i) => (
        <line key={`f${i}`} className={i === 0 && nut ? "cd-nut" : "cd-fret"} x1={x(0)} x2={x(5)} y1={TOP + i * FRET_GAP} y2={TOP + i * FRET_GAP} />
      ))}
      {Array.from({ length: 6 }, (_, s) => (
        <line key={`s${s}`} className="cd-string" x1={x(s)} x2={x(s)} y1={TOP} y2={TOP + DIAGRAM_FRETS * FRET_GAP} />
      ))}
      {!nut && (
        <text className="cd-base" x={x(0) - 5} y={TOP + FRET_GAP / 2} textAnchor="end" dominantBaseline="central">
          {shape.baseFret}
        </text>
      )}
      {/* open and unplayed strings above the nut */}
      {shape.frets.map((f, s) =>
        f === 0 ? (
          <circle key={`o${s}`} className="cd-open" cx={x(s)} cy={TOP - 7} r={3} />
        ) : f < 0 ? (
          <path key={`x${s}`} className="cd-mute" d={`M${x(s) - 3} ${TOP - 10} l6 6 M${x(s) + 3} ${TOP - 10} l-6 6`} />
        ) : null,
      )}
      {shape.barre && <rect className="cd-dot" x={x(shape.barre.from) - 4.5} y={y(shape.barre.fret) - 4.5} width={x(shape.barre.to) - x(shape.barre.from) + 9} height={9} rx={4.5} />}
      {shape.frets.map((f, s) =>
        f > 0 && !(shape.barre && f === shape.barre.fret && s >= shape.barre.from && s <= shape.barre.to) ? (
          <circle key={`d${s}`} className="cd-dot" cx={x(s)} cy={y(f)} r={4.5} />
        ) : null,
      )}
    </svg>
  );
}
