// Bridges the reducer state and the imperative AudioEngine: loads stems when a
// run finishes, pushes mixer changes to the audio graph, and exposes the
// transport (play/pause/seek) plus a playhead that moves outside React (playhead.ts).

import { Dispatch, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { activityNote, readStemPcm } from "./api";
import { toAppError } from "./contract";
import { AudioEngine } from "./mixer/audioEngine";
import type { StemAudio } from "./mixer/exportMix";
import { effectiveGains } from "./mixer/gains";
import { parsePcm, type StemPcm } from "./mixer/pcm";
import { normalizeTogether } from "./mixer/peaks";
import { loopRegion } from "./mixer/practice";
import { PlayheadStore, type Playhead } from "./playhead";
import type { Action, AppState } from "./state";
import type { StemInfo } from "./contract";
import { TEST_HOOKS } from "./testHooks";

const WAVEFORM_BUCKETS = 600;
/** Parts read at the same time: enough to use the cores, few enough to keep memory down. */
const PARALLEL_READS = 3;

export interface Player {
  playing: boolean;
  duration: number;
  peaks: Record<string, Float32Array>;
  pitchCorrectionAvailable: boolean;
  /** The run kept its original track, so the A/B plays the real thing (else the parts at full volume). */
  hasOriginal: boolean;
  /** Stems decoded so far while loading (for the loading message). */
  loaded: number;
  /** Where the sound is; moves every frame without re-rendering anything that does not subscribe. */
  playhead: Playhead;
  toggle: () => void;
  seek: (seconds: number) => void;
  /** Jump by `seconds` (negative: back), within the track. */
  skip: (seconds: number) => void;
  stop: () => void;
  /** The parts' samples at the files' own rate and that rate, for the offline export; null until the mixer is ready. */
  audioForExport: () => Promise<{ stems: StemAudio[]; sampleRate: number } | null>;
}

/** Run `work` on each item, `limit` at a time; results in the items' order. */
async function inParallel<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

async function readPart(path: string, rate: number | null, buckets = WAVEFORM_BUCKETS): Promise<StemPcm> {
  return parsePcm(await readStemPcm(path, rate, buckets));
}

/**
 * Below this share of the track's energy, a part the engine did not find (`present: false`) is
 * not read for playback: it holds less than 0.1 % of the energy (-30 dB), as much as the
 * separator itself leaves out of the parts (their sum is 29.9 dB from the mix for BS-RoFormer
 * SW, v0.3.1 audit). Its row is scribbled out and has nothing to set either way; the export reads
 * the files themselves.
 */
export const SILENT_PART_SHARE = 0.001;

/** A part that is not worth reading for playback (see SILENT_PART_SHARE). */
export function silentPart(stem: Pick<StemInfo, "present" | "energy_share">): boolean {
  return stem.present === false && typeof stem.energy_share === "number" && stem.energy_share < SILENT_PART_SHARE;
}

/**
 * `beats`: the track's beat times for the metronome (the description's, else the chords'), or
 * null when none are known.
 */
export function usePlayer(state: AppState, dispatch: Dispatch<Action>, beats: readonly number[] | null = null): Player {
  const engineRef = useRef<AudioEngine | null>(null);
  const playheadRef = useRef<PlayheadStore | null>(null);
  playheadRef.current ??= new PlayheadStore();
  const playhead = playheadRef.current;
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [peaks, setPeaks] = useState<Record<string, Float32Array>>({});
  const [pitchOk, setPitchOk] = useState(true);
  const [loaded, setLoaded] = useState(0);
  /** The file each part was loaded from: after a change to the parts, only new files are read. */
  const loadedPaths = useRef<Record<string, string>>({});
  /** Each part's peaks before scaling: the parts are drawn on one scale, which a changed part can move. */
  const rawPeaks = useRef<Record<string, Float32Array>>({});
  /** The files' own rate (the export writes at it). */
  const sourceRate = useRef(44100);
  /** The original was asked for (read once, the first time it is listened to). */
  const originalAsked = useRef(false);

  /** Tell the subscribers where the sound is now (after a jump, a pause, a loop change). */
  const publish = useCallback(() => {
    const engine = engineRef.current;
    if (engine) playhead.set(engine.playing ? engine.heardPosition : engine.position);
  }, [playhead]);

  // Load stems once the engine result arrives; tear down when leaving the mixer.
  const result = state.result;
  const loading = state.phase === "loading_audio";
  useEffect(() => {
    if (!loading || !result) return;
    let cancelled = false;
    let engine: AudioEngine | null = null;
    (async () => {
      try {
        engine = await AudioEngine.create();
        if (cancelled) return;
        const rate = engine.sampleRate;
        let count = 0;
        // Read and convert in parallel (in the Rust core). Each part becomes an AudioBuffer as
        // soon as it arrives, so its block is freed before the next ones come (they are tens of
        // megabytes each); they are added to the mix in the result's order. Silent parts the
        // engine did not find are not read at all.
        // (A track where every part is silent still loads them all: the mixer needs one.)
        const skip = result.stems.every(silentPart) ? () => false : silentPart;
        const parts = await inParallel(result.stems, PARALLEL_READS, async (stem) => {
          if (skip(stem)) {
            if (!cancelled) setLoaded(++count);
            return null;
          }
          const pcm = await readPart(stem.path, rate);
          const part = { buffer: engine!.bufferFrom(pcm), peaks: pcm.peaks, sourceRate: pcm.sourceRate };
          if (!cancelled) setLoaded(++count);
          return part;
        });
        if (cancelled) return;
        const newPeaks: Record<string, Float32Array> = {};
        result.stems.forEach((stem, i) => {
          const part = parts[i];
          if (!part) {
            newPeaks[stem.name] = new Float32Array(WAVEFORM_BUCKETS);
            return;
          }
          engine!.addStem(stem.name, part.buffer);
          newPeaks[stem.name] = part.peaks;
          sourceRate.current = part.sourceRate;
        });
        loadedPaths.current = Object.fromEntries(result.stems.map((s) => [s.name, s.path]));
        originalAsked.current = false;
        engineRef.current = engine;
        if (TEST_HOOKS) (window as unknown as Record<string, unknown>).__musicEncoderEngine = engine;
        rawPeaks.current = newPeaks;
        setPeaks(normalizeTogether(newPeaks));
        setDuration(engine.duration);
        playhead.set(0);
        setPitchOk(engine.pitchCorrectionAvailable);
        dispatch({ type: "audio_loaded" });
      } catch (err) {
        if (!cancelled) {
          const e = toAppError(err);
          activityNote("audio", `Could not load the stems for playback: ${e.message}`);
          dispatch({ type: "audio_failed", error: { ...e, message: `Could not load the stems for playback: ${e.message}` } });
        }
      }
    })();
    return () => {
      cancelled = true;
      if (engine && engineRef.current !== engine) void engine.dispose();
    };
  }, [loading, result, dispatch, playhead]);

  // Dispose the engine when the mixer goes away (new track, reset, error).
  const hasMixer = state.phase === "ready";
  useEffect(() => {
    if (hasMixer) return;
    const engine = engineRef.current;
    if (engine && state.phase !== "loading_audio") {
      engineRef.current = null;
      void engine.dispose();
      setPlaying(false);
      playhead.set(0);
      setPeaks({});
      rawPeaks.current = {};
      setLoaded(0);
      loadedPaths.current = {};
      originalAsked.current = false;
    }
  }, [hasMixer, state.phase, playhead]);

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
        const read = await inParallel(changed, PARALLEL_READS, (stem) => readPart(stem.path, engine.sampleRate));
        if (cancelled) return;
        engine.swapStems(
          changed.map((stem, i) => ({ name: stem.name, pcm: read[i] })),
          removed,
        );
        const next: Record<string, Float32Array> = {};
        for (const stem of result.stems) {
          const i = changed.indexOf(stem);
          const kept = rawPeaks.current[stem.name];
          if (i >= 0) next[stem.name] = read[i].peaks;
          else if (kept) next[stem.name] = kept;
        }
        rawPeaks.current = next;
        setPeaks(normalizeTogether(next));
        setDuration(engine.duration);
        setPlaying(engine.playing);
        publish();
      } catch (err) {
        console.error("Could not load the changed parts:", err);
        if (!cancelled) {
          // The mixer still plays the parts it had; say so rather than pretend.
          loadedPaths.current = before;
          activityNote("audio", `Could not load the changed parts: ${toAppError(err).message}`);
          dispatch({ type: "audio_failed", error: { ...toAppError(err), message: `Could not load the changed parts: ${toAppError(err).message}` } });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [result, hasMixer, dispatch, publish]);

  // Mixer state -> audio graph.
  const { channels, speed, keepPitch, transpose, loop, metronome, listen } = state.mixer;
  useEffect(() => {
    engineRef.current?.setGains(effectiveGains(channels));
  }, [channels, hasMixer]);
  useEffect(() => {
    engineRef.current?.setRate(speed);
  }, [speed, hasMixer]);
  useEffect(() => {
    engineRef.current?.setKeepPitch(keepPitch);
  }, [keepPitch, hasMixer]);
  useEffect(() => {
    engineRef.current?.setSemitones(transpose);
  }, [transpose, hasMixer]);
  useEffect(() => {
    engineRef.current?.setBeats(beats ?? []);
  }, [beats, hasMixer]);
  useEffect(() => {
    engineRef.current?.setMetronome(metronome);
  }, [metronome, hasMixer]);

  // The original: read the first time it is asked for (most sessions never ask), then kept.
  // Until it is in, the parts stand in for it at full volume.
  const mixPath = result?.mix?.path ?? null;
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const on = listen === "original";
    engine.setListenOriginal(on);
    if (!on || !mixPath || engine.hasOriginal || originalAsked.current) return;
    originalAsked.current = true;
    readPart(mixPath, engine.sampleRate, 0).then(
      (pcm) => {
        if (engineRef.current === engine) engine.setOriginal(pcm);
      },
      (err) => {
        originalAsked.current = false;
        console.warn("The original track could not be loaded; the A/B uses the parts:", err);
      },
    );
  }, [listen, hasMixer, mixPath]);

  const region = loopRegion(loop);
  const loopStart = region?.start ?? null;
  const loopEnd = region?.end ?? null;
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setLoop(loopStart !== null && loopEnd !== null ? { start: loopStart, end: loopEnd } : null);
    // A loop set or changed while paused moves the playhead into it, where play will start.
    publish();
  }, [loopStart, loopEnd, hasMixer, publish]);

  // Playhead: one update per animation frame while playing, to the subscribers only.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const frame = () => {
      const engine = engineRef.current;
      if (!engine) return;
      if (engine.tick()) {
        setPlaying(false);
        playhead.set(engine.position);
        return;
      }
      // What is being heard, behind the sources by the output's and the corrector's delay.
      playhead.set(engine.playing ? engine.heardPosition : engine.position);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, playhead]);

  const toggle = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.playing) {
      engine.pause();
      setPlaying(false);
      publish();
    } else {
      // The button changes at once; the sound follows as soon as the context is awake.
      setPlaying(true);
      void engine.play().then(() => setPlaying(engine.playing));
    }
  }, [publish]);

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
      void engine.seek(seconds);
      playhead.set(Math.min(Math.max(0, seconds), engine.duration));
    },
    [dispatch, playhead],
  );

  const skip = useCallback(
    (delta: number) => {
      const engine = engineRef.current;
      if (!engine) return;
      seek(Math.min(Math.max(0, playhead.get() + delta), Math.max(0, engine.duration - 0.05)));
    },
    [seek, playhead],
  );

  const stop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // With a loop on, "back to the start" is the start of the loop.
    const start = engine.loopRegion?.start ?? 0;
    engine.pause();
    void engine.seek(start);
    setPlaying(false);
    playhead.set(start);
  }, [playhead]);

  const audioForExport = useCallback(async () => {
    const engine = engineRef.current;
    const stems = result?.stems;
    if (!engine || !stems) return null;
    // The mix is exported at the files' own rate. When the device's differs, the parts in
    // memory were converted for playback: read the files again, unconverted.
    if (engine.sampleRate === sourceRate.current) return { stems: engine.stemAudio(), sampleRate: engine.sampleRate };
    const read = await inParallel(stems, PARALLEL_READS, (stem) => readPart(stem.path, null, 0));
    return { stems: stems.map((s, i) => ({ name: s.name, channels: read[i].channels })), sampleRate: read[0]?.sampleRate ?? sourceRate.current };
  }, [result]);

  const hasOriginal = !!mixPath;
  return useMemo(
    () => ({ playing, duration, peaks, pitchCorrectionAvailable: pitchOk, hasOriginal, loaded, playhead, toggle, seek, skip, stop, audioForExport }),
    [playing, duration, peaks, pitchOk, hasOriginal, loaded, playhead, toggle, seek, skip, stop, audioForExport],
  );
}
