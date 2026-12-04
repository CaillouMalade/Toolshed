import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav } from "./wav";

const ascii = (b: Uint8Array, o: number, n = 4) => String.fromCharCode(...b.subarray(o, o + n));

describe("encodeWav", () => {
  const left = Float32Array.from([0, 0.5, -0.5, 1.5, -1.25]);
  const right = Float32Array.from([0.25, -0.25, 1, -1, 0]);

  it("writes a 32-bit float file with fmt, fact and data chunks", () => {
    const { bytes, peak, gain } = encodeWav([left, right], 44100, "float32");
    const view = new DataView(bytes.buffer);
    expect(ascii(bytes, 0)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(ascii(bytes, 8)).toBe("WAVE");
    expect(ascii(bytes, 12)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(3); // IEEE float
    expect(view.getUint16(22, true)).toBe(2); // channels
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(28, true)).toBe(44100 * 8); // byte rate
    expect(view.getUint16(32, true)).toBe(8); // block align
    expect(view.getUint16(34, true)).toBe(32); // bits
    expect(ascii(bytes, 38)).toBe("fact");
    expect(view.getUint32(46, true)).toBe(5); // frames
    expect(ascii(bytes, 50)).toBe("data");
    expect(view.getUint32(54, true)).toBe(5 * 8);
    expect(bytes.length).toBe(58 + 40);
    expect(view.getFloat32(58, true)).toBe(0); // L0
    expect(view.getFloat32(62, true)).toBe(0.25); // R0
    expect(view.getFloat32(58 + 3 * 8, true)).toBe(1.5); // values above full scale are kept
    expect(peak).toBe(1.5);
    expect(gain).toBe(1);
  });

  it("round-trips float exactly", () => {
    const back = decodeWav(encodeWav([left, right], 48000, "float32").bytes);
    expect(back).toEqual({ sampleRate: 48000, format: "float32", channels: [left, right] });
  });

  it("turns a 16-bit file down just enough to avoid clipping", () => {
    const { bytes, peak, gain } = encodeWav([left, right], 44100, "pcm16");
    const view = new DataView(bytes.buffer);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(bytes, 36)).toBe("data");
    expect(bytes.length).toBe(44 + 5 * 4);
    expect(peak).toBe(1.5);
    expect(gain).toBeCloseTo(1 / 1.5, 12);
    const back = decodeWav(bytes);
    expect(back.format).toBe("pcm16");
    expect(Math.max(...back.channels[0].map(Math.abs))).toBeCloseTo(1, 4); // loudest sample lands on full scale
    for (let i = 0; i < left.length; i++) expect(back.channels[0][i]).toBeCloseTo(left[i] / 1.5, 4);
  });

  it("leaves a 16-bit file at unity gain when nothing clips", () => {
    const quiet = Float32Array.from([0.1, -0.2, 0.3]);
    const { bytes, gain } = encodeWav([quiet], 22050, "pcm16");
    expect(gain).toBe(1);
    const back = decodeWav(bytes);
    expect(back.sampleRate).toBe(22050);
    for (let i = 0; i < quiet.length; i++) expect(Math.abs(back.channels[0][i] - quiet[i])).toBeLessThan(1 / 32767);
  });

  it("refuses empty, ragged or invalid input", () => {
    expect(() => encodeWav([], 44100, "pcm16")).toThrow(/no channels/);
    expect(() => encodeWav([new Float32Array(2), new Float32Array(3)], 44100, "pcm16")).toThrow(/different lengths/);
    expect(() => encodeWav([Float32Array.from([0, NaN, 0.5])], 44100, "float32")).toThrow(/invalid samples/);
    expect(() => encodeWav([Float32Array.from([0, Infinity])], 44100, "float32")).toThrow(/invalid samples/);
    expect(() => decodeWav(new Uint8Array(20))).toThrow(/Not a WAV/);
  });
});
