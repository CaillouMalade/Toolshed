// Pure helpers for the play-along views: what is playing at a time, chord names after a
// transpose, chords placed over lyric words, what a scrolling strip shows, and a text tab.
// No React and no audio, so all of it is unit-tested.

import type { ChordSegment, KeyInfo, LyricLine, Section, SectionsResult, TabNote, TabResult } from "./types";

const SHARPS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLATS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
/** Keys written with flats (as in the engine, chords.py FLAT_KEYS). */
const FLAT_MAJOR = new Set([5, 10, 3, 8, 1]); // F Bb Eb Ab Db
const FLAT_MINOR = new Set([2, 7, 0, 5, 10, 3]); // D G C F Bb Eb

const mod12 = (n: number) => ((n % 12) + 12) % 12;

/** Index of the last item starting at or before `t` (items sorted by start), or -1. */
export function indexAt(items: readonly { start: number }[], t: number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** The item playing at `t`: started and not yet ended. */
export function activeAt<T extends { start: number; end: number }>(items: readonly T[], t: number): T | null {
  const i = indexAt(items, t);
  return i >= 0 && t < items[i].end ? items[i] : null;
}

/** The key's tonic as a pitch class, or null. */
function tonicPc(key: KeyInfo | null): number | null {
  if (!key) return null;
  const i = SHARPS.indexOf(key.tonic);
  return i >= 0 ? i : FLATS.indexOf(key.tonic) >= 0 ? FLATS.indexOf(key.tonic) : null;
}

/** Whether a key, moved by `semitones`, is written with flats. */
export function keyUsesFlats(key: KeyInfo | null, semitones = 0): boolean {
  const pc = tonicPc(key);
  if (pc === null || !key) return false;
  const moved = mod12(pc + semitones);
  return key.mode === "major" ? FLAT_MAJOR.has(moved) : FLAT_MINOR.has(moved);
}

/** The key's name after a transpose ("F# major" up 1 is "G major"; Bb when the key takes flats). */
export function keyName(key: KeyInfo | null, semitones = 0): string | null {
  const pc = tonicPc(key);
  if (pc === null || !key) return null;
  const flats = keyUsesFlats(key, semitones);
  return `${(flats ? FLATS : SHARPS)[mod12(pc + semitones)]} ${key.mode}`;
}

/** How each quality is written after the root (as the engine's chords.SUFFIX). */
export const CHORD_SUFFIX: Record<NonNullable<ChordSegment["quality"]>, string> = {
  maj: "", min: "m", "5": "5", "7": "7", maj7: "maj7", min7: "m7", sus2: "sus2", sus4: "sus4", dim: "dim",
  aug: "aug", maj6: "6", min6: "m6", dim7: "dim7", hdim7: "m7b5", minmaj7: "m(maj7)",
};

/** A chord's name after a transpose, spelled for the transposed key, with its bass ("C/E").
 *  "N" stays "N". Untransposed, the engine's (or the sheet's) own label. */
export function chordName(chord: Pick<ChordSegment, "root" | "quality" | "label" | "bass">, semitones: number, key: KeyInfo | null): string {
  if (chord.root === null || chord.quality === null) return "N";
  if (semitones === 0 && chord.label) return chord.label;
  const names = (key ? keyUsesFlats(key, semitones) : false) ? FLATS : SHARPS;
  const bass = chord.bass === undefined || chord.bass === null ? "" : `/${names[mod12(chord.bass + semitones)]}`;
  return names[mod12(chord.root + semitones)] + (CHORD_SUFFIX[chord.quality] ?? "") + bass;
}

/** The chord in force and the next different one, for the "now / next" display. */
export function nowAndNext(chords: readonly ChordSegment[], t: number): { now: ChordSegment | null; next: ChordSegment | null } {
  const i = indexAt(chords, t);
  const now = i >= 0 && t < chords[i].end ? chords[i] : null;
  let next: ChordSegment | null = null;
  for (let j = Math.max(0, i + 1); j < chords.length; j++) {
    if (chords[j].label !== "N") {
      next = chords[j];
      break;
    }
  }
  return { now, next };
}

/** Items overlapping [from, to], for drawing only what is on screen. */
export function inWindow<T extends { start: number; end: number }>(items: readonly T[], from: number, to: number): T[] {
  // Items are sorted by start; their ends are not, so look back a little for long items.
  const first = Math.max(0, indexAt(items, from) - 8);
  const out: T[] = [];
  for (let i = first; i < items.length && items[i].start <= to; i++) {
    if (items[i].end >= from) out.push(items[i]);
  }
  return out;
}

export interface WordWithChord {
  /** The word, or "" for a chord with a place of its own (a held word, a gap between words). */
  text: string;
  chord: string | null;
  /** When the word is sung (spread over the line when the lyrics have no word times), or, for a
   *  chord on its own, when it changes. */
  start: number;
  /** A chord drawn on a word still changes at its own time. */
  chordStart?: number;
}

/** A chord changing this close before the next line, after the line's last word, goes with that line. */
const NEXT_LINE_S = 0.5;
/** A chord changing longer than this after a line's last word is the band's turn, not the line's. */
const AFTER_LINE_S = 1;
/** A change goes over the word it comes just before: this close while another word is still
 *  sung, or this close from a gap. */
const EARLY_S = 0.25;
const EARLY_IN_GAP_S = 0.5;
/** A change this soon after a word starts, while it is sung, is on that word (one of its syllables). */
const LATE_S = 0.6;
/** The chord of an earlier line that gives way this soon after the line starts is not repeated. */
const CARRIED_S = 0.25;

// Subtracting decimal seconds can turn an exact 0.5 s into 0.5000000000000004.
// Allow for that only on inclusive windows. Actual line starts stay exact.
const within = (distance: number, window: number) => distance <= window + 1e-9;

/**
 * The words of a lyric line with the chords that change on them, in the order they are heard. The
 * chord in force when the line starts goes on its first word if it lasts that long. Every other change is
 * kept, at its own time: over the word it changes on when that word has no chord yet, else in a
 * place of its own (text "") between the words, which is how a held word or a pause with several
 * changes reads. `last`: no line follows, so nothing is left to the next one. Lines without word
 * times use the same syllable fallback as the engine.
 */
export function chordsOverLine(
  line: LyricLine,
  lineEnd: number,
  chords: readonly ChordSegment[],
  name: (c: ChordSegment) => string,
  last = false,
): WordWithChord[] {
  const words = line.words && line.words.length > 0 ? line.words : spreadWords(line, lineEnd);
  const out: WordWithChord[] = words.map((w) => ({ text: w.text, chord: null, start: w.start }));
  // indexAt selects the last of simultaneous lines. Only that row owns the boundary.
  if (out.length === 0 || chords.length === 0 || (!last && lineEnd <= line.start)) return out;
  const lastWord = words[words.length - 1];

  // The changes this line shows, each with the word it is on (-1: a place of its own).
  const changes: { segment: ChordSegment; at: number; word: number }[] = [];
  const first = indexAt(chords, line.start);
  const inForce = activeAt(chords, line.start);
  if (inForce && inForce.label !== "N") {
    const next = chords[first + 1];
    // Chords and line starts are both estimates: a chord from well before the line that ends as
    // the line begins was shown where it changed. One the line before left to this one stays.
    const givesWay = next !== undefined && next.label !== "N" && within(next.start - line.start, CARRIED_S)
      && !within(line.start - inForce.start, NEXT_LINE_S);
    // The voice can enter late. Pinning an expired chord to the first word would
    // put it after changes that happened while the singer was waiting.
    if (!givesWay) changes.push({ segment: inForce, at: line.start, word: inForce.end <= words[0].start ? -1 : 0 });
  }
  for (let i = first + 1; i < chords.length; i++) {
    const c = chords[i];
    // The next line owns its start. The one-second allowance includes its endpoint.
    if ((!last && c.start >= lineEnd) || !within(c.start - lastWord.end, AFTER_LINE_S)) break;
    if (c.label === "N") continue;
    if (c.start > lastWord.start) {
      // Just before the next line and still sounding when it starts: that line's first word shows
      // it as the chord in force. Drawn here too, it sat over a word sung seconds before it.
      const heldOver = c.end > lineEnd && !(i + 1 < chords.length && chords[i + 1].start <= lineEnd);
      if (!last && heldOver && within(lineEnd - c.start, NEXT_LINE_S)) continue;
    }
    changes.push({ segment: c, at: c.start, word: wordOfChange(words, c.start) });
  }

  // One chord a word, the change nearest its start; the others keep their own time beside it.
  const onWord = new Map<number, (typeof changes)[number]>();
  for (const c of changes) {
    if (c.word < 0) continue;
    const there = onWord.get(c.word);
    const off = (x: { at: number }) => Math.abs(x.at - words[c.word].start);
    if (!there || off(c) < off(there)) onWord.set(c.word, c);
  }
  for (const c of changes) {
    if (onWord.get(c.word) === c) {
      out[c.word].chord = name(c.segment);
      out[c.word].chordStart = c.segment.start;
    } else {
      out.push({ text: "", chord: name(c.segment), start: c.segment.start });
    }
  }
  return out.sort((a, b) => a.start - b.start); // stable: words stay in order
}

/** The word a chord change at `t` is on, or -1 when it falls in a held word or a gap. */
function wordOfChange(words: readonly { start: number; end: number }[], t: number): number {
  const w = indexAt(words, t);
  const sinceWord = w >= 0 ? t - words[w].start : Infinity;
  const sung = w >= 0 && t < words[w].end;
  if (w + 1 < words.length) {
    const toNext = words[w + 1].start - t;
    if (toNext < sinceWord && within(toNext, sung ? EARLY_S : EARLY_IN_GAP_S)) return w + 1;
  }
  return within(sinceWord, sung ? LATE_S : EARLY_S) ? w : -1;
}

/** A rough syllable count: groups of vowels, a silent final "e" left out, at least one
 *  (engine wordtimes.syllables). */
export function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (!w) return 1;
  let n = (w.match(/[aeiouyàâäéèêëîïôöùûüœæáíóúãõåø]+/g) ?? []).length;
  if (w.endsWith("e") && !w.endsWith("le") && !w.endsWith("ee") && n > 1) n -= 1;
  return Math.max(1, n);
}

