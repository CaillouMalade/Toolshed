// The metronome's click, one sound for the track's metronome (audioEngine.ts) and the steady one
// in Utilities (metronome/steady.ts): a short sine ping, under the music rather than over it.

import { formatDb } from "./gains";

/** The click's pitch, length and usual peak level. */
export const METRONOME_HZ = 880; // A5
export const METRONOME_SECONDS = 0.035;
export const METRONOME_LEVEL = 0.22;
/** The metronome's volume slider, in dB from METRONOME_LEVEL: its bottom is off. */
export const METRONOME_MIN_DB = -30;
export const METRONOME_MAX_DB = 12;

/** The click's peak level at `db` on the volume slider (0 at its bottom: silent). */
export function clickLevel(db: number): number {
  return !Number.isFinite(db) || db <= METRONOME_MIN_DB ? 0 : METRONOME_LEVEL * Math.pow(10, Math.min(db, METRONOME_MAX_DB) / 20);
}

/** "+3.0 dB", or "Off" at the volume slider's bottom. */
export function metronomeWords(db: number): string {
  return db <= METRONOME_MIN_DB ? "Off" : formatDb(db);
}

/** One short ping at context time `at` into `out`. */
export function ping(ctx: BaseAudioContext, out: AudioNode, at: number, hz: number, level: number, seconds: number = METRONOME_SECONDS): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.frequency.value = hz;
  const env = ctx.createGain();
  // 2 ms attack (no click of its own), then an exponential fall.
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(level, at + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0005, at + seconds);
  osc.connect(env);
  env.connect(out);
  osc.start(at);
  osc.stop(at + seconds + 0.01);
  osc.onended = () => env.disconnect();
  return osc;
}
