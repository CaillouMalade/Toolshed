// The app converts parts with Rust (src-tauri/pcm) and the browser preview and the offline
// audio check with resample.ts. Both must give the same samples, or a check of one says nothing
// about the other: both test themselves against the same golden file, written by this test with
// WRITE_GOLDEN=1 and read by the Rust test `matches_the_golden_samples`.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { designResampler, resampleChannel } from "./resample";

const FILE = fileURLToPath(new URL("./resample.golden.json", import.meta.url));
const FRAMES = 20000;
const PAIRS: [number, number][] = [
  [44100, 48000],
  [48000, 44100],
];

/** Two tones (one near the top of the passband) and a deterministic saw-like pattern. */
export function goldenInput(rate: number, frames = FRAMES): Float32Array {
  const x = new Float32Array(frames);
  for (let n = 0; n < frames; n++) {
    x[n] = 0.5 * Math.sin((2 * Math.PI * 1000.5 * n) / rate) + 0.3 * Math.sin((2 * Math.PI * 17777 * n) / rate) + 0.1 * (((n * 7919) % 1000) / 500 - 1);
  }
  return x;
}

function picks(length: number): number[] {
  const at = (start: number) => Array.from({ length: 32 }, (_, i) => start + i);
  return [...at(0), ...at(Math.floor(length / 2)), ...at(length - 32)];
}

function compute() {
  return PAIRS.map(([from, to]) => {
    const out = resampleChannel(goldenInput(from), designResampler(from, to));
    const indices = picks(out.length);
    return { from, to, frames: FRAMES, length: out.length, indices, values: indices.map((i) => out[i]) };
  });
}

describe("the resampler's golden samples (shared with the Rust converter)", () => {
  it("gives the samples in resample.golden.json", () => {
    const now = compute();
    if (process.env.WRITE_GOLDEN === "1") writeFileSync(FILE, JSON.stringify(now, null, 1) + "\n");
    const golden = JSON.parse(readFileSync(FILE, "utf8")) as ReturnType<typeof compute>;
    expect(now.map((g) => [g.from, g.to, g.length])).toEqual(golden.map((g) => [g.from, g.to, g.length]));
    now.forEach((g, k) => g.values.forEach((v, i) => expect(Math.abs(v - golden[k].values[i])).toBeLessThan(2e-6)));
  });
});
