// What a screen reader is told, and where the focus goes, when a separation starts, ends, stops
// or fails. Each of these removes the control that was used (the file button, the link card's
// "Separate this track", Cancel), so the focus would fall to the page; a heading takes it
// instead, but only when it was lost (never taken from where the user put it). The words go to
// one status region that is always on the page, so they are read whatever mounts next.

import type { Phase } from "./state";

export interface PhaseChange {
  /** Words for the status region. */
  say: string;
  /** Id of the heading to focus when the focus was lost. */
  focus: string;
  /** What the region says instead when that heading does take the focus (it is read with it). */
  sayWithFocus?: string;
}

export function phaseChange(
  prev: Phase,
  next: Phase,
  ctx: { name: string | null; parts: number; fromLibrary: boolean; error?: { title: string; message: string } | null },
): PhaseChange | null {
  if (prev === next) return null;
  const working = prev === "running" || prev === "loading_audio";
  if (next === "running") return { say: `Separating ${ctx.name ?? "the track"}.`, focus: "progress-title", sayWithFocus: "" };
  // A track opened from the library is said so here (v0.3.2: its notice above the mixer is gone).
  if (next === "ready" && working) {
    const parts = `${ctx.parts} ${ctx.parts === 1 ? "part" : "parts"} in the mixer`;
    return { say: ctx.fromLibrary ? `Opened from your library: ${parts}.` : `Ready: ${parts}.`, focus: "mixer-title" };
  }
  if (next === "idle" && working) return { say: "Stopped.", focus: "drop-title" };
  if (next === "error" && ctx.error) return { say: `${ctx.error.title}. ${ctx.error.message}`, focus: "error-title", sayWithFocus: ctx.error.message };
  return null;
}
