// A/B between the two models (v0.4.1): the track in the mixer (A) and the library's version of
// the same track separated with the other model (B). Both play at once, in step, in one audio
// engine; the switch only moves gains, so it is instant and at the same place. The mixer's
// settings (a part out, a part alone, the volumes) apply to whichever version is heard, and the
// heard one is brought to the other's loudness for those settings.

import type { LibraryEntry } from "../contract";

/** The engine's name for version B's part `name` (version A's parts keep their own names). */
export const ALT_PREFIX = "b:";
export const altName = (name: string) => `${ALT_PREFIX}${name}`;

/** The two models the app offers (ModelPicker PICKER_MODELS): the one to compare with. */
export function otherPickerModel(model: string): string | null {
  if (model === "bs_roformer_sw") return "htdemucs_6s";
  if (model === "htdemucs_6s") return "bs_roformer_sw";
  return null;
}

/**
 * The newest library version of the track in the mixer made with `model`: same file or link
 * (`input`, or the link looked up), another run. Versions made by "Separate again" copy the
 * track's details, so they match.
 */
export function findVersion(
  entries: readonly LibraryEntry[],
  current: { id: string; input: string | null; sourceUrl?: string | null },
  model: string,
): LibraryEntry | null {
  if (!current.input) return null;
  return (
    entries.find(
      (e) => e.id !== current.id && e.model === model && (e.input === current.input || (!!current.sourceUrl && e.source_url === current.sourceUrl)),
    ) ?? null
  );
}

/** Every `step`-th frame of the parts, as mono: enough to weigh their loudness (a 3-minute song, 8: about 1 M points). */
const STEP = 8;

/**
 * The parts' inner products, G[i][j] = sum over time of part i times part j (mono, every STEP-th
 * frame). The loudness of any mix of them with gains g is then g' G g, without mixing again: the
 * parts are not independent (bleed), so the cross terms count.
 */
export function gram(parts: readonly (readonly Float32Array[])[], step = STEP): number[][] {
  const mono = parts.map((channels) => {
    const n = channels[0]?.length ?? 0;
    const out = new Float32Array(Math.ceil(n / step));
    for (let k = 0, i = 0; i < n; i += step, k++) {
      let s = 0;
      for (const c of channels) s += c[i];
      out[k] = s / Math.max(1, channels.length);
    }
    return out;
  });
  const g = mono.map(() => mono.map(() => 0));
  for (let i = 0; i < mono.length; i++) {
    for (let j = i; j < mono.length; j++) {
      const a = mono[i];
      const b = mono[j];
      const n = Math.min(a.length, b.length);
      let s = 0;
      for (let k = 0; k < n; k++) s += a[k] * b[k];
      g[i][j] = s;
      g[j][i] = s;
    }
  }
  return g;
}

/** g' G g: the energy of the mix with these gains. */
export function mixEnergy(G: readonly (readonly number[])[], gains: readonly number[]): number {
  let e = 0;
  for (let i = 0; i < gains.length; i++) for (let j = 0; j < gains.length; j++) e += gains[i] * gains[j] * (G[i]?.[j] ?? 0);
  return Math.max(0, e);
}

/** The most the heard version is turned up or down to match the other: 6 dB. */
export const MATCH_LIMIT = 2;

/**
 * The gain for the heard version so it is as loud as the other one with the same settings
 * (`gains`, one per part, in the order of the Gram matrices). 1 when either is silent.
 */
export function matchGain(heard: readonly (readonly number[])[], other: readonly (readonly number[])[], gains: readonly number[]): number {
  const eh = mixEnergy(heard, gains);
  const eo = mixEnergy(other, gains);
  if (!(eh > 0) || !(eo > 0)) return 1;
  return Math.min(MATCH_LIMIT, Math.max(1 / MATCH_LIMIT, Math.sqrt(eo / eh)));
}
