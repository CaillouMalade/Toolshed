// How long a run will take, said before it starts. Learned from this machine's own past runs
// (the timings every result.json keeps, read through the library); until there are some, from
// the speeds measured on the development laptop (docs/justification/engine.md, section 11.4).
// An estimate is a range of a few seconds' honesty, not a promise: it is rounded and worded
// "about".

import type { LibraryEntry } from "./contract";
import { isAndroidApp, thisDevice } from "./mobile/android";

/**
 * Seconds of separation per second of music, measured on an RTX 4050 Laptop GPU and a Ryzen 9
 * 8945HS with a 2:57 file (engine.md 11.4 and 11.7). Models not measured on a device give no
 * estimate there. BS-RoFormer SW on CUDA since engine 0.4.0 (half precision): 20.4 to 20.8 s of
 * separation for a 3:00 mix on the same laptop (39.6 to 40.1 s with engine 0.3.2).
 */
export const MEASURED_SPEED: Record<string, Partial<Record<Device, number>>> = {
  bs_roformer_sw: { cuda: 20.6 / 180, cpu: 777 / 177 },
  htdemucs_6s: { cuda: 6.5 / 177, cpu: 50 / 177 },
  htdemucs_ft: { cuda: 25.7 / 177 },
  scnet_xl_ihf: { cuda: 32.4 / 177 },
  bs_roformer_4stems_ft: { cuda: 40.6 / 177 },
  melband_vocals_kj: { cuda: 32.9 / 177 },
  melband_guitar: { cuda: 17.5 / 177 },
};

/**
 * The Apple GPU ("mps"): no timing was measured there, only Arthur's Mac running BS-RoFormer SW
 * on a 4:45 song in under 5 minutes (next-round.md, 2026-12-07). Until this Mac has runs of its
 * own, a run there is said as "up to" 5 minutes, never "about" (longer for a song longer than
 * that one, at the same pace).
 */
export const MAC_UPPER_BOUND_S: Record<string, number> = {
  bs_roformer_sw: 300,
};
const MAC_BOUND_SONG_S = 285;

/** Everything but the separation in a whole run (decode, load, write, describe), when no past run says. */
export const DEFAULT_OVERHEAD_S = 8;

/**
 * What a run costs outside the engine's own timings (result.json `total_s`), measured in the
 * running app on an idle RTX 4050 laptop (docs/justification/app.md section 33, four runs of 40
 * and 150 s): the engine process starting (Python and its libraries) before it says anything,
 * 2.6 to 2.8 s; and reading and decoding the parts into the mixer once it is done, 0.021 to
 * 0.036 s per second of music (4 to 6 parts).
 */
export const ENGINE_START_S = 2.7;
export const LOAD_S_PER_S = 0.03;
/** Writing and describing the parts after the separation, per second of music, plus a fixed part (same runs). */
const AFTER_SEPARATION_FIXED_S = 0.3;
const AFTER_SEPARATION_S_PER_S = 0.009;

export type Device = "cuda" | "mps" | "cpu";

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Runs that downloaded their model spent most of their load time downloading: not a run's usual time. */
function usual(entries: LibraryEntry[]): LibraryEntry[] {
  return entries.filter((e) => !e.first_download);
}

function pastRuns(entries: LibraryEntry[], model: string, device: Device): LibraryEntry[] {
  return entries.filter((e) => e.model === model && e.device === device && e.duration_s > 1 && (e.timings?.separate_s ?? 0) > 0);
}

/** Seconds of separation per second of music for `model` on `device`, or null when unknown. */
export function speedOf(model: string, device: Device, entries: LibraryEntry[]): number | null {
  const own = median(pastRuns(entries, model, device).map((e) => e.timings.separate_s / e.duration_s));
  return own ?? MEASURED_SPEED[model]?.[device] ?? null;
}

/** The time a whole run takes besides separating (and fetching), from past runs on this device. */
export function overheadOf(device: Device, entries: LibraryEntry[]): number {
  const own = median(
    usual(entries)
      .filter((e) => e.device === device && (e.timings?.total_s ?? 0) > 0)
      .map((e) => e.timings.total_s - (e.timings.separate_s ?? 0) - (e.timings.fetch_s ?? 0)),
  );
  return own !== null && own > 0 ? own : DEFAULT_OVERHEAD_S;
}

/**
 * The device the next run will use: the CPU when Settings forces it, else the one the latest
 * runs used, else the graphics card when the engine's default model is the GPU one.
 */
export function likelyDevice(extraArgs: string[], entries: LibraryEntry[], defaultModel: string | null, accelerator: "cuda" | "mps" | null = null): Device {
  const i = extraArgs.indexOf("--device");
  const forced = i >= 0 ? extraArgs[i + 1] : extraArgs.find((a) => a.startsWith("--device="))?.slice(9);
  if (forced === "cpu" || forced === "cuda" || forced === "mps") return forced;
  const latest = entries.find((e) => e.device === "cuda" || e.device === "mps" || e.device === "cpu");
  if (latest) return latest.device as Device;
  if (accelerator) return accelerator;
  return defaultModel === "htdemucs_6s" ? "cpu" : "cuda";
}

