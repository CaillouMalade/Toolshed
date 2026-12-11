// Reference notes for the tuner (utilities-v2, 2026-12-11): a click on a note plays its pitch, a
// soft plucked tone of a few harmonics that dies away over about two seconds. A = 440 Hz, the
// same reference the tuner reads against (pitch.ts, A4_HZ). A second click on the same note, or
// a click on another, stops it or replaces it; the panel closing, the track starting or the app
// going out of sight stops it too.
//
// The pitch is exact: each harmonic is an OscillatorNode at n times the note's frequency, none
// stretched. Every start and stop is a ramp of the gain (8 ms in, 40 ms out), never a jump, so
// nothing clicks.
//
// The microphone must not take the tone for the player's string: while a tone sounds, and for
// GUARD_MS after it ended (the room, and the analyser's own 93 ms of past sound), `sounding()`
// is true and the tuner ignores what it hears (useTuner.ts).

import { useSyncExternalStore } from "react";
import { A4_HZ } from "./pitch.ts";

/** How long a tone lasts, in seconds, from the click to silence. */
export const TONE_SECONDS = 2.2;
/** The peak level of the whole tone (all its harmonics), well under full scale. */
export const TONE_LEVEL = 0.24;
/** Fade in and fade out, in seconds. */
export const ATTACK_SECONDS = 0.008;
export const RELEASE_SECONDS = 0.04;
/** After a tone, how long the tuner still ignores the microphone. */
export const GUARD_MS = 300;
/** The highest harmonic played: above it a laptop's speaker adds nothing but hiss. */
const MAX_PARTIAL_HZ = 6000;

export function referenceHz(midi: number, a4 = A4_HZ): number {
  return a4 * 2 ** ((midi - 69) / 12);
}

export interface Harmonic {
  hz: number;
  /** Its share of the tone's level (all of them add up to 1). */
  level: number;
  /** What is left of it at the end of the tone, against its start (higher ones die sooner). */
  end: number;
}

/**
 * The harmonics of a note: more of them for a low note, whose fundamental a small speaker barely
 * plays (a bass's E1 is heard through its 2nd to 6th), fewer for a high one. Levels fall as
 * 1/n^1.4, a string plucked away from its end; each harmonic dies faster than the one below.
 */
export function referencePartials(midi: number, a4 = A4_HZ): Harmonic[] {
  const f = referenceHz(midi, a4);
  const count = f < 110 ? 7 : f < 260 ? 5 : 4;
  const out: { hz: number; raw: number; end: number }[] = [];
  for (let n = 1; n <= count && n * f <= MAX_PARTIAL_HZ; n++) out.push({ hz: n * f, raw: 1 / n ** 1.4, end: 0.06 / n });
  const sum = out.reduce((s, p) => s + p.raw, 0);
  return out.map(({ hz, raw, end }) => ({ hz, level: raw / sum, end }));
}

/** The 12 notes of an octave as MIDI numbers, C first (octave 4: C4 = 60 to B4 = 71). */
export function chromaticOctave(octave: number): number[] {
  const c = (octave + 1) * 12;
  return Array.from({ length: 12 }, (_, i) => c + i);
}

/** The octaves the chromatic row offers: a 5-string bass's B0 is under 1, a guitar's 24th fret over 5. */
export const OCTAVES = [1, 2, 3, 4, 5, 6] as const;
export const DEFAULT_OCTAVE = 4;

const OCTAVE_KEY = "musicEncoder.tunerOctave";

export function readOctave(): number {
  try {
    const v = Number(window.localStorage.getItem(OCTAVE_KEY));
    return (OCTAVES as readonly number[]).includes(v) ? v : DEFAULT_OCTAVE;
  } catch {
    return DEFAULT_OCTAVE;
  }
}

export function writeOctave(octave: number): void {
  try {
    window.localStorage.setItem(OCTAVE_KEY, String(octave));
  } catch {
    // Not kept: the choice lasts until the app is closed.
  }
}

interface Voice {
  midi: number;
  oscillators: OscillatorNode[];
  /** After the tone's own envelope: ramps to 0 when the tone is stopped early. */
  out: GainNode;
}

/**
 * Schedules one tone on `ctx` into `destination` from `t0`: its oscillators and gains, all of
 * them ended by `t0 + TONE_SECONDS`. Returns the nodes, to stop it early. An OfflineAudioContext
 * does too, which is how the browser check renders a tone to measure it.
 */
