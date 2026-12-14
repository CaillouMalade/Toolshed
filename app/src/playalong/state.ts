// State of the play-along panel as one pure reducer: what was made for the track, the job
// running, errors per result, the tab's part and the names used to look the lyrics up.

import type { AppError, EngineEvent, StemInfo } from "../contract";
import type { ChordEdits, ChordSheetResult, ChordsResult, DrumsResult, Job, LyricsResult, SavedPlayAlong, SectionsResult, TabPart, TabResult } from "./types";

export interface JobProgress {
  job: Job;
  percent: number;
  message: string;
  cancelling: boolean;
  /** Started by itself (the lyrics lookup of a named track): it never takes the focus. */
  auto?: boolean;
}

export interface PlayAlongState {
  runDir: string | null;
  /** False until the saved results of this track have been read. */
  loaded: boolean;
  chords: ChordsResult | null;
  /** A pasted chord sheet lined up with the song (chords v2 on). */
  chordSheet: ChordSheetResult | null;
  /** Chords fixed by hand, and which line the user plays from (chord-edits.json). */
  chordEdits: ChordEdits | null;
  tabs: { guitar: TabResult | null; bass: TabResult | null };
  drums: DrumsResult | null;
  lyrics: LyricsResult | null;
  /** Verse, chorus...: written by the engine with the chords and the lyrics. */
  sections: SectionsResult | null;
  /** The job running for this track, if any (one at a time). */
  running: JobProgress | null;
  errors: Partial<Record<Job, AppError>>;
  part: TabPart;
  artist: string;
  title: string;
  /** The track came with an artist and a title (a link's, or a file's tags): the lyrics are
   *  looked up by themselves, and the two fields stay behind "Wrong lyrics?". */
  namesKnown: boolean;
}

export type PlayAlongAction =
  | { type: "open"; runDir: string | null; part: TabPart }
  | { type: "loaded"; runDir: string; saved: SavedPlayAlong }
  | { type: "load_failed"; runDir: string }
  | { type: "sections"; runDir: string; sections: SectionsResult | null }
  | { type: "started"; job: Job; auto?: boolean }
  | { type: "event"; event: EngineEvent }
  | { type: "cancelling" }
  | { type: "finished"; job: Job; value: unknown }
  | { type: "failed"; job: Job; error: AppError }
  | { type: "set_part"; part: TabPart }
  | { type: "set_artist"; artist: string }
  | { type: "set_title"; title: string }
  | { type: "chord_edits"; edits: ChordEdits };

export const initialPlayAlong: PlayAlongState = {
  runDir: null,
  loaded: false,
  chords: null,
  chordSheet: null,
  chordEdits: null,
  tabs: { guitar: null, bass: null },
  drums: null,
  lyrics: null,
  sections: null,
  running: null,
  errors: {},
  part: "guitar",
  artist: "",
  title: "",
  namesKnown: false,
};

/** Validate files at the boundary too, including previews and older desktop shells. */
export function validTab(value: unknown, part: "guitar" | "bass"): value is TabResult {
  const t = value as TabResult | null;
  const count = part === "guitar" ? 6 : 4;
  const inst = t?.instrument;
  return t?.schema_version === 1 && t.kind === "tab" && t.part === part &&
    typeof t.stem === "string" && !!t.stem && Number.isFinite(t.duration_s) && t.duration_s > 0 &&
    !!inst && Array.isArray(inst.string_names) && inst.string_names.length === count &&
    inst.string_names.every(s => typeof s === "string") && Array.isArray(inst.tuning) &&
    inst.tuning.length === count && inst.tuning.every(n => Number.isInteger(n) && n >= 0 && n <= 127) && Number.isInteger(inst.frets) && inst.frets >= 0 && inst.frets <= 36 &&
    Array.isArray(t.beats) && t.beats.every(Number.isFinite) &&
    Array.isArray(t.notes) && t.stats?.notes === t.notes.length &&
    (t.stats.highest_fret === null || (Number.isInteger(t.stats.highest_fret) && t.stats.highest_fret >= 0 && t.stats.highest_fret <= inst.frets)) &&
    t.notes.every(n => n && Number.isInteger(n.string) && n.string >= 0 && n.string < count &&
      Number.isInteger(n.fret) && n.fret >= 0 && n.fret <= inst.frets && inst.tuning[n.string] + n.fret === n.midi &&
      Number.isFinite(n.velocity) && n.velocity >= 0 && n.velocity <= 1 && Number.isFinite(n.start) && n.start >= 0 && Number.isFinite(n.end) && n.end > n.start);
}

