// The steady metronome in the Utilities card: clicks at a set tempo, with no song loaded or over
// one, the first beat of each bar accented. The click is the track metronome's (mixer/click.ts);
// the accent is the same ping a fifth higher and 3 dB louder. One instance for the whole window,
// on its own AudioContext. It clicks only while its controls are on screen (the Utilities panel,
// which stays open over any screen): when they go, the panel closed, it stops, so it never clicks
// with no Stop in sight. Its settings are kept in the webview's storage like the other
// preferences.

import { useSyncExternalStore } from "react";
import { clickLevel, METRONOME_HZ, METRONOME_MAX_DB, METRONOME_MIN_DB, ping } from "../mixer/click";

export const BPM_RANGE = { min: 30, max: 250 } as const;
export const BEATS_RANGE = { min: 2, max: 7 } as const;
/** The first beat of the bar: a fifth over the click, and 3 dB louder. */
export const ACCENT_HZ = METRONOME_HZ * 1.5;
export const ACCENT_GAIN = Math.SQRT2;
/** Clicks are put on the audio clock this far ahead; the timer that does it runs this often. */
const LOOKAHEAD_S = 0.2;
const PUMP_MS = 50;
/** Taps further apart than this start a new count. */
export const TAP_RESET_MS = 2000;
/** The tempo from taps is the average of this many latest gaps. */
const TAP_GAPS = 4;

export interface SteadySettings {
  bpm: number;
  beats: number;
  /** The volume in dB from the click's usual level (METRONOME_MIN_DB and below: silent). */
  db: number;
}

export const STEADY_DEFAULTS: SteadySettings = { bpm: 100, beats: 4, db: 0 };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function clampBpm(bpm: number): number {
  return Number.isFinite(bpm) ? Math.round(clamp(bpm, BPM_RANGE.min, BPM_RANGE.max)) : STEADY_DEFAULTS.bpm;
}

export function clampBeats(beats: number): number {
  return Number.isFinite(beats) ? Math.round(clamp(beats, BEATS_RANGE.min, BEATS_RANGE.max)) : STEADY_DEFAULTS.beats;
}

export function clampSteadyDb(db: number): number {
  return Number.isFinite(db) ? Math.round(clamp(db, METRONOME_MIN_DB, METRONOME_MAX_DB)) : STEADY_DEFAULTS.db;
}

/** Any partial or broken value made whole and in range. */
export function cleanSettings(v: unknown): SteadySettings {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof SteadySettings, unknown>>;
  const num = (x: unknown, d: number) => (typeof x === "number" ? x : d);
  return {
    bpm: clampBpm(num(o.bpm, STEADY_DEFAULTS.bpm)),
    beats: clampBeats(num(o.beats, STEADY_DEFAULTS.beats)),
    db: clampSteadyDb(num(o.db, STEADY_DEFAULTS.db)),
  };
}

const KEY = "musicEncoder.steadyMetronome";

export function readSteady(): SteadySettings {
  try {
    const raw = window.localStorage.getItem(KEY);
    return cleanSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...STEADY_DEFAULTS };
  }
}

export function writeSteady(s: SteadySettings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Not kept: the setting lasts until the app is closed.
  }
}

/** The taps to keep after a tap at `now` (ms): a long pause starts a new count. */
export function addTap(taps: readonly number[], now: number): number[] {
  const last = taps[taps.length - 1];
  if (last === undefined || now - last > TAP_RESET_MS || now <= last) return [now];
  return [...taps, now].slice(-(TAP_GAPS + 1));
}

/** The tempo the taps give (the average gap), in range, or null before the second tap. */
export function tapBpm(taps: readonly number[]): number | null {
  if (taps.length < 2) return null;
  const gap = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
  return gap > 0 ? clampBpm(60000 / gap) : null;
}

/** A click to schedule: its context time and its place in the bar (0: the accented first beat). */
export interface Beat {
  at: number;
  beat: number;
}

/**
 * The beats from `next` (context time, bar position `beat`) up to `until`, a beat every 60/bpm s;
 * beats the timer was too late for (before `now`) are skipped, keeping the grid. Returns them and
 * where the next one falls.
 */
export function beatsUntil(next: number, beat: number, now: number, until: number, bpm: number, beats: number): { clicks: Beat[]; next: number; beat: number } {
  const step = 60 / bpm;
  const clicks: Beat[] = [];
  while (next < until) {
    if (next >= now) clicks.push({ at: next, beat });
    next += step;
    beat = (beat + 1) % beats;
  }
  return { clicks, next, beat };
}

export interface SteadySnapshot extends SteadySettings {
  running: boolean;
}

interface Scheduled {
  osc: OscillatorNode;
  at: number;
  beat: number;
}

type Timers = {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
};

