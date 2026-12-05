// Renders real recordings through the practice path, for engine/eval/eval_stretch.py to score.
// Skipped unless STRETCH_EVAL_IN and STRETCH_EVAL_OUT are set (the recordings are research
// material and never in the repository):
//
//   STRETCH_EVAL_IN=<in_dir> STRETCH_EVAL_OUT=<out_dir> npx vitest run src/mixer/stretchEval.test.ts
//
// Every WAV listed in <in_dir>/clips.json is slowed like a tape at 0.5x (`addResampled`, what
// `playbackRate` and the export do), then pitch-corrected by each contender in 128-sample blocks
// at ratio 2, its delay removed, and written to <out_dir>/<contender>/<name>.wav. The time each
// contender takes is written to <out_dir>/<contender>/cpu.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addResampled } from "./exportMix";
import { PhaseVocoderShifter, type PhaseVocoderOptions } from "./phaseVocoder";
import { GRAIN_SECONDS, GranularPitchShifter } from "./pitchShifter";
import { pitchRatio } from "./practice";
import { decodeWav, encodeWav } from "./wav";

const IN = process.env.STRETCH_EVAL_IN ?? "";
const OUT = process.env.STRETCH_EVAL_OUT ?? "";
const SPEED = Number(process.env.STRETCH_EVAL_SPEED ?? "0.5");
const ONLY = (process.env.STRETCH_EVAL_ONLY ?? "").split(",").filter(Boolean);
const BLOCK = 128;

interface Shifter {
  process(inputs: readonly Float32Array[], outputs: Float32Array[], ratio: number): void;
}
type Make = (channels: number, sampleRate: number) => { shifter: Shifter; latency: (ratio: number) => number };

const vocoder =
  (options: PhaseVocoderOptions = {}): Make =>
  (channels, sampleRate) => {
    const s = new PhaseVocoderShifter(channels, sampleRate, options);
    return { shifter: s, latency: (r) => s.latencyFrames(r) };
  };

const CONTENDERS: Record<string, Make> = {
  // Control: the tape-slowed signal, no pitch correction (an octave down, attacks twice as long).
  tape: () => ({
    shifter: {
      process: (inputs, outputs) => outputs.forEach((o, c) => o.set(inputs[c] ?? new Float32Array(o.length))),
    },
    latency: () => 0,
  }),
  granular: (channels, sampleRate) => {
    const grain = Math.round(sampleRate * GRAIN_SECONDS);
    return { shifter: new GranularPitchShifter(channels, grain), latency: () => Math.floor(grain / 2) };
  },
  vocoder: vocoder({ transients: "off" }),
  vocoder_splice: vocoder({ transients: "splice" }),
};

function render(make: Make, channels: Float32Array[], sampleRate: number): { out: Float32Array[]; splices: number } {
  const frames = Math.ceil(channels[0].length / SPEED);
  const slowed = channels.map((c) => {
    const s = new Float32Array(frames);
    addResampled(s, c, 1, SPEED, 0, frames);
    return s;
  });
  const ratio = pitchRatio(SPEED, true, 0);
  const { shifter, latency } = make(channels.length, sampleRate);
  const lat = latency(ratio);
  const out = channels.map(() => new Float32Array(frames));
  const total = frames + lat;
  for (let from = 0; from < total; from += BLOCK) {
    const n = Math.min(BLOCK, total - from);
    const ins = slowed.map((s) => {
      const b = new Float32Array(n);
      if (from < frames) b.set(s.subarray(from, Math.min(frames, from + n)));
      return b;
    });
    const outs = channels.map(() => new Float32Array(n));
    shifter.process(ins, outs, ratio);
    for (let k = 0; k < n; k++) {
      const at = from + k - lat;
      if (at >= 0 && at < frames) for (let c = 0; c < out.length; c++) out[c][at] = outs[c][k];
    }
  }
  return { out, splices: shifter instanceof PhaseVocoderShifter ? shifter.splices : 0 };
}

describe.skipIf(!IN || !OUT)("practice path on real recordings (scored by engine/eval/eval_stretch.py)", () => {
  it("renders every clip through every contender", () => {
    const names: string[] = JSON.parse(readFileSync(join(IN, "clips.json"), "utf8"));
    const entries = Object.entries(CONTENDERS).filter(([name]) => ONLY.length === 0 || ONLY.includes(name));
    for (const [method, make] of entries) {
      const dir = join(OUT, method);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      let ms = 0;
      let seconds = 0;
      // Attacks spliced, per second of the original, by kind of clip (the name ends in _<kind>).
      const splices: Record<string, { count: number; seconds: number }> = {};
      for (const name of names) {
        const wav = decodeWav(readFileSync(join(IN, `${name}.wav`)));
        const t0 = performance.now();
        const { out, splices: n } = render(make, wav.channels, wav.sampleRate);
        ms += performance.now() - t0;
        seconds += out[0].length / wav.sampleRate;
        const kind = name.slice(name.indexOf("_") + 1);
        splices[kind] ??= { count: 0, seconds: 0 };
        splices[kind].count += n;
        splices[kind].seconds += wav.channels[0].length / wav.sampleRate;
        writeFileSync(join(dir, `${name}.wav`), encodeWav(out, wav.sampleRate, "float32").bytes);
      }
      const perSecond = Object.fromEntries(Object.entries(splices).map(([k, v]) => [k, +(v.count / v.seconds).toFixed(2)]));
      writeFileSync(join(dir, "cpu.json"), JSON.stringify({ msPerSecond: ms / seconds, seconds, splicesPerSecond: perSecond }));
      expect(seconds).toBeGreaterThan(0);
    }
  }, 3_600_000);
});
