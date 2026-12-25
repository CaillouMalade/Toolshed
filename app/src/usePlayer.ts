// Bridges the reducer state and the imperative AudioEngine: loads stems when a
// run finishes, pushes mixer changes to the audio graph, and exposes the
// transport (play/pause/seek) plus a playhead that moves outside React (playhead.ts).

import { Dispatch, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { activityNote, readStemPcm } from "./api";
import { toAppError } from "./contract";
import { AudioEngine } from "./mixer/audioEngine";
import type { ExportStep, MixExportOutcome } from "./exportFlow";
import type { MixSettings, StemAudio } from "./mixer/exportMix";
import type { WavFormat } from "./mixer/wav";
import { effectiveGains } from "./mixer/gains";
import { parsePcm, type StemPcm } from "./mixer/pcm";
import { normalizeTogether } from "./mixer/peaks";
import { loopRegion } from "./mixer/practice";
import { leadingPlayhead, PlayheadStore, type Playhead } from "./playhead";
import type { Action, AppState } from "./state";
import type { StemInfo } from "./contract";
import { DEFAULT_COUNT } from "./mixer/drill";
import { utcNow } from "./drills";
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
  /** The playhead Play along follows: a little ahead of the sound while playing (PLAY_ALONG_LEAD_S). */
  cue: Playhead;
  toggle: () => void;
  seek: (seconds: number) => void;
  /** Jump by `seconds` (negative: back), within the track. */
  skip: (seconds: number) => void;
  stop: () => void;
  /** Practice memory: put the playhead where the track was left, paused (nothing plays). */
  restore?: (seconds: number) => void;
  /** The parts' samples at the files' own rate and that rate, for the offline export; null until the mixer is ready. */
  audioForExport: (cancelled?: () => boolean) => Promise<{ stems: StemAudio[]; sampleRate: number } | null>;
  /**
   * The phone's export of the mix (its page has no decoded parts): the same render, run by the
   * native player, saved through Android's save dialog. Absent on the desktop.
   */
  saveMix?: (req: NativeMixRequest) => Promise<MixExportOutcome>;
  cancelSaveMix?: () => void;
}

/** What the export dialog asks the phone's `saveMix` for (exportFlow.ts `MixExportRequest`). */
export interface NativeMixRequest {
  settings: MixSettings;
  format: WavFormat;
  suggestedName: string;
  onStep: (step: ExportStep, fraction: number) => void;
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

/** The parts read for playback: all but the silent ones (all of them when every one is silent). */
export function playedStems<S extends Pick<StemInfo, "present" | "energy_share">>(stems: readonly S[]): S[] {
  return stems.every(silentPart) ? [...stems] : stems.filter((s) => !silentPart(s));
}

/**
 * Practice memory: move a track that just opened to where it was left, without playing it. Not
 * while it plays (the listener pressed play first: their choice wins). Returns where it went, or
 * null when it did not move.
 */
export function restoreAt(engine: { playing: boolean; duration: number; seek(s: number): unknown } | null, seconds: number): number | null {
  if (!engine || engine.playing || !Number.isFinite(seconds) || seconds <= 0) return null;
  const at = Math.min(seconds, Math.max(0, engine.duration - 0.05));
  void engine.seek(at);
  return at;
}

/** What the slot needs of an engine: to stop it for good. */
export interface Releasable {
  dispose(): Promise<void>;
  readonly playing: boolean;
}

/**
 * The mixer's one audio engine. Installing another one releases the one before it (stopped, its
 * context closed), and `release` does the same when the track goes away. v0.4.0 kept the engine
 * of the track being left when another track opened straight from the Library dialog (the phase
 * went from "ready" to "loading_audio", which the clean-up skipped), so the first song played on
 * under the second. Every path that leaves a track goes through here now.
 */
export class EngineSlot<E extends Releasable = AudioEngine> {
  private engine: E | null = null;
  /** Called with what was released and whether it was playing (the activity log). */
  constructor(private readonly onRelease: (why: string, wasPlaying: boolean) => void = () => {}) {}

  get current(): E | null {
    return this.engine;
  }

