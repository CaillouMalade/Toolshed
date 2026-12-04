// Mini-waveform data: the largest absolute sample per bucket, across channels.

export function computePeaks(channels: readonly Float32Array[], buckets: number): Float32Array {
  const out = new Float32Array(Math.max(0, Math.floor(buckets)));
  if (out.length === 0 || channels.length === 0) return out;
  const length = Math.min(...channels.map((c) => c.length));
  if (length === 0) return out;
  for (let b = 0; b < out.length; b++) {
    const start = Math.floor((b * length) / out.length);
    const end = Math.max(start + 1, Math.floor(((b + 1) * length) / out.length));
    let peak = 0;
    for (const data of channels) {
      for (let i = start; i < end && i < length; i++) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
      }
    }
    out[b] = peak;
  }
  return out;
}

/** Scale so the loudest bucket reaches 1 (stems can exceed full scale or be very quiet). */
export function normalizePeaks(peaks: Float32Array): Float32Array {
  let max = 0;
  for (const p of peaks) if (p > max) max = p;
  if (max <= 1e-9) return new Float32Array(peaks.length);
  return peaks.map((p) => p / max);
}
