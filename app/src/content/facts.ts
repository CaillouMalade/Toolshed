// The facts and tips shown while a track separates. Their text is in separation-facts.txt, a
// plain list anyone can edit: one per line, `#` for comments.

import text from "./separation-facts.txt?raw";

/** The lines of a facts file: trimmed, without comments and blank lines. */
export function parseFacts(source: string): string[] {
  return source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

export const SEPARATION_FACTS: readonly string[] = parseFacts(text);

/** How long each one stays (12 s: within the 10 to 15 s asked for, long enough to read twice). */
export const FACT_SECONDS = 12;
