// Preferences of this viewer that only the interface uses, kept in the webview's storage. The
// storage can be empty or refuse access (a private profile, cleared data): every read falls
// back to the default and every write may silently not stick.

const LETTER_SHORTCUTS = "musicEncoder.letterShortcuts";

/** Letter and symbol keys (M, S, L, O, [ and ]) work as mixer shortcuts; on unless turned off. */
export function readLetterShortcuts(): boolean {
  try {
    return window.localStorage.getItem(LETTER_SHORTCUTS) !== "off";
  } catch {
    return true;
  }
}

export function writeLetterShortcuts(on: boolean): void {
  try {
    window.localStorage.setItem(LETTER_SHORTCUTS, on ? "on" : "off");
  } catch {
    // Not kept: the setting lasts until the app is closed.
  }
}

const METRONOME_DB = "musicEncoder.metronomeDb";

/** The metronome's volume in dB (0 = its usual level), as last set. */
export function readMetronomeDb(): number {
  try {
    const v = Number(window.localStorage.getItem(METRONOME_DB));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

export function writeMetronomeDb(db: number): void {
  try {
    window.localStorage.setItem(METRONOME_DB, String(db));
  } catch {
    // Not kept: the setting lasts until the app is closed.
  }
}

const AUTO_LYRICS = "musicEncoder.autoLyrics";

export function readAutoLyrics(): boolean {
  try {
    return window.localStorage.getItem(AUTO_LYRICS) === "on";
  } catch {
    return false;
  }
}

export function writeAutoLyrics(on: boolean): boolean {
  try {
    window.localStorage.setItem(AUTO_LYRICS, on ? "on" : "off");
    return true;
  } catch {
    return false;
  }
}

const CHORD_MODEL = "musicEncoder.chordModel";

/** The optional chord model (a download the first time, personal use only): off unless the user
 *  turned it on. */
export function readChordModel(): boolean {
  try {
    return window.localStorage.getItem(CHORD_MODEL) === "on";
  } catch {
    return false;
  }
}

export function writeChordModel(on: boolean): void {
  try {
    window.localStorage.setItem(CHORD_MODEL, on ? "on" : "off");
  } catch {
    // Not kept: the setting lasts until the app is closed.
  }
}

const PRACTICE_MEMORY = "musicEncoder.practiceMemory";

/**
 * Pick up where you left off (a prototype, off by default): a track reopens as it was left and
 * loops can be kept. On when the build was made with VITE_PRACTICE_MEMORY=1 (the beta's builds
 * are: vite.config.ts), or when this storage holds musicEncoder.practiceMemory = "on". Every
 * part of the feature asks here.
 */
export function readPracticeMemory(): boolean {
  if (import.meta.env?.VITE_PRACTICE_MEMORY === "1") return true;
  try {
    return window.localStorage.getItem(PRACTICE_MEMORY) === "on";
  } catch {
    return false;
  }
}

const COUNT_IN = "musicEncoder.countIn";

/** Prototype PROTO_COUNTIN: the Count-in box, off unless the user turned it on. */
export function readCountIn(): boolean {
  try {
    return window.localStorage.getItem(COUNT_IN) === "on";
  } catch {
    return false;
  }
}

export function writeCountIn(on: boolean): void {
  try {
    window.localStorage.setItem(COUNT_IN, on ? "on" : "off");
  } catch {
    // Not kept: the setting lasts until the app is closed.
  }
}

const UTILITIES_WIDTH = "musicEncoder.utilitiesWidth";

/** The Utilities panel's width in CSS px, as last dragged (utilities-v2); null when never set.
 *  What is shown is this, clamped to the window (components/utilitiesDock.ts). */
export function readUtilitiesWidth(): number | null {
  try {
    const v = Number(window.localStorage.getItem(UTILITIES_WIDTH));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function writeUtilitiesWidth(width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(UTILITIES_WIDTH);
    else window.localStorage.setItem(UTILITIES_WIDTH, String(Math.round(width)));
  } catch {
    // Not kept: the width lasts until the app is closed.
  }
}
