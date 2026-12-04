// Bridges the reducer state and the imperative AudioEngine: loads stems when a
// run finishes, pushes mixer changes to the audio graph, and exposes the
// transport (play/pause/seek) plus a playhead updated once per frame.

import { Dispatch, useCallback, useEffect, useRef, useState } from "react";
import { readStem } from "./api";
import { toAppError } from "./contract";
import { AudioEngine } from "./mixer/audioEngine";
import type { StemAudio } from "./mixer/exportMix";
import { effectiveGains } from "./mixer/gains";
import { computePeaks, normalizePeaks } from "./mixer/peaks";
import type { Action, AppState } from "./state";

const WAVEFORM_BUCKETS = 600;

export interface Player {
  playing: boolean;
  position: number;
  duration: number;
  peaks: Record<string, Float32Array>;
  pitchCorrectionAvailable: boolean;
  /** Stems decoded so far while loading (for the loading message). */
  loaded: number;
  toggle: () => void;
  seek: (seconds: number) => void;
  stop: () => void;
  /** Decoded stems and their sample rate, for the offline export; null until the mixer is ready. */
  audioForExport: () => { stems: StemAudio[]; sampleRate: number } | null;
}

export function usePlayer(state: AppState, dispatch: Dispatch<Action>): Player {
  const engineRef = useRef<AudioEngine | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [peaks, setPeaks] = useState<Record<string, Float32Array>>({});
  const [pitchOk, setPitchOk] = useState(true);
  const [loaded, setLoaded] = useState(0);

  // Load stems once the engine result arrives; tear down when leaving the mixer.
  const result = state.result;
  const loading = state.phase === "loading_audio";
  useEffect(() => {
    if (!loading || !result) return;
    let cancelled = false;
    let engine: AudioEngine | null = null;
    (async () => {
      try {
        engine = await AudioEngine.create(result.audio.sample_rate);
        if (cancelled) return;
        const newPeaks: Record<string, Float32Array> = {};
        let count = 0;
        // Sequential: keeps peak memory to one undecoded file at a time.
        for (const stem of result.stems) {
          const bytes = await readStem(stem.path);
          if (cancelled) return;
          const buffer = await engine.addStem(stem.name, bytes);
          const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
          newPeaks[stem.name] = normalizePeaks(computePeaks(channels, WAVEFORM_BUCKETS));
          setLoaded(++count);
        }
        if (cancelled) return;
        engineRef.current = engine;
        if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__musicEncoderEngine = engine;
        setPeaks(newPeaks);
        setDuration(engine.duration);
        setPosition(0);
        setPitchOk(engine.pitchCorrectionAvailable);
        dispatch({ type: "audio_loaded" });
      } catch (err) {
        if (!cancelled) {
          const e = toAppError(err);
          dispatch({ type: "audio_failed", error: { ...e, message: `Could not load the stems for playback: ${e.message}` } });
        }
      }
    })();
    return () => {
      cancelled = true;
      if (engine && engineRef.current !== engine) void engine.dispose();
    };
  }, [loading, result, dispatch]);

  // Dispose the engine when the mixer goes away (new track, reset, error).
  const hasMixer = state.phase === "ready";
  useEffect(() => {
    if (hasMixer) return;
    const engine = engineRef.current;
    if (engine && state.phase !== "loading_audio") {
      engineRef.current = null;
      void engine.dispose();
      setPlaying(false);
      setPosition(0);
      setPeaks({});
      setLoaded(0);
    }
  }, [hasMixer, state.phase]);

  // Mixer state -> audio graph.
  const { channels, speed, keepPitch } = state.mixer;
  useEffect(() => {
    engineRef.current?.setGains(effectiveGains(channels));
  }, [channels, hasMixer]);
  useEffect(() => {
    engineRef.current?.setRate(speed);
  }, [speed, hasMixer]);
  useEffect(() => {
    engineRef.current?.setKeepPitch(keepPitch);
  }, [keepPitch, hasMixer]);

  // Playhead: one update per animation frame while playing.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const frame = () => {
      const engine = engineRef.current;
      if (!engine) return;
      if (engine.tick()) setPlaying(false);
      setPosition(engine.position);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const toggle = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.playing) {
      engine.pause();
      setPlaying(false);
      setPosition(engine.position);
    } else {
      void engine.play().then(() => setPlaying(engine.playing));
    }
  }, []);

  const seek = useCallback((seconds: number) => {
    const engine = engineRef.current;
    if (!engine) return;
    void engine.seek(seconds).then(() => setPosition(engine.position));
    setPosition(seconds);
  }, []);

  const stop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.pause();
    void engine.seek(0);
    setPlaying(false);
    setPosition(0);
  }, []);

  const audioForExport = useCallback(() => {
    const engine = engineRef.current;
    return engine ? { stems: engine.stemAudio(), sampleRate: engine.sampleRate } : null;
  }, []);

  return { playing, position, duration, peaks, pitchCorrectionAvailable: pitchOk, loaded, toggle, seek, stop, audioForExport };
}
