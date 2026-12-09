// The desktop's Player (usePlayer.ts) over the phone's native engine (toolshed-player in Rust):
// the same reducer state drives it, and the same Mixer and PlayerBar show it. The sound runs in
// the Rust core, so it goes on with the screen off; the page asks where it is a few times a
// second and moves the playhead smoothly in between.

import { Dispatch, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toAppError } from "../contract";
import { baseName } from "../describe";
import { effectiveGains } from "../mixer/gains";
import { normalizeTogether } from "../mixer/peaks";
import { loopRegion } from "../mixer/practice";
import { PlayheadStore } from "../playhead";
import type { Action, AppState } from "../state";
import type { MixExportOutcome } from "../exportFlow";
import { keepsEngine, type NativeMixRequest, type Player } from "../usePlayer";
import { player as native, type NativeStatus } from "./nativeApi";

const WAVEFORM_BUCKETS = 600;
const POLL_PLAYING_MS = 200;
/** Paused, the lock screen can still start it. */
const POLL_PAUSED_MS = 1000;
const PATH_SEPARATOR = "|";

/** Where the sound is now, from the last answer and the time since (at `speed`, inside the loop). */
export function predictPosition(
  last: { position: number; at: number; playing: boolean },
  now: number,
  speed: number,
  duration: number,
  loop: { start: number; end: number } | null,
): number {
  if (!last.playing) return last.position;
  let p = last.position + ((now - last.at) / 1000) * speed;
  if (loop && last.position < loop.end && p >= loop.end && loop.end > loop.start) {
    p = loop.start + ((p - loop.start) % (loop.end - loop.start));
  }
  return Math.min(Math.max(0, p), duration);
}

/**
 * `usePlayer`'s place on Android (App.tsx picks one for the whole session). `beats`: the track's
 * beat times for the metronome, which the native engine clicks on as the desktop's does.
 * `_countInBeats`: usePlayer's count-in (prototype PROTO_COUNTIN) is the desktop's Web Audio
 * engine; the phone has none, and App never asks for one here (always 0).
 */