export class SteadyMetronome {
  private ctx: AudioContext | null = null;
  private settings: SteadySettings;
  private running = false;
  private snapshot: SteadySnapshot;
  private listeners = new Set<() => void>();
  private timer: unknown = null;
  private scheduled: Scheduled[] = [];
  private nextAt = 0;
  private nextBeat = 0;
  /** Controls on screen (attach), and the check that stops it once none is left. */
  private shown = 0;

  constructor(
    private readonly createContext: () => AudioContext = () => new AudioContext({ latencyHint: "interactive" }),
    settings: SteadySettings = STEADY_DEFAULTS,
    private readonly save: (s: SteadySettings) => void = writeSteady,
    private readonly timers: Timers = { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>) },
  ) {
    this.settings = cleanSettings(settings);
    this.snapshot = { ...this.settings, running: false };
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): SteadySnapshot => this.snapshot;

  private changed(): void {
    this.snapshot = { ...this.settings, running: this.running };
    for (const fn of this.listeners) fn();
  }

  /** Start clicking, the first beat of a bar first, a moment from now. */
  start(): void {
    if (this.running) return;
    let ctx: AudioContext;
    try {
      ctx = this.ctx ??= this.createContext();
    } catch {
      return; // No audio output: nothing to click on.
    }
    void ctx.resume?.()?.catch?.(() => {});
    this.running = true;
    this.nextAt = ctx.currentTime + 0.05;
    this.nextBeat = 0;
    this.timer = this.timers.setInterval(() => this.pump(), PUMP_MS);
    this.pump();
    this.changed();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer !== null) this.timers.clearInterval(this.timer);
    this.timer = null;
    this.cancelFrom(-Infinity);
    this.changed();
  }

  /**
   * The app went out of sight (Android: the home screen, another app, the screen off): stop, and
   * let the audio output go until the next start (start resumes the context).
   */
  sleep(): void {
    this.stop();
    void this.ctx?.suspend?.()?.catch?.(() => {});
  }

  /**
   * A control is on screen; the function returned says it went. When none is left a moment later
   * (one screen's card swapped for another's in the same render is not a gap), it stops.
   */
  attach(): () => void {
    this.shown++;
    let gone = false;
    return () => {
      if (gone) return;
      gone = true;
      this.shown--;
      setTimeout(() => {
        if (this.shown === 0) this.stop();
      }, 0);
    };
  }

  toggle(): void {
    if (this.running) this.stop();
    else this.start();
  }

  /** Change the tempo, the bar or the volume; while running, from the next beat on. */
  set(change: Partial<SteadySettings>): void {
    const next = cleanSettings({ ...this.settings, ...change });
    if (next.bpm === this.settings.bpm && next.beats === this.settings.beats && next.db === this.settings.db) return;
    this.settings = next;
    this.save(next);
    if (this.running && this.ctx) {
      // The clicks still to come were for the old settings: put them again, one beat after the
      // last one already heard, the bar counting on.
      const now = this.ctx.currentTime;
      const heard = this.cancelFrom(now);
      if (heard) {
        // On the new grid from that beat; a beat already past is not played late.
        const step = 60 / next.bpm;
        let at = heard.at + step;
        if (at < now) at += Math.ceil((now - at) / step) * step;
        this.nextAt = at;
        this.nextBeat = (heard.beat + 1) % next.beats;
      } else this.nextBeat %= next.beats;
      this.pump();
    }
    this.changed();
  }

  /** Silence the clicks at or after `from`; the last one kept, if any. */
  private cancelFrom(from: number): Scheduled | null {
    const kept: Scheduled[] = [];
    for (const s of this.scheduled) {
      if (s.at >= from) {
        try {
          s.osc.stop();
        } catch {
          // Already over.
        }
      } else kept.push(s);
    }
    this.scheduled = kept;
    return kept[kept.length - 1] ?? null;
  }

  private pump(): void {
    const ctx = this.ctx;
    if (!this.running || !ctx) return;
    const now = ctx.currentTime;
    this.scheduled = this.scheduled.filter((s) => s.at > now - 1);
    const { clicks, next, beat } = beatsUntil(this.nextAt, this.nextBeat, now, now + LOOKAHEAD_S, this.settings.bpm, this.settings.beats);
    const level = clickLevel(this.settings.db);
    if (level > 0)
      for (const c of clicks) {
        const accent = c.beat === 0;
        this.scheduled.push({ osc: ping(ctx, ctx.destination, c.at, accent ? ACCENT_HZ : METRONOME_HZ, accent ? level * ACCENT_GAIN : level), at: c.at, beat: c.beat });
      }
    this.nextAt = next;
    this.nextBeat = beat;
  }
}

/** The window's steady metronome, made on first use (its AudioContext on first start). */
let shared: SteadyMetronome | null = null;
export function steadyMetronome(): SteadyMetronome {
  return (shared ??= new SteadyMetronome(undefined, readSteady()));
}

export function useSteady(): SteadySnapshot {
  const m = steadyMetronome();
  return useSyncExternalStore(m.subscribe, m.getSnapshot, m.getSnapshot);
}
