// AudioWorklet wrapper around GranularPitchShifter. Loaded with
// `audioContext.audioWorklet.addModule(url)`; Vite bundles it (and its import)
// as a separate file via the `?worker&url` import in audioEngine.ts.
import { GranularPitchShifter } from "./pitchShifter";

// Minimal declarations for the AudioWorkletGlobalScope (not in lib.dom).
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

/** About 60 ms grains: long enough to keep bass notes intact, short enough to limit echo. */
const GRAIN_SECONDS = 0.06;

class PitchCorrectorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "ratio", defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: "k-rate" }];
  }

  private shifter: GranularPitchShifter | null = null;

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    if (!this.shifter || this.shifter.channelCount !== output.length) {
      this.shifter = new GranularPitchShifter(output.length, Math.round(sampleRate * GRAIN_SECONDS));
    }
    this.shifter.process(inputs[0] ?? [], output, parameters.ratio[0]);
    return true;
  }
}

registerProcessor("pitch-corrector", PitchCorrectorProcessor);
