// The chord line the player shows: the chords heard in the audio or a pasted sheet's, with the
// chords the user fixed by hand laid over it. Edits are kept by time in chord-edits.json, a file
// the engine never writes, so they survive running the chords (or the sheet) again, and they
// apply to whichever line is shown (a fix says "this stretch of the song is Am"). Pure.

import { chordName } from "./timeline";
import type { ChordEdit, ChordEdits, ChordQuality, ChordSegment, ChordSheetResult, ChordsResult, KeyInfo } from "./types";

/** The qualities the chord picker offers, most common first. */
export const PICKER_QUALITIES: readonly ChordQuality[] = [
  "maj", "min", "7", "maj7", "min7", "sus4", "sus2", "dim", "aug", "maj6", "min6", "dim7", "hdim7", "minmaj7",
];

export const NO_EDITS: ChordEdits = { schema_version: 1, kind: "chord_edits", use: "audio", edits: [] };

export interface ChordLine {
  chords: ChordSegment[];
  /** Where the line comes from. */
  source: "audio" | "sheet";
  key: KeyInfo | null;
  /** How many chords on it were fixed by hand. */
  edited: number;
}

/** The base line (the sheet's when the user chose it and there is one, else the audio's) with
 *  the edits applied; null when there is neither. */
export function chordLine(audio: ChordsResult | null, sheet: ChordSheetResult | null, edits: ChordEdits | null): ChordLine | null {
  const useSheet = edits?.use === "sheet" && sheet !== null;
  const base = useSheet ? sheet : audio;
  if (!base) return null;
  const list = edits?.edits ?? [];
  return { chords: applyEdits(base.chords, list), source: useSheet ? "sheet" : "audio", key: base.key ?? audio?.key ?? null, edited: list.length };
}

/** Each edit replaces the part of the line between its start and end (later edits win). */
export function applyEdits(chords: readonly ChordSegment[], edits: readonly ChordEdit[]): ChordSegment[] {
  let line = chords.map((c) => ({ ...c }));
  for (const e of edits) {
    if (!(e.end > e.start)) continue;
    const out: ChordSegment[] = [];
    for (const c of line) {
      if (c.end <= e.start || c.start >= e.end) {
        out.push(c);
        continue;
      }
      if (c.start < e.start) out.push({ ...c, end: e.start });
      if (c.end > e.end) out.push({ ...c, start: e.end });
    }
    const fixed: ChordSegment = { start: e.start, end: e.end, root: e.root, quality: e.quality, label: e.label };
    out.push(fixed);
    out.sort((a, b) => a.start - b.start);
    line = out;
  }
  return line;
}

/** A chord's label as the picker writes it ("N" for no chord). */
export function editLabel(root: number | null, quality: ChordQuality | null, key: KeyInfo | null): string {
  if (root === null || quality === null) return "N";
  return chordName({ root, quality, label: "" }, 0, key);
}

/** The edits with `segment` changed to `root` and `quality` (an earlier edit of the same span is
 *  replaced). Choosing what the line already had removes the edit. */
export function withEdit(
  edits: ChordEdits | null,
  segment: Pick<ChordSegment, "start" | "end">,
  root: number | null,
  quality: ChordQuality | null,
  key: KeyInfo | null,
  original?: Pick<ChordSegment, "root" | "quality"> | null,
): ChordEdits {
  const base = edits ?? NO_EDITS;
  const others = base.edits.filter((e) => !(e.start === segment.start && e.end === segment.end));
  const same = original && original.root === root && original.quality === quality;
  const added: ChordEdit[] = same ? [] : [{ start: segment.start, end: segment.end, root, quality, label: editLabel(root, quality, key) }];
  return { ...base, edits: [...others, ...added] };
}

/** The edits with no edit of this span: the chord goes back to what was found. */
export function withoutEdit(edits: ChordEdits | null, segment: Pick<ChordSegment, "start" | "end">): ChordEdits {
  const base = edits ?? NO_EDITS;
  return { ...base, edits: base.edits.filter((e) => !(e.start === segment.start && e.end === segment.end)) };
}

/** Whether a span of the line was fixed by hand. */
export function isEdited(edits: ChordEdits | null, segment: Pick<ChordSegment, "start" | "end">): boolean {
  return !!edits?.edits.some((e) => e.start === segment.start && e.end === segment.end);
}
