// The tuner's microphone (v0.4.2): opened when the Tuner box is ticked, closed (every track
// stopped, so the system's microphone light goes out, and the audio context closed) when it is
// unticked, when playback starts or when the card goes away. The sound goes to an AnalyserNode
// only, never to the speakers; pitch.ts reads it 30 times a second. Once mains hum has been
// heard on its own (HumWatch), four notches on it go in front of the analyser for the rest of
// the session (proto-tuner, 2026-12-09). While a reference note sounds (reference.ts), and a
// moment after, what the microphone hears is the app's own tone: it is ignored, the reading
// cleared, and the tracker starts afresh (utilities-v2, 2026-12-11). Each block's level also
// lights the signal dot beside the box (themes-polish, 2026-12-12): the tuner shows it hears
// something before any note is clear enough to show.

import { useCallback, useEffect, useRef, useState } from "react";
import { analysisSizes, detectPitch, HOP_SECONDS, HumWatch, mainsNotches, MIN_HZ, PitchTracker, rms, type TunerReading } from "./pitch";

export type TunerStatus = "off" | "starting" | "on" | "denied" | "no-mic" | "failed";

/** How much the microphone hears: 0 nothing (under the tracker's floor), 1 faint, 2 sound, 3 loud. */
export type Signal = 0 | 1 | 2 | 3;

/** The levels (RMS, full scale 1) where the signal dot steps up: about −56, −40 and −22 dBFS. The
 *  first is a little under the level the tracker reads a note at (pitch.ts minRms, 0.002). */
export const SIGNAL_LEVELS = [0.0016, 0.01, 0.08] as const;
/** How long the dot holds a level before it steps down, in seconds: a pluck's quick decay or a
 *  gap between two blocks does not make it flicker. */
export const SIGNAL_HOLD_S = 0.15;

/** The signal step for one block's level. */
export function signalOf(level: number): Signal {
  if (!(level >= SIGNAL_LEVELS[0])) return 0;
  if (level < SIGNAL_LEVELS[1]) return 1;
  if (level < SIGNAL_LEVELS[2]) return 2;
  return 3;
}

/**
 * The signal dot's level from block to block: it rises at once and falls one step at a time, each
 * step held for SIGNAL_HOLD_S, so it reads as a steady light while a string rings.
 */
export class SignalMeter {
  private shown: Signal = 0;
  private since = -Infinity;

  push(level: number, now: number): Signal {
    const raw = signalOf(level);
    if (raw >= this.shown) {
      this.shown = raw;
      this.since = now;
    } else if (now - this.since >= SIGNAL_HOLD_S) {
      this.shown = (this.shown - 1) as Signal;
      this.since = now;
    }
    return this.shown;
  }

  reset(): Signal {
    this.shown = 0;
    this.since = -Infinity;
    return 0;
  }
}

export interface Tuner {
  status: TunerStatus;
  /** What to show; null while nothing clear is heard. */
  reading: TunerReading | null;
  /** How much the microphone hears now (0 while off, or while the reference tone sounds). */
  signal: Signal;
  /** Call from the click itself: the audio context must start inside the user's gesture. */
  start: () => void;
  stop: () => void;
}

