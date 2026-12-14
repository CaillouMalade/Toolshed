import { describe, expect, it } from "vitest";
import { attenuationDb, defaultStemSelection, exportMix, exportSelectedStems, formatBytes, type ExportIo, type MixExportRequest } from "./exportFlow";
import { decodeWav } from "./mixer/wav";
import { sampleResult } from "./test/fixtures";

const SR = 8000;
const ramp = (n: number, scale: number) => Float32Array.from({ length: n }, (_, i) => (i / n) * scale);

function request(over: Partial<MixExportRequest> = {}): MixExportRequest {
  return {
    stems: [
      { name: "a", channels: [ramp(SR, 0.5), ramp(SR, 0.25)] },
      { name: "b", channels: [ramp(SR, 0.25), ramp(SR, 0.5)] },
    ],
    settings: { gains: { a: 1, b: 1 }, speed: 1, keepPitch: true },
    sampleRate: SR,
    format: "float32",
    inputPath: "C:\\music\\song.mp4",
    ...over,
  };
}

/** Records every call; `fail` makes one step reject. */
function fakeIo(options: { dismiss?: boolean; failWrite?: boolean } = {}) {
  const calls: string[] = [];
  let written: Uint8Array | null = null;
  const io: ExportIo = {
    async begin(name) {
      calls.push(`begin:${name}`);
      return options.dismiss ? null : { path: `D:\\out\\${name}` };
    },
    async write(bytes, onProgress) {
      calls.push("write");
      if (options.failWrite) throw { kind: "io", message: "disk full" };
      written = bytes;
      onProgress?.(1);
      return { path: "D:\\out\\song-mix.wav", bytes: bytes.length };
    },
    async abort() {
      calls.push("abort");
    },
  };
  return { io, calls, written: () => written };
}

describe("exportMix", () => {
  it("asks where to save, renders, and writes a WAV equal to the sum of the stems", async () => {
    const fake = fakeIo();
    const steps: string[] = [];
    const out = await exportMix(request({ onStep: (s) => steps.includes(s) || steps.push(s) }), fake.io);
    expect(fake.calls).toEqual(["begin:song-mix.wav", "write"]);
    expect(steps).toEqual(["choosing", "rendering", "encoding", "writing"]);
    expect(out).toMatchObject({ status: "saved", path: "D:\\out\\song-mix.wav", seconds: 1, gain: 1 });
    const wav = decodeWav(fake.written()!);
    expect(wav.sampleRate).toBe(SR);
    expect(wav.channels[0][4000]).toBeCloseTo(0.375, 6); // 0.5*0.5 + 0.5*0.25
    expect(wav.channels[1][4000]).toBeCloseTo(0.375, 6);
  });

  it("does nothing when the save dialog is closed", async () => {
    const fake = fakeIo({ dismiss: true });
    expect(await exportMix(request(), fake.io)).toEqual({ status: "dismissed" });
    expect(fake.calls).toEqual(["begin:song-mix.wav"]);
  });

  it("refuses a silent mix before opening any dialog", async () => {
    const fake = fakeIo();
    await expect(exportMix(request({ settings: { gains: { a: 0, b: 0 }, speed: 1, keepPitch: true } }), fake.io)).rejects.toThrow(/silent/);
    expect(fake.calls).toEqual([]);
  });

  it("aborts the file when the render is cancelled", async () => {
    const fake = fakeIo();
    expect(await exportMix(request({ isCancelled: () => true }), fake.io)).toEqual({ status: "cancelled" });
    expect(fake.calls).toEqual(["begin:song-mix.wav", "abort"]);
  });

  it("aborts the file when rendering fails, and passes write errors through", async () => {
    const bad = fakeIo();
    await expect(exportMix(request({ settings: { gains: { a: 1 }, speed: -1, keepPitch: false } }), bad.io)).rejects.toThrow(/speed/i);
    expect(bad.calls.at(-1)).toBe("abort");

    const full = fakeIo({ failWrite: true });
    await expect(exportMix(request(), full.io)).rejects.toMatchObject({ message: "disk full" });
    expect(full.calls).toEqual(["begin:song-mix.wav", "write"]); // write() already cleaned up; no second abort
  });

  it("names the file after the speed and reports 16-bit attenuation", async () => {
    const fake = fakeIo();
    const loud = request({
      format: "pcm16",
      settings: { gains: { a: 2, b: 2 }, speed: 0.5, keepPitch: false },
    });
    const out = await exportMix(loud, fake.io);
    expect(fake.calls[0]).toBe("begin:song-mix-0.50x.wav");
    if (out.status !== "saved") throw new Error("expected a saved export");
    expect(out.seconds).toBe(2);
    expect(out.peak).toBeGreaterThan(1);
    expect(attenuationDb(out.gain)).toMatch(/^\d+\.\d dB$/);
  });
});

describe("stem export helpers", () => {
  const stems = sampleResult().stems;

  it("pre-selects what is audible and was found, else every part found, else everything", () => {
    // The piano was not detected (present: false): a file of near silence, left unticked.
    expect(defaultStemSelection(stems, { drums: 1, bass: 0, piano: 0.5 })).toEqual(["drums"]);
    expect(defaultStemSelection(stems, { drums: 1, bass: 1, piano: 1 })).toEqual(["drums", "bass"]);
    expect(defaultStemSelection(stems, { drums: 0, bass: 0, piano: 0 })).toEqual(["drums", "bass"]);
    const nothingFound = stems.map((s) => ({ ...s, present: false }));
    expect(defaultStemSelection(nothingFound, { drums: 0, bass: 0, piano: 0 })).toEqual(["drums", "bass", "piano"]);
  });

  it("copies the chosen stems in result order with the input's name as prefix", async () => {
    const seen: unknown[] = [];
    const done = await exportSelectedStems(stems, ["piano", "drums"], "C:\\v\\My Song.mp4", async (list, base) => {
      seen.push(list.map((s) => s.name), base);
      return { folder: "D:\\out", files: [] };
    });
    expect(seen).toEqual([["drums", "piano"], "My Song"]);
    expect(done?.folder).toBe("D:\\out");
    await expect(exportSelectedStems(stems, [], null, async () => null)).rejects.toThrow(/at least one/);
  });

  it("formats sizes and attenuation", () => {
    expect(formatBytes(500)).toBe("1 KB");
    expect(formatBytes(1536 * 1024)).toBe("1.5 MB");
    expect(attenuationDb(1)).toBeNull();
    expect(attenuationDb(0.5)).toBe("6.0 dB");
  });
});

it("aborts before writing when cancelled after rendering, then permits a retry", async () => {
  const fake = fakeIo();
  let stop = false;
  const result = await exportMix(request({ isCancelled: () => stop, onStep: step => { if (step === "writing") stop = true; } }), fake.io);
  expect(result.status).toBe("cancelled");
  expect(fake.calls).toEqual(["begin:song-mix.wav", "abort"]);
  expect((await exportMix(request(), fake.io)).status).toBe("saved");
});
