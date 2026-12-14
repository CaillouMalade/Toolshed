// The play-along files the engine writes in `<run>/playalong/` (engine/CONTRACT.md,
// "Play along"), as the app reads them. Fields the app does not use are left out.

/** Every quality a chord can have (engine/CONTRACT.md, "chords"): "maj", "min" and "5" before
 *  chords v2 (no "5" since); the sevenths from the recogniser; the rest from a pasted sheet. */
export type ChordQuality =
  | "maj" | "min" | "5" | "7" | "maj7" | "min7" | "sus2" | "sus4" | "dim" | "aug" | "maj6" | "min6" | "dim7"
  | "hdim7" | "minmaj7";

export interface ChordSegment {
  start: number;
  end: number;
  /** Pitch class 0 (C) to 11 (B); null for "N" (no chord). */
  root: number | null;
  quality: ChordQuality | null;
  label: string;
  /** The bass note's pitch class when it is not the root ("C/E"), chords v2 on. */
  bass?: number;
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
  /** Chords v2 on: how they were found ("chroma-templates-hmm/2", "+chordnet" with the model). */
  method?: string;
  /** Chords v2 on: the optional chord model, null when it was not used. */
  model?: { name: string; licence: string } | null;
  /** Chords v2 on: how far the band is from A440, in cents. */
  tuning_cents?: number;
}

/** `<run>/playalong/chord-sheet.json` (chords v2 on): a pasted chord sheet lined up with the song. */
export interface ChordSheetResult {
  schema_version: 1;
  kind: "chord_sheet";
  /** The capo the sheet asked for, and the semitones it was moved to fit the song. */
  capo: number;
  shift: number;
  /** How well the sheet fits the song, 0..1 (below about 0.5: probably another song's). */
  fit: number;
  sheet_chords: number;
  placed: number;
  key: KeyInfo | null;
  spelling: "sharps" | "flats";
  beats: number[];
  duration_s: number;
  chords: ChordSegment[];
}

/** One chord fixed by hand: it replaces whatever the line has between start and end. */
export interface ChordEdit {
  start: number;
  end: number;
  root: number | null;
  quality: ChordQuality | null;
  label: string;
}

/** `<run>/playalong/chord-edits.json`, kept by the app (never written by the engine, so
 *  re-running the chords keeps it). */
export interface ChordEdits {
  schema_version: 1;
  kind: "chord_edits";
  /** Which chord line the user plays from: the one heard in the audio or the pasted sheet's. */
  use: "audio" | "sheet";
  edits: ChordEdit[];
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
  /** Absent before the chords v2 Rust side, null when no sheet was pasted. */
  chord_sheet?: ChordSheetResult | null;
  /** Absent before the chords v2 Rust side, null when no chord was fixed by hand. */
  chord_edits?: ChordEdits | null;
  artist: string | null;
  title: string | null;
}

export type Job = "chords" | "tab_guitar" | "tab_bass" | "drums" | "lyrics" | "chord_sheet";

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

export type TabSource = "auto" | "guitar" | "other" | "mix";

export interface LyricsQuery {
  tab_source?: TabSource;
  artist?: string | null;
  title?: string | null;
  source?: "auto" | "lrclib" | "transcribe";
  /** `chords` only: "chordnet" when the user turned the chord model on. */
  chord_model?: "chordnet" | null;
}
