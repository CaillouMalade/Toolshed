// Granular (two-tap delay-line) pitch shifter.
//
// No longer used for playback or export: phaseVocoder.ts replaced it (docs/justification/app.md
// section 32). It is kept as the baseline that pitchQuality.test.ts measures the new shifter against.
//
// Why it existed: all stems play through AudioBufferSourceNodes whose
// `playbackRate` changes speed AND pitch together (like a tape). To keep the
// pitch when the speed changes, the summed mix goes through this shifter with
// ratio = 1 / speed. Because it runs once on the master bus, after the stems
// are mixed, it cannot break the sample sync between stems.
//
// How it works: input is written into a ring buffer. Two read taps move
// through it at `ratio` samples per output sample, so their delay drifts by
// (1 - ratio) per sample. Each tap's delay sweeps across a window of W samples
// and jumps back when it leaves it; the taps are half a window apart and
// crossfaded with sin^2 / cos^2 weights (which sum to 1), so each jump happens
// while that tap is silent. Cost: O(1) per sample. Price: some "warble" and
// smearing on sustained notes; see docs/justification/app.md.

/** About 60 ms grains: long enough to keep bass notes intact, short enough to limit echo. */
export const GRAIN_SECONDS = 0.06;

export class GranularPitchShifter {
  readonly windowSize: number;
  private readonly buffers: Float32Array[];
  private readonly mask: number;
  private writeIndex = 0;
  private phase = 0;

  constructor(channels: number, windowSize: number) {
    this.windowSize = Math.max(64, Math.floor(windowSize));
    let size = 1;
    while (size < this.windowSize * 2 + 4) size <<= 1;
    this.mask = size - 1;
    this.buffers = Array.from({ length: Math.max(1, channels) }, () => new Float32Array(size));
  }

  get channelCount(): number {
    return this.buffers.length;
  }

  /**
   * Process one block. `inputs[ch]` may be missing (silence). `ratio` is the
   * pitch factor: 2 = one octave up, 0.5 = one octave down, 1 = pass-through.
   */
  process(inputs: readonly Float32Array[], outputs: Float32Array[], ratio: number): void {
    const n = outputs.length > 0 ? outputs[0].length : 0;
    const W = this.windowSize;
    const bypass = !Number.isFinite(ratio) || Math.abs(ratio - 1) < 1e-4;
    const step = bypass ? 0 : (1 - ratio) / W;
    const channels = Math.min(outputs.length, this.buffers.length);

    for (let i = 0; i < n; i++) {
      const w = this.writeIndex;
      for (let ch = 0; ch < channels; ch++) {
        const input = inputs[ch];
        this.buffers[ch][w] = input && i < input.length ? input[i] : 0;
      }

      if (bypass) {
        for (let ch = 0; ch < channels; ch++) outputs[ch][i] = this.buffers[ch][w];
        this.phase = 0;
      } else {
        const p1 = this.phase;
        const p2 = p1 + 0.5 >= 1 ? p1 - 0.5 : p1 + 0.5;
        const s = Math.sin(Math.PI * p1);
        const g1 = s * s;
        const g2 = 1 - g1;
        for (let ch = 0; ch < channels; ch++) {
          const buf = this.buffers[ch];
          outputs[ch][i] = g1 * this.tap(buf, w, p1 * W) + g2 * this.tap(buf, w, p2 * W);
        }
        let next = p1 + step;
        if (next >= 1) next -= 1;
        else if (next < 0) next += 1;
        this.phase = next;
      }
      this.writeIndex = (w + 1) & this.mask;
    }
    for (let ch = channels; ch < outputs.length; ch++) outputs[ch].fill(0);
  }

  reset(): void {
    for (const b of this.buffers) b.fill(0);
    this.phase = 0;
  }

  /** Sample `delay` samples before index `w`, linearly interpolated, never reading ahead of `w`. */
  private tap(buf: Float32Array, w: number, delay: number): number {
    const d = Math.floor(delay);
    const f = delay - d;
    const a = buf[(w - d) & this.mask];
    const b = buf[(w - d - 1) & this.mask];
    return a + (b - a) * f;
  }
}