export function useNativePlayer(state: AppState, dispatch: Dispatch<Action>, beats: readonly number[] | null = null, _countInBeats = 0): Player {
  // The lock screen and the notification show the track by this name.
  const title = state.inputLabel ?? (state.inputPath ? baseName(state.inputPath) : "Toolshed");
  const playheadRef = useRef<PlayheadStore | null>(null);
  playheadRef.current ??= new PlayheadStore();
  const playhead = playheadRef.current;
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [peaks, setPeaks] = useState<Record<string, Float32Array>>({});
  const [open, setOpen] = useState(false);
  const [hasOriginal, setHasOriginal] = useState(false);
  const last = useRef({ position: 0, at: 0, playing: false });
  const { channels, speed, keepPitch, transpose, loop, metronome, metronomeDb, listen } = state.mixer;
  const region = loopRegion(loop);
  const loopStart = region?.start ?? null;
  const loopEnd = region?.end ?? null;
  const live = useRef({ speed, duration, loop: region });
  live.current = { speed, duration, loop: region };
  // Every mixer setting to the engine at once: a reopened track starts from its defaults.
  const applySettings = useRef<() => Promise<unknown>>(async () => {});
  applySettings.current = () =>
    Promise.all([
      native.setGains(effectiveGains(channels)),
      native.setSpeed(speed, keepPitch),
      native.setSemitones(transpose),
      native.setMetronome(beats ?? [], metronome, metronomeDb),
      native.setListen(listen === "original"),
      native.setLoop(loopStart, loopEnd),
    ]);

  const take = useCallback(
    (s: NativeStatus | null) => {
      if (!s) return;
      last.current = { position: s.position_s, at: performance.now(), playing: s.playing };
      setPlaying(s.playing);
      playhead.set(s.position_s);
    },
    [playhead],
  );

  // Open the parts when a run finishes or a track comes from the library.
  const result = state.result;
  const runDir = state.runDir;
  const loading = state.phase === "loading_audio";
  // The files the player has open, to see a change of parts (the Fix menu) swap them.
  const partsKey = result ? result.stems.map((s) => s.path).join(PATH_SEPARATOR) : "";
  const openedParts = useRef("");
  useEffect(() => {
    if (!loading || !result || !runDir) return;
    let cancelled = false;
    const parts = result.stems.map((s) => s.path).join(PATH_SEPARATOR);
    native.open(runDir, WAVEFORM_BUCKETS, title).then(
      (opened) => {
        if (cancelled) return;
        openedParts.current = parts;
        const raw: Record<string, Float32Array> = {};
        for (const stem of result.stems) raw[stem.name] = Float32Array.from(opened.peaks[stem.name] ?? new Array(WAVEFORM_BUCKETS).fill(0));
        setPeaks(normalizeTogether(raw));
        setDuration(opened.duration_s);
        setHasOriginal(opened.original);
        last.current = { position: 0, at: performance.now(), playing: false };
        playhead.set(0);
        setPlaying(false);
        setOpen(true);
        dispatch({ type: "audio_loaded" });
      },
      (err) => {
        if (cancelled) return;
        const e = toAppError(err);
        dispatch({ type: "audio_failed", error: { ...e, message: `Could not load the parts for playback: ${e.message}` } });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [loading, result, runDir, dispatch, playhead, title]);

  // A change of parts (the Fix menu) wrote new files: the player opens them where it was, as
  // it was (playing or not, with the mixer's settings), as the desktop swaps them in.
  useEffect(() => {
    if (!open || loading || !result || !runDir || !openedParts.current || partsKey === openedParts.current) return;
    openedParts.current = partsKey;
    const at = playhead.get();
    const wasPlaying = last.current.playing;
    const stems = result.stems;
    native.open(runDir, WAVEFORM_BUCKETS, title).then(
      async (opened) => {
        const raw: Record<string, Float32Array> = {};
        for (const stem of stems) raw[stem.name] = Float32Array.from(opened.peaks[stem.name] ?? new Array(WAVEFORM_BUCKETS).fill(0));
        setPeaks(normalizeTogether(raw));
        setDuration(opened.duration_s);
        setHasOriginal(opened.original);
        await applySettings.current();
        await native.seek(at);
        if (wasPlaying) await native.play();
        take(await native.status());
      },
      (err) => {
        const e = toAppError(err);
        dispatch({ type: "audio_failed", error: { ...e, message: `Could not load the parts for playback: ${e.message}` } });
      },
    );
  }, [open, loading, result, runDir, partsKey, playhead, title, take, dispatch]);

  // Leaving the mixer (the library, a new separation, an error) closes the track.
  const hasMixer = keepsEngine(state.phase);
  useEffect(() => {
    if (hasMixer || loading || !open) return;
    setOpen(false);
    setPlaying(false);
    setPeaks({});
    playhead.set(0);
    void native.close();
  }, [hasMixer, loading, open, playhead]);

  // The mixer's state to the engine.
  useEffect(() => {
    if (open) void native.setGains(effectiveGains(channels));
  }, [channels, open]);
  useEffect(() => {
    if (open) void native.setSpeed(speed, keepPitch);
  }, [speed, keepPitch, open]);
  useEffect(() => {
    if (open) void native.setSemitones(transpose);
  }, [transpose, open]);
  useEffect(() => {
    if (open) void native.setMetronome(beats ?? [], metronome, metronomeDb);
  }, [beats, metronome, metronomeDb, open]);
  // The A/B: the original, or the parts at full volume for a run that kept none.
  useEffect(() => {
    if (open) void native.setListen(listen === "original");
  }, [listen, open]);
  useEffect(() => {
    if (!open) return;
    void native.setLoop(loopStart, loopEnd).then(() => native.status().then(take));
  }, [loopStart, loopEnd, open, take]);

  // Where the sound is: asked a few times a second (the lock screen can play and pause too).
  useEffect(() => {
    if (!open) return;
    let stop = false;
    let timer = 0;
    const ask = () => {
      native.status().then(
        (s) => {
          if (stop) return;
          take(s);
          timer = window.setTimeout(ask, s?.playing ? POLL_PLAYING_MS : POLL_PAUSED_MS);
        },
        () => {
          if (!stop) timer = window.setTimeout(ask, POLL_PAUSED_MS);
        },
      );
    };
    ask();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [open, take]);

  // Between answers, the playhead moves on every frame.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const frame = () => {
      const { speed: s, duration: d, loop: l } = live.current;
      playhead.set(predictPosition(last.current, performance.now(), s, d, l));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, playhead]);

  const toggle = useCallback(() => {
    if (!open) return;
    if (last.current.playing) {
      last.current = { ...last.current, position: playhead.get(), playing: false };
      setPlaying(false);
      void native.pause().then(() => native.status().then(take));
    } else {
      last.current = { position: playhead.get(), at: performance.now(), playing: true };
      setPlaying(true);
      void native.play().then(() => native.status().then(take));
    }
  }, [open, playhead, take]);

  const seek = useCallback(
    (seconds: number) => {
      if (!open) return;
      const t = Math.min(Math.max(0, seconds), live.current.duration);
      // Going outside the loop means "play from there": the loop turns off, its points stay.
      const l = live.current.loop;
      if (l && (t < l.start || t >= l.end)) dispatch({ type: "loop_off" });
      last.current = { ...last.current, position: t, at: performance.now() };
      playhead.set(t);
      void native.seek(t);
    },
    [open, dispatch, playhead],
  );

  // Practice memory: the track reopens where it was left, paused, as the desktop's restoreAt
  // (usePlayer.ts) does: not while it plays, and without turning a kept loop off.
  const restore = useCallback(
    (seconds: number) => {
      if (!open || last.current.playing || !Number.isFinite(seconds) || seconds <= 0) return;
      const t = Math.min(seconds, Math.max(0, live.current.duration - 0.05));
      last.current = { ...last.current, position: t, at: performance.now() };
      playhead.set(t);
      void native.seek(t);
    },
    [open, playhead],
  );

  const skip = useCallback(
    (delta: number) => seek(Math.min(Math.max(0, playhead.get() + delta), Math.max(0, live.current.duration - 0.05))),
    [seek, playhead],
  );

  const stop = useCallback(() => {
    if (!open) return;
    const start = live.current.loop?.start ?? 0;
    last.current = { position: start, at: performance.now(), playing: false };
    setPlaying(false);
    playhead.set(start);
    void native.pause().then(() => native.seek(start));
  }, [open, playhead]);

  const audioForExport = useCallback(async () => null, []);

  // The export renders in the native player (the page has no decoded parts) and saves through
  // Android's save dialog: the dialog first, as on the desktop, so closing it costs nothing.
  const saveMix = useCallback(async (req: NativeMixRequest): Promise<MixExportOutcome> => {
    const { gains, speed: s, keepPitch: kp, semitones } = req.settings;
    req.onStep("choosing", 0);
    const saved = await native.exportMix(
      { gains, speed: s, keepPitch: kp, semitones: semitones ?? 0, format: req.format, suggestedName: req.suggestedName },
      (p) => req.onStep(p.step, p.fraction),
    );
    return saved ? { status: "saved", ...saved } : { status: "dismissed" };
  }, []);
  const cancelSaveMix = useCallback(() => void native.cancelExport(), []);

  return useMemo(
    () => ({
      playing,
      duration,
      peaks,
      pitchCorrectionAvailable: true,
      hasOriginal,
      loaded: open ? (result?.stems.length ?? 0) : 0,
      playhead,
      cue: playhead,
      toggle,
      seek,
      skip,
      stop,
      restore,
      audioForExport,
      saveMix,
      cancelSaveMix,
    }),
    [playing, duration, peaks, hasOriginal, open, result, playhead, toggle, seek, skip, stop, restore, audioForExport, saveMix, cancelSaveMix],
  );
}
