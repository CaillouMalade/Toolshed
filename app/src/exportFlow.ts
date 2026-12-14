// The two export operations, written against a small `io` interface so the
// order of steps, cancellation and clean-up can be unit-tested with fakes.
//
// Mix: ask where to save -> render offline -> encode WAV -> send the bytes.
// The save dialog comes first, so closing it costs nothing.

import type { ExportDone, ExportTarget, StemInfo, StemsExported } from "./contract";
import { audibleStems, fileStem, mixFileName, renderMix, RenderCancelled, type MixSettings, type StemAudio } from "./mixer/exportMix";
import { encodeWav, type WavFormat } from "./mixer/wav";

export interface ExportIo {
  /** Ask where to save; null if the user closed the dialog. */
  begin(suggestedName: string): Promise<ExportTarget | null>;
  /** Send the whole file; must abort the export itself if it fails. */
  write(bytes: Uint8Array, onProgress?: (fraction: number) => void): Promise<ExportDone>;
  abort(): Promise<unknown>;
}

export type ExportStep = "choosing" | "rendering" | "encoding" | "writing";

export interface MixExportRequest {
  stems: readonly StemAudio[];
  settings: MixSettings;
  sampleRate: number;
  format: WavFormat;
  inputPath: string | null;
  onStep?: (step: ExportStep, fraction: number) => void;
  isCancelled?: () => boolean;
}

export type MixExportOutcome =
  | { status: "saved"; path: string; bytes: number; seconds: number; peak: number; gain: number }
  | { status: "dismissed" } // save dialog closed
  | { status: "cancelled" }; // cancelled while rendering

export async function exportMix(req: MixExportRequest, io: ExportIo): Promise<MixExportOutcome> {
  if (audibleStems(req.stems, req.settings.gains).length === 0) {
    throw new Error("Every part is muted or at minimum volume: the mix would be silent.");
  }
  req.onStep?.("choosing", 0);
  const target = await io.begin(mixFileName(req.inputPath, req.settings.speed, req.settings.semitones ?? 0));
  if (!target) return { status: "dismissed" };
  try {
    const channels = await renderMix(req.stems, req.settings, req.sampleRate, {
      onProgress: (f) => req.onStep?.("rendering", f),
      isCancelled: req.isCancelled,
    });
    if (req.isCancelled?.()) throw new RenderCancelled();
    req.onStep?.("encoding", 0);
    const encoded = encodeWav(channels, req.sampleRate, req.format);
    const seconds = channels[0].length / req.sampleRate;
    req.onStep?.("writing", 0);
    if (req.isCancelled?.()) throw new RenderCancelled();
    // io.write cleans up after itself, so it sits outside the abort below.
    const done = await io.write(encoded.bytes, (f) => req.onStep?.("writing", f)).catch((err) => {
      throw new WriteFailed(err);
    });
    return { status: "saved", path: done.path, bytes: done.bytes, seconds, peak: encoded.peak, gain: encoded.gain };
  } catch (err) {
    if (err instanceof WriteFailed) {
      if (req.isCancelled?.()) return { status: "cancelled" };
      throw err.cause;
    }
    await io.abort().catch(() => undefined);
    if (err instanceof RenderCancelled) return { status: "cancelled" };
    throw err;
  }
}

class WriteFailed extends Error {
  constructor(readonly cause: unknown) {
    super("write failed");
  }
}

/**
 * Stems ticked by default in the export dialog: the ones you can hear right now, leaving out the
 * parts the description found nothing in ("not detected"), which would be files of near silence.
 * Falls back to every part that was found, then to every part.
 */
export function defaultStemSelection(stems: readonly StemInfo[], gains: Record<string, number>): string[] {
  const found = stems.filter((s) => s.present);
  const audible = found.filter((s) => (gains[s.name] ?? 1) > 0).map((s) => s.name);
  if (audible.length > 0) return audible;
  return found.length > 0 ? found.map((s) => s.name) : stems.map((s) => s.name);
}

export async function exportSelectedStems(
  stems: readonly StemInfo[],
  selected: readonly string[],
  inputPath: string | null,
  copy: (stems: { name: string; path: string }[], baseName: string) => Promise<StemsExported | null>,
): Promise<StemsExported | null> {
  const chosen = stems.filter((s) => selected.includes(s.name)).map((s) => ({ name: s.name, path: s.path }));
  if (chosen.length === 0) throw new Error("Tick at least one part to export.");
  return copy(chosen, fileStem(inputPath));
}

/** "12.3 MB" / "840 KB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** How much a 16-bit export was turned down, e.g. "2.4 dB"; null if it was not. */
export function attenuationDb(gain: number): string | null {
  if (!(gain > 0) || gain >= 1) return null;
  return `${(-20 * Math.log10(gain)).toFixed(1)} dB`;
}
