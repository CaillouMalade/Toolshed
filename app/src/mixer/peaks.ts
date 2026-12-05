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

/**
 * Scale every part by the same factor, so the loudest moment of the loudest part reaches 1.
 * Each part on its own scale made a near-silent part ("not detected": a little bleed) fill its
 * row like the part that carries the song; on one scale the rows compare as they sound.
 */
export function normalizeTogether(peaks: Readonly<Record<string, Float32Array>>): Record<string, Float32Array> {
  let max = 0;
  for (const part of Object.values(peaks)) for (const p of part) if (p > max) max = p;
  const out: Record<string, Float32Array> = {};
  for (const [name, part] of Object.entries(peaks)) out[name] = max <= 1e-9 ? new Float32Array(part.length) : part.map((p) => p / max);
  return out;
}
