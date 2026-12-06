// AudioWorklet wrapper around PhaseVocoderShifter. Loaded with
// `audioContext.audioWorklet.addModule(url)`; Vite bundles it (and its import)
// as a separate file via the `?worker&url` import in audioEngine.ts.
//
// The shifter is built in the constructor, when the mixer opens, never inside process(): its
// buffers take a few milliseconds to allocate, more than one render quantum's budget. The
// mixer keeps this node out of the sound at 1.00x and no transpose, and sends "reset" before
// it brings it back, so it never plays what it still held from the last time.
import { MAX_RATIO, MIN_RATIO, PhaseVocoderShifter } from "./phaseVocoder";

// Minimal declarations for the AudioWorkletGlobalScope (not in lib.dom).
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const CHANNELS = 2;

class PitchCorrectorProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "ratio", defaultValue: 1, minValue: MIN_RATIO, maxValue: MAX_RATIO, automationRate: "k-rate" }];
  }

  private readonly shifter = new PhaseVocoderShifter(CHANNELS, sampleRate);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === "reset") this.shifter.reset();
    };
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    this.shifter.process(inputs[0] ?? [], output, parameters.ratio[0]);
    return true;
  }
}

registerProcessor("pitch-corrector", PitchCorrectorProcessor);
