// Test builds only (VITE_TEST_HOOKS=1 or development): render the mix offline through the real
// mixer graph, so scripts/audio-check.mjs can compare what the app plays with the parts it was
// given. Nothing here is in the app people use.

import { AudioEngine } from "../mixer/audioEngine";
import { parsePcm, preparePcm } from "../mixer/pcm";

export interface RenderRequest {
  /** The context's sample rate (the "device" rate). */
  rate: number;
  /** WAV URLs of the parts. */
  stems: string[];
  /** Seconds to render. */
  seconds: number;
  /** Seek here before playing. */
  seekTo?: number;
  /** Playback speed (1 = as recorded). */
  speed?: number;
  /** Every part's gain (1 = as separated). */
  gain?: number;
}

export interface RenderResult {
  sampleRate: number;
  /** Context time and part offset the engine started the sources at. */
  scheduled: { when: number; offset: number };
  correctorInPath: boolean;
  limiter: boolean;
  /** Rendered channels, little-endian float32, base64. */
  channels: string[];
  /** The parts as the engine got them (after conversion to `rate`), first channel's length. */
  partFrames: number;
}

function base64(data: Float32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(out);
}

export async function renderMix(req: RenderRequest): Promise<RenderResult> {
  const ctx = new OfflineAudioContext(2, Math.round(req.seconds * req.rate), req.rate);
  const engine = await AudioEngine.create({ context: ctx });
  let partFrames = 0;
  for (const url of req.stems) {
    const wav = await fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => new Uint8Array(b))
      .catch((err: unknown) => {
        throw new Error(`could not read ${url}: ${String(err)}`);
      });
    const pcm = parsePcm(preparePcm(wav, req.rate, 0));
    engine.addStem(url, { channels: pcm.channels, sampleRate: pcm.sampleRate });
    partFrames = pcm.channels[0].length;
  }
  if (req.gain !== undefined) engine.setGains(Object.fromEntries(req.stems.map((url) => [url, req.gain!])));
  if (req.speed !== undefined) engine.setRate(req.speed);
  if (req.seekTo !== undefined) await engine.seek(req.seekTo);
  await engine.play();
  const snap = engine.debugSnapshot();
  const first = Object.values(snap.tracks)[0] as { scheduled: { when: number; offset: number } };
  const rendered = await ctx.startRendering();
  const result: RenderResult = {
    sampleRate: rendered.sampleRate,
    scheduled: first.scheduled,
    correctorInPath: snap.correctorInPath,
    limiter: snap.limiter,
    channels: [0, 1].map((c) => base64(rendered.getChannelData(c))),
    partFrames,
  };
  await engine.dispose();
  return result;
}

export function installAudioCheck(): void {
  (window as unknown as Record<string, unknown>).__toolshedAudioCheck = { renderMix };
}
