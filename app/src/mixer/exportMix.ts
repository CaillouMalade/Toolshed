// Offline render of the current mix: the stems you can hear, with their
// volumes, mute/solo and the global speed, summed into one stereo signal.
//
// It is plain arithmetic on the decoded samples (no AudioContext), so it gives
// the same result on every run, it can be unit-tested in Node, and at 1.00x the
// output is exactly the gain-weighted sum of the stems.
//
// Speed follows what playback does: `AudioBufferSourceNode.playbackRate` reads
// the buffer faster or slower (tempo and pitch move together, like a tape),
// then, when "keep pitch" is on, the summed mix goes through the same granular
// pitch shifter the player uses (ratio = 1 / speed). Transpose goes through the same
// shifter, with the same ratio as playback (practice.ts `pitchRatio`).

import { GRAIN_SECONDS, GranularPitchShifter } from "./pitchShifter";
import { formatSemitones, pitchRatio } from "./practice";

export interface StemAudio {
  name: string;
  /** One Float32Array per channel, all at the same sample rate. */
  channels: readonly Float32Array[];
}

export interface MixSettings {
  /** Linear gain per stem name (0 = not in the mix). See gains.ts `effectiveGains`. */
  gains: Record<string, number>;
  /** 1 = original speed. */
  speed: number;
  /** Correct the pitch after a speed change. Ignored at 1.00x. */
  keepPitch: boolean;
  /** Transpose in semitones; 0 or absent = none. */
  semitones?: number;
}

export interface RenderOptions {
  /** Called with 0..1 as the render advances. */
  onProgress?: (fraction: number) => void;
  /** Checked between blocks; return true to stop (the promise rejects with RenderCancelled). */
  isCancelled?: () => boolean;
  /** Frames rendered per block; progress and cancellation are checked between blocks. */
  blockFrames?: number;
}

export class RenderCancelled extends Error {
  constructor() {
    super("Export cancelled");
    this.name = "RenderCancelled";
  }
}

export const OUTPUT_CHANNELS = 2;
const DEFAULT_BLOCK_FRAMES = 1 << 18; // about 6 s at 44.1 kHz

/** Speeds closer to 1 than this are treated as exactly 1 (no resampling at all). */
export function isUnitySpeed(speed: number): boolean {
  return !Number.isFinite(speed) || Math.abs(speed - 1) < 1e-6;
}

/** Length of the track in frames: the longest stem (muted or not, so the length never depends on the mix). */
export function trackFrames(stems: readonly StemAudio[]): number {
  let n = 0;
  for (const s of stems) for (const c of s.channels) n = Math.max(n, c.length);
  return n;
}

/** Frames in the exported file for a track of `frames` frames played at `speed`. */
export function outputFrames(frames: number, speed: number): number {
  return isUnitySpeed(speed) ? frames : Math.ceil(frames / speed);
}

/** Stems that take part in the mix (gain above zero and at least one channel). */
export function audibleStems(stems: readonly StemAudio[], gains: Record<string, number>): StemAudio[] {
  return stems.filter((s) => s.channels.length > 0 && (gains[s.name] ?? 1) > 0);
}

/**
 * Add `gain * source` into `out[from..to)`, reading the source at `speed`
 * source frames per output frame. Between two source frames the value is
 * interpolated linearly; past the end of the source it is silence.
 */
export function addResampled(
  out: Float32Array,
  source: Float32Array,
  gain: number,
  speed: number,
  from: number,
  to: number,
): void {
  const last = source.length - 1;
  if (isUnitySpeed(speed)) {
    const end = Math.min(to, source.length);
    for (let i = from; i < end; i++) out[i] += gain * source[i];
    return;
  }
  for (let i = from; i < to; i++) {
    const pos = i * speed;
    const i0 = Math.floor(pos);
    if (i0 > last) break;
    const a = source[i0];
    const b = i0 < last ? source[i0 + 1] : 0;
    out[i] += gain * (a + (b - a) * (pos - i0));
  }
}

/** Longest stretch of rendering before the event loop gets a turn (keeps the window responsive). */
const YIELD_EVERY_MS = 12;

/**
 * Returns a function to call between blocks: it gives the event loop a turn,
 * but only when YIELD_EVERY_MS of work has passed. Yielding after every block
 * would be slow for small blocks (a timer turn costs up to 15 ms on Windows).
 */
function pacer(): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < YIELD_EVERY_MS) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  };
}

