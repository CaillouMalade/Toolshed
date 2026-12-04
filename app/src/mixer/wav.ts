// WAV encoding for exports, and a small reader used by the tests and the
// end-to-end script to check what was written.
//
// Two formats:
// - "float32": 32-bit IEEE float, the same format as the engine's stems. Values
//   above 1.0 are kept, so the mix is stored exactly as rendered.
// - "pcm16": 16-bit integer, half the size and readable by every player. It
//   cannot hold values above 1.0, so a mix that would clip is turned down just
//   enough to fit (the gain used is returned so the UI can say so).

export type WavFormat = "float32" | "pcm16";

export const WAV_FORMATS: { id: WavFormat; label: string; hint: string }[] = [
  { id: "pcm16", label: "WAV 16-bit", hint: "plays everywhere, about 10 MB per minute" },
  { id: "float32", label: "WAV 32-bit float", hint: "exact copy of the mix, about 21 MB per minute" },
];

export interface EncodedWav {
  bytes: Uint8Array;
  /** Largest absolute sample of the input. */
  peak: number;
  /** Gain applied before writing (1 unless a 16-bit export had to be turned down). */
  gain: number;
}

const RIFF_LIMIT = 0xffffffff;

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

export function encodeWav(channels: readonly Float32Array[], sampleRate: number, format: WavFormat): EncodedWav {
  if (channels.length === 0) throw new Error("Nothing to write: no channels");
  const frames = channels[0].length;
  if (channels.some((c) => c.length !== frames)) throw new Error("Channels have different lengths");
  const nCh = channels.length;
  const bytesPerSample = format === "float32" ? 4 : 2;
  const blockAlign = nCh * bytesPerSample;
  const dataBytes = frames * blockAlign;
  // Float files carry the extended fmt chunk (18 bytes) and a fact chunk, as the WAV spec asks for non-PCM data.
  const fmtBytes = format === "float32" ? 18 : 16;
  const factBytes = format === "float32" ? 12 : 0;
  const headerBytes = 12 + 8 + fmtBytes + factBytes + 8;
  const total = headerBytes + dataBytes;
  if (total - 8 > RIFF_LIMIT) throw new Error("This mix is longer than a WAV file can hold (4 GB)");

  let peak = 0;
  for (const c of channels) {
    for (let i = 0; i < frames; i++) {
      const v = c[i] < 0 ? -c[i] : c[i];
      if (v > peak) peak = v;
      else if (v !== v) peak = Infinity; // NaN: rejected just below
    }
  }
  if (!Number.isFinite(peak)) throw new Error("The mix contains invalid samples (NaN or infinity)");
  const gain = format === "pcm16" && peak > 1 ? 1 / peak : 1;

  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  let o = 0;
  writeAscii(view, o, "RIFF");
  view.setUint32(o + 4, total - 8, true);
  writeAscii(view, o + 8, "WAVE");
  o += 12;
  writeAscii(view, o, "fmt ");
  view.setUint32(o + 4, fmtBytes, true);
  view.setUint16(o + 8, format === "float32" ? 3 : 1, true); // 3 = IEEE float, 1 = PCM
  view.setUint16(o + 10, nCh, true);
  view.setUint32(o + 12, sampleRate, true);
  view.setUint32(o + 16, sampleRate * blockAlign, true);
  view.setUint16(o + 20, blockAlign, true);
  view.setUint16(o + 22, bytesPerSample * 8, true);
  if (format === "float32") view.setUint16(o + 24, 0, true); // cbSize
  o += 8 + fmtBytes;
  if (format === "float32") {
    writeAscii(view, o, "fact");
    view.setUint32(o + 4, 4, true);
    view.setUint32(o + 8, frames, true);
    o += 12;
  }
  writeAscii(view, o, "data");
  view.setUint32(o + 4, dataBytes, true);
  o += 8;

  if (format === "float32") {
    // Interleave straight into a Float32Array over the data area when it is 4-byte aligned (little-endian hosts).
    const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
    if (littleEndian && o % 4 === 0) {
      const data = new Float32Array(buffer, o, frames * nCh);
      for (let ch = 0; ch < nCh; ch++) {
        const c = channels[ch];
        for (let i = 0, j = ch; i < frames; i++, j += nCh) data[j] = c[i];
      }
    } else {
      for (let i = 0; i < frames; i++) {
        for (let ch = 0; ch < nCh; ch++, o += 4) view.setFloat32(o, channels[ch][i], true);
      }
    }
  } else {
    for (let i = 0; i < frames; i++) {
      for (let ch = 0; ch < nCh; ch++, o += 2) {
        const v = Math.round(channels[ch][i] * gain * 32767);
        view.setInt16(o, v > 32767 ? 32767 : v < -32768 ? -32768 : v, true);
      }
    }
  }
  return { bytes: new Uint8Array(buffer), peak, gain };
}

export interface DecodedWav {
  sampleRate: number;
  format: WavFormat;
  channels: Float32Array[];
}

/** Read back a WAV written by `encodeWav` (or any plain float32 / 16-bit PCM WAV). */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file");
  let fmt: { code: number; nCh: number; sampleRate: number; bits: number } | null = null;
  for (let o = 12; o + 8 <= bytes.length; ) {
    const id = tag(o);
    const size = view.getUint32(o + 4, true);
    const body = o + 8;
    if (id === "fmt ") {
      fmt = {
        code: view.getUint16(body, true),
        nCh: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV data chunk before fmt chunk");
      const isFloat = fmt.code === 3 && fmt.bits === 32;
      const isPcm16 = fmt.code === 1 && fmt.bits === 16;
      if (!isFloat && !isPcm16) throw new Error(`Unsupported WAV encoding (format ${fmt.code}, ${fmt.bits} bits)`);
      const bytesPerSample = fmt.bits / 8;
      const frames = Math.floor(Math.min(size, bytes.length - body) / (bytesPerSample * fmt.nCh));
      const channels = Array.from({ length: fmt.nCh }, () => new Float32Array(frames));
      let p = body;
      for (let i = 0; i < frames; i++) {
        for (let ch = 0; ch < fmt.nCh; ch++, p += bytesPerSample) {
          channels[ch][i] = isFloat ? view.getFloat32(p, true) : view.getInt16(p, true) / 32767;
        }
      }
      return { sampleRate: fmt.sampleRate, format: isFloat ? "float32" : "pcm16", channels };
    }
    o = body + size + (size % 2);
  }
  throw new Error("WAV file has no data chunk");
}
