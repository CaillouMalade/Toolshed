// AudioWorklet wrapper around PhaseVocoderShifter. Loaded with
// `audioContext.audioWorklet.addModule(url)`; Vite bundles it (and its import)
// as a separate file via the `?worker&url` import in audioEngine.ts.
import { MAX_RATIO, MIN_RATIO, PhaseVocoderShifter } from "./phaseVocoder";

// Minimal declarations for the AudioWorkletGlobalScope (not in lib.dom).
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class PitchCorrectorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "ratio", defaultValue: 1, minValue: MIN_RATIO, maxValue: MAX_RATIO, automationRate: "k-rate" }];
  }

  private shifter: PhaseVocoderShifter | null = null;

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    if (!this.shifter || this.shifter.channelCount !== output.length) {
      this.shifter = new PhaseVocoderShifter(output.length, sampleRate);
    }
    this.shifter.process(inputs[0] ?? [], output, parameters.ratio[0]);
    return true;
  }
}

registerProcessor("pitch-corrector", PitchCorrectorProcessor);