/**
 * Render the mix. Returns two channels (a mono stem goes to both sides).
 * Gives the event loop a turn every few milliseconds so the UI can show progress.
 */
export async function renderMix(
  stems: readonly StemAudio[],
  settings: MixSettings,
  sampleRate: number,
  options: RenderOptions = {},
): Promise<Float32Array[]> {
  const speed = isUnitySpeed(settings.speed) ? 1 : settings.speed;
  if (!(speed > 0)) throw new Error(`Invalid speed: ${settings.speed}`);
  const frames = outputFrames(trackFrames(stems), speed);
  const active = audibleStems(stems, settings.gains);
  const ratio = pitchRatio(speed, settings.keepPitch, settings.semitones ?? 0);
  const correctPitch = Math.abs(ratio - 1) > 1e-6;
  const block = Math.max(1024, options.blockFrames ?? DEFAULT_BLOCK_FRAMES);
  const mixShare = correctPitch ? 0.6 : 1; // share of the progress bar given to the summing pass
  const report = (f: number) => options.onProgress?.(Math.min(1, Math.max(0, f)));
  const check = () => {
    if (options.isCancelled?.()) throw new RenderCancelled();
  };

  const out = Array.from({ length: OUTPUT_CHANNELS }, () => new Float32Array(frames));
  const pause = pacer();
  report(0);
  for (let from = 0; from < frames; from += block) {
    check();
    const to = Math.min(frames, from + block);
    for (const stem of active) {
      const gain = settings.gains[stem.name] ?? 1;
      for (let ch = 0; ch < OUTPUT_CHANNELS; ch++) {
        // Mono stems feed both sides; extra channels beyond stereo are ignored.
        const source = stem.channels[Math.min(ch, stem.channels.length - 1)];
        addResampled(out[ch], source, gain, speed, from, to);
      }
    }
    report((to / Math.max(1, frames)) * mixShare);
    await pause();
  }
  if (!correctPitch) {
    report(1);
    return out;
  }

  // Pitch correction on the summed mix, exactly as in playback. The shifter
  // delays the signal by half a grain on average; feed it that much extra
  // silence and drop the same amount at the start, so the export stays lined
  // up with the track.
  const grain = Math.round(sampleRate * GRAIN_SECONDS);
  const latency = Math.floor(grain / 2);
  const shifter = new GranularPitchShifter(OUTPUT_CHANNELS, grain);
  const corrected = Array.from({ length: OUTPUT_CHANNELS }, () => new Float32Array(frames));
  const total = frames + latency;
  for (let from = 0; from < total; from += block) {
    check();
    const to = Math.min(total, from + block);
    const n = to - from;
    const inputs = out.map((c) => {
      const chunk = new Float32Array(n);
      if (from < frames) chunk.set(c.subarray(from, Math.min(to, frames)));
      return chunk;
    });
    const outputs = inputs.map(() => new Float32Array(n));
    shifter.process(inputs, outputs, ratio);
    for (let ch = 0; ch < OUTPUT_CHANNELS; ch++) {
      // Output frame `from + k` belongs at `from + k - latency`.
      const skip = Math.max(0, latency - from);
      if (skip < n) corrected[ch].set(outputs[ch].subarray(skip), from + skip - latency);
    }
    report(mixShare + (to / total) * (1 - mixShare));
    await pause();
  }
  report(1);
  return corrected;
}

/** Largest absolute sample across channels. */
export function peakOf(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const v = c[i] < 0 ? -c[i] : c[i];
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/** `song.mp4` at 0.75x -> `song-mix-0.75x.wav`; at 1x -> `song-mix.wav`; 2 semitones up adds `-+2st`. */
export function mixFileName(inputPath: string | null, speed: number, semitones = 0): string {
  const base = fileStem(inputPath);
  const speedPart = isUnitySpeed(speed) ? "" : `-${speed.toFixed(2)}x`;
  const pitchPart = semitones ? `-${formatSemitones(semitones)}st` : "";
  return `${base}-mix${speedPart}${pitchPart}.wav`;
}

/** File name of the input without folders or extension, safe to reuse in a file name. */
export function fileStem(inputPath: string | null): string {
  const name = (inputPath ?? "").split(/[\\/]/).pop() ?? "";
  const stem = name.replace(/\.[^.]+$/, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return stem.length > 0 ? stem.slice(0, 80) : "track";
}
