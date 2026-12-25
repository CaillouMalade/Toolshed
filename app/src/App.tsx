import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  cancelRun,
  engineModels,
  engineStatus,
  activityNote,
  activitySave,
  getAppearance,
  getInterfaceZoom,
  inTauri,
  libraryDelete,
  libraryFind,
  libraryList,
  libraryOpen,
  linkFromShortcut,
  resolveLink,
  reworkTrack,
  searchTracks,
  separateAgain as separateAgainApi,
  setEngineCommand,
  setAppearance as saveAppearance,
  setInterfaceZoom,
  setEngineModel,
  setupStatus,
  startRun,
} from "./api";
import type { EngineStatus, Library, LibraryEntry, RunMessage, RunMeta, SetupStatus } from "./contract";
import { EngineSetup } from "./components/EngineSetup";
import { setupMode as chooseSetupMode } from "./setupState";
import { toAppError } from "./contract";
import type { Appearance } from "./design/scheme";
import { baseName } from "./describe";
import { errorMessage, explainError } from "./errors";
import { phaseChange } from "./runAnnounce";
import { ENGINE_START_S, estimateChange, estimateRun, estimateWording, likelyDevice, ownTiming } from "./estimate";
import { modelName, type ReworkChange } from "./fixes";
import { entryLabel, entryMeta, formatBytes } from "./library";
import { linkFromText } from "./links";
import { chosenMeta, chosenUpload, initialLinkState, linkReducer } from "./linkState";
import { outsideMixer, shortcutFor, SKIP_SECONDS } from "./mixer/shortcuts";
import { readCountIn, readLetterShortcuts, readMetronomeDb, readPracticeMemory, writeCountIn, writeLetterShortcuts, writeMetronomeDb } from "./prefs";
import { restoredPosition, runningKept, toPractice, type KeptLoop, type PracticeFile } from "./practiceMemory";
import { DrillsSaver, onWindowClosing, PracticeSaver } from "./practiceStore";
import { continuedFrom, drillFor, newDrill, toDrillsFile, type DrillsFile } from "./drills";
import type { Drill } from "./mixer/drill";
import { clickLevel } from "./mixer/click";
import { isMac, stepZoom, zoomKey } from "./zoom";
import { clampMetronomeDb, initialState, reducer, type AppState } from "./state";
import { usePlayer } from "./usePlayer";
import { androidBridge, isAndroidApp, onAndroidEvent } from "./mobile/android";
import { closeTop, useBackButton, useOverlayOpen } from "./mobile/back";
import { resumable as resumableRuns, resumeRun as resumeRunApi, type Resumable } from "./mobile/nativeApi";
import { useNativePlayer } from "./mobile/useNativePlayer";
import { TEST_HOOKS } from "./testHooks";
import { DescriptionPanel } from "./components/DescriptionPanel";
import { ExportPanel } from "./components/ExportPanel";
import { Mixer } from "./components/Mixer";
import { PlayerBar } from "./components/PlayerBar";
import { PlayAlong } from "./components/PlayAlong";
import { Icon } from "./components/Icon";
import { LogoMark } from "./components/Logo";
import { LoadingPanel, ProgressPanel } from "./components/ProgressPanel";
import { UpdateButton } from "./components/UpdateButton";
import { ACCEPTED_EXTENSIONS, DropZone, ErrorPanel, SettingsPanel, type ModelsState } from "./components/Panels";
import { LinkCard, LinkField } from "./components/LinkPanel";
import { LibraryPanel, type LibraryState } from "./components/Library";
import { Modal } from "./components/Modal";
import { TryModelDialog } from "./components/TryModel";
import { OpenTrackPill } from "./components/OpenTrackPill";
import { FixDialog, FixMenu, triesFor, type FixContext, type FixMode } from "./components/FixPanel";
import { MissingPartDialog } from "./components/MissingPart";
import { PROTO_COUNTIN } from "./flags";
import { PracticeCard } from "./components/PracticeCard";
import { UTILITIES_SLIDE_MS, UtilitiesPanel } from "./components/UtilitiesPanel";
import { readRepeatOpen, RepeatCard, writeRepeatOpen } from "./components/RepeatCard";
import type { Section } from "./playalong/types";
import { ShortcutsHelp } from "./components/ShortcutsHelp";
import type { ChordsResult } from "./playalong/types";

