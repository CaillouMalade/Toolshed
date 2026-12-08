import { describe, expect, it } from "vitest";
import {
  correctPitchSteps,
  addResampled,
  audibleStems,
  fileStem,
  mixFileName,
  outputFrames,
  peakOf,
  renderMix,
  RenderCancelled,
  type StemAudio,
} from "./exportMix";
import { effectiveGains, type ChannelState } from "./gains";
import { decodeWav, encodeWav } from "./wav";

const SR = 44100;

/** Deterministic noise in [-0.5, 0.5), different per seed. */
function noise(length: number, seed: number): Float32Array {
  const out = new Float32Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = s / 4294967296 - 0.5;
  }
  return out;
}

function sine(freq: number, frames: number, amp = 0.5): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

function zeroCrossingHz(x: Float32Array): number {
  let n = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++;
  return n / (x.length / SR);
}

function stereoStem(name: string, frames: number, seed: number): StemAudio {
  return { name, channels: [noise(frames, seed), noise(frames, seed + 1000)] };
}

const channel = (name: string, o: Partial<ChannelState> = {}): ChannelState => ({ name, volumeDb: 0, muted: false, solo: false, ...o });

/** The expected mix, summed in float64 so it is the reference, not a copy of the code under test. */
function referenceSum(stems: StemAudio[], gains: Record<string, number>, ch: number, frames: number): Float64Array {
  const ref = new Float64Array(frames);
  for (const s of stems) {
    const g = gains[s.name] ?? 1;
    const data = s.channels[Math.min(ch, s.channels.length - 1)];
    for (let i = 0; i < data.length; i++) ref[i] += g * data[i];
  }
  return ref;
}

