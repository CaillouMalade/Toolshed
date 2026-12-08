// The play-along files the engine writes in `<run>/playalong/` (engine/CONTRACT.md,
// "Play along"), as the app reads them. Fields the app does not use are left out.

export interface ChordSegment {
  start: number;
  end: number;
  /** Pitch class 0 (C) to 11 (B); null for "N" (no chord). */
  root: number | null;
  /** "5": a power chord (root and fifth), engine 0.3.0 on. */
  quality: "maj" | "min" | "5" | null;
  label: string;
}

export interface KeyInfo {
  tonic: string;
  mode: "major" | "minor";
  label: string;
}

export interface ChordsResult {
  schema_version: 1;
  kind: "chords";
  key: KeyInfo | null;
  /** What the key was read from (engine 0.3.0 on): the track's, or the chord line itself. */
  key_source?: "track" | "chords" | null;
  spelling: "sharps" | "flats";
  beats: number[];
  tempo_bpm: number | null;
  duration_s: number;
  stems: string[];
  chords: ChordSegment[];
}

export interface TabNote {
  start: number;
  end: number;
  midi: number;
  /** 0 = the lowest string. */
  string: number;
  fret: number;
  velocity: number;
}

export interface TabResult {
  schema_version: 1;
  kind: "tab";
  part: "guitar" | "bass";
  stem: string;
  draft: true;
  instrument: { name: string; tuning: number[]; string_names: string[]; frets: number; tuning_name: string };
  notes: TabNote[];
  beats: number[];
  tempo_bpm: number | null;
  duration_s: number;
  stats: { notes: number; dropped: number; highest_fret: number | null };
}

export interface LyricWord {
  start: number;
  end: number;
  text: string;
}

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  words: LyricWord[] | null;
}

export interface LyricsResult {
  schema_version: 1;
  kind: "lyrics";
  source: "lrclib" | "lrclib_timed" | "transcribed";
  instrumental: boolean;
  note: string | null;
  artist: string | null;
  title: string | null;
  lrclib: { id: number; artist: string; title: string; synced: boolean } | null;
  transcriber: { name: string; model: string; device: string; language: string } | null;
  lines: LyricLine[];
  /** How the words of synced lines were timed (engine 0.3.0 on; older lyrics have none). */
  word_times?: "vocals" | "syllables" | null;
}

/** A part of the song (engine 0.3.0 on, `sections.json`): Intro, Verse, Chorus, Bridge, Instrumental or Outro. */
export interface Section {
  start: number;
  end: number;
  label: string;
}

export interface SectionsResult {
  schema_version: 1;
  kind: "sections";
  /** What they were found from: the lyrics (with the vocal part and the chords), or nothing. */
  basis: "lyrics" | null;
  /** False: no chorus that comes back was found; there are no sections to show. */
  confident: boolean;
  sections: Section[];
}

/** What `playalong_load` returns: whatever was made before, and the song's names if known. */
export interface SavedPlayAlong {
  chords: ChordsResult | null;
  tab_guitar: TabResult | null;
  tab_bass: TabResult | null;
  /** Absent from an app before 0.3.2's Rust side, null when none was made. */
  drums?: DrumsResult | null;
  lyrics: LyricsResult | null;
  /** Absent from an app before 0.3.0's Rust side, null when none were made. */
  sections?: SectionsResult | null;
  artist: string | null;
  title: string | null;
}

export type Job = "chords" | "tab_guitar" | "tab_bass" | "drums" | "lyrics";

/** What the Tab view shows: a guitar or bass tab, or the drum sheet. */
export type TabPart = "guitar" | "bass" | "drums";

export type Drum = "kick" | "snare" | "hihat";

export interface DrumHit {
  /** When it was struck, in seconds. */
  t: number;
  drum: Drum;
  /** Against this drum's strong hits in the track, 0..1 (a ghost note is about 0.3). */
  velocity: number;
  /** Its nearest sixteenth on `grid`, or null when no beat was found. */
  step: number | null;
}

/** `<run>/playalong/drums.json` (CONTRACT.md, engine 0.3.2 on). */
export interface DrumsResult {
  schema_version: 1;
  kind: "drums";
  stem: string;
  draft: true;
  method: string;
  drums: Drum[];
  hits: DrumHit[];
  /** Beat times, covering the whole track. */
  grid: number[];
  subdivision: number;
  beats_per_bar: number;
  /** A bar starts at every grid index i with i % beats_per_bar === downbeat. */
  downbeat: number;
  bars_from: "description" | "mix" | "assumed";
  tempo_bpm: number | null;
  duration_s: number;
  stats: Record<Drum, number>;
}

export interface LyricsQuery {
  artist?: string | null;
  title?: string | null;
  source?: "auto" | "lrclib" | "transcribe";
}
