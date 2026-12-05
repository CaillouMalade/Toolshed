// Building a backing track: which parts are selected, and the two actions and the
// presets that turn a selection into "who is heard". Pure functions, so the rules can
// be tested without a browser.
//
// A backing track is expressed with mute only (solo is cleared): mute is what the rows
// already show (crossed-out name, dashed waveform), it survives a later solo, and the
// volume of every part stays where the user left it.

import type { ChannelState } from "./gains";

export interface Selection {
  /** Selected part names, in row order. */
  selected: string[];
  /** Where a Shift-click or Shift+arrow range starts; the last part clicked without Shift. */
  anchor: string | null;
}

export const EMPTY_SELECTION: Selection = { selected: [], anchor: null };

/** How a row was clicked: plain, Ctrl (Cmd on macOS) to add or remove one, Shift for a range. */
export type SelectMode = "only" | "toggle" | "range";

export function selectModeFor(e: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): SelectMode {
  if (e.shiftKey) return "range";
  if (e.ctrlKey || e.metaKey) return "toggle";
  return "only";
}

/** Keep `names` in row order. */
function inRowOrder(names: readonly string[], set: ReadonlySet<string>): string[] {
  return names.filter((n) => set.has(n));
}

/** The parts from `from` to `to`, both included, whichever comes first in the rows. */
export function rangeBetween(names: readonly string[], from: string, to: string): string[] {
  const a = names.indexOf(from);
  const b = names.indexOf(to);
  if (a < 0 || b < 0) return b >= 0 ? [to] : [];
  return names.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** The selection after a click (or Enter, Space on the checkbox) on part `name`. */
export function select(names: readonly string[], sel: Selection, name: string, mode: SelectMode): Selection {
  if (!names.includes(name)) return sel;
  if (mode === "only") {
    // A plain click on the only selected part leaves it selected: clicking never empties by surprise.
    return { selected: [name], anchor: name };
  }
  if (mode === "toggle") {
    const set = new Set(sel.selected);
    if (set.has(name)) set.delete(name);
    else set.add(name);
    return { selected: inRowOrder(names, set), anchor: name };
  }
  // Range: from the anchor to here, replacing the rest (the file-manager rule).
  const anchor = sel.anchor && names.includes(sel.anchor) ? sel.anchor : name;
  return { selected: rangeBetween(names, anchor, name), anchor };
}

export function selectAll(names: readonly string[]): Selection {
  return { selected: [...names], anchor: names[0] ?? null };
}

/** Selection is about names; a part that disappeared (a new track) drops out. */
export function pruneSelection(names: readonly string[], sel: Selection): Selection {
  const set = new Set(sel.selected);
  const selected = inRowOrder(names, set);
  const anchor = sel.anchor && names.includes(sel.anchor) ? sel.anchor : null;
  return selected.length === sel.selected.length && anchor === sel.anchor ? sel : { selected, anchor };
}

/** Hear only these parts: everything else muted, solo cleared, volumes kept. */
export function playOnly(channels: readonly ChannelState[], parts: readonly string[]): ChannelState[] {
  const keep = new Set(parts);
  return channels.map((c) => ({ ...c, muted: !keep.has(c.name), solo: false }));
}

/** Hear everything except these parts: these muted, the rest unmuted, solo cleared, volumes kept. */
export function playAllExcept(channels: readonly ChannelState[], parts: readonly string[]): ChannelState[] {
  const drop = new Set(parts);
  return channels.map((c) => ({ ...c, muted: drop.has(c.name), solo: false }));
}

export type PresetId = "all" | "no_vocals" | "no_guitar" | "no_drums" | "no_bass" | "rhythm";

export interface Preset {
  id: PresetId;
  label: string;
  /** Said by screen readers and in the tooltip: what the preset does exactly. */
  description: string;
  /** "except": these parts are muted, the rest heard. "only": only these parts are heard. */
  kind: "except" | "only";
  parts: string[];
}

/**
 * The one-click mixes. "Rhythm section" is drums and bass: the two parts every band's
 * rhythm section has. Guitar and piano can be rhythm or lead, and the separator cannot
 * tell which, so they are not guessed at (docs/justification/app.md, section 19).
 */
export const PRESETS: readonly Preset[] = [
  { id: "all", label: "Everything", description: "Hear every part", kind: "except", parts: [] },
  { id: "no_vocals", label: "No vocals", description: "Mute the vocals, hear the rest", kind: "except", parts: ["vocals"] },
  { id: "no_guitar", label: "No guitar", description: "Mute the guitar, hear the rest", kind: "except", parts: ["guitar"] },
  { id: "no_drums", label: "No drums", description: "Mute the drums, hear the rest", kind: "except", parts: ["drums"] },
  { id: "no_bass", label: "No bass", description: "Mute the bass, hear the rest", kind: "except", parts: ["bass"] },
  { id: "rhythm", label: "Drums and bass", description: "Hear only the drums and the bass", kind: "only", parts: ["drums", "bass"] },
];

/** The presets that make sense for these parts: every part they name must exist. */
export function presetsFor(names: readonly string[]): Preset[] {
  return PRESETS.filter((p) => p.parts.every((part) => names.includes(part)));
}

export function applyPreset(channels: readonly ChannelState[], preset: Preset): ChannelState[] {
  return preset.kind === "only" ? playOnly(channels, preset.parts) : playAllExcept(channels, preset.parts);
}

/** Whether the mixer is exactly in this preset's state (same parts muted, no solo); volumes do not count. */
export function presetMatches(channels: readonly ChannelState[], preset: Preset): boolean {
  if (channels.length === 0) return false;
  const expected = applyPreset(channels, preset);
  return channels.every((c, i) => c.muted === expected[i].muted && c.solo === expected[i].solo);
}