function maxDiff(a: Float32Array, b: Float64Array): number {
  expect(a.length).toBe(b.length);
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

const FRAMES = SR * 3 + 517;
const STEMS = ["drums", "bass", "other", "vocals", "guitar", "piano"].map((n, i) => stereoStem(n, FRAMES, i + 1));

describe("renderMix at unity", () => {
  it("equals the sum of the stems when every stem is at 0 dB", async () => {
    const gains = effectiveGains(STEMS.map((s) => channel(s.name)));
    expect(Object.values(gains)).toEqual([1, 1, 1, 1, 1, 1]);
    // Small blocks so the render crosses many block boundaries.
    const out = await renderMix(STEMS, { gains, speed: 1, keepPitch: true }, SR, { blockFrames: 4096 });
    expect(out).toHaveLength(2);
    for (let ch = 0; ch < 2; ch++) {
      // Six float32 additions per sample: the error stays below 1e-6 (-120 dBFS).
      expect(maxDiff(out[ch], referenceSum(STEMS, gains, ch, FRAMES))).toBeLessThan(1e-6);
    }
    expect(peakOf(out)).toBeGreaterThan(1); // six noise stems do exceed full scale: the test is not trivial
  });

  it("survives a float WAV round trip unchanged and a 16-bit one within one step", async () => {
    const gains = effectiveGains(STEMS.map((s) => channel(s.name)));
    const out = await renderMix(STEMS, { gains, speed: 1, keepPitch: false }, SR);
    const float = decodeWav(encodeWav(out, SR, "float32").bytes);
    expect(float.sampleRate).toBe(SR);
    for (let ch = 0; ch < 2; ch++) expect(float.channels[ch]).toEqual(out[ch]);

    const encoded = encodeWav(out, SR, "pcm16");
    expect(encoded.gain).toBeCloseTo(1 / encoded.peak, 12); // turned down because the sum clips
    const pcm = decodeWav(encoded.bytes);
    for (let ch = 0; ch < 2; ch++) {
      const ref = referenceSum(STEMS, gains, ch, FRAMES).map((v) => v * encoded.gain);
      expect(maxDiff(pcm.channels[ch], ref)).toBeLessThan(1 / 32767);
    }
  });

  it("applies volume, mute and solo exactly like the mixer", async () => {
    const mixer = [
      channel("drums", { volumeDb: -6 }),
      channel("bass", { muted: true }),
      channel("other", { volumeDb: 3 }),
      channel("vocals"),
      channel("guitar", { volumeDb: -40 }), // slider bottom = silent
      channel("piano"),
    ];
    const gains = effectiveGains(mixer);
    const out = await renderMix(STEMS, { gains, speed: 1, keepPitch: false }, SR);
    expect(gains.bass).toBe(0);
    expect(maxDiff(out[0], referenceSum(STEMS, gains, 0, FRAMES))).toBeLessThan(1e-6);

    const solo = effectiveGains(mixer.map((c) => (c.name === "vocals" ? { ...c, solo: true } : c)));
    const only = await renderMix(STEMS, { gains: solo, speed: 1, keepPitch: false }, SR);
    expect(only[1]).toEqual(STEMS[3].channels[1]); // the soloed stem alone, bit for bit
    expect(audibleStems(STEMS, solo).map((s) => s.name)).toEqual(["vocals"]);
  });

  it("renders silence of the full length when nothing is audible", async () => {
    const gains = effectiveGains(STEMS.map((s) => channel(s.name, { muted: true })));
    const out = await renderMix(STEMS, { gains, speed: 1, keepPitch: true }, SR);
    expect(out[0]).toHaveLength(FRAMES);
    expect(peakOf(out)).toBe(0);
  });

  it("sends a mono stem to both sides and pads shorter stems with silence", async () => {
    const mono: StemAudio = { name: "m", channels: [noise(1000, 5)] };
    const long: StemAudio = { name: "l", channels: [noise(1500, 6), noise(1500, 7)] };
    const out = await renderMix([mono, long], { gains: {}, speed: 1, keepPitch: false }, SR);
    expect(out[0]).toHaveLength(1500);
    expect(out[0][10]).toBeCloseTo(mono.channels[0][10] + long.channels[0][10], 6);
    expect(out[1][10]).toBeCloseTo(mono.channels[0][10] + long.channels[1][10], 6);
    expect(out[1][1200]).toBe(long.channels[1][1200]);
  });
});

describe("renderMix with a speed change", () => {
  const tone: StemAudio = { name: "tone", channels: [sine(440, SR * 2), sine(440, SR * 2)] };

  it("without pitch correction behaves like a tape: half speed, twice as long, an octave down", async () => {
    const out = await renderMix([tone], { gains: {}, speed: 0.5, keepPitch: false }, SR);
    expect(out[0]).toHaveLength(SR * 4);
    expect(zeroCrossingHz(out[0])).toBeCloseTo(220, 0);
  });

  it("with pitch correction keeps the note while the length changes", async () => {
    for (const speed of [0.75, 1.25]) {
      const out = await renderMix([tone], { gains: {}, speed, keepPitch: true }, SR, { blockFrames: 5000 });
      expect(out[0]).toHaveLength(Math.ceil((SR * 2) / speed));
      const hz = zeroCrossingHz(out[0].subarray(SR / 4, out[0].length - SR / 4));
      expect(Math.abs(hz - 440) / 440).toBeLessThan(0.02);
      expect(peakOf(out)).toBeGreaterThan(0.3);
    }
  });

  it("gives the same samples whatever the block size", async () => {
    const settings = { gains: {}, speed: 0.8, keepPitch: true };
    const a = await renderMix([tone], settings, SR, { blockFrames: 1024 });
    const b = await renderMix([tone], settings, SR, { blockFrames: 77777 });
    expect(a[0]).toEqual(b[0]);
  });

  it("transposes at 1.00x through the same shifter, the length unchanged", async () => {
    const out = await renderMix([tone], { gains: {}, speed: 1, keepPitch: true, semitones: 12 }, SR, { blockFrames: 5000 });
    expect(out[0]).toHaveLength(SR * 2);
    const hz = zeroCrossingHz(out[0].subarray(SR / 4, out[0].length - SR / 4));
    expect(Math.abs(hz - 880) / 880).toBeLessThan(0.02);
  });

  it("combines transpose with a kept pitch at another speed", async () => {
    const out = await renderMix([tone], { gains: {}, speed: 0.5, keepPitch: true, semitones: -12 }, SR, { blockFrames: 5000 });
    expect(out[0]).toHaveLength(SR * 4);
    const hz = zeroCrossingHz(out[0].subarray(SR / 4, out[0].length - SR / 4));
    expect(Math.abs(hz - 220) / 220).toBeLessThan(0.02);
  });

  it("keeps a note where it belongs in time once the shifter's delay is removed", async () => {
    // A 440 Hz burst (Gaussian envelope, sigma 20 ms) centred at 1.0 s of the track:
    // at `speed` its energy centroid belongs at 1.0 / speed s in the file.
    const frames = SR * 2;
    const burst = new Float32Array(frames);
    for (let i = 0; i < frames; i++) burst[i] = 0.5 * Math.exp(-0.5 * ((i - SR) / (0.02 * SR)) ** 2) * Math.sin((2 * Math.PI * 440 * i) / SR);
    const stem: StemAudio = { name: "burst", channels: [burst] };
    for (const [speed, semitones] of [
      [0.5, 0],
      [0.8, 0],
      [1, 2],
      [1.5, 0],
    ]) {
      const out = await renderMix([stem], { gains: {}, speed, keepPitch: true, semitones }, SR, { blockFrames: 5000 });
      let e = 0;
      let et = 0;
      for (let i = 0; i < out[0].length; i++) {
        e += out[0][i] ** 2;
        et += i * out[0][i] ** 2;
      }
      const centroidMs = ((et / e - SR / speed) / SR) * 1000;
      expect(Math.abs(centroidMs), `${speed}x ${semitones} st`).toBeLessThan(1);
    }
  });

  it("with no transpose at 1.00x is still the plain sum (no shifter)", async () => {
    const a = await renderMix([tone], { gains: {}, speed: 1, keepPitch: true, semitones: 0 }, SR);
    expect(Array.from(a[0].subarray(0, 100))).toEqual(Array.from(tone.channels[0].subarray(0, 100)));
  });

  it("interpolates linearly between source frames", () => {
    const ramp = Float32Array.from([0, 1, 2, 3, 4]);
    const out = new Float32Array(outputFrames(ramp.length, 0.5));
    addResampled(out, ramp, 2, 0.5, 0, out.length);
    expect(Array.from(out)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 4]); // last frame fades to silence
    expect(outputFrames(10, 1)).toBe(10);
    expect(outputFrames(10, 1.5)).toBe(7);
  });
});

