// Turns an AppError into what the error panel shows: a title that says what
// failed in plain words, the engine's own message, one hint about what to do,
// and which buttons make sense. Pure, so every case is unit-tested.

import type { AppError } from "./contract";
import { linkErrorView } from "./links";
import { isAndroidApp } from "./mobile/android";

export interface ErrorView {
  title: string;
  /** What to try next; null when the message already says it all. */
  hint: string | null;
  /** Offer "Try again" (the same file could work on a second attempt or after a fix elsewhere). */
  canRetry: boolean;
  /** Offer the Settings button (the fix is the engine command or the model). */
  showSettings: boolean;
}

/** Engine `error_type` values (engine/CONTRACT.md) to title + hint. */
const ENGINE_ERRORS: Record<string, { title: string; hint: string; settings?: boolean; retry?: boolean }> = {
  input: {
    title: "This file could not be opened",
    hint: "Check that the file still exists and that you can read it, then choose it again.",
    retry: false,
  },
  decode: {
    title: "No audio could be read from this file",
    hint: "The file may have no audio track, or use a format ffmpeg cannot read. Try another file.",
    retry: false,
  },
  device: {
    title: "The graphics card could not be used",
    hint: "Remove \"--device cuda\" from the extra engine options in Settings (under Engine command): the engine then falls back to the processor (slower).",
    settings: true,
  },
  model: {
    title: "The separation model could not be loaded",
    hint: "The first run downloads the model: check the internet connection and try again. If you chose another model in Settings, try the default one.",
    settings: true,
  },
  separation: {
    title: "Separation stopped part-way",
    hint: "If the graphics card ran out of memory, close other programs using it, or add \"--device cpu\" to the extra engine options in Settings (under Engine command).",
    settings: true,
  },
  io: {
    title: "The engine could not write its files",
    hint: "Check the free disk space (a 4-minute song needs about 500 MB) and try again.",
  },
  internal: {
    title: "The engine hit an unexpected error",
    hint: "Try again. If it happens every time with this file, the details below say where it failed.",
  },
};

/**
 * The phone's words where the desktop's point at what a phone does not have (ffmpeg, a graphics
 * card, the engine options in Settings): same titles, a hint about the phone.
 */
const PHONE_ENGINE_HINTS: Record<string, string> = {
  decode: "The file may have no audio track, or use a format the phone cannot read. Try another file.",
  model: "The first run downloads the model: check the internet connection and try again.",
  separation: "The phone may have run out of memory: close other apps, then try again.",
  io: "Free some space on the phone (a 4-minute song needs about 800 MB while it is separated), then try again.",
};

export function explainError(error: AppError, phone: boolean = isAndroidApp()): ErrorView {
  const base = { canRetry: true, showSettings: false };
  switch (error.kind) {
    case "engine_not_found":
      return {
        ...base,
        title: "The engine was not found",
        hint: "Open Settings to set the engine up, or to point the app at an engine installed another way.",
        showSettings: true,
      };
    case "spawn_failed":
      return {
        ...base,
        title: "The engine could not be started",
        hint: "The program exists but did not start. Check the engine command in Settings.",
        showSettings: true,
      };
    case "engine_failed": {
      const link = linkErrorView(error, phone);
      if (link) return { title: link.title, hint: link.hint, canRetry: link.retry, showSettings: false };
      const known = error.engine_error_type ? ENGINE_ERRORS[error.engine_error_type] : undefined;
      const phoneHint = phone && error.engine_error_type ? PHONE_ENGINE_HINTS[error.engine_error_type] : undefined;
      if (known && phoneHint) return { title: known.title, hint: phoneHint, canRetry: known.retry ?? true, showSettings: false };
      if (known) return { title: known.title, hint: known.hint, canRetry: known.retry ?? true, showSettings: known.settings ?? false };
      if (/exit code 2/.test(error.message)) {
        return {
          ...base,
          title: "The engine did not accept its options",
          hint: "Check the model, and the extra engine options in Settings (under Engine command). The app and engine versions may also differ.",
          showSettings: true,
        };
      }
      return {
        ...base,
        title: "The engine stopped unexpectedly",
        hint: "Try again. The details below show the last lines the engine printed.",
      };
    }
    case "bad_result":
      return {
        ...base,
        title: "The engine's output could not be read",
        hint: "The engine finished, but what it wrote is not what this app expects. The app and engine versions may differ.",
      };
    case "invalid_input":
      if (/^Not a usable link/.test(error.message)) {
        return { ...base, title: "This link cannot be used", hint: "Copy the link again from the site's share button, or choose a file.", canRetry: false };
      }
      return { ...base, title: "This file cannot be used", hint: "Choose a file that exists and contains audio.", canRetry: false };
    case "busy":
      return { ...base, title: "A track is already being processed", hint: "Wait for it to finish, or cancel it first." };
    case "cancelled":
      return { ...base, title: "Cancelled", hint: null };
    case "io":
      // The app's own file work (the runs folder, the library): the engine's io errors come above.
      return {
        ...base,
        title: "A file could not be read or written",
        hint: phone
          ? "Check the free space on the phone, then try again."
          : "Check the free disk space and that the file is not open in another program, then try again.",
      };
    default:
      return { ...base, title: "Something went wrong", hint: null };
  }
}

/** Message for any thrown value, for small inline notices (export, settings). */
export function errorMessage(value: unknown): string {
  if (typeof value === "object" && value !== null && "message" in value && typeof (value as { message: unknown }).message === "string") {
    return (value as { message: string }).message;
  }
  return String(value);
}