  /** Make `engine` the mixer's; the one before is released first. */
  install(engine: E, why = "another track opened"): void {
    if (this.engine === engine) return;
    this.release(why);
    this.engine = engine;
  }

  /** Stop and close the engine in the slot, if any. Returns whether there was one. */
  release(why: string): boolean {
    const engine = this.engine;
    if (!engine) return false;
    this.engine = null;
    this.onRelease(why, engine.playing);
    void engine.dispose();
    return true;
  }
}

/**
 * Whether the mixer keeps its engine in `phase`: only while it is the mixer ("ready"). A phase of
 * "loading_audio" means another track is on its way in, so the engine there is the old track's.
 */
export function keepsEngine(phase: AppState["phase"]): boolean {
  return phase === "ready";
}

/** Why the mixer's audio is released, from the phase the app moves to (activity log words). */
export function releaseReason(phase: AppState["phase"]): string {
  switch (phase) {
    case "running":
      return "a new separation started";
    case "loading_audio":
      return "another track opened";
    case "idle":
      return "back to the start screen";
    case "error":
      return "an error replaced the track";
    default:
      return "the track closed";
  }
}

/** "3:05" */
function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * `beats`: the track's beat times for the metronome (the description's, else the chords'), or
 * null when none are known.
 * `countInBeats` (prototype PROTO_COUNTIN): clicks before the music when play is pressed; 0 = none.
 */
export function usePlayer(state: AppState, dispatch: Dispatch<Action>, beats: readonly number[] | null = null, countInBeats = 0): Player {
  const slotRef = useRef<EngineSlot | null>(null);
  slotRef.current ??= new EngineSlot((why, wasPlaying) =>
    activityNote("playback", `Track closed (${why})${wasPlaying ? " while playing" : ""}: its audio stopped and released`),
  );
  const slot = slotRef.current;
  /** The engine in the slot (read through the slot: there is one place that owns it). */
  const engineRef = useMemo(() => ({ get current() { return slot.current; } }), [slot]);
  const playheadRef = useRef<PlayheadStore | null>(null);
  playheadRef.current ??= new PlayheadStore();
  const playhead = playheadRef.current;
  // Play along runs a little ahead of the sound while the engine plays (the engine's own state,
  // read on each frame: no re-render on play or pause).
  const cue = useMemo(() => leadingPlayhead(playhead, () => slot.current?.playing ?? false, undefined, () => slot.current), [playhead, slot]);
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

  /** Forget everything about the track that was in the mixer (its engine is released by the slot). */
  const forgetTrack = useCallback(() => {
    setPlaying(false);
    playhead.set(0);
    setPeaks({});
    rawPeaks.current = {};
    setLoaded(0);
    loadedPaths.current = {};
    originalAsked.current = false;
    if (TEST_HOOKS) (window as unknown as Record<string, unknown>).__musicEncoderEngine = null;
  }, [playhead]);

  // Load stems once the engine result arrives; tear down when leaving the mixer.
  const result = state.result;
  const loading = state.phase === "loading_audio";
  useEffect(() => {
    if (!loading || !result) return;
    // The track that was in the mixer goes before anything of the new one is read.
    if (slot.release(releaseReason("loading_audio"))) forgetTrack();
    let cancelled = false;
    let engine: AudioEngine | null = null;
    /** An engine made for a load that was given up: closed at once (it never played). */
    const drop = () => {
      if (engine && slot.current !== engine) void engine.dispose();
    };
    (async () => {
      try {
        engine = await AudioEngine.create();
        if (cancelled) return drop();
        const rate = engine.sampleRate;
        let count = 0;
        // Read and convert in parallel (in the Rust core). Each part becomes an AudioBuffer as
        // soon as it arrives, so its block is freed before the next ones come (they are tens of
        // megabytes each); they are added to the mix in the result's order. Silent parts the
        // engine did not find are not read at all.
        // (A track where every part is silent still loads them all: the mixer needs one.)
        const played = new Set(playedStems(result.stems));
        const parts = await inParallel(result.stems, PARALLEL_READS, async (stem) => {
          if (!played.has(stem)) {
            if (!cancelled) setLoaded(++count);
            return null;
          }
          const pcm = await readPart(stem.path, rate);
          const part = { buffer: engine!.bufferFrom(pcm), peaks: pcm.peaks, sourceRate: pcm.sourceRate };
          if (!cancelled) setLoaded(++count);
          return part;
        });
        if (cancelled) return drop();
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
        // Only the parts read: a skipped one shown later (Fix, "A part is missing") is read then.
        loadedPaths.current = Object.fromEntries(result.stems.filter((_, i) => parts[i]).map((s) => [s.name, s.path]));
        originalAsked.current = false;
        slot.install(engine);
        if (TEST_HOOKS) (window as unknown as Record<string, unknown>).__musicEncoderEngine = engine;
        rawPeaks.current = newPeaks;
        setPeaks(normalizeTogether(newPeaks));
        setDuration(engine.duration);
        playhead.set(0);
        setPlaying(false);
        setPitchOk(engine.pitchCorrectionAvailable);
        const found = result.stems.filter((s) => s.present !== false).length;
        activityNote("playback", `Track opened: ${result.separator.name}, ${found} of ${result.stems.length} parts found, ${clock(engine.duration)} long`);
        dispatch({ type: "audio_loaded" });
      } catch (err) {
        drop();
        if (!cancelled) {
          const e = toAppError(err);
          activityNote("audio", `Could not load the stems for playback: ${e.message}`);
          dispatch({ type: "audio_failed", error: { ...e, message: `Could not load the stems for playback: ${e.message}` } });
        }
      }
    })();
    return () => {
      cancelled = true;
      drop();
    };
  }, [loading, result, dispatch, playhead, slot, forgetTrack]);

  // Release the engine whenever the mixer goes away: another track (from the library or a new
  // separation), the start screen, an error. Nothing but "ready" keeps it.
  const hasMixer = keepsEngine(state.phase);
  useEffect(() => {
    if (hasMixer) return;
    if (slot.release(releaseReason(state.phase))) forgetTrack();
  }, [hasMixer, state.phase, slot, forgetTrack]);

  // And when the app itself goes (the window reloads or closes).
  useEffect(() => () => void slot.release("the app closed"), [slot]);

  // The parts changed (rework): read the files that are new, drop parts that are gone, and swap
  // them in without stopping playback.
  useEffect(() => {
    const engine = engineRef.current;
    if (!hasMixer || !engine || !result) return;
    const before = loadedPaths.current;
    // Read: a part in the mixer whose file changed, and a part now heard that was skipped as
    // silent (a part shown anyway, or found by a change of the parts).
    const played = new Set(playedStems(result.stems));
    const changed = result.stems.filter((s) => (s.name in before || played.has(s)) && before[s.name] !== s.path);
    const removed = Object.keys(before).filter((name) => !result.stems.some((s) => s.name === name));
    if (changed.length === 0 && removed.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const read = await inParallel(changed, PARALLEL_READS, (stem) => readPart(stem.path, engine.sampleRate));
        if (cancelled) return;
        engine.swapStems(
          changed.map((stem, i) => ({ name: stem.name, pcm: read[i] })),
          removed,
        );
        loadedPaths.current = Object.fromEntries(result.stems.filter(s => s.name in before || changed.includes(s)).map(s => [s.name, s.path]));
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
  const { channels, speed, keepPitch, transpose, loop, metronome, metronomeDb, listen } = state.mixer;
  useEffect(() => {
    engineRef.current?.setGains(effectiveGains(channels));
  }, [channels, hasMixer]);
  // Build up speed: before the speed below, so the ladder's first speed comes with its first pass
  // instead of changing what still plays. While it climbs, the speed is the ladder's.
  const { drill } = state.mixer;
  const drillRun = drill && !drill.override ? drill.run : 0;
  const drillRef = useRef(drill);
  drillRef.current = drill;
  const beatsPerBar = result?.description.meter?.beats_per_bar ?? DEFAULT_COUNT;
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const climbed = drillRun ? drillRef.current?.drill : null;
    if (!climbed) return engine.setDrill(null);
    engine.setLoop({ start: climbed.start, end: climbed.end });
    engine.setDrill(climbed, {
      beatsPerBar,
      onNews: (news) => {
        if (news.type === "pass") {
          dispatch({ type: "drill_pass_done", run: drillRun, drill: { ...news.run.drill, updated_utc: utcNow() } });
          return;
        }
        setPlaying(false);
        publish();
        activityNote("playback", "Paused: the sound device stopped");
      },
    });
    setPlaying(true);
    activityNote("playback", `Building up speed from ${climbed.current_speed.toFixed(2)}x`);
    void engine.play().then(() => {
      if (engineRef.current === engine) setPlaying(engine.playing);
    });
  }, [drillRun, hasMixer, beatsPerBar, dispatch, publish, engineRef]);
  useEffect(() => {
    if (!drillRun) engineRef.current?.setRate(speed);
  }, [speed, hasMixer, drillRun]);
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
  }, [metronome, hasMixer, engineRef]);
  useEffect(() => {
    engineRef.current?.setMetronomeVolume(metronomeDb);
  }, [metronomeDb, hasMixer, engineRef]);
  useEffect(() => {
    engineRef.current?.setCountIn(countInBeats);
  }, [countInBeats, hasMixer, engineRef]);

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
        activityNote("playback", "Reached the end of the track");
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
      activityNote("playback", `Pause at ${clock(engine.position)}`);
    } else {
      // The button changes at once; the sound follows as soon as the context is awake.
      setPlaying(true);
      activityNote("playback", `Play from ${clock(engine.position)}`);
      void engine.play().then(() => {
        // A track left while the context was waking up: its engine is released, and the
        // player now belongs to the next one.
        if (engineRef.current === engine) setPlaying(engine.playing);
      });
    }
  }, [publish, engineRef]);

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
      // Back, in a drill: this pass over again.
      if (delta < 0 && engine.drillPhase !== "idle" && engine.loopRegion) return seek(engine.loopRegion.start);
      seek(Math.min(Math.max(0, playhead.get() + delta), Math.max(0, engine.duration - 0.05)));
    },
    [seek, playhead],
  );

  const stop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // With a loop on, "back to the start" is the start of the loop.
    const start = engine.loopRegion?.start ?? 0;
    const was = engine.playing;
    engine.pause();
    void engine.seek(start);
    setPlaying(false);
    playhead.set(start);
    activityNote("playback", `Stop${was ? "" : " (was paused)"}, back to ${clock(start)}`);
  }, [playhead, engineRef]);

  const restore = useCallback(
    (seconds: number) => {
      const at = restoreAt(engineRef.current, seconds);
      if (at !== null) playhead.set(at);
    },
    [playhead, engineRef],
  );

  const audioForExport = useCallback(async (cancelled?: () => boolean) => {
    const engine = engineRef.current;
    if (!engine || !result) return null;
    const stems = playedStems(result.stems);
    if (stems.some(s => loadedPaths.current[s.name] !== s.path)) throw new Error("The changed parts are still loading.");
    // The mix is exported at the files' own rate. When the device's differs, the parts in
    // memory were converted for playback: read the files again, unconverted.
    if (engine.sampleRate === sourceRate.current) {
      const audio = new Map(engine.stemAudio().map(s => [s.name, s]));
      return { stems: stems.map(s => audio.get(s.name)!), sampleRate: engine.sampleRate };
    }
    const read = await inParallel(stems, PARALLEL_READS, (stem) => {
      if (cancelled?.()) throw new Error("Export cancelled");
      return readPart(stem.path, null, 0);
    });
    return { stems: stems.map((s, i) => ({ name: s.name, channels: read[i].channels })), sampleRate: read[0]?.sampleRate ?? sourceRate.current };
  }, [result]);

  const hasOriginal = !!mixPath;
  return useMemo(
    () => ({ playing, duration, peaks, pitchCorrectionAvailable: pitchOk, hasOriginal, loaded, playhead, cue, toggle, seek, skip, stop, restore, audioForExport }),
    [playing, duration, peaks, pitchOk, hasOriginal, loaded, playhead, cue, toggle, seek, skip, stop, restore, audioForExport],
  );
}