export function playAlongReducer(state: PlayAlongState, action: PlayAlongAction): PlayAlongState {
  switch (action.type) {
    case "open":
      return { ...initialPlayAlong, runDir: action.runDir, part: action.part };
    case "loaded":
      if (action.runDir !== state.runDir) return state;
      return {
        ...state,
        loaded: true,
        chords: action.saved.chords,
        chordSheet: action.saved.chord_sheet ?? null,
        chordEdits: action.saved.chord_edits ?? null,
        tabs: { guitar: validTab(action.saved.tab_guitar, "guitar") ? action.saved.tab_guitar : null,
          bass: validTab(action.saved.tab_bass, "bass") ? action.saved.tab_bass : null },
        drums: action.saved.drums ?? null,
        lyrics: action.saved.lyrics,
        sections: action.saved.sections ?? null,
        artist: action.saved.artist ?? "",
        title: action.saved.title ?? "",
        namesKnown: !!action.saved.artist?.trim() && !!action.saved.title?.trim(),
      };
    case "sections":
      return action.runDir === state.runDir ? { ...state, sections: action.sections } : state;
    case "load_failed":
      return action.runDir === state.runDir ? { ...state, loaded: true } : state;
    case "started": {
      const errors = { ...state.errors };
      delete errors[action.job];
      return { ...state, errors, running: { job: action.job, percent: 0, message: "Starting…", cancelling: false, ...(action.auto ? { auto: true } : {}) } };
    }
    case "event":
      if (!state.running || action.event.event !== "progress") return state;
      return { ...state, running: { ...state.running, percent: Math.max(state.running.percent, action.event.percent), message: action.event.message } };
    case "cancelling":
      return state.running ? { ...state, running: { ...state.running, cancelling: true } } : state;
    case "finished": {
      const next = { ...state, running: null };
      switch (action.job) {
        case "chords":
          return { ...next, chords: action.value as ChordsResult };
        case "tab_guitar":
          return { ...next, tabs: { ...state.tabs, guitar: validTab(action.value, "guitar") ? action.value : state.tabs.guitar } };
        case "tab_bass":
          return { ...next, tabs: { ...state.tabs, bass: validTab(action.value, "bass") ? action.value : state.tabs.bass } };
        case "drums":
          return { ...next, drums: action.value as DrumsResult };
        case "lyrics":
          return { ...next, lyrics: action.value as LyricsResult };
        case "chord_sheet":
          return { ...next, chordSheet: action.value as ChordSheetResult };
      }
      return next;
    }
    case "failed":
      // A stop asked for by the user is not an error to show.
      if (action.error.kind === "cancelled") return { ...state, running: null };
      return { ...state, running: null, errors: { ...state.errors, [action.job]: action.error } };
    case "set_part":
      return { ...state, part: action.part };
    case "set_artist":
      return { ...state, artist: action.artist };
    case "set_title":
      return { ...state, title: action.title };
    case "chord_edits":
      return { ...state, chordEdits: action.edits };
  }
}

/** The stem a tab of `part` (or the drum sheet) would be made from, or null when the track has none. */
export function tabStem(stems: readonly StemInfo[], part: TabPart): StemInfo | null {
  const own = stems.find((s) => s.name === part);
  if (part !== "guitar") return own ?? null;
  const other = stems.find(s => s.name === "other");
  if (!own) return other ?? null;
  return (!own.present || own.energy_share < 0.001) && other?.present && (other.energy_share ?? 1) >= 0.01 ? other : own;
}

/** The part a tab starts on: the guitar when the track has one that was heard, else the bass. */
export function defaultPart(stems: readonly StemInfo[]): "guitar" | "bass" {
  const guitar = stems.find((s) => s.name === "guitar");
  const bass = stems.find((s) => s.name === "bass");
  if (guitar?.present) return "guitar";
  if (bass?.present) return "bass";
  return guitar || !bass ? "guitar" : "bass";
}

export const jobForPart = (part: TabPart): Job => (part === "guitar" ? "tab_guitar" : part === "bass" ? "tab_bass" : "drums");

/**
 * The progress line: the job, then what the engine says it is doing, unless the engine's words
 * only repeat the job's ("Getting the lyrics: Getting the lyrics").
 */
export function runningWords(job: Job, message: string): string {
  const words = jobWords(job);
  const said = message.trim().replace(/[.…]+$/, "");
  return said === "" || said.toLowerCase() === words.toLowerCase() ? words : `${words}: ${said}`;
}