/** The status for a getUserMedia failure. */
export function micFailure(error: unknown): TunerStatus {
  const name = typeof error === "object" && error !== null && "name" in error ? String((error as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "no-mic";
  return "failed";
}

/** The raw microphone: the browser's voice processing would flatten a held note. */
export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  video: false,
};

/** What a tuner session needs from the browser (fakes in the tests). */
export interface TunerEnv {
  getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null;
  createContext: () => AudioContext;
  /** Runs `fn` every `ms`; returns the function that stops it. */
  every: (fn: () => void, ms: number) => () => void;
  /** Seconds. */
  now: () => number;
}

export interface TunerSession {
  close: () => void;
}

/**
 * Opens the microphone and reads it until `close`. `onStatus` gets "starting", then "on" or the
 * failure; `onReading` gets each block's reading. Closing at any point, even before the
 * microphone answered, leaves no track running and the context closed. `minHz` is asked on
 * every block (the tuning can change while it listens); so is `muted`, true while the app's own
 * reference tone sounds: then the block is not read and nothing is shown. `onSignal` gets the
 * signal dot's level when it changes (0 while muted, and when the session ends).
 */
export function openTuner(
  env: TunerEnv,
  onStatus: (s: TunerStatus) => void,
  onReading: (r: TunerReading | null) => void,
  minHz: () => number = () => MIN_HZ,
  muted: () => boolean = () => false,
  onSignal: (s: Signal) => void = () => {},
): TunerSession {
  let closed = false;
  let signal: Signal = 0;
  const meter = new SignalMeter();
  const showSignal = (next: Signal) => {
    if (next === signal) return;
    signal = next;
    onSignal(next);
  };
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let stopTimer: (() => void) | null = null;
  const release = () => {
    closed = true;
    showSignal(meter.reset());
    stopTimer?.();
    stopTimer = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (ctx) void ctx.close().catch(() => {});
    ctx = null;
  };
  const fail = (status: TunerStatus) => {
    release();
    onReading(null);
    onStatus(status);
  };
  onStatus("starting");
  if (!env.getUserMedia) {
    fail("failed");
    return { close: release };
  }
  try {
    ctx = env.createContext();
  } catch {
    fail("failed");
    return { close: release };
  }
  const audio = ctx;
  env.getUserMedia(MIC_CONSTRAINTS).then(
    (st) => {
      if (closed) {
        st.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = st;
      const { block, buffer } = analysisSizes(audio.sampleRate);
      const source = audio.createMediaStreamSource(st);
      const analyser = audio.createAnalyser();
      analyser.fftSize = buffer;
      // Silent, but pulled by the destination (WebKit may not run a graph that goes nowhere).
      const silent = audio.createGain();
      silent.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silent);
      silent.connect(audio.destination);
      void audio.resume().catch(() => {});
      const data = new Float32Array(buffer);
      const tracker = new PitchTracker();
      const hum = new HumWatch();
      stopTimer = env.every(() => {
        if (closed) return;
        if (muted()) {
          // The reference tone, not the player: not a note, not hum, not a signal.
          tracker.reset();
          onReading(null);
          showSignal(meter.reset());
          return;
        }
        analyser.getFloatTimeDomainData(data);
        const estimate = detectPitch(data, audio.sampleRate, block, undefined, undefined, minHz());
        const level = rms(data.subarray(buffer - block));
        showSignal(meter.push(level, env.now()));
        const mains = hum.push(estimate, level);
        if (mains) {
          // mic -> notch x4 -> analyser, in place of mic -> analyser.
          const notches = mainsNotches(mains).map(({ hz, q }) => {
            const f = audio.createBiquadFilter();
            f.type = "notch";
            f.frequency.value = hz;
            f.Q.value = q;
            return f;
          });
          source.disconnect(analyser);
          source.connect(notches[0]);
          notches.forEach((f, i) => f.connect(notches[i + 1] ?? analyser));
        }
        onReading(tracker.push(estimate, level, env.now()));
      }, HOP_SECONDS * 1000);
      st.getAudioTracks()[0]?.addEventListener("ended", () => {
        if (!closed) fail("failed");
      });
      onStatus("on");
    },
    (error: unknown) => {
      if (!closed) fail(micFailure(error));
    },
  );
  return { close: release };
}

const browserEnv = (): TunerEnv => ({
  getUserMedia: typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia ? (c) => navigator.mediaDevices.getUserMedia(c) : null,
  createContext: () => new AudioContext(),
  every: (fn, ms) => {
    const id = window.setInterval(fn, ms);
    return () => window.clearInterval(id);
  },
  now: () => performance.now() / 1000,
});

const sameReading = (a: TunerReading | null, b: TunerReading | null) =>
  a === b || (a !== null && b !== null && a.midi === b.midi && a.cents === b.cents && a.inTune === b.inTune && a.held === b.held);

/** `minHz`: the detector's floor for the tuning chosen (tunings.ts). `muted`: the microphone hears
 *  the app's own reference tone (reference.ts), asked on every block. */
export function useTuner(minHz = MIN_HZ, muted: () => boolean = () => false): Tuner {
  const floor = useRef(minHz);
  floor.current = minHz;
  const mute = useRef(muted);
  mute.current = muted;
  const [status, setStatus] = useState<TunerStatus>("off");
  const [reading, setReading] = useState<TunerReading | null>(null);
  const [signal, setSignal] = useState<Signal>(0);
  const session = useRef<TunerSession | null>(null);
  // The session whose news is shown; anything from an older one is ignored.
  const active = useRef<object | null>(null);

  const stop = useCallback(() => {
    active.current = null;
    session.current?.close();
    session.current = null;
    setStatus("off");
    setReading(null);
    setSignal(0);
  }, []);

  const start = useCallback(() => {
    if (active.current) return;
    const token = {};
    active.current = token;
    setReading(null);
    const s = openTuner(
      browserEnv(),
      (next) => {
        if (active.current !== token) return;
        if (next !== "starting" && next !== "on") {
          active.current = null;
          session.current = null;
        }
        setStatus(next);
      },
      (next) => {
        if (active.current === token) setReading((prev) => (sameReading(prev, next) ? prev : next));
      },
      () => floor.current,
      () => mute.current(),
      (next) => {
        if (active.current === token) setSignal(next);
      },
    );
    // A failure before openTuner returned (no microphone API) already cleared the token.
    if (active.current === token) session.current = s;
  }, []);

  useEffect(
    () => () => {
      active.current = null;
      session.current?.close();
    },
    [],
  );
  return { status, reading, signal, start, stop };
}
