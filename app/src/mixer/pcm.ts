// A stem ready to play, as `read_stem_pcm` hands it over (app/src-tauri/pcm/src/lib.rs): decoded,
// its waveform measured, and converted to the audio device's rate. One binary block,
// little-endian:
//   "TSPC", u32 version (1), u32 channels, u32 frames, u32 sample rate of the samples,
//   u32 sample rate of the file, u32 peak buckets, u32 reserved,
//   f32 peaks[buckets], then f32 samples, one channel after the other.
// The samples are read in place (views on the block, no copy); the peaks are copied out, because
// they are kept for as long as the track is open and a view would keep the whole block (tens of
// megabytes per part) alive with them. `preparePcm` is the same work in TypeScript, for the
// browser preview and the tests.

import { computePeaks } from "./peaks";
import { designResampler, resampleChannel } from "./resample";
import { decodeWav } from "./wav";

export const PCM_HEADER_BYTES = 32;

export interface StemPcm {
  /** Rate of `channels` (the device's, when it was converted). */
  sampleRate: number;
  /** Rate of the file as written by the engine. */
  sourceRate: number;
  channels: Float32Array[];
  /** Largest |sample| per bucket over all channels, measured on the file as read. */
  peaks: Float32Array;
}

export function parsePcm(buffer: ArrayBuffer): StemPcm {
  if (buffer.byteLength < PCM_HEADER_BYTES) throw new Error("The stem could not be read: the answer is too short.");
  const head = new DataView(buffer, 0, PCM_HEADER_BYTES);
  const magic = String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3));
  if (magic !== "TSPC") throw new Error("The stem could not be read: not a stem block.");
  const word = (i: number) => head.getUint32(4 + 4 * i, true);
  const [version, nch, frames, sampleRate, sourceRate, buckets] = [word(0), word(1), word(2), word(3), word(4), word(5)];
  if (version !== 1) throw new Error(`The stem could not be read: unknown block version ${version}.`);
  const need = PCM_HEADER_BYTES + 4 * (buckets + nch * frames);
  if (buffer.byteLength < need) throw new Error("The stem could not be read: the answer is cut short.");
  // A copy (a few kilobytes): a view would keep the whole block alive as long as the peaks.
  const peaks = new Float32Array(buffer, PCM_HEADER_BYTES, buckets).slice();
  const start = PCM_HEADER_BYTES + 4 * buckets;
  const channels = Array.from({ length: nch }, (_, ch) => new Float32Array(buffer, start + 4 * ch * frames, frames));
  return { sampleRate, sourceRate, channels, peaks };
}

export function encodePcm(channels: readonly Float32Array[], sampleRate: number, sourceRate: number, peaks: Float32Array): ArrayBuffer {
  const frames = channels[0]?.length ?? 0;
  const buffer = new ArrayBuffer(PCM_HEADER_BYTES + 4 * (peaks.length + channels.length * frames));
  const view = new DataView(buffer);
  "TSPC".split("").forEach((c, i) => view.setUint8(i, c.charCodeAt(0)));
  [1, channels.length, frames, sampleRate, sourceRate, peaks.length, 0].forEach((v, i) => view.setUint32(4 + 4 * i, v, true));
  new Float32Array(buffer, PCM_HEADER_BYTES, peaks.length).set(peaks);
  const start = PCM_HEADER_BYTES + 4 * peaks.length;
  channels.forEach((c, ch) => new Float32Array(buffer, start + 4 * ch * frames, frames).set(c.subarray(0, frames)));
  return buffer;
}

/** The TypeScript twin of `toolshed_pcm::prepare`: read the WAV, measure, convert. */
export function preparePcm(wav: Uint8Array, targetRate: number | null, buckets: number): ArrayBuffer {
  const decoded = decodeWav(wav);
  const peaks = computePeaks(decoded.channels, buckets);
  let channels = decoded.channels;
  let rate = decoded.sampleRate;
  if (targetRate && targetRate !== rate) {
    const r = designResampler(rate, targetRate);
    channels = channels.map((c) => resampleChannel(c, r));
    rate = targetRate;
  }
  return encodePcm(channels, rate, decoded.sampleRate, peaks);
}