export function scheduleTone(ctx: BaseAudioContext, destination: AudioNode, midi: number, t0: number, a4 = A4_HZ): Omit<Voice, "midi"> {
  const end = t0 + TONE_SECONDS;
  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(destination);
  // The tone's envelope: a short rise, a long exponential fall, then the last of it to silence.
  const env = ctx.createGain();
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(TONE_LEVEL, t0 + ATTACK_SECONDS);
  env.gain.exponentialRampToValueAtTime(TONE_LEVEL * 0.04, end - 0.15);
  env.gain.linearRampToValueAtTime(0, end);
  env.connect(out);
  const oscillators = referencePartials(midi, a4).map((p) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = p.hz;
    const g = ctx.createGain();
    g.gain.setValueAtTime(p.level, t0);
    g.gain.exponentialRampToValueAtTime(p.level * p.end, end);
    osc.connect(g);
    g.connect(env);
    osc.start(t0);
    osc.stop(end + 0.02);
    return osc;
  });
  return { oscillators, out };
}

/** What the player needs from the browser (a fake in the tests). */
export interface ReferenceEnv {
  createContext: () => AudioContext;
  /** Milliseconds, the same clock as `sounding`'s callers. */
  now: () => number;
}

const browserEnv: ReferenceEnv = {
  createContext: () => new AudioContext(),
  now: () => performance.now(),
};

/** One player for the whole app: one tone at a time. */
export class ReferencePlayer {
  private ctx: AudioContext | null = null;
  private voice: Voice | null = null;
  private quietUntil = -Infinity;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly env: ReferenceEnv = browserEnv) {}

  /** The note sounding now, or null. */
  playing = (): number | null => this.voice?.midi ?? null;

  /** A tone sounds, or ended less than GUARD_MS ago: what the microphone hears is not the player. */
  sounding(): boolean {
    return this.voice !== null || this.env.now() < this.quietUntil;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private changed(): void {
    for (const l of [...this.listeners]) l();
  }

  /** The click on a note: plays it, or stops it when it is the one sounding. Call from the click
   *  itself: the audio context must start inside the user's gesture. */
  toggle(midi: number): void {
    if (this.voice?.midi === midi) this.stop();
    else this.play(midi);
  }

  play(midi: number): void {
    let ctx = this.ctx;
    if (!ctx) {
      try {
        ctx = this.ctx = this.env.createContext();
      } catch {
        return; // No Web Audio: nothing plays, nothing breaks.
      }
    }
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    this.release(ctx.currentTime);
    const nodes = scheduleTone(ctx, ctx.destination, midi, ctx.currentTime + 0.005);
    const voice: Voice = { midi, ...nodes };
    this.voice = voice;
    // The lowest harmonic ends last: then the tone is over.
    nodes.oscillators[0].onended = () => {
      if (this.voice !== voice) return;
      this.voice = null;
      this.quietUntil = this.env.now() + GUARD_MS;
      this.changed();
    };
    this.changed();
  }

  /** Stops the tone sounding, with a short fade; nothing when none is. */
  stop(): void {
    if (!this.voice || !this.ctx) return;
    this.release(this.ctx.currentTime);
    this.changed();
  }

  /** Out of sight (the app in the background): stop, and let the audio output go. */
  sleep(): void {
    this.stop();
    if (this.ctx && this.ctx.state === "running") void this.ctx.suspend().catch(() => {});
  }

  /** Fades the current voice out from `t` (no click) and forgets it. */
  private release(t: number): void {
    const v = this.voice;
    if (!v) return;
    this.voice = null;
    v.oscillators[0].onended = null;
    v.out.gain.cancelScheduledValues(t);
    v.out.gain.setValueAtTime(v.out.gain.value, t);
    v.out.gain.linearRampToValueAtTime(0, t + RELEASE_SECONDS);
    for (const o of v.oscillators) {
      try {
        o.stop(t + RELEASE_SECONDS + 0.01);
      } catch {
        // Already stopped.
      }
    }
    this.quietUntil = this.env.now() + RELEASE_SECONDS * 1000 + GUARD_MS;
  }
}

let shared: ReferencePlayer | null = null;

/** The app's one reference player, made on first use. */
export function referencePlayer(): ReferencePlayer {
  shared ??= new ReferencePlayer();
  return shared;
}

/** The note sounding now (or null), re-rendering when it changes. */
export function useReferenceNote(player: ReferencePlayer = referencePlayer()): number | null {
  return useSyncExternalStore(player.subscribe, player.playing, () => null);
}
