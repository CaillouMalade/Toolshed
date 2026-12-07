// The library's words and the filter: pure, so every rule is unit-tested (library.test.ts).
// The library itself lives on disk (src-tauri/src/library.rs).

import type { LibraryEntry, RunMeta } from "./contract";
import { modelName } from "./fixes";
import { formatDuration, trackLabel } from "./links";

/** "480 MB", "1.4 GB" (decimal units, as Explorer and Finder show free space). */
export function formatBytes(bytes: number, locale?: string): string {
  const gb = bytes / 1e9;
  const nf = (unit: "megabyte" | "gigabyte", digits: number) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: digits });
  if (gb >= 1) return nf("gigabyte", gb >= 10 ? 0 : 1).format(gb);
  const mb = bytes / 1e6;
  return nf("megabyte", mb >= 10 ? 0 : 1).format(Math.max(mb, bytes > 0 ? 0.1 : 0));
}

/** "5 Dec 2026" in the reader's own date format, with the time when asked; "" if unknown. */
export function formatCreated(createdUtc: string, locale?: string, withTime = false): string {
  const t = Date.parse(createdUtc);
  if (Number.isNaN(t)) return "";
  return new Intl.DateTimeFormat(locale, withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" }).format(new Date(t));
}

/** What the mixer's title bar and a new run call this track. Files keep their file name. */
export function entryLabel(e: Pick<LibraryEntry, "title" | "artist" | "is_link">): string | null {
  return e.is_link ? trackLabel({ title: e.title, artist: e.artist }) : null;
}

/** "Paper Lanterns · 3:34 · 120 BPM · A minor": what a musician wants to see first. */
export function entryFacts(e: LibraryEntry): string {
  const tempo = e.tempo_bpm ? `${Math.round(e.tempo_bpm)} BPM` : null;
  return [e.artist, formatDuration(e.duration_s), tempo, e.key].filter(Boolean).join(" · ");
}

/**
 * "Separated 5 Dec 2026 with HT Demucs 6 · 480 MB": when and by which model (v0.3.2: the mixer's
 * "Opened from your library" notice said the date; the list says it now, for every track), with
 * the time when two tracks share a title.
 */
export function entryStorage(e: LibraryEntry, locale?: string, withTime = false): string {
  const date = formatCreated(e.created_utc, locale, withTime);
  const model = e.model ? modelName(null, e.model) : null;
  const when = date ? `Separated ${date}${model ? ` with ${model}` : ""}` : model ? `Separated with ${model}` : "";
  return [when, formatBytes(e.bytes, locale)].filter(Boolean).join(" · ");
}

/** The run's link details again, for "Separate again". */
export function entryMeta(e: LibraryEntry): RunMeta | null {
  if (!e.is_link) return null;
  return { title: e.title, artist: e.artist, source_url: e.source_url, site: e.site, thumbnail_data: e.thumbnail_data };
}

/** Lower case, without accents: "Beyoncé" matches "beyonce". */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** The file name or the link, as the filter reads it. */
function inputWords(e: LibraryEntry): string {
  return e.is_link ? "" : (e.input.split(/[\\/]/).pop() ?? "");
}

/**
 * The entries whose title, artist or file name contain every word typed, in any order. Empty
 * text keeps them all. The same field also searches online; this only narrows what is already here.
 */
export function filterLibrary(entries: LibraryEntry[], text: string): LibraryEntry[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries;
  return entries.filter((e) => {
    const hay = fold([e.title, e.artist ?? "", inputWords(e)].join(" "));
    return words.every((w) => hay.includes(w));
  });
}

/** The titles that more than one entry has: those rows need the time to be told apart. */
export function repeatedTitles(entries: LibraryEntry[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const e of entries) (seen.has(e.title) ? twice : seen).add(e.title);
  return twice;
}

/** "1 track", "14 tracks" (English plural rules through Intl, so another locale can be added). */
export function trackCount(n: number, locale = "en"): string {
  return new Intl.PluralRules(locale).select(n) === "one" ? `${n} track` : `${n} tracks`;
}
