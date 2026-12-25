// AudioWorklet wrapper around PhaseVocoderShifter. Loaded with
// `audioContext.audioWorklet.addModule(url)`; Vite bundles it (and its import)
// as a separate file via the `?worker&url` import in audioEngine.ts.
//
// The shifter is built in the constructor, when the mixer opens, never inside process(): its
// buffers take a few milliseconds to allocate, more than one render quantum's budget. The
// mixer keeps this node out of the sound at 1.00x and no transpose, and sends "reset" before
// it brings it back, so it never plays what it still held from the last time. A drill sends
// `{ resetAt }` ahead of time instead: between two speeds it must happen on the audio clock,
// whatever the page is doing. "cancel" forgets those still to come.
import { MAX_RATIO, MIN_RATIO, PhaseVocoderShifter } from "./phaseVocoder";

// Minimal declarations for the AudioWorkletGlobalScope (not in lib.dom).
declare const sampleRate: number;
declare const currentTime: number;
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
  /** Context times still to reset at, in order. */
  private resets: number[] = [];

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data === "reset") this.shifter.reset();
      else if (e.data === "cancel") this.resets = [];
      else if (typeof e.data?.resetAt === "number") this.resets.push(e.data.resetAt);
    };
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    // The same block the new ratio applies from: an AudioParam read once a block changes in the
    // first block that starts at or after its time.
    if (this.resets.length > 0 && currentTime >= this.resets[0]) {
      while (this.resets.length > 0 && currentTime >= this.resets[0]) this.resets.shift();
      this.shifter.reset();
    }
    this.shifter.process(inputs[0] ?? [], output, parameters.ratio[0]);
    return true;
  }
}

registerProcessor("pitch-corrector", PitchCorrectorProcessor);
