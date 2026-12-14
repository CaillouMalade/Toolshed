// The export's pitch correction of the summed mix, a block at a time. Its own module so the
// export worker (pitchExport.worker.ts) loads only this and the phase vocoder.

import { PhaseVocoderShifter } from "./phaseVocoder";

/** Output channels of the export (exportMix.ts OUTPUT_CHANNELS). */
const OUTPUT_CHANNELS = 2;

/** The pitch-correction pass's input: the summed mix (its buffers are handed over to a worker). */
export interface PitchJob {
  channels: Float32Array[];
  frames: number;
  ratio: number;
  sampleRate: number;
  block: number;
}

/**
 * The pitch correction of the summed mix, exactly as in playback, a block at a time: yields the
 * fraction done after each block and returns the corrected channels. The shifter delays the
 * signal by a known amount (about 50 ms at 0.5x); it is fed that much extra silence and the
 * same amount is dropped at the start, so the export stays lined up with the track.
 */
export function* correctPitchSteps(job: PitchJob): Generator<number, Float32Array[], void> {
  const { channels: out, frames, ratio, sampleRate, block } = job;
  const shifter = new PhaseVocoderShifter(OUTPUT_CHANNELS, sampleRate);
  const latency = shifter.latencyFrames(ratio);
  const corrected = Array.from({ length: OUTPUT_CHANNELS }, () => new Float32Array(frames));
  const total = frames + latency;
  for (let from = 0; from < total; from += block) {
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
    yield to / total;
  }
  return corrected;
}

/** Messages of the export worker (pitchExport.worker.ts). */
export type PitchWorkerMessage = { ready: true } | { progress: number } | { done: Float32Array[] } | { failed: string };