/** A sung syllable, for lines with no word times (lyrics made before engine 0.3.0). */
const SYLLABLE_S = 0.3;

/**
 * Word times for a line that has none: its words share the time by syllables, from the line's
 * start, for no longer than they take to sing (SYLLABLE_S a syllable). Spread up to the next
 * line instead, a line followed by a solo had its words, and the chords over them, seconds late.
 */
function spreadWords(line: LyricLine, lineEnd: number): { start: number; end: number; text: string }[] {
  const texts = line.text.split(/\s+/).filter(Boolean);
  const weights = texts.map(syllables);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, Math.min(Math.min(line.end, lineEnd) - line.start, total * SYLLABLE_S));
  let at = 0;
  return texts.map((text, i) => {
    const start = line.start + (at / total) * span;
    at += weights[i];
    return { start, end: line.start + (at / total) * span, text };
  });
}

/** A published first word can be a pickup before its line tag. Placement, seeking,
 *  scrolling and highlighting must all use the same boundary, without changing the file. */
export function lyricLines(lines: readonly LyricLine[]): LyricLine[] {
  return lines.map((line, i) => {
    const first = line.words?.[0]?.start ?? line.start;
    const start = Math.max(lines[i - 1]?.start ?? 0, Math.min(first, line.start));
    return start === line.start ? line : { ...line, start };
  });
}