/** Whether `el` shows a keyboard focus ring (false after a click); true where the browser cannot say. */
function focusVisible(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

/**
 * The Android app (docs/mobile/ANDROID.md): this same page over the phone's Rust core. Only what a
 * phone forces changes: the sound plays natively (on with the screen locked), files come from
 * Android's picker and share sheet, and what needs the desktop engine (Play along, changing
 * parts, other models, the export) or a keyboard is not shown.
 */
const ANDROID = isAndroidApp();
/** How long a removed loop can be brought back. */
const UNDO_LOOP_MS = 10_000;
const usePlatformPlayer = ANDROID ? useNativePlayer : usePlayer;

/** How long after launch the start screen asks the engine for its models. */
export const MODELS_AFTER_LAUNCH_MS = 5000;

/**
 * When to ask the engine for its models: at once when a panel that lists them is open or the
 * results show; on the start screen a few seconds later, not at launch (listing them starts
 * Python, which slowed the window's first seconds in v0.1); otherwise not.
 */
export function whenToListModels(at: { phase: AppState["phase"]; engineFound: boolean; panelOpen: boolean }): "now" | "later" | "no" {
  if (at.panelOpen || at.phase === "ready") return "now";
  if (at.phase === "idle" && at.engineFound) return "later";
  return "no";
}

export function App() {
  // The metronome's volume is saved on this computer: the first track starts with it.
  const [state, dispatch] = useReducer(reducer, initialState, (s) => ({ ...s, mixer: { ...s.mixer, metronomeDb: clampMetronomeDb(readMetronomeDb()) } }));
  useEffect(() => writeMetronomeDb(state.mixer.metronomeDb), [state.mixer.metronomeDb]);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  // The first-launch engine setup (components/EngineSetup.tsx): what it would do, whether the
  // user asked for it from Settings, put an update off, or just finished it.
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [setupAsked, setSetupAsked] = useState(false);
  const [updateLater, setUpdateLater] = useState(false);
  const [setupJustDone, setSetupJustDone] = useState(false);
  // Where the focus goes once the setup screen gives way to the start screen.
  const [focusAfterSetup, setFocusAfterSetup] = useState<"done" | "start" | null>(null);
  const setupDoneRef = useRef<HTMLDivElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Settings, Appearance: read once; the window already starts in it (paper.rs).
  const [appearance, setAppearance] = useState<Appearance | null>(null);
  useEffect(() => {
    if (!inTauri()) return;
    getAppearance().then(setAppearance, () => setAppearance("system"));
  }, []);
  const chooseAppearance = (next: Appearance) => {
    const before = appearance;
    setAppearance(next);
    saveAppearance(next).catch((e) => {
      setAppearance(before);
      activityNote("settings", `Could not save the appearance: ${toAppError(e).message}`);
    });
  };
  // Settings, Interface size: read once; the window already starts at it (lib.rs `setup`).
  const [zoom, setZoom] = useState<number | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    if (!inTauri()) return;
    getInterfaceZoom().then(setZoom, () => setZoom(1));
  }, []);
  const chooseZoom = useCallback((next: number) => {
    const before = zoomRef.current;
    setZoom(next);
    setInterfaceZoom(next).then(setZoom, (e) => {
      setZoom(before);
      activityNote("settings", `Could not change the interface size: ${toAppError(e).message}`);
    });
  }, []);
  // Ctrl (Cmd on a Mac) with - + 0, everywhere, as in a browser.
  useEffect(() => {
    if (!inTauri()) return;
    const mac = isMac();
    const onKey = (e: KeyboardEvent) => {
      const what = zoomKey(e, mac);
      if (!what) return;
      e.preventDefault();
      const now = zoomRef.current ?? 1;
      chooseZoom(what === "reset" ? 1 : stepZoom(now, what === "in" ? 1 : -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chooseZoom]);
  const [exportOpen, setExportOpen] = useState(false);
  // The Utilities panel (the steady metronome and the tuner), docked beside any screen; on a
  // phone, a sheet from the bottom (UtilitiesPanel.tsx). Closed, it stays a moment longer to
  // slide out (none under reduced motion, nor on the phone, whose sheet has no way out).
  const [utilitiesOpen, setUtilitiesOpen] = useState(false);
  const utilitiesOpenRef = useRef(false);
  utilitiesOpenRef.current = utilitiesOpen;
  const [utilitiesLeaving, setUtilitiesLeaving] = useState(false);
  const utilitiesWasOpen = useRef(false);
  useEffect(() => {
    if (utilitiesOpen) {
      utilitiesWasOpen.current = true;
      setUtilitiesLeaving(false);
      return;
    }
    if (!utilitiesWasOpen.current) return;
    utilitiesWasOpen.current = false;
    const still = ANDROID || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    setUtilitiesLeaving(true);
    const id = window.setTimeout(() => setUtilitiesLeaving(false), UTILITIES_SLIDE_MS);
    return () => window.clearTimeout(id);
  }, [utilitiesOpen]);
  const closeUtilities = useCallback(() => {
    setUtilitiesOpen(false);
    // Back to the button that opened it (where it is: the phone's top bar may be scrolled away).
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="open-utilities"]')?.focus({ preventScroll: ANDROID }));
  }, []);
  const [letterShortcuts, setLetterShortcuts] = useState(readLetterShortcuts);
  const [models, setModels] = useState<ModelsState>({ status: "idle" });
  const [dragging, setDragging] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [link, linkDispatch] = useReducer(linkReducer, initialLinkState);
  // Over the mixer, the top bar's split pill opens the library ("Library") or the search field
  // and a file button ("New track") in a dialog, so a paste never throws away the loaded track.
  const [linkDialog, setLinkDialog] = useState<"library" | "new" | null>(null);
  const linkDialogOpen = linkDialog !== null;
  const [libraryQuery, setLibraryQuery] = useState("");
  const setLinkDialogOpen = useCallback((open: boolean) => setLinkDialog(open ? "new" : null), []);
  const [library, setLibrary] = useState<LibraryState>({ status: "loading" });
  // A library track that could not be opened (its folder was removed outside the app...).
  const [libraryProblem, setLibraryProblem] = useState<string | null>(null);
  /**
   * The track a "Try the other model" run was separated from (storage prototype): offered for
   * removal once the new version is open, so a try does not quietly keep two copies of the song.
   */
  const [previousVersion, setPreviousVersion] = useState<string | null>(null);
  // Focus the card's main button when a lookup started from the keyboard or a paste ends.
  const [focusCard, setFocusCard] = useState(false);
  const lookupSeq = useRef(0);
  // The chords Play along read or made for this track: their key stands in for a key the track
  // has not got, their beats for the metronome on tracks separated before engine 0.3.0.
  const [chords, setChords] = useState<ChordsResult | null>(null);
  // The song's sections (Play along reads or makes them), for "Play a part on repeat".
  const [sections, setSections] = useState<(Section & { name: string })[]>([]);
  const [repeatOpen, setRepeatOpen] = useState(readRepeatOpen);
  const openRepeat = useCallback((open: boolean) => {
    setRepeatOpen(open);
    writeRepeatOpen(open);
  }, []);
  const beats = useMemo(() => {
    const own = state.result?.description.beats;
    if (own && own.length > 1) return own;
    return chords && chords.beats.length > 1 ? chords.beats : null;
  }, [state.result, chords]);
  // Prototype PROTO_COUNTIN (off unless built with VITE_PROTO_COUNTIN=1, as the beta is): A and B snap to the
  // beats, and the Count-in box counts a bar's worth of beats (3 or 4 from the time signature,
  // else 4) before play. With the flag off, nothing here changes anything. On the phone the
  // points snap too, but there is no Count-in box: the count-in is the desktop's Web Audio
  // engine, and the phone plays in Rust (useNativePlayer).
  const snapBeats = PROTO_COUNTIN ? beats : null;
  const snapBeatsRef = useRef(snapBeats);
  snapBeatsRef.current = snapBeats;
  const [countIn, setCountIn] = useState(() => PROTO_COUNTIN && readCountIn());
  const changeCountIn = useCallback((on: boolean) => {
    setCountIn(on);
    writeCountIn(on);
  }, []);
  const countInControl = useMemo(() => (PROTO_COUNTIN && !ANDROID ? { on: countIn, set: changeCountIn } : undefined), [countIn, changeCountIn]);
  const countInBeats = PROTO_COUNTIN && !ANDROID && countIn && beats ? (state.result?.description.meter?.beats_per_bar ?? 4) : 0;
  const player = usePlatformPlayer(state, dispatch, beats, countInBeats);
  // A section of Play along looped from its button: the A-B loop of the player bar, from its start.
  const loopSection = useCallback(
    (start: number, end: number) => {
      const p = playerRef.current;
      const { loop } = stateRef.current.mixer;
      const stopping = loop.on && loop.a !== null && loop.b !== null && Math.abs(loop.a - start) < 0.01 && Math.abs(loop.b - end) < 0.01;
      dispatch({ type: "loop_region", start, end, duration: p.duration });
      if (!stopping) p.seek(start);
    },
    [],
  );
  const playerRef = useRef(player);
  playerRef.current = player;
  // What the mixer and Play along need of the player, without `playing`: pressing play and
  // pause re-renders the player bar only.
  const { peaks, playhead, cue, duration, seek, pitchCorrectionAvailable, hasOriginal } = player;
  const mixerPlayer = useMemo(
    () => ({ peaks, playhead, duration, seek, pitchCorrectionAvailable, hasOriginal }),
    [peaks, playhead, duration, seek, pitchCorrectionAvailable, hasOriginal],
  );
  // Play along and the sections follow the cue: a little ahead of the sound (playhead.ts).
  const playAlongPlayer = useMemo(() => ({ playhead: cue, duration, seek }), [cue, duration, seek]);
  const { keepPitch, transpose, metronome, metronomeDb } = state.mixer;
  const practiceMixer = useMemo(() => ({ keepPitch, transpose, metronome, metronomeDb }), [keepPitch, transpose, metronome, metronomeDb]);
  const openExport = useCallback(() => setExportOpen(true), []);
  // The tuner listens to the room, so the track pauses while it does.
  const pauseForTuner = useCallback(() => {
    if (playerRef.current.playing) playerRef.current.toggle();
  }, []);
  // The Fix menu's pick, in its dialog: a bigger or a smaller model, one part, or a missing one.
  const [fixMode, setFixMode] = useState<FixMode | null>(null);
  const tauri = inTauri();

  const refreshStatus = useCallback(() => {
    if (!tauri) return;
    engineStatus().then(setStatus, (e) => console.error("engine_status failed", e));
  }, [tauri]);
  useEffect(refreshStatus, [refreshStatus]);

  const refreshSetup = useCallback(() => {
    if (!tauri) return;
    setupStatus().then(setSetup, (e) => console.error("setup_status failed", e));
  }, [tauri]);
  useEffect(refreshSetup, [refreshSetup]);
  // The "engine is ready" note is for the start screen right after the setup only.
  useEffect(() => {
    if (state.phase !== "idle") setSetupJustDone(false);
  }, [state.phase]);

  const showLibrary = useCallback((l: Library) => setLibrary({ status: "ready", library: l }), []);
  const refreshLibrary = useCallback(() => {
    if (!tauri) return;
    libraryList().then(showLibrary, (e) => setLibrary({ status: "error", message: errorMessage(e) }));
  }, [tauri, showLibrary]);
  useEffect(refreshLibrary, [refreshLibrary]);

  // The engine's model list. Asked once per engine command (it takes a few seconds: the engine
  // has to start Python): on the start screen a few seconds after launch, so the progress line and
  // About this track name the model as Settings does, or when results show, or Settings opens.
  const modelsFor = useRef<string | null>(null);
  // `found` is part of the key: an engine installed after a failed lookup is asked again.
  const commandKey = status ? [String(status.found), ...status.command].join("\u0000") : null;
  const loadModels = useCallback(
    (force = false) => {
      if (!tauri || commandKey === null) return;
      if (!force && modelsFor.current === commandKey) return;
      modelsFor.current = commandKey;
      if (status && !status.found) {
        setModels({ status: "error", message: "The engine was not found, so its models cannot be listed." });
        return;
      }
      setModels({ status: "loading" });
      engineModels().then(
        (list) => modelsFor.current === commandKey && setModels({ status: "ready", list }),
        (e) => modelsFor.current === commandKey && setModels({ status: "error", message: errorMessage(e) }),
      );
    },
    [tauri, commandKey, status],
  );
  useEffect(() => {
    // The phone lists its models without starting Python: at once, so a run started in the first
    // seconds names its model too ("HT Demucs 6 is ready", not "htdemucs_6s ready").
    const when = ANDROID ? "now" : whenToListModels({ phase: state.phase, engineFound: status?.found === true, panelOpen: settingsOpen || fixMode === "bigger" || fixMode === "smaller" });
    if (when === "now") loadModels();
    if (when !== "later") return;
    const t = window.setTimeout(() => loadModels(), MODELS_AFTER_LAUNCH_MS);
    return () => window.clearTimeout(t);
  }, [settingsOpen, fixMode, state.phase, status?.found, loadModels]);

  // When the engine said how long the track is: the time left counts from there.
  const runStartedAt = useRef<number | null>(null);
  const runModel = useRef<string | null>(null);
  /** Android: the stopped run this one carried on, so Try again carries it on again. */
  const resumedRun = useRef<string | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const linkRef = useRef(link);
  linkRef.current = link;
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const statusRef = useRef(status);
  statusRef.current = status;
  const modelsRef = useRef(models);
  modelsRef.current = models;

  // A separation that starts, ends, stops or fails: say so, and put the focus on the new
  // heading if the control that was used went away with the old screen (runAnnounce.ts).
  const [runAnnounce, setRunAnnounce] = useState("");
  const prevPhase = useRef(state.phase);
  useEffect(() => {
    const prev = prevPhase.current;
    prevPhase.current = state.phase;
    const error = state.phase === "error" && state.error ? { title: explainError(state.error).title, message: state.error.message } : null;
    const change = phaseChange(prev, state.phase, {
      name: state.inputLabel ?? (state.inputPath ? baseName(state.inputPath) : null),
      parts: state.result?.stems.length ?? 0,
      fromLibrary: !!state.fromLibrary,
      error,
    });
    if (!change) return;
    const active = document.activeElement;
    const heading = !active || active === document.body ? document.getElementById(change.focus) : null;
    // On a phone the heading (the mixer's) is half way down the page: the screen starts at its top.
    heading?.focus(ANDROID ? { preventScroll: true } : undefined);
    setRunAnnounce(heading && change.sayWithFocus !== undefined ? change.sayWithFocus : change.say);
  }, [state.phase, state.error, state.inputLabel, state.inputPath, state.result, state.fromLibrary]);

  // Practice memory (a prototype, off unless readPracticeMemory()): a track reopens as it was
  // left, and loops can be kept. Nothing here runs with the flag off.
  const [practiceOn] = useState(readPracticeMemory);
  const saverRef = useRef<PracticeSaver | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  saverRef.current ??= new PracticeSaver(undefined, undefined, setSaveFailed);
  /** The track whose file has been read: saving starts only after that. */
  const [practiceFor, setPracticeFor] = useState<string | null>(null);
  /** Where the playhead was at the last pause (the position is never saved while playing). */
  const [pausedAt, setPausedAt] = useState(0);
  /** The file as it would be now, for leaving the track and closing the window. */
  const practiceNow = useRef<PracticeFile | null>(null);
  const practiceDir = practiceOn && state.phase === "ready" ? state.runDir : null;
  useEffect(() => {
    if (!practiceDir) return;
    const saver = saverRef.current!;
    let live = true;
    void saver.load(practiceDir).then((got) => {
      if (!live) return;
      const p = playerRef.current;
      let at = 0;
      if (got.status === "ok") {
        dispatch({ type: "practice_restored", practice: got.file, duration: p.duration });
        at = restoredPosition(got.file, p.duration);
        p.restore?.(at);
      }
      setPausedAt(at);
      // A file this app cannot read is left as it is: nothing is written over it.
      setUnreadable(got.status === "invalid");
      if (got.status !== "invalid") saver.begin(practiceDir, got.status === "ok" ? got.file : null);
      setPracticeFor(practiceDir);
    });
    return () => {
      live = false;
      // Leaving the track: what changed is written now, with where the playhead is.
      const last = practiceNow.current;
      saver.end(last ? { ...last, position_s: playerRef.current.playhead.get() } : undefined);
      practiceNow.current = null;
      setPracticeFor(null);
    };
  }, [practiceDir]);
  const { playing } = player;
  useEffect(() => {
    if (!practiceDir || playing) return;
    const ph = playerRef.current.playhead;
    setPausedAt(ph.get());
    // A jump while paused (a seek, back to the start) is where the track now waits.
    return ph.subscribe(setPausedAt);
  }, [practiceDir, playing]);
  useEffect(() => {
    if (!practiceDir || practiceFor !== practiceDir) return;
    const file = toPractice(state.mixer, pausedAt);
    practiceNow.current = file;
    saverRef.current!.change(file);
  }, [practiceDir, practiceFor, state.mixer, pausedAt]);

  // Build up speed: the ladders of the track's kept loops, a file of their own (drills.ts).
  const drillsOn = practiceOn && !ANDROID;
  const drillsSaverRef = useRef<DrillsSaver | null>(null);
  const [drillsSaveFailed, setDrillsSaveFailed] = useState(false);
  const [drillsUnreadable, setDrillsUnreadable] = useState(false);
  drillsSaverRef.current ??= new DrillsSaver(undefined, undefined, setDrillsSaveFailed);
  const [drillsFor, setDrillsFor] = useState<string | null>(null);
  const drillsNow = useRef<DrillsFile | null>(null);
  const drillsDir = drillsOn ? practiceDir : null;
  useEffect(() => {
    if (!drillsDir) return;
    const saver = drillsSaverRef.current!;
    let live = true;
    void saver.load(drillsDir).then((got) => {
      if (!live) return;
      const file = got.status === "ok" ? got.file : toDrillsFile([]);
      dispatch({ type: "drills_restored", drills: file.drills });
      setDrillsUnreadable(got.status === "invalid");
      // Without a ladder there is nothing to write: no file until the first one.
      if (got.status !== "invalid") saver.begin(drillsDir, file);
      setDrillsFor(drillsDir);
    });
    return () => {
      live = false;
      saver.end(drillsNow.current ?? undefined);
      drillsNow.current = null;
      setDrillsFor(null);
    };
  }, [drillsDir]);
  const { drills } = state.mixer;
  useEffect(() => {
    if (!drillsDir || drillsFor !== drillsDir || !drills) return;
    drillsNow.current = toDrillsFile(drills);
    drillsSaverRef.current!.change(drillsNow.current);
  }, [drillsDir, drillsFor, drills]);
  // The window closing: written first, with where the playhead is.
  useEffect(() => {
    if (!practiceOn) return;
    return onWindowClosing(async () => {
      const last = practiceNow.current;
      const written = await Promise.all([
        saverRef.current!.close(last ? { ...last, position_s: playerRef.current.playhead.get() } : undefined),
        drillsSaverRef.current!.close(drillsNow.current ?? undefined),
      ]);
      return written.every(Boolean);
    });
  }, [practiceOn]);
  /** Keep the loop from A to B (Keep, K), and show it in "Play a part on repeat". */
  const keepLoopNow = useCallback(() => {
    const { loop } = stateRef.current.mixer;
    if (loop.a === null || loop.b === null) return;
    dispatch({ type: "keep_loop" });
    openRepeat(true);
  }, [openRepeat]);
  /** A kept loop's button: loop it at its own speed (again: stop looping). */
  const loopKept = useCallback(
    (l: KeptLoop) => {
      const { mixer } = stateRef.current;
      const running = mixer.keptLoops?.[runningKept(mixer.keptLoops, mixer.loop)];
      const stopping = running !== undefined && running.start === l.start && running.end === l.end;
      loopSection(l.start, l.end);
      if (!stopping) dispatch({ type: "set_speed", speed: l.speed });
    },
    [loopSection],
  );
  const removeKept = useCallback((index: number) => dispatch({ type: "remove_kept_loop", index }), []);
  const keptLoops = state.mixer.keptLoops;
  const keepBar = useMemo(() => (practiceOn ? { loops: keptLoops ?? [], onKeep: keepLoopNow } : undefined), [practiceOn, keptLoops, keepLoopNow]);
  const { drill: activeDrill = null, removedLoop = null } = state.mixer;
  useEffect(() => {
    if (!removedLoop) return;
    const timer = setTimeout(() => dispatch({ type: "forget_removed_loop" }), UNDO_LOOP_MS);
    return () => clearTimeout(timer);
  }, [removedLoop]);
  const startDrill = useCallback((drill: Drill) => dispatch({ type: "drill_start", drill }), []);
  const stopDrill = useCallback(() => dispatch({ type: "drill_stop" }), []);
  /** Build up speed on the loop from A to B, from where its ladder was left; again: stop (D). */
  const toggleDrill = useCallback(() => {
    const { mixer } = stateRef.current;
    if (mixer.drill) return stopDrill();
    const { a, b } = mixer.loop;
    if (a === null || b === null) return;
    startDrill(drillFor(mixer.drills, a, b) ?? newDrill(a, b, mixer.speed, mixer.drills));
  }, [startDrill, stopDrill]);
  const hasBeats = beats !== null;
  const clicksOff = clickLevel(metronomeDb) === 0;
  const keptCard = useMemo(
    () =>
      practiceOn
        ? {
            loops: keptLoops ?? [],
            onLoop: loopKept,
            onRemove: removeKept,
            removed: removedLoop?.loop ?? null,
            onUndo: () => dispatch({ type: "undo_remove_loop" }),
            drill: drillsOn
              ? { drills: drills ?? [], active: activeDrill, hasBeats, clicksOff, onStart: startDrill, onStop: stopDrill, onChange: (drill: Drill) => dispatch({ type: "drill_settings", drill }) }
              : undefined,
          }
        : undefined,
    [practiceOn, keptLoops, loopKept, removeKept, removedLoop, drillsOn, drills, activeDrill, hasBeats, clicksOff, startDrill, stopDrill],
  );
  const drillBar = useMemo(
    () =>
      drillsOn
        ? {
            active: activeDrill,
            clicksOff: clicksOff && hasBeats,
            onStart: toggleDrill,
            onStop: stopDrill,
            onContinue: () => {
              const { drill, speed } = stateRef.current.mixer;
              if (drill) startDrill(continuedFrom(drill.drill, speed));
            },
            onBack: () => {
              const { drill } = stateRef.current.mixer;
              if (drill) startDrill(drill.drill);
            },
          }
        : undefined,
    [drillsOn, activeDrill, clicksOff, hasBeats, toggleDrill, startDrill, stopDrill],
  );

  // A change to the parts runs the engine too: one engine run at a time.
  const busy = state.phase === "running" || state.phase === "loading_audio" || state.rework.status === "running";
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // Android's back button (mobile/back.ts): an open menu or dialog first, then the Utilities
  // panel, then a track's page (or an error) goes back to the start screen, at its library.
  // Nothing to go back from: the page does not listen, and the shell puts the app away
  // (MainActivity.kt).
  const overlayOpen = useOverlayOpen(ANDROID);
  const backToLibrary = useRef(false);
  useBackButton(ANDROID && (overlayOpen || utilitiesOpen || state.phase === "ready" || state.phase === "error"), () => {
    if (closeTop()) return;
    if (utilitiesOpenRef.current) {
      closeUtilities();
      return;
    }
    if (busyRef.current) return;
    const phase = stateRef.current.phase;
    if (phase !== "ready" && phase !== "error") return;
    backToLibrary.current = true;
    dispatch({ type: "reset" });
  });
  // On a phone each screen starts at its top, wherever the last one was scrolled to; back from a
  // track, the start screen shows its library.
  useEffect(() => {
    if (!ANDROID) return;
    if (state.phase === "idle" && backToLibrary.current) {
      backToLibrary.current = false;
      document.querySelector(".library-card")?.scrollIntoView({ block: "start" });
    } else {
      window.scrollTo(0, 0);
    }
  }, [state.phase]);

  /** Open a finished run from the library. `inputPath`: the file or link as given now (a file may have moved). */
  const openEntry = useCallback(
    async (entry: LibraryEntry, inputPath?: string) => {
      if (busyRef.current) return;
      setLibraryProblem(null);
      try {
        const outcome = await libraryOpen(entry.id);
        setLinkDialogOpen(false);
        dispatch({ type: "library_opened", outcome, entry, inputPath: inputPath ?? entry.input, label: entryLabel(entry) });
      } catch (err) {
        setLibraryProblem(`“${entry.title}” could not be opened: ${errorMessage(err)}`);
        refreshLibrary();
      }
    },
    [refreshLibrary],
  );

  /**
   * Run the engine on a file path or a link (`label` names a link's run, `meta` is kept with it).
   * A file already in the library opens from there at once, unless `force` (separate again).
   */
  const processInput = useCallback(async (
    input: string,
    opts: {
      label?: string | null;
      isLink?: boolean;
      meta?: RunMeta | null;
      force?: boolean;
      /** Separate with this model instead of the one chosen in Settings. */
      model?: string | null;
      /** Separate this library track again from the original it kept (nothing is fetched). */
      fromRun?: string | null;
      /** Android: carry on with a separation the system stopped half way (this run folder). */
      resume?: string | null;
    } = {},
  ) => {
    if (busyRef.current) return;
    // A link's card has already offered the library's copy: starting it means separating again.
    // A model chosen in Settings since the track was separated is a reason to separate it again.
    if (!opts.force && !opts.isLink && !opts.resume && tauri) {
      const hit = await libraryFind([input]).catch(() => null);
      const chosenModel = statusRef.current?.model ?? null;
      if (hit && (chosenModel === null || chosenModel === hit.model)) return openEntry(hit, input);
    }
    busyRef.current = true;
    resumedRun.current = opts.resume ?? null;
    setLibraryProblem(null);
    setPreviousVersion(null);
    setCancelling(false);
    setLinkDialogOpen(false);
    setFixMode(null);
    runStartedAt.current = null;
    runModel.current = opts.model ?? null;
    dispatch({ type: "run_requested", inputPath: input, label: opts.label ?? null, isLink: opts.isLink ?? false });
    const onMessage = (m: RunMessage) => {
      if (m.kind === "started") dispatch({ type: "run_started", runDir: m.run_dir });
      else if (m.kind === "engine") dispatch({ type: "engine_event", event: m.event });
      // stderr lines go to the activity log (Settings), kept by the shell: not shown here.
    };
    try {
      const outcome = opts.resume
        ? await resumeRunApi(opts.resume, onMessage)
        : opts.fromRun
        ? await separateAgainApi(opts.fromRun, opts.model ?? null, onMessage)
        : await startRun(input, onMessage, opts.isLink ? opts.label : null, opts.isLink ? opts.meta : null, opts.model ?? null);
      dispatch({ type: "run_succeeded", outcome });
      if (opts.fromRun) setPreviousVersion(opts.fromRun);
    } catch (err) {
      dispatch({ type: "run_failed", error: toAppError(err) });
    } finally {
      setCancelling(false);
      // A finished run is now in the library; a stopped one may have left an unfinished folder.
      refreshLibrary();
    }
  }, [tauri, openEntry, refreshLibrary]);
  const processFile = useCallback((path: string) => processInput(path), [processInput]);

  // ---------- links ----------

  /** Ask the engine what a link would fetch. Text that holds no link fails at once, plainly. */
  const lookUp = useCallback(
    (text: string, opts: { fromCollection?: boolean; focus?: boolean } = {}) => {
      if (!tauri) return;
      const url = linkFromText(text);
      const seq = ++lookupSeq.current;
      linkDispatch({ type: "lookup_started", url: url ?? text.trim(), seq, fromCollection: opts.fromCollection });
      setFocusCard(opts.focus ?? true);
      if (!url) {
        linkDispatch({
          type: "lookup_failed",
          seq,
          error: { kind: "invalid_input", message: "Not a usable link: it should start with https://.", reason: "unsupported" },
        });
        return;
      }
      // Separated before? The library answers at once, long before the lookup does.
      const checkLibrary = (inputs: string[]) =>
        libraryFind(inputs).then(
          (entry) => linkDispatch({ type: "library_hit", seq, entry }),
          () => {},
        );
      void checkLibrary([url]);
      resolveLink(url).then(
        (resolved) => {
          linkDispatch({ type: "lookup_done", seq, resolved });
          // The page that will be fetched may have been separated from another link.
          if (resolved.kind === "track" && resolved.page_url !== url) void checkLibrary([url, resolved.page_url]);
        },
        (err) => linkDispatch({ type: "lookup_failed", seq, error: toAppError(err) }),
      );
    },
    [tauri],
  );

  /** Songs by artist or title (Deezer); picking one looks it up like a pasted Deezer link. */
  const search = useCallback(
    (text: string) => {
      if (!tauri) return;
      const query = text.trim().replace(/\s+/g, " ");
      if (!query) return;
      const seq = ++lookupSeq.current;
      linkDispatch({ type: "search_started", query, seq });
      setFocusCard(true);
      searchTracks(query).then(
        (found) => linkDispatch({ type: "search_done", seq, found }),
        (err) => linkDispatch({ type: "lookup_failed", seq, error: toAppError(err) }),
      );
    },
    [tauri],
  );

  /** Enter in the field: a link is looked up, anything else is searched for. */
  const submitField = useCallback((text: string) => (linkFromText(text) ? lookUp(text) : search(text)), [lookUp, search]);

  /** A link arrived by paste, drop or shortcut file: show it where the user is. */
  const openLink = useCallback(
    (url: string) => {
      if (busyRef.current) return;
      if (stateRef.current.phase === "ready") setLinkDialogOpen(true);
      else if (stateRef.current.phase === "error") dispatch({ type: "reset" });
      lookUp(url);
    },
    [lookUp],
  );

  const startLink = useCallback(() => {
    const upload = chosenUpload(linkRef.current);
    if (upload) void processInput(upload.url, { label: upload.title, isLink: true, meta: chosenMeta(linkRef.current), force: true });
  }, [processInput]);

  /** The library folder of the track in the mixer (its id). */
  const currentRunId = () => {
    const dir = stateRef.current.runDir;
    return dir ? (dir.split(/[\\/]/).filter(Boolean).pop() ?? null) : null;
  };

  /** Change the loaded track's parts; the mixer keeps playing and swaps in what changed. */
  const rework = useCallback(
    async (change: ReworkChange) => {
      const id = currentRunId();
      if (!id || busyRef.current) return;
      busyRef.current = true;
      dispatch({ type: "rework_started", change });
      const onMessage = (m: RunMessage) => {
        if (m.kind === "engine") dispatch({ type: "rework_event", event: m.event });
      };
      try {
        const outcome = await reworkTrack(id, change, onMessage);
        dispatch({ type: "rework_succeeded", outcome });
      } catch (err) {
        dispatch({ type: "rework_failed", error: toAppError(err) });
      } finally {
        refreshLibrary();
      }
    },
    [refreshLibrary],
  );

  const cancelRework = useCallback(() => {
    dispatch({ type: "rework_cancelling" });
    cancelRun().catch((e) => console.error("cancel failed", e));
  }, []);

  /** Separate the whole loaded track again with `model`, from the original it kept. */
  const separateWith = useCallback(
    (model: string) => {
      const s = stateRef.current;
      const id = currentRunId();
      if (!s.inputPath || !id) return;
      void processInput(s.inputPath, {
        label: s.inputLabel,
        isLink: s.inputIsLink,
        meta: s.fromLibrary ? entryMeta(s.fromLibrary) : null,
        force: true,
        model,
        fromRun: id,
      });
    },
    [processInput],
  );

  const deleteRuns = useCallback(
    async (ids: string[], unfinishedOnly?: boolean) => {
      try {
        for (const id of ids) showLibrary(await libraryDelete(id, unfinishedOnly));
      } catch (err) {
        refreshLibrary();
        throw new Error(errorMessage(err));
      }
    },
    [showLibrary, refreshLibrary],
  );

  const choose = useCallback(async () => {
    if (!tauri || busyRef.current) return;
    // Android: its own picker; the file arrives as an event (below), copied into the app.
    if (ANDROID) return androidBridge()?.pickFile();
    const picked = await open({
      multiple: false,
      directory: false,
      title: "Choose a video or audio file",
      filters: [
        { name: "Video or audio", extensions: ACCEPTED_EXTENSIONS },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (typeof picked === "string") void processFile(picked);
  }, [tauri, processFile]);

  const cancel = useCallback(() => {
    setCancelling(true);
    cancelRun().catch((e) => console.error("cancel failed", e));
  }, []);

  // OS drag and drop (Tauri gives real file paths; HTML5 drop events do not).
  useEffect(() => {
    if (!tauri || ANDROID) return;
    let unlisten: Promise<() => void>;
    try {
      unlisten = getCurrentWebview().onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") setDragging(!busyRef.current);
        else if (p.type === "leave") setDragging(false);
        else if (p.type === "drop") {
          setDragging(false);
          const path = p.paths[0];
          if (!path) return;
          // A dropped Internet shortcut (.url from a browser, .webloc on macOS) is a link.
          if (/\.(url|webloc)$/i.test(path)) {
            linkFromShortcut(path).then((url) => (url ? openLink(url) : void processFile(path)), () => void processFile(path));
          } else void processFile(path);
        }
      });
    } catch (err) {
      console.warn("drag and drop unavailable:", err);
      return;
    }
    return () => {
      void unlisten.then((f) => f());
    };
  }, [tauri, processFile, openLink]);

  // Ctrl+V anywhere: a link in the clipboard is looked up at once. Pasting into another field
  // (Settings) is left alone; pasting into the link field replaces its text and looks it up.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const field = target?.closest("input, textarea, select, [contenteditable='true']");
      if (field && field.id !== "link-input") return;
      if (settingsOpen || exportOpen) return;
      const url = linkFromText(e.clipboardData?.getData("text/plain") ?? "");
      if (!url) return;
      e.preventDefault();
      openLink(url);
    };
    // A link dragged from a browser, where the webview delivers it as text (the browser preview).
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("text/uri-list")) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      const url = linkFromText(e.dataTransfer?.getData("text/uri-list")?.split(/\r?\n/).find((l) => l && !l.startsWith("#")) ?? "");
      if (!url) return;
      e.preventDefault();
      openLink(url);
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [openLink, settingsOpen, exportOpen]);

  // Android: a file picked or shared to the app (copied into it), or text shared to it: a link
  // is looked up as if pasted, other words are searched for.
  const [phoneUpdate, setPhoneUpdate] = useState<Extract<import("./mobile/android").AndroidEvent, {type: "update"}> | null>(null);
  const androidHandlers = useRef({ processFile, openLink, search });
  androidHandlers.current = { processFile, openLink, search };
  useEffect(() => {
    if (!ANDROID) return;
    const unsubscribe = onAndroidEvent((ev) => {
      if (ev.type === "update") { setPhoneUpdate(ev); return; }
      const h = androidHandlers.current;
      if (ev.type === "file") void h.processFile(ev.path);
      else if (ev.type === "file_failed") setLibraryProblem(`The file could not be read: ${ev.message}`);
      else if (ev.type === "text") {
        const url = linkFromText(ev.text);
        if (url) h.openLink(url);
        else {
          linkDispatch({ type: "text", text: ev.text });
          h.search(ev.text);
        }
      }
    });
    androidBridge()?.checkUpdate?.();
    return unsubscribe;
  }, []);

  // Android may stop the app during a long separation: those runs can carry on from where they were.
  const [resumables, setResumables] = useState<Resumable[]>([]);
  useEffect(() => {
    if (ANDROID && state.phase === "idle") resumableRuns().then(setResumables, () => setResumables([]));
  }, [state.phase]);

  // Mixer keyboard shortcuts (the rules are in mixer/shortcuts.ts). Off while a dialog is open.
  const dialogOpen = settingsOpen || exportOpen || linkDialogOpen || fixMode !== null;

  // Esc closes the Utilities panel from anywhere (inside it, the panel does it first), unless a
  // dialog or a menu is open: then Esc is theirs.
  useEffect(() => {
    if (!utilitiesOpen || dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="menu"]')) return;
      e.preventDefault();
      closeUtilities();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [utilitiesOpen, dialogOpen, closeUtilities]);
  useEffect(() => {
    if (state.phase !== "ready" || dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const shortcut = shortcutFor({
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        repeat: e.repeat,
        shiftKey: e.shiftKey,
        target,
        focusVisible: target ? focusVisible(target) : undefined,
      }, {
        letters: letterShortcuts,
        outsideMixer: outsideMixer(target),
        keep: practiceOn,
        drill: drillsOn,
      });
      if (!shortcut) return;
      e.preventDefault();
      const p = playerRef.current;
      switch (shortcut) {
        case "toggle_play":
          return p.toggle();
        case "seek_back":
        case "seek_forward":
          return p.skip(shortcut === "seek_back" ? -SKIP_SECONDS : SKIP_SECONDS);
        case "slower":
        case "faster":
          return dispatch({ type: "step_speed", delta: shortcut === "slower" ? -1 : 1 });
        case "mute":
        case "solo":
          return dispatch({ type: "toggle_focused", what: shortcut });
        case "row_up":
        case "row_down":
          return dispatch({ type: "focus_step", delta: shortcut === "row_up" ? -1 : 1 });
        case "loop_a":
        case "loop_b":
          return dispatch({
            type: "set_loop_point",
            which: shortcut === "loop_a" ? "a" : "b",
            time: p.playhead.get(),
            duration: p.duration,
            ...(snapBeatsRef.current ? { beats: snapBeatsRef.current } : {}),
          });
        case "toggle_loop":
          return dispatch({ type: "toggle_loop" });
        case "toggle_original":
          return dispatch({ type: "set_listen", listen: stateRef.current.mixer.listen === "original" ? "parts" : "original" });
        case "keep_loop":
          return keepLoopNow();
        case "toggle_drill":
          return toggleDrill();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.phase, dialogOpen, letterShortcuts, practiceOn, keepLoopNow, drillsOn, toggleDrill]);

  // The export dialog belongs to the loaded track: close it when the track goes away.
  useEffect(() => {
    if (state.phase !== "ready") {
      setExportOpen(false);
      setFixMode(null);
    }
  }, [state.phase]);

  // Test hook for automated end-to-end checks in development builds only:
  // lets a script start a run on a known file and read the UI state.
  useEffect(() => {
    if (!TEST_HOOKS) return;
    (window as unknown as Record<string, unknown>).__musicEncoderTest = {
      processFile: (path: string) => processFile(path),
      // Always separates, even a file already in the library (the checks that time or cancel a run).
      separateFile: (path: string) => processInput(path, { force: true }),
      lookUp: (text: string) => openLink(text),
      search: (text: string) => search(text),
      library: () => libraryRef.current,
      openEntry: (id: string) => {
        const l = libraryRef.current;
        const entry = l.status === "ready" ? l.library.entries.find((e) => e.id === id) : undefined;
        return entry ? openEntry(entry) : Promise.reject(new Error(`no library entry ${id}`));
      },
      refreshLibrary: () => refreshLibrary(),
      link: () => linkRef.current,
      chooseMatch: (url: string) => linkDispatch({ type: "choose", url }),
      startLink: () => startLink(),
      state: () => stateRef.current,
      player: () => {
        const { peaks, playhead, ...rest } = playerRef.current;
        return { ...rest, position: playhead.get(), peakCounts: Object.fromEntries(Object.entries(peaks).map(([k, v]) => [k, v.length])) };
      },
      dispatch,
      reloadModels: () => loadModels(true),
      models: () => modelsRef.current,
      rework: (change: ReworkChange) => rework(change),
      separateWith: (model: string) => separateWith(model),
      // Where this copy keeps its runs (a development build has its own folder per checkout).
      runsDir: () => engineStatus().then((s) => s.runs_dir),
    };
  }, [processFile, processInput, loadModels, openLink, startLink, search, openEntry, refreshLibrary, rework, separateWith]);

  // ---------- how long things take (estimate.ts) ----------
  const entries = library.status === "ready" ? library.library.entries : [];
  const modelList = models.status === "ready" ? models.list : null;
  const previousEntry = previousVersion ? (entries.find((e) => e.id === previousVersion) ?? null) : null;
  const device = likelyDevice(status?.extra_args ?? [], entries, modelList?.default ?? null, modelList?.accelerator ?? null);
  /** The model a new run will use: the one asked for, else Settings', else the engine's default, else the latest run's. */
  const nextModel = (asked: string | null) =>
    asked ?? status?.model ?? (modelList ? (device === "cpu" ? (modelList.default_cpu ?? modelList.default) : modelList.default) : null) ?? entries[0]?.model ?? null;
  /** The MB `model` still downloads before its first run, when the engine says its weights are not here. */
  const pendingDownloadMb = (model: string | null) => {
    const m = modelList?.models.find((x) => x.name === model);
    return m?.downloaded === false && (m.download_mb ?? 0) > 0 ? m.download_mb! : null;
  };
  const runEstimate = (durationS: number, model: string | null = null) => {
    const m = nextModel(model);
    return m ? estimateRun(m, device, durationS, entries) : null;
  };
  const runWording = (model: string | null = null) => {
    const m = nextModel(model);
    return m ? estimateWording(m, device, entries) : "about";
  };
  // The clock of the time left starts when the engine says how long the track is.
  const durationKnown = state.phase === "running" ? state.progress.durationS : null;
  useEffect(() => {
    if (durationKnown !== null && runStartedAt.current === null) runStartedAt.current = Date.now();
  }, [durationKnown]);
  // That clock starts after the engine has started and decoded: its start is behind us.
  const fullRun = durationKnown !== null ? runEstimate(durationKnown, runModel.current) : null;
  const progressSeconds = fullRun !== null ? Math.max(1, fullRun - ENGINE_START_S) : null;
  const progressEstimate =
    progressSeconds !== null && runStartedAt.current !== null ? { seconds: progressSeconds, since: runStartedAt.current, wording: runWording(runModel.current) } : null;

  const trackS = state.result?.audio.duration_s ?? 0;
  // One object while nothing it shows changes, so the memoised mixer is not re-rendered by play
  // and pause; the handlers it calls are always the latest ones.
  const fixHandlers = useRef({ rework, cancelRework, loadModels, estimate: (kind: Parameters<FixContext["estimate"]>[0], model: string | null) => estimateChange(kind, model, device, trackS, entries) });
  fixHandlers.current = { rework, cancelRework, loadModels, estimate: (kind, model) => estimateChange(kind, model, device, trackS, entries) };
  const fixContext: FixContext | null = useMemo(
    () =>
      tauri && state.result && state.runDir
        ? {
            result: state.result,
            models,
            rework: state.rework,
            estimate: (kind, model) => fixHandlers.current.estimate(kind, model),
            onChange: (change) => void fixHandlers.current.rework(change),
            onCancel: () => fixHandlers.current.cancelRework(),
            onDismiss: () => dispatch({ type: "rework_dismissed" }),
            onReloadModels: () => fixHandlers.current.loadModels(true),
            onOpen: () => fixHandlers.current.loadModels(),
            hasOriginal: player.hasOriginal,
          }
        : null,
    [tauri, state.result, state.runDir, models, state.rework, player.hasOriginal],
  );

  // A run that failed in the model or the graphics card: the lighter model is one click away.
  const LIGHTER = "htdemucs_6s";
  const failedModel = state.phase === "error" ? nextModel(runModel.current) : null;
  const lighterRetry =
    state.phase === "error" &&
    state.inputPath &&
    ["separation", "model", "device"].includes(state.error?.engine_error_type ?? "") &&
    failedModel !== LIGHTER
      ? {
          label: "Try the lighter model",
          why: `${modelList ? modelName(modelList, LIGHTER) : "The lighter model"} needs much less graphics memory and runs well on the processor; its parts are a little less clean.`,
          run: () =>
            void processInput(state.inputPath!, {
              label: state.inputLabel,
              isLink: state.inputIsLink,
              meta: state.inputIsLink ? chosenMeta(link) : null,
              force: true,
              model: LIGHTER,
            }),
        }
      : null;

  const linkField = (label?: string) => (
    <LinkField
      link={link}
      label={label}
      disabled={!tauri}
      onText={(text) => linkDispatch({ type: "text", text })}
      onSubmit={submitField}
      onClear={() => linkDispatch({ type: "clear" })}
    />
  );
  const linkCard = (visible: boolean) =>
    visible ? (
      <LinkCard
        link={link}
        autoFocus={focusCard}
        onChoose={(url) => linkDispatch({ type: "choose", url })}
        onStart={startLink}
        onOpenHit={(entry) => void openEntry(entry)}
        onPickTrack={(url) => lookUp(url, { fromCollection: true })}
        onBackToCollection={() => linkDispatch({ type: "back_to_collection" })}
        onClear={() => linkDispatch({ type: "clear" })}
        estimateFor={(d) => runEstimate(d)}
        estimateWording={runWording()}
        modelDownloadMb={pendingDownloadMb(nextModel(null))}
      />
    ) : null;

  // The current track stays until a file is really picked (starting a run resets the state):
  // closing the file dialog must not throw away the track being listened to.
  const newFile = () => void choose();

  // The words in the field narrow the library too; a link does not.
  const libraryFilter = linkFromText(link.text) ? "" : link.text;
  const libraryPanel = (headingLevel: 2 | 3, filter = libraryFilter, find: ReactNode = null) => (
    <LibraryPanel
      find={find}
      state={library}
      filter={filter}
      openRunDir={state.phase === "ready" ? state.runDir : null}
      onOpen={(entry) => void openEntry(entry)}
      onDelete={deleteRuns}
      headingLevel={headingLevel}
      problem={libraryProblem}
    />
  );

  const setupScreen = tauri
    ? chooseSetupMode({
        setup,
        engineFound: status ? status.found : null,
        engineSource: status?.source ?? null,
        idle: state.phase === "idle",
        asked: setupAsked,
        updateLater,
      })
    : null;

  // The setup screen unmounts with the focus in it: put the focus on what replaces it.
  useEffect(() => {
    if (setupScreen || !focusAfterSetup) return;
    if (focusAfterSetup === "done") setupDoneRef.current?.focus();
    else document.querySelector<HTMLButtonElement>(".dropzone .btn-primary")?.focus();
    setFocusAfterSetup(null);
  }, [setupScreen, focusAfterSetup]);

  return (
    <div className={`app${dragging ? " app-dragging" : ""}${state.phase === "ready" ? " app-with-player" : ""}`}>
      <header className="topbar">
        <div className="topbar-inner">
          <h1 className="brand">
            <LogoMark size={34} />
            Toolshed
          </h1>
          {state.inputPath && (
            // The phone's path is the app's own copy, which means nothing to whoever hears it read.
            <span className="current-file" title={ANDROID ? undefined : state.inputPath}>
              {state.inputLabel ?? baseName(state.inputPath)}
            </span>
          )}
          <div className="topbar-actions">
            {ANDROID && phoneUpdate && state.phase === "idle" && !setupScreen && (
              <button type="button" className="btn btn-sm btn-ghost"
                disabled={phoneUpdate.state === "downloading"}
                onClick={() => androidBridge()?.installUpdate?.()}>
                {phoneUpdate.state === "downloading" ? "Downloading update..."
                  : phoneUpdate.state === "failed" ? "Update failed - Retry"
                  : phoneUpdate.state === "permission" ? "Continue update"
                  : "Update available"}
              </button>
            )}
            {tauri && !ANDROID && <UpdateButton idle={state.phase === "idle" && !setupScreen} />}
            {state.phase === "ready" && fixContext && (
              <FixMenu fix={fixContext} onPick={setFixMode} />
            )}
            {(state.phase === "ready" || state.phase === "error") && (
              <OpenTrackPill
                disabled={!tauri}
                onLibrary={() => {
                  refreshLibrary();
                  setLinkDialog("library");
                }}
                onNew={() => setLinkDialog("new")}
              />
            )}
            <button
              type="button"
              className="btn btn-sm utilities-toggle"
              aria-expanded={utilitiesOpen}
              aria-controls={utilitiesOpen ? "utilities-panel" : undefined}
              onClick={() => (utilitiesOpen ? setUtilitiesOpen(false) : setUtilitiesOpen(true))}
              data-testid="open-utilities"
            >
              <Icon name="metronome" size={18} />
              <span className="btn-words">Utilities</span>
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { refreshStatus(); setSettingsOpen(true); }} disabled={!tauri}>
              <Icon name="settings" size={18} />
              <span className="btn-words">Settings</span>
            </button>
            {/* The mixer's keyboard shortcuts, last: the window's top right corner. */}
            {state.phase === "ready" && !ANDROID && <ShortcutsHelp />}
          </div>
        </div>
        <hr className="divider" />
      </header>

      <main>
        {/* Always on the page, so the words are read whatever screen mounts next. */}
        <p className="visually-hidden" role="status" data-testid="run-announce">
          {runAnnounce}
        </p>
        {!tauri && (
          <div className="sketch alert alert-warning">
            <Icon name="warning" />
            <p>
              Running in a plain browser: file processing needs the desktop app (<code>npm run tauri dev</code>).
            </p>
          </div>
        )}
        {/* Where the library is in view (the start screen, the dialog), the reason is shown in it. */}
        {libraryProblem && state.phase !== "idle" && !linkDialogOpen && (
          <div className="sketch alert alert-warning" role="alert">
            <Icon name="warning" />
            <p>{libraryProblem}</p>
          </div>
        )}
        {previousEntry && state.phase === "ready" && currentRunId() !== previousEntry.id && (
          <div className="sketch alert alert-info" role="status" data-testid="previous-version">
            <Icon name="info" />
            <p>
              The first version ({modelList ? modelName(modelList, previousEntry.model) : previousEntry.model}, {formatBytes(previousEntry.bytes)}) is
              still in the Library.{" "}
              <button
                type="button"
                className="link"
                onClick={() => {
                  setPreviousVersion(null);
                  deleteRuns([previousEntry.id]).catch((e) => setLibraryProblem(errorMessage(e)));
                }}
              >
                Remove it
              </button>{" "}
              <button type="button" className="link" onClick={() => setPreviousVersion(null)}>
                Keep both
              </button>
            </p>
          </div>
        )}
        {state.warnings.map((w) => (
          <div key={w} className="sketch alert alert-warning" role="status">
            <Icon name="warning" />
            <p>{w}</p>
          </div>
        ))}

        {state.phase === "idle" && setupScreen ? (
          <EngineSetup
            key={setupScreen}
            status={setup!}
            mode={setupScreen}
            onDone={() => {
              setSetupAsked(false);
              setSetupJustDone(true);
              setFocusAfterSetup("done");
              refreshStatus();
              refreshSetup();
            }}
            onOpenSettings={() => {
              refreshStatus();
              setSettingsOpen(true);
            }}
            // Opened from Settings over a working engine: going back keeps it. An update can wait.
            onLater={
              setupScreen === "update"
                ? () => {
                    setUpdateLater(true);
                    setFocusAfterSetup("start");
                  }
                : setupAsked && status?.found
                  ? () => {
                      setSetupAsked(false);
                      setFocusAfterSetup("start");
                      refreshStatus();
                    }
                  : null
            }
            laterLabel={setupScreen === "update" ? "Update later" : "Back to the start screen"}
            focusOnMount={setupAsked}
          />
        ) : null}
        {state.phase === "idle" && !setupScreen && setupJustDone && (
          <div className="sketch alert alert-success setup-done" role="status" data-testid="setup-done" tabIndex={-1} ref={setupDoneRef}>
            <Icon name="tick" />
            <p>The engine is ready. Drop a file, paste a link or search for a song to separate it.</p>
          </div>
        )}
        {state.phase === "idle" && !setupScreen && (
          <>
            {resumables.map((r) => (
              <div key={r.id} className="sketch alert alert-warning resume-note" role="status">
                <Icon name="warning" />
                <p>“{r.title}” stopped half way.</p>
                <span className="resume-actions">
                  <button type="button" className="btn btn-sm" onClick={() => void processInput(r.title, { label: r.title, resume: r.id, force: true })}>
                    Carry on
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label={`Remove “${r.title}”`}
                    onClick={() => {
                      setResumables((all) => all.filter((x) => x.id !== r.id));
                      deleteRuns([r.id]).catch(() => resumableRuns().then(setResumables, () => {}));
                    }}
                  >
                    Remove
                  </button>
                </span>
              </div>
            ))}
            <DropZone
              dropWords={!ANDROID}
              onChoose={choose}
              dragging={dragging}
              status={status}
              models={models.status === "ready" ? models.list : null}
              onOpenSettings={() => setSettingsOpen(true)}
              linkField={linkField()}
              linkCard={linkCard(!linkDialogOpen)}
              returning={library.status === "ready" && library.library.entries.length > 0}
            />
            {tauri && <div className="sketch card library-card">{libraryPanel(2)}</div>}
          </>
        )}

        {state.phase === "running" && (
          <ProgressPanel
            inputPath={state.inputPath}
            inputLabel={state.inputLabel}
            isLink={state.inputIsLink}
            progress={state.progress}
            onCancel={cancel}
            cancelling={cancelling}
            estimate={progressEstimate}
            models={modelList}
          />
        )}

        {state.phase === "loading_audio" && state.result && <LoadingPanel loaded={player.loaded} total={state.result.stems.length} />}

        {state.phase === "ready" && state.result && (
          <div className="results">
            <div className="results-side">
              <DescriptionPanel result={state.result} models={modelList} chordsKey={chords?.key ?? null} />
              {unreadable && <small role="status">Practice file unreadable. Saving is off for this track.</small>}
              {drillsUnreadable && <small role="status">Build up speed file unreadable. Its progress is not saved for this track.</small>}
              {(saveFailed || drillsSaveFailed) && <button type="button" className="btn btn-sm" onClick={() => void Promise.all([saverRef.current!.flush(), drillsSaverRef.current!.flush()])}>Retry saving practice</button>}
              <PracticeCard
                mixer={practiceMixer}
                dispatch={dispatch}
                pitchCorrectionAvailable={pitchCorrectionAvailable}
                hasBeats={beats !== null}
                countIn={countInControl}
              />
              <RepeatCard sections={sections} playhead={cue} onSeek={seek} loop={state.mixer.loop} onLoop={loopSection} open={repeatOpen} onOpen={openRepeat} kept={keptCard} />
            </div>
            <Mixer stems={state.result.stems} mixer={state.mixer} player={mixerPlayer} dispatch={dispatch} onExport={openExport} originalButton={ANDROID} fix={fixContext} />
            {state.runDir && (
              <PlayAlong
                key={JSON.stringify([state.runDir, state.result.stem_revision, ...state.result.stems.map(s => s.path)])}
                runDir={state.runDir}
                result={state.result}
                player={playAlongPlayer}
                transpose={state.mixer.transpose}
                onChords={setChords}
                onSections={setSections}
                loop={state.mixer.loop}
                onLoop={loopSection}
                transcribes={!ANDROID}
              />
            )}
          </div>
        )}

        {state.phase === "error" && state.error && (
          <ErrorPanel
            error={state.error}
            onRetry={
              state.inputPath
                ? () =>
                    processInput(state.inputPath!, {
                      label: state.inputLabel,
                      isLink: state.inputIsLink,
                      meta: state.inputIsLink ? chosenMeta(link) : null,
                      force: true,
                      resume: resumedRun.current,
                    })
                : null
            }
            onNewFile={newFile}
            onOpenSettings={() => setSettingsOpen(true)}
            onBackToLink={state.inputIsLink && link.lookup.status !== "empty" ? () => dispatch({ type: "reset" }) : null}
            alternative={lighterRetry}
          />
        )}
      </main>

      {state.phase === "ready" && state.result && <PlayerBar player={player} mixer={state.mixer} dispatch={dispatch} keep={keepBar} snapBeats={snapBeats} drill={drillBar} />}

      {/* Put beside the app in the page (a portal into <body>), not in it: the app's layout
          follows its own width (a container, styles.css), which the panel takes from it when
          docked. */}
      {(utilitiesOpen || utilitiesLeaving) &&
        createPortal(<UtilitiesPanel open={utilitiesOpen} playing={player.playing} onListen={pauseForTuner} onClose={closeUtilities} phone={ANDROID} />, document.body)}

      {dragging && state.phase !== "idle" && (
        <div className="drop-overlay" aria-hidden>
          <span className="drop-overlay-text">Drop to process this file</span>
        </div>
      )}

      {exportOpen && state.phase === "ready" && state.result && (
        <ExportPanel result={state.result} inputPath={state.inputPath} mixer={state.mixer} player={player} onClose={() => setExportOpen(false)} />
      )}

      {fixMode === "part" && fixContext && state.phase === "ready" && (
        <FixDialog fix={fixContext} mixer={state.mixer} onClose={() => setFixMode(null)} />
      )}

      {fixMode === "missing" && fixContext && state.phase === "ready" && (
        <MissingPartDialog fix={fixContext} onShow={(name) => dispatch({ type: "show_missing_part", name })} onClose={() => setFixMode(null)} />
      )}

      {(fixMode === "bigger" || fixMode === "smaller") && state.phase === "ready" && fixContext && (
        <TryModelDialog
          models={models}
          target={triesFor(fixContext).find((t) => t.direction === fixMode) ?? null}
          estimate={(model) => estimateRun(model, device, trackS, entries)}
          wording={(model) => estimateWording(model, device, entries)}
          onReload={() => loadModels(true)}
          onStart={separateWith}
          onClose={() => setFixMode(null)}
        />
      )}

      {linkDialog === "new" && (
        <Modal titleId="link-dialog-title" closeLabel="Close" className="link-dialog" initialFocus="link-input" onClose={() => setLinkDialog(null)}>
          <h2 id="link-dialog-title">New track</h2>
          {linkField()}
          <p className="dialog-file">
            <button type="button" className="btn" onClick={newFile}>
              <Icon name="folder" size={18} />
              Choose a file…
            </button>
          </p>
          {linkCard(true)}
        </Modal>
      )}

      {linkDialog === "library" && (
        <Modal titleId="library-title" closeLabel="Close" className="link-dialog library-dialog" onClose={() => setLinkDialog(null)}>
          {libraryPanel(
            2,
            libraryQuery,
            <p className="library-find">
              <label className="label" htmlFor="library-find">
                Find in your library
              </label>
              <input
                id="library-find"
                className="input"
                type="text"
                placeholder="Artist or song"
                autoComplete="off"
                spellCheck={false}
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                onKeyDown={(e) => {
                  // Escape empties the field first, then closes the dialog (as in the link field).
                  if (e.key === "Escape" && libraryQuery) {
                    e.preventDefault();
                    setLibraryQuery("");
                  }
                }}
              />
            </p>,
          )}
        </Modal>
      )}

      {settingsOpen && (
        <SettingsPanel
          status={status}
          models={models}
          onSaveActivityLog={inTauri() ? activitySave : null}
          appearance={appearance}
          onAppearance={inTauri() ? chooseAppearance : null}
          zoom={zoom}
          onZoom={inTauri() ? chooseZoom : null}
          phone={ANDROID}
          onClose={() => setSettingsOpen(false)}
          onSave={async (command, extraArgs) => {
            // A new engine command means a new model list: the effect above reloads it.
            setStatus(await setEngineCommand(command, extraArgs));
          }}
          onChooseModel={async (model) => {
            setStatus(await setEngineModel(model));
          }}
          onReloadModels={() => loadModels(true)}
          modelTiming={(m) => ownTiming(m, device, entries)}
          letterShortcuts={letterShortcuts}
          onLetterShortcuts={(on) => {
            setLetterShortcuts(on);
            writeLetterShortcuts(on);
          }}
          onSetUpEngine={
            setup?.available && state.phase === "idle"
              ? () => {
                  setSettingsOpen(false);
                  setSetupAsked(true);
                }
              : null
          }
        />
      )}
    </div>
  );
}
