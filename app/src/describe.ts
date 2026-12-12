// Display helpers for the description panel and the progress view.

import type { EngineResult, StemInfo } from "./contract";
import { STAGES } from "./contract";
import { formatTime } from "./mixer/clock";

/** The six pastel washes of the design tokens (src/design/tokens.css). */
export const PASTELS = ["rose", "peach", "sky", "mint", "lavender", "butter"] as const;
export type Pastel = (typeof PASTELS)[number];

/** Stems that have their own `--stem-<name>` token: the six parts of the default model. */
const TOKEN_STEMS = new Set(["vocals", "drums", "bass", "guitar", "piano", "other"]);

/** A part with another name (other models) always takes the same pastel, chosen from its name. */
function pastelFor(name: string): Pastel {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PASTELS[h % PASTELS.length];
}

/** The wash of a part, as a CSS value: the same pastel wherever that part appears. */
export function stemColour(name: string): string {
  const key = name.toLowerCase();
  return TOKEN_STEMS.has(key) ? `var(--stem-${key})` : `var(--color-${pastelFor(key)})`;
}

/** The deeper pencil of the same pastel, for hatching over the wash. */
export function stemHatch(name: string): string {
  const key = name.toLowerCase();
  return TOKEN_STEMS.has(key) ? `var(--stem-${key}-hatch)` : `var(--color-hatch-${pastelFor(key)})`;
}

/** The part's strong colour, for a line or a bar drawn on the panel itself (the crisp themes'
 *  waveforms, a lamp): `--stem-<name>-deep` where the theme gives one (3:1 on its panels), else
 *  the hatch. */
export function stemDeep(name: string): string {
  const key = name.toLowerCase();
  return TOKEN_STEMS.has(key) ? `var(--stem-${key}-deep, var(--stem-${key}-hatch))` : `var(--color-hatch-${pastelFor(key)})`;
}

/** Inline custom properties that give an element (a row, a swatch) its part's colours. */
export function stemStyle(name: string): Record<"--wash" | "--hatch" | "--deep", string> {
  return { "--wash": stemColour(name), "--hatch": stemHatch(name), "--deep": stemDeep(name) };
}

export function stemLabel(name: string): string {
  return name.length === 0 ? name : name[0].toUpperCase() + name.slice(1).replace(/_/g, " ");
}

export function stageLabel(stage: string): string {
  return STAGES.find((s) => s.id === stage)?.label ?? stemLabel(stage);
}

/** Known stages up to and including the furthest one reached (for the checklist). `fetch` is
 * only listed for a link (`withFetch`): a file run has nothing to fetch. */
export function stageChecklist(currentStage: string, withFetch = false): { id: string; label: string; state: "done" | "active" | "todo" }[] {
  const idx = STAGES.findIndex((s) => s.id === currentStage);
  return STAGES.filter((s) => s.id !== "start" && s.id !== "done" && (withFetch || s.id !== "fetch")).map((s) => {
    const i = STAGES.findIndex((x) => x.id === s.id);
    const state = idx < 0 ? "todo" : i < idx ? "done" : i === idx ? "active" : "todo";
    return { id: s.id, label: s.label, state };
  });
}

export function formatPercent(share: number): string {
  if (!Number.isFinite(share)) return "-";
  return `${Math.round(share * 100)}%`;
}

/** Compute devices as the engine names them, in a musician's words. */
export const DEVICE_WORDS: Record<string, string> = { cuda: "the graphics card", cpu: "the processor", mps: "the Apple GPU" };

export function deviceWords(device: string): string {
  return DEVICE_WORDS[device.toLowerCase()] ?? device;
}

export interface Pill {
  label: string;
  /** null when the engine could not tell (said as "not found", never guessed). */
  value: string | null;
  /** How sure, or why there is none, in a word or a few: shown small after the value. */
  note?: string;
  /** The word shown when there is no value ("not found" when not given). */
  missing?: string;
}

/**
 * The pills at the top of About this track: key, tempo, length. A key the track has not got
 * (too flat to tell, or from before engine 0.3.0 read off the whole mix) is taken from the
 * chords when Play along has them, said so, else "unclear": never an error, never a guess.
 */
export function trackPills(result: EngineResult, chordsKey: { label: string } | null = null): Pill[] {
  const d = result.description;
  const sure = d.key ? keyConfidenceWord(d.key.confidence) : null;
  const key: Pill = d.key
    ? { label: "Key", value: d.key.label, note: sure === "likely" ? undefined : (sure ?? undefined) }
    : chordsKey
      ? { label: "Key", value: chordsKey.label, note: "from the chords" }
      : { label: "Key", value: null, missing: "unclear" };
  // The time signature (engine 0.3.2 on): "Time 4/4", or "Time unclear" when the engine looked
  // and could not tell. Not shown for older runs (never analysed) nor without a beat to count.
  const time: Pill[] =
    d.meter === undefined || d.tempo_bpm == null ? [] : [d.meter ? { label: "Time", value: d.meter.label } : { label: "Time", value: null, missing: "unclear" }];
  return [
    key,
    { label: "Tempo", value: d.tempo_bpm == null ? null : `${Math.round(d.tempo_bpm)} BPM`, note: d.tempo_bpm == null ? "too few beats" : undefined },
    ...time,
    { label: "Length", value: formatTime(d.duration_s) },
  ];
}

/**
 * The key's confidence in the summary's own words (the engine's describe.summary, same
 * thresholds), so the panel never says "likely" above and "fairly sure (confidence 0.16)" below.
 * No number: 0.16 reads as 16 %, which it is not.
 */
export function keyConfidenceWord(confidence: number): string {
  if (confidence >= 0.1) return "likely";
  if (confidence >= 0.03) return "probably";
  return "possibly";
}

/** Present stems first by energy share, then absent ones; original order breaks ties. */
export function orderedStems(stems: readonly StemInfo[]): StemInfo[] {
  return stems
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      if (a.s.present !== b.s.present) return a.s.present ? -1 : 1;
      if (b.s.energy_share !== a.s.energy_share) return b.s.energy_share - a.s.energy_share;
      return a.i - b.i;
    })
    .map(({ s }) => s);
}

/** File name without folders, for the header. Works with Windows and POSIX paths. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}
