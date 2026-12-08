import { describe, expect, it } from "vitest";
import { encodePcm, parsePcm, preparePcm, PCM_HEADER_BYTES } from "./pcm";
import { encodeWav } from "./wav";

describe("stem blocks (read_stem_pcm)", () => {
  it("round-trips channels, rates and peaks, reading the samples in place", () => {
    const left = new Float32Array([0.5, -1, 0.25, 0]);
    const right = new Float32Array([0, 0, 0, 0.75]);
    const buf = encodePcm([left, right], 48000, 44100, new Float32Array([1, 0.75]));
    expect(buf.byteLength).toBe(PCM_HEADER_BYTES + 4 * (2 + 8));
    const pcm = parsePcm(buf);
    expect(pcm.sampleRate).toBe(48000);
    expect(pcm.sourceRate).toBe(44100);
    expect(Array.from(pcm.peaks)).toEqual([1, 0.75]);
    expect(Array.from(pcm.channels[0])).toEqual([0.5, -1, 0.25, 0]);
    expect(Array.from(pcm.channels[1])).toEqual([0, 0, 0, 0.75]);
    expect(pcm.channels[0].buffer).toBe(buf);
  });

  it("matches the layout the Rust side writes (toolshed-pcm encodes_header_peaks_and_planar_samples)", () => {
    const wav = encodeWav([new Float32Array([0.5, -1, 0.25, 0]), new Float32Array([0, 0, 0, 0.75])], 44100, "float32").bytes;
    const bytes = new Uint8Array(preparePcm(wav, null, 2));
    const words = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("TSPC");
    expect([1, 2, 3, 4, 5, 6].map((i) => words.getUint32(4 * i, true))).toEqual([1, 2, 4, 44100, 44100, 2]);
    expect(words.getFloat32(32, true)).toBe(1);
    expect(words.getFloat32(36, true)).toBe(0.75);
    expect(words.getFloat32(40, true)).toBe(0.5);
    expect(words.getFloat32(56 + 12, true)).toBe(0.75);
  });

  it("converts to the device's rate and keeps the file's rate for the record", () => {
    const frames = 4410;
    const tone = new Float32Array(frames).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100));
    const pcm = parsePcm(preparePcm(encodeWav([tone, tone], 44100, "float32").bytes, 48000, 10));
    expect(pcm.sampleRate).toBe(48000);
    expect(pcm.sourceRate).toBe(44100);
    expect(pcm.channels[0].length).toBe(4800);
    expect(pcm.peaks.length).toBe(10);
    expect(Math.max(...pcm.peaks)).toBeCloseTo(0.5, 3);
  });

  it("refuses what is not a stem block", () => {
    expect(() => parsePcm(new ArrayBuffer(8))).toThrow(/too short/);
    expect(() => parsePcm(new ArrayBuffer(64))).toThrow(/not a stem block/);
    const cut = encodePcm([new Float32Array(100)], 44100, 44100, new Float32Array(0)).slice(0, 100);
    expect(() => parsePcm(cut)).toThrow(/cut short/);
  });
});

describe("parsePcm keeps no view on the block for the peaks", () => {
  it("copies the peaks out, so the block can be freed once the samples are in an AudioBuffer", () => {
    const left = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10));
    const block = encodePcm([left, left], 48000, 44100, Float32Array.from([0.25, 0.5, 1]));
    const pcm = parsePcm(block);
    expect(Array.from(pcm.peaks)).toEqual([0.25, 0.5, 1]);
    expect(pcm.peaks.buffer).not.toBe(block);
    expect(pcm.peaks.buffer.byteLength).toBe(12);
    // The samples are still read in place.
    expect(pcm.channels[0].buffer).toBe(block);
  });
});