/** Words for the job in progress ("Building the guitar tab"). */
export function jobWords(job: Job): string {
  switch (job) {
    case "chords":
      return "Finding the chords";
    case "tab_guitar":
      return "Building the guitar tab";
    case "tab_bass":
      return "Building the bass tab";
    case "drums":
      return "Building the drum sheet";
    case "lyrics":
      return "Getting the lyrics";
    case "chord_sheet":
      return "Lining the chord sheet up with the song";
  }
}

const PLURAL = new Intl.PluralRules("en");
const semitoneWords = (n: number) => `${n} ${PLURAL.select(n) === "one" ? "semitone" : "semitones"}`;

/**
 * What to do with a tab written in the recorded key while the player is transposed, or null
 * when it is not. Up: a capo (guitar) or every note higher. Down: tune down or play lower.
 */
export function transposeAdvice(part: "guitar" | "bass", semitones: number): string | null {
  if (semitones === 0) return null;
  const n = Math.abs(semitones);
  if (semitones > 0) {
    return part === "guitar"
      ? `The player is ${semitoneWords(n)} higher than the recording, and the tab is not. To play along as written, put a capo on fret ${n}.`
      : `The player is ${semitoneWords(n)} higher than the recording, and the tab is not. To play along, play every note ${n} ${n === 1 ? "fret" : "frets"} higher.`;
  }
  return `The player is ${semitoneWords(n)} lower than the recording, and the tab is not. To play along as written, tune every string down ${semitoneWords(n)}.`;
}

export interface PlayAlongErrorView {
  title: string;
  /** The engine's or the core's own words, as a sentence. */
  message: string;
  hint: string | null;
  canRetry: boolean;
}

const FAILED_TITLES: Record<Job, string> = {
  chords: "The chords could not be found",
  tab_guitar: "The guitar tab could not be built",
  tab_bass: "The bass tab could not be built",
  drums: "The drum sheet could not be built",
  lyrics: "The lyrics could not be made",
  chord_sheet: "The chord sheet could not be lined up",
};

/** "this track has no vocal part" → "This track has no vocal part." (a domain keeps its case). */
export function asSentence(text: string): string {
  const t = text.trim();
  if (!t) return t;
  const first = /^[a-z0-9-]+\.[a-z]{2,}\b/.test(t) ? t : t[0].toUpperCase() + t.slice(1);
  return /[.!?)]$/.test(first) ? first : `${first}.`;
}

/** Title, message and next step for a failed play-along job. */
/** `transcribes`: whether the singing can be transcribed instead (not on the phone). */
export function playAlongError(job: Job, error: AppError, transcribes = true): PlayAlongErrorView {
  const message = asSentence(error.message);
  const title = FAILED_TITLES[job];
  switch (error.kind) {
    case "engine_not_found":
    case "spawn_failed":
      return { title, message, hint: "Check the engine command in Settings.", canRetry: true };
    case "busy":
      return { title, message, hint: null, canRetry: true };
    case "bad_result":
      return { title, message, hint: "The app and engine versions may differ: install the engine that came with this app.", canRetry: true };
    default:
      break;
  }
  switch (error.engine_error_type) {
    case "input":
      // The track itself is the problem (no such part, nothing heard): trying again changes nothing.
      return { title, message, hint: null, canRetry: false };
    case "source":
      return { title, message, hint: transcribes ? "Check the artist and the title, or transcribe the singing instead." : "Check the artist and the title.", canRetry: true };
    case "model":
      return {
        title,
        message,
        hint: job === "lyrics"
          ? "The first time, the speech model (about 500 MB) is downloaded: check the internet connection and try again."
          : job === "chords"
            ? "The first time, the chord model (28 MB) is downloaded: check the internet connection and try again, or turn the chord model off."
            : "The first time, the note model is downloaded: check the internet connection and try again.",
        canRetry: true,
      };
    case "io":
      return { title, message, hint: "Check the free disk space and try again.", canRetry: true };
    default:
      return { title, message, hint: null, canRetry: true };
  }
}

/**
 * Whether to look the lyrics up by themselves, once the track's saved results are read: it has
 * a vocal part and its names, and no lyrics or failed attempt yet. A lookup only (lrclib.net):
 * transcribing never starts without being asked.
 */
export function shouldFetchLyrics(state: PlayAlongState, hasVocals: boolean): boolean {
  return state.loaded && hasVocals && state.namesKnown && !state.lyrics && !state.running && !state.errors.lyrics;
}