/** The reference song the model picker times its models on (3 minutes). */
export const PICKER_SONG_S = 180;

/**
 * "About 45 s for a 3-minute song on this computer" when this computer has runs of `model` on
 * `device` of its own, else null (the picker then shows the measured reference).
 */
export function ownTiming(model: string, device: Device, entries: LibraryEntry[]): string | null {
  if (pastRuns(entries, model, device).length === 0) return null;
  const s = estimateRun(model, device, PICKER_SONG_S, entries);
  return s === null ? null : `${formatEstimate(s)} for a 3-minute song on this ${thisDevice()}`;
}

/**
 * "up to" when a run's time is only a bound (the Apple GPU before this Mac has runs of its own),
 * else "about".
 */
export function estimateWording(model: string, device: Device, entries: LibraryEntry[]): "about" | "up to" {
  return device === "mps" && pastRuns(entries, model, device).length === 0 && model in MAC_UPPER_BOUND_S ? "up to" : "about";
}

/**
 * A whole separation of `durationS` seconds of music, from the click to the parts playing in
 * the mixer, or null when the model's speed is unknown. Without a first download of the model
 * (said apart, in words: its time depends on the connection).
 */
export function estimateRun(model: string, device: Device, durationS: number, entries: LibraryEntry[]): number | null {
  if (!(durationS > 0)) return null;
  if (estimateWording(model, device, entries) === "up to") {
    return MAC_UPPER_BOUND_S[model] * Math.max(1, durationS / MAC_BOUND_SONG_S);
  }
  const speed = speedOf(model, device, entries);
  if (speed === null) return null;
  return ENGINE_START_S + speed * durationS + overheadOf(device, entries) + LOAD_S_PER_S * durationS;
}

/**
 * The time left from the separation's own pace, once it is far enough in to tell: what it has
 * taken so far for `fraction` of the work, scaled to the rest, plus writing the parts and
 * loading them into the mixer. It corrects the estimate whatever made this run slower or
 * faster than the earlier ones (another program on the graphics card, a hot laptop). Null
 * before 15 % of the separation.
 */
export function remainingFromPace(fraction: number, elapsedS: number, durationS: number): number | null {
  if (!(fraction >= 0.15) || fraction >= 1 || !(elapsedS > 0)) return null;
  const after = AFTER_SEPARATION_FIXED_S + (AFTER_SEPARATION_S_PER_S + LOAD_S_PER_S) * Math.max(0, durationS);
  return (elapsedS * (1 - fraction)) / fraction + after;
}

/** The separation's share of its work done, from the engine's overall percent (CONTRACT.md: `separate` spans 10 to 85 %). */
export function separationFraction(stage: string, percent: number): number | null {
  if (stage !== "separate") return null;
  return Math.min(1, Math.max(0, (percent - 10) / 75));
}

/**
 * A change to the parts (`rework`): a model run on the mix or on one part, plus reading and
 * writing the parts; a bleed change is arithmetic only (measured about 1 s per 20 s of music
 * plus Python's start). The phone's takes longer: NumPy in place of PyTorch, and the parts
 * decoded from FLAC and written back (90 s for a 4-minute song on the emulator).
 */
export function estimateChange(
  kind: "model" | "bleed",
  model: string | null,
  device: Device,
  durationS: number,
  entries: LibraryEntry[],
  phone: boolean = isAndroidApp(),
): number | null {
  if (!(durationS > 0)) return null;
  if (kind === "bleed") return phone ? 6 + durationS / 3 : 4 + durationS / 20;
  const speed = model ? speedOf(model, device, entries) : null;
  return speed === null ? null : speed * durationS + 6 + durationS / 20;
}

/**
 * "about 45 s", "about 2 min", "about 2.5 min": rounded so the words do not promise precision.
 * With "up to", a bound: "up to 5 min".
 */
export function formatEstimate(seconds: number, wording: "about" | "up to" = "about"): string {
  if (seconds < 10) return wording === "up to" ? "up to 10 s" : "a few seconds";
  if (seconds < 60) return `${wording} ${Math.max(10, Math.round(seconds / 5) * 5)} s`;
  const minutes = Math.round(seconds / 30) / 2;
  return `${wording} ${new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(minutes)} min`;
}

/** What is left of an estimate after `elapsed` seconds: words, or null once it is overdue. */
export function remainingWords(estimate: number, elapsed: number, wording: "about" | "up to" = "about"): string | null {
  const left = estimate - elapsed;
  if (left <= 3) return null;
  return `${formatEstimate(left, wording)} left`;
}
