// Bridges the reducer state and the imperative AudioEngine: loads stems when a
// run finishes, pushes mixer changes to the audio graph, and exposes the
// transport (play/pause/seek) plus a playhead updated once per frame.

import { Dispatch, useCallback, useEffect, useRef, useState } from "react";
import { readStem } from "./api";
import { toAppError } from "./contract";
import { AudioEngine } from "./mixer/audioEngine";
import type { StemAudio } from "./mixer/exportMix";
import { effectiveGains } from "./mixer/gains";
import { computePeaks, normalizeTogether } from "./mixer/peaks";
import { countInBeatSeconds, loopRegion } from "./mixer/practice";
import type { Action, AppState } from "./state";
import { TEST_HOOKS } from "./testHooks";

const WAVEFORM_BUCKETS = 600;

export interface Player {
  playing: boolean;
  position: number;
  duration: number;
  peaks: Record<string, Float32Array>;
  pitchCorrectionAvailable: boolean;
  /** The run kept its original track, so the A/B plays the real thing (else the parts at full volume). */
  hasOriginal: boolean;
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
  const [hasOriginal, setHasOriginal] = useState(false);
  /** The file each part was loaded from: after a change to the parts, only new files are read. */
  const loadedPaths = useRef<Record<string, string>>({});
  /** Each part's peaks before scaling: the parts are drawn on one scale, which a changed part can move. */
  const rawPeaks = useRef<Record<string, Float32Array>>({});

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
          newPeaks[stem.name] = computePeaks(channels, WAVEFORM_BUCKETS);
          setLoaded(++count);
        }
        if (cancelled) return;
        // The original, for the A/B. Optional: without it the A/B plays the parts at full volume.
        let original = false;
        if (result.mix?.path) {
          try {
            await engine.setOriginal(await readStem(result.mix.path));
            original = true;
          } catch (err) {
            console.warn("The original track could not be loaded; the A/B will use the parts:", err);
          }
        }
        if (cancelled) return;
        loadedPaths.current = Object.fromEntries(result.stems.map((s) => [s.name, s.path]));
        setHasOriginal(original);
        engineRef.current = engine;
        if (TEST_HOOKS) (window as unknown as Record<string, unknown>).__musicEncoderEngine = engine;
        rawPeaks.current = newPeaks;
        setPeaks(normalizeTogether(newPeaks));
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
      rawPeaks.current = {};
      setLoaded(0);
      setHasOriginal(false);
      loadedPaths.current = {};
    }
  }, [hasMixer, state.phase]);

  // The parts changed (rework): read the files that are new, drop parts that are gone, and swap
  // them in without stopping playback.
  useEffect(() => {
    const engine = engineRef.current;
    if (!hasMixer || !engine || !result) return;
    const before = loadedPaths.current;
    const changed = result.stems.filter((s) => before[s.name] !== s.path);
    const removed = Object.keys(before).filter((name) => !result.stems.some((s) => s.name === name));
    if (changed.length === 0 && removed.length === 0) return;
    loadedPaths.current = Object.fromEntries(result.stems.map((s) => [s.name, s.path]));
    let cancelled = false;
    (async () => {
      try {
        const files = [];
        for (const stem of changed) files.push({ name: stem.name, bytes: await readStem(stem.path) });
        if (cancelled) return;
        const decoded = await engine.swapStems(files, removed);
        const next: Record<string, Float32Array> = {};
        for (const stem of result.stems) {
          const buffer = decoded[stem.name];
          const kept = rawPeaks.current[stem.name];
          if (buffer) next[stem.name] = computePeaks(Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)), WAVEFORM_BUCKETS);
          else if (kept) next[stem.name] = kept;
        }
        rawPeaks.current = next;
        setPeaks(normalizeTogether(next));
        setPosition(engine.position);
        setPlaying(engine.playing);
      } catch (err) {
        console.error("Could not load the changed parts:", err);
        if (!cancelled) {
          // The mixer still plays the parts it had; say so rather than pretend.
          loadedPaths.current = before;
          dispatch({ type: "audio_failed", error: { ...toAppError(err), message: `Could not load the changed parts: ${toAppError(err).message}` } });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [result, hasMixer, dispatch]);

  // Mixer state -> audio graph.
  const { channels, speed, keepPitch, transpose, loop, countIn, listen } = state.mixer;
  const tempo = result?.description.tempo_bpm ?? null;
  useEffect(() => {
    engineRef.current?.setGains(effectiveGains(channels));
  }, [channels, hasMixer]);
  useEffect(() => {
    engineRef.current?.setRate(speed);
  }, [speed, hasMixer]);
  useEffect(() => {
    engineRef.current?.setListenOriginal(listen === "original");
  }, [listen, hasMixer]);
  useEffect(() => {
    engineRef.current?.setKeepPitch(keepPitch);
  }, [keepPitch, hasMixer]);
  useEffect(() => {
    engineRef.current?.setSemitones(transpose);
  }, [transpose, hasMixer]);
  useEffect(() => {
    // The beat at 1.00x: the engine divides by the speed in force when play is pressed.
    engineRef.current?.setCountIn(countIn ? countInBeatSeconds(tempo, 1) : null);
  }, [countIn, tempo, hasMixer]);
  const region = loopRegion(loop);
  const loopStart = region?.start ?? null;
  const loopEnd = region?.end ?? null;
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setLoop(loopStart !== null && loopEnd !== null ? { start: loopStart, end: loopEnd } : null);
    // A loop set or changed while paused moves the playhead into it, where play will start.
    setPosition(engine.position);
  }, [loopStart, loopEnd, hasMixer]);

  // Playhead: one update per animation frame while playing.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const frame = () => {
      const engine = engineRef.current;
      if (!engine) return;
      if (engine.tick()) setPlaying(false);
      // What is being heard, behind the sources by the pitch corrector's delay when not at 1.00x.
      setPosition(engine.playing ? engine.heardPosition : engine.position);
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
      void engine.play({ countIn: true }).then(() => setPlaying(engine.playing));
    }
  }, []);

  const seek = useCallback(
    (seconds: number) => {
      const engine = engineRef.current;
      if (!engine) return;
      // Going somewhere outside the loop means "play from there": the loop turns off (its
      // points stay, so L brings it back).
      const looped = engine.loopRegion;
      if (looped && (seconds < looped.start || seconds >= looped.end)) {
        engine.setLoop(null);
        dispatch({ type: "loop_off" });
      }
      void engine.seek(seconds).then(() => setPosition(engine.position));
      setPosition(seconds);
    },
    [dispatch],
  );

  const stop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // With a loop on, "back to the start" is the start of the loop.
    const start = engine.loopRegion?.start ?? 0;
    engine.pause();
    void engine.seek(start);
    setPlaying(false);
    setPosition(start);
  }, []);

  const audioForExport = useCallback(() => {
    const engine = engineRef.current;
    return engine ? { stems: engine.stemAudio(), sampleRate: engine.sampleRate } : null;
  }, []);

  return { playing, position, duration, peaks, pitchCorrectionAvailable: pitchOk, hasOriginal, loaded, toggle, seek, stop, audioForExport };
}
