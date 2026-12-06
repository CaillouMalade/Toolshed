// Building a backing track: the presets, and the part chips that say which parts are heard.
// Pure functions, so the rules can be tested without a browser. Every change applies at once:
// in v0.1 parts were selected first and "Only these" pressed after, a step too many.
//
// A backing track is expressed with mute only (solo is cleared): mute is what the rows
// already show (crossed-out name, dashed waveform), it survives a later solo, and the
// volume of every part stays where the user left it.

import { isAudible, type ChannelState } from "./gains";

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

/**
 * A part chip pressed: that part is heard or not, every other part stays as it is heard now.
 * A solo is turned into the mutes it amounts to, so the chips always show exactly who is heard.
 */
export function toggleHeard(channels: readonly ChannelState[], name: string): ChannelState[] {
  if (!channels.some((c) => c.name === name)) return [...channels];
  const anySolo = channels.some((c) => c.solo);
  return channels.map((c) => {
    const heard = isAudible(c, anySolo);
    return { ...c, solo: false, muted: c.name === name ? heard : !heard };
  });
}