/** Where each line ends for chord placement: the next line's start (also when a held last word
 *  runs past it, so that no change is on both lines), or the last line's own end. */
export function lineEnds(lines: readonly LyricLine[]): number[] {
  return lines.map((l, i) => (i + 1 < lines.length ? Math.max(l.start, lines[i + 1].start) : l.end));
}

/** "m:ss" for a time in seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * The tab as plain text, the usual way tabs are shared: one line per string (highest
 * first), a column per note event, bars of `columnsPerLine` events. Times are kept at the
 * start of each block so it can be lined up with the music.
 */
export function tabAsText(tab: TabResult, columnsPerLine = 32): string {
  const names = tab.instrument.string_names;
  const strings = names.length;
  // Notes starting together (within 50 ms) share a column.
  const columns: { t: number; notes: TabNote[] }[] = [];
  for (const n of tab.notes) {
    const last = columns[columns.length - 1];
    if (last && n.start - last.t <= 0.05) last.notes.push(n);
    else columns.push({ t: n.start, notes: [n] });
  }
  const pad = Math.max(...names.map((n) => n.length));
  const header = [
    `${tab.part === "bass" ? "Bass" : "Guitar"} tab, standard tuning (${names.join(" ")}).`,
    "A draft made by a program from the separated part: expect wrong and missing notes.",
    "",
  ];
  const blocks: string[] = [];
  for (let c0 = 0; c0 < columns.length; c0 += columnsPerLine) {
    const slice = columns.slice(c0, c0 + columnsPerLine);
    const rows: string[] = [];
    for (let s = strings - 1; s >= 0; s--) {
      let row = names[s].padEnd(pad) + "|-";
      for (const col of slice) {
        const n = col.notes.find((x) => x.string === s);
        const cell = n ? String(n.fret) : "";
        const width = Math.max(...col.notes.map((x) => String(x.fret).length));
        row += cell.padEnd(width, "-") + "-";
      }
      rows.push(row + "|");
    }
    blocks.push(`${clock(slice[0].t)}\n${rows.join("\n")}`);
  }
  return header.join("\n") + blocks.join("\n\n") + "\n";
}

