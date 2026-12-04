// Display helpers for the description panel and the progress view.

import type { EngineResult, StemInfo } from "./contract";
import { STAGES } from "./contract";
import { formatTime } from "./mixer/clock";

/** Stable colour per common stem name; unknown names get a hashed colour. */
const STEM_COLOURS: Record<string, string> = {
  vocals: "#e0607e",
  drums: "#e0a040",
  bass: "#5f8de0",
  guitar: "#62b86a",
  piano: "#b07ee0",
  other: "#8a96a8",
};

export function stemColour(name: string): string {
  const known = STEM_COLOURS[name.toLowerCase()];
  if (known) return known;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 55% 60%)`;
}

export function stemLabel(name: string): string {
  return name.length === 0 ? name : name[0].toUpperCase() + name.slice(1).replace(/_/g, " ");
}

export function stageLabel(stage: string): string {
  return STAGES.find((s) => s.id === stage)?.label ?? stemLabel(stage);
}

/** Known stages up to and including the furthest one reached (for the checklist). */
export function stageChecklist(currentStage: string): { id: string; label: string; state: "done" | "active" | "todo" }[] {
  const idx = STAGES.findIndex((s) => s.id === currentStage);
  return STAGES.filter((s) => s.id !== "start" && s.id !== "done").map((s) => {
    const i = STAGES.findIndex((x) => x.id === s.id);
    const state = idx < 0 ? "todo" : i < idx ? "done" : i === idx ? "active" : "todo";
    return { id: s.id, label: s.label, state };
  });
}

export function formatRanges(ranges: readonly [number, number][], max = 3): string {
  if (ranges.length === 0) return "never";
  const shown = ranges.slice(0, max).map(([a, b]) => `${formatTime(a)}-${formatTime(b)}`);
  const more = ranges.length - shown.length;
  return more > 0 ? `${shown.join(", ")} +${more} more` : shown.join(", ");
}

export function formatPercent(share: number): string {
  if (!Number.isFinite(share)) return "-";
  return `${Math.round(share * 100)}%`;
}

export interface Fact {
  label: string;
  value: string;
  hint?: string;
}

/** The numbers row of the description panel. Missing values are shown as "-", never invented. */
export function describeFacts(result: EngineResult): Fact[] {
  const d = result.description;
  const facts: Fact[] = [
    { label: "Duration", value: formatTime(d.duration_s) },
    {
      label: "Tempo",
      value: d.tempo_bpm == null ? "-" : `${Math.round(d.tempo_bpm)} BPM`,
      hint: d.tempo_bpm == null ? "fewer than 4 beats found" : `${d.beat_count} beats`,
    },
    {
      label: "Key",
      value: d.key ? d.key.label : "-",
      hint: d.key
        ? `${keyConfidenceWord(d.key.confidence)} (confidence ${d.key.confidence.toFixed(2)}${
            d.key.runner_up ? `, next: ${d.key.runner_up.label}` : ""
          })`
        : "no pitched content measured",
    },
    {
      label: "Loudness",
      value: d.loudness_lufs == null ? "-" : `${d.loudness_lufs.toFixed(1)} LUFS`,
      hint: `peak ${d.peak_dbfs.toFixed(1)} dBFS`,
    },
    { label: "Sample rate", value: `${(d.sample_rate / 1000).toFixed(1)} kHz` },
    { label: "Separator", value: result.separator.name, hint: `on ${result.separator.device}` },
  ];
  return facts;
}

export function keyConfidenceWord(confidence: number): string {
  if (confidence >= 0.15) return "fairly sure";
  if (confidence >= 0.05) return "probable";
  return "ambiguous";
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