describe("renderMix progress and cancel", () => {
  it("reports increasing progress that ends at 1", async () => {
    const seen: number[] = [];
    await renderMix(STEMS, { gains: {}, speed: 0.9, keepPitch: true }, SR, { blockFrames: 20000, onProgress: (f) => seen.push(f) });
    expect(seen[0]).toBe(0);
    expect(seen[seen.length - 1]).toBe(1);
    expect(seen.every((f, i) => i === 0 || f >= seen[i - 1])).toBe(true);
  });

  it("stops when cancelled", async () => {
    let calls = 0;
    const run = renderMix(STEMS, { gains: {}, speed: 1, keepPitch: false }, SR, { blockFrames: 4096, isCancelled: () => ++calls > 3 });
    await expect(run).rejects.toBeInstanceOf(RenderCancelled);
  });

  it("rejects an impossible speed", async () => {
    await expect(renderMix(STEMS, { gains: {}, speed: 0, keepPitch: false }, SR)).rejects.toThrow(/speed/i);
  });
});

describe("export file names", () => {
  it("derives them from the input file and the speed", () => {
    expect(mixFileName("C:\\Videos\\My Song (live).mp4", 1)).toBe("My Song (live)-mix.wav");
    expect(mixFileName("/home/me/a.b.flac", 0.75)).toBe("a.b-mix-0.75x.wav");
    expect(mixFileName(null, 1.5)).toBe("track-mix-1.50x.wav");
    expect(mixFileName("a.mp3", 0.75, 2)).toBe("a-mix-0.75x-+2st.wav");
    expect(mixFileName("a.mp3", 1, -3)).toBe("a-mix--3st.wav");
    expect(fileStem('C:\\x\\we"ird:na|me?.wav')).toBe("we_ird_na_me_");
  });
});

describe("pitch correction in blocks (v0.4: the export worker uses smaller ones)", () => {
  it("gives the same samples whatever the block size", () => {
    const sr = 44100;
    const frames = 3 * sr;
    const tone = (hz: number) => Float32Array.from({ length: frames }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / sr));
    const run = (block: number) => {
      const steps = correctPitchSteps({ channels: [tone(220), tone(330)], frames, ratio: 1.25, sampleRate: sr, block });
      let fractions = 0;
      for (let r = steps.next(); ; r = steps.next()) {
        if (r.done) return { out: r.value, fractions };
        fractions++;
      }
    };
    const big = run(1 << 18);
    const small = run(1 << 14);
    expect(small.fractions).toBeGreaterThan(big.fractions);
    for (let ch = 0; ch < 2; ch++) {
      expect(small.out[ch].length).toBe(frames);
      let worst = 0;
      for (let i = 0; i < frames; i++) worst = Math.max(worst, Math.abs(small.out[ch][i] - big.out[ch][i]));
      expect(worst).toBeLessThan(1e-6);
    }
  });
});