export interface StripView {
  /** How far the content (drawn at `start * pxPerSecond`) is moved to the left, in px. */
  shift: number;
  /** Where the playhead is drawn, in px from the strip's start edge. */
  playheadX: number;
  /** The time span on screen, a little wider than the strip, for picking what to draw. */
  from: number;
  to: number;
}

/**
 * What a horizontal strip shows at time `t`. Scrolling: the playhead stays `lead` px in and
 * the music moves under it. Paged (reduced motion): the page stays still while the playhead
 * crosses it, then the next page replaces it, with the last quarter-second of the old page
 * kept at its start so the eye does not lose its place.
 */
export function stripView(t: number, pxPerSecond: number, width: number, lead: number, paged: boolean): StripView {
  const span = Math.max(1, width / pxPerSecond);
  if (paged) {
    const overlap = Math.min(0.25 * span, 1);
    const step = Math.max(0.5, span - overlap);
    const pageStart = Math.max(0, Math.floor(Math.max(0, t) / step) * step - (t >= step ? overlap : 0));
    return { shift: pageStart * pxPerSecond, playheadX: (t - pageStart) * pxPerSecond, from: pageStart - 1, to: pageStart + span + 1 };
  }
  const leadS = lead / pxPerSecond;
  return { shift: t * pxPerSecond - lead, playheadX: lead, from: t - leadS - 1, to: t - leadS + span + 1 };
}

/** The time under a point `x` px from a strip's start edge (where a click seeks to). */
export function timeAtX(x: number, view: Pick<StripView, "shift">, pxPerSecond: number): number {
  return Math.max(0, (x + view.shift) / pxPerSecond);
}

/** The sections to show, with their names: "Verse 1", "Verse 2" (numbered when there are
 *  several), "Chorus" (the same each time), "Intro"... None when they are unsure. */
export function namedSections(result: SectionsResult | null | undefined): (Section & { name: string })[] {
  if (!result || !result.confident) return [];
  const total: Record<string, number> = {};
  for (const s of result.sections) total[s.label] = (total[s.label] ?? 0) + 1;
  const seen: Record<string, number> = {};
  return result.sections.map((s) => {
    seen[s.label] = (seen[s.label] ?? 0) + 1;
    const numbered = total[s.label] > 1 && s.label !== "Chorus";
    return { ...s, name: numbered ? `${s.label} ${seen[s.label]}` : s.label };
  });
}

/** For each lyric line, the name of the section it opens (its first line), else null. */
export function sectionOpenedBy(lines: readonly LyricLine[], sections: readonly (Section & { name: string })[]): (string | null)[] {
  const out: (string | null)[] = lines.map(() => null);
  for (const s of sections) {
    const i = lines.findIndex((l) => l.start >= s.start - 0.5 && l.start < s.end);
    if (i >= 0 && out[i] === null && (i === 0 || lines[i - 1].start < s.start - 0.5)) out[i] = s.name;
  }
  return out;
}

/** The section playing at `t`, as an index, or -1. */
export function sectionAt(sections: readonly Section[], t: number): number {
  return sections.findIndex((s) => t >= s.start && t < s.end);
}

/**
 * The chord line from the keyboard: the index (in `chords`) of the chord a key goes to from the
 * time `t`, or null for a key that does nothing. ← goes to the chord before the one playing,
 * → to the next, Home to the first and End to the last; "no chord" stretches are skipped.
 */
export function chordKeyTarget(chords: readonly { start: number; label: string }[], t: number, key: string): number | null {
  const real = chords.map((c, i) => (c.label === "N" ? -1 : i)).filter((i) => i >= 0);
  if (real.length === 0) return null;
  const at = indexAt(chords, t);
  // Where the playhead is among the real chords: the last one started (a gap counts as after it).
  let pos = -1;
  for (let k = 0; k < real.length && real[k] <= at; k++) pos = k;
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return real[Math.min(real.length - 1, pos + 1)];
    case "ArrowLeft":
    case "ArrowDown":
      return real[Math.max(0, pos - 1)];
    case "Home":
      return real[0];
    case "End":
      return real[real.length - 1];
    default:
      return null;
  }
}
