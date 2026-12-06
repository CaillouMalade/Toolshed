// A gentle limiter on the master: what reaches the speakers never goes past full scale, and a
// part turned up +6 dB rounds off its peaks instead of clipping them hard.
//
// It is a curve (a WaveShaperNode), not a compressor: a compressor delays the sound (6 ms in
// Chromium) and the Web Audio specification has it add "makeup gain" to everything, so even
// quiet music would come out louder and changed. The curve leaves every sample below the
// threshold (-0.45 dBFS) as it is, which is nearly all of the music, adds no delay and costs
// next to nothing. Above the threshold it bends smoothly towards full scale (a tanh knee).
//
// A WaveShaperNode only maps inputs between -1 and 1, so the signal is scaled by 1/HEADROOM
// before it and by HEADROOM after: inputs up to +12 dBFS are shaped, and both scalings are
// powers of two, which float arithmetic does exactly.

export const LIMITER_THRESHOLD = 0.95;
export const LIMITER_HEADROOM = 4;
/** Points of the curve: 1024 per unit of input, so the straight part is interpolated exactly. */
export const LIMITER_POINTS = 8 * 1024 + 1;

/** The limiter's transfer function, for one sample. */
export function softLimit(x: number, threshold = LIMITER_THRESHOLD): number {
  const a = Math.abs(x);
  if (a <= threshold) return x;
  const knee = 1 - threshold;
  return Math.sign(x) * (threshold + knee * Math.tanh((a - threshold) / knee));
}

/** The curve for the WaveShaperNode, in its scaled units (input and output divided by HEADROOM). */
export function limiterCurve(points = LIMITER_POINTS, headroom = LIMITER_HEADROOM): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(points);
  for (let k = 0; k < points; k++) {
    const u = -1 + (2 * k) / (points - 1);
    curve[k] = softLimit(u * headroom) / headroom;
  }
  return curve;
}

/**
 * What a WaveShaperNode does with `curve` (the Web Audio specification's linear interpolation),
 * with the scaling around it: the tests check the whole path with it.
 */
export function shapeSample(x: number, curve: Float32Array, headroom = LIMITER_HEADROOM): number {
  const u = Math.fround(x / headroom);
  const v = ((curve.length - 1) / 2) * (u + 1);
  if (v <= 0) return curve[0] * headroom;
  if (v >= curve.length - 1) return curve[curve.length - 1] * headroom;
  const k = Math.floor(v);
  const f = v - k;
  return ((1 - f) * curve[k] + f * curve[k + 1]) * headroom;
}
