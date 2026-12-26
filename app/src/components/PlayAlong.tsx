// "Play along": the chords (with how to play each), the lyrics with the chords over the words,
// and a guitar or bass tab of the open track, made by the engine on request (engine/CONTRACT.md,
// "Play along"), kept in the track's run folder so they reopen at once, and drawn in step with
// the player. One job runs at a time. Play, the speed and the loop are in the player bar at the
// bottom of the window, always in view.
//
// v0.3: two tabs, Chords (the shapes, the chord line and the lyrics under them) first, and Tab,
// marked Beta. Automatic lyrics require an artist, a title and opt-in.
// v0.3.2: Tab also offers the drum sheet (kick, snare, hi-hat), Beta too.
// v0.4.1: Chords and Tab are two cards, one under the other, instead of two tabs of one card.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type ReactElement } from "react";
import type { AppError, EngineResult } from "../contract";
import { stemLabel } from "../describe";
import { copyText } from "../clipboard";
import { cancelPlayAlong, loadPlayAlong, runPlayAlong, SPEECH_MODEL_MB, speechModelReady } from "../playalong/api";
import {
  defaultPart,
  initialPlayAlong,
  jobForPart,
  jobWords,
  playAlongError,
  playAlongReducer,
  runningWords,
  shouldFetchLyrics,
  tabStem,
  transposeAdvice,
  validTab,
  type PlayAlongState,
} from "../playalong/state";
import { chordName, chordsOverLine, clock, keyName, lineEnds, lyricLines, namedSections, nowAndNext, sectionAt, sectionOpenedBy, tabAsText } from "../playalong/timeline";
import type { ChordSegment, ChordsResult, DrumsResult, Job, LyricLine, LyricsQuery, LyricsResult, Section, TabPart, TabSource } from "../playalong/types";
import type { LoopState } from "../mixer/practice";
import { ChordStrip, DrumView, LyricsList, TabView, useReducedMotion } from "../playalong/views";
import { DRUM_ROWS, drumsAsText } from "../playalong/drumSheet";
import { ChordShapes } from "../playalong/ChordDiagrams";
import { chordLine } from "../playalong/chordEdits";
import { readAutoLyrics, readChordModel, writeChordModel } from "../prefs";
import { ChordTools } from "./ChordTools";
import "../playalong/playalong.css";
import { capoWords, CAPO_MAX, readCapo, shapeShift, writeCapo } from "../playalong/capo";
import type { Player } from "../usePlayer";
import { usePlayheadValue, type Playhead } from "../playhead";
import { InfoTip } from "./InfoTip";
import { Icon } from "./Icon";
import { Notice } from "./Panels";
import { ProgressBar } from "./ProgressPanel";

interface Props {
  runDir: string;
  result: EngineResult;
  /** What Play along needs of the player: not `playing`, so play and pause do not re-render it. */
  player: Pick<Player, "playhead" | "duration" | "seek">;
  /** The mixer's transpose in semitones: chord names and shapes follow it, the tab says what to do. */
  transpose: number;
  /** Tests start from a given state instead of reading the run folder. */
  initial?: PlayAlongState;
  /** Tests say whether the speech model is downloaded instead of asking the app. */
  speechReady?: boolean;
  /** The chords of this track as they are read or made (null without): their key and beats serve About and the metronome. */
  onChords?: (chords: ChordsResult | null) => void;
  /** The mixer's A-B loop, to show which section loops. */
  loop?: LoopState;
  /** Loop a section (again: stop looping it). */
  onLoop?: (start: number, end: number) => void;
  /** The song's named sections as they are read or made: "Play a part on repeat" shows them (v0.4.1). */
  onSections?: (sections: (Section & { name: string })[]) => void;
  /** Tests start with a capo instead of reading the saved one. */
  initialCapo?: number;
  /** Whether the singing can be transcribed: the phone has no speech model (docs/mobile/PARITY.md). */
  transcribes?: boolean;
}

const HEADINGS: Record<Job, string> = { chords: "pa-chords-title", tab_guitar: "pa-tab-title", tab_bass: "pa-tab-title", drums: "pa-tab-title", lyrics: "pa-lyrics-title", chord_sheet: "pa-chords-title" };

/** Where the focus goes when a job ends, or null to leave it where it is (on something still there). */
export function refocusTarget(card: Pick<ParentNode, "querySelector"> | null, active: Element | null, body: Element, job: Job): HTMLElement | null {
  if (!card || (active && active !== body && active.isConnected)) return null;
  return card.querySelector<HTMLElement>(`[data-testid="error-${job}"] .pa-retry`) ?? card.querySelector<HTMLElement>(`#${HEADINGS[job]}`);
}

const READY_WORDS: Record<Job, string> = {
  chords: "The chords are ready.",
  tab_guitar: "The guitar tab is ready.",
  tab_bass: "The bass tab is ready.",
  drums: "The drum sheet is ready.",
  lyrics: "The lyrics are ready.",
  chord_sheet: "The chord sheet is lined up with the song.",
};

export function PlayAlong({ runDir, result, player, transpose, initial, speechReady: speechGiven, onChords, loop, onLoop, onSections, initialCapo, transcribes = true }: Props) {
  const stems = result.stems;
  const [state, dispatch] = useReducer(playAlongReducer, initial ?? { ...initialPlayAlong, runDir, part: defaultPart(stems) });
  useEffect(() => {
    onChords?.(state.chords);
  }, [state.chords, onChords]);
  const [announce, setAnnounce] = useState("");
  const reduced = useReducedMotion();
  // Whether the speech model is downloaded: transcribing the singing never starts its first
  // download (486 MB) without asking. null while the app is asked.
  const [speechAsked, setSpeechAsked] = useState<boolean | null>(speechGiven ?? null);
  const speechReady = speechGiven ?? speechAsked;
  const refreshSpeech = useCallback(() => {
    if (speechGiven === undefined) speechModelReady().then(setSpeechAsked, () => setSpeechAsked(false));
  }, [speechGiven]);
  useEffect(refreshSpeech, [refreshSpeech]);
  // The download question, open: before transcribing, or after a lookup found nothing.
  const [askDownload, setAskDownload] = useState<null | "transcribe" | "not_found">(null);

  // The capo: what the chords are shown as, never what is heard. Saved per track.
  const [capo, setCapoState] = useState(() => initialCapo ?? readCapo(runDir));
  // Chords folded until opened (v0.4.1, round 3); not kept anywhere.
  const [chordsOpen, setChordsOpen] = useState(false);
  const setCapo = (fret: number) => {
    setCapoState(fret);
    writeCapo(runDir, fret);
  };
  useEffect(() => {
    if (initialCapo === undefined) setCapoState(readCapo(runDir));
  }, [runDir, initialCapo]);
  /** Chord names and shapes: the transpose moves them with the sound, the capo takes its frets off. */
  const shift = shapeShift(transpose, capo);

  // Read what was made before for this track; stop a job of the previous track.
  const dirRef = useRef(runDir);
  const runningRef = useRef(state.running);
  runningRef.current = state.running;
  useEffect(() => {
    dirRef.current = runDir;
    if (initial) return;
    dispatch({ type: "open", runDir, part: defaultPart(stems) });
    let gone = false;
    loadPlayAlong(runDir).then(
      (saved) => !gone && dispatch({ type: "loaded", runDir, saved }),
      () => !gone && dispatch({ type: "load_failed", runDir }),
    );
    return () => {
      gone = true;
      if (runningRef.current) void cancelPlayAlong().catch(() => undefined);
    };
    // The stems belong to the run: a new run folder brings new stems.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runDir]);

  // When a job ends its Stop button goes away: if the focus went with it, put it on "Try again"
  // when there is one, else on the section's heading (a focus left elsewhere stays there). This
  // runs in an effect, after React removed the button: an animation frame could come before that
  // render, find the focus still on Stop, leave it, and the focus then fell to the page.
  const [refocusAfter, setRefocusAfter] = useState<{ job: Job } | null>(null);
  const refocus = (job: Job) => setRefocusAfter({ job });
  useEffect(() => {
    if (refocusAfter) refocusTarget(document, document.activeElement, document.body, refocusAfter.job)?.focus();
  }, [refocusAfter]);

  /** `auto`: started by itself (the lyrics lookup), so the focus is left where it is. */
  // The optional chord model, turned on by the user (a download the first time).
  const [chordModel, setChordModel] = useState(readChordModel);
  const [source, setSource] = useState<TabSource>("auto");
  const start = async (job: Job, lyrics?: LyricsQuery, auto = false, model = chordModel) => {
    if (state.running) return;
    if (job === "tab_guitar") lyrics = { tab_source: lyrics?.tab_source ?? source };
    if (job === "chords" && !lyrics) lyrics = { chord_model: model ? "chordnet" : null };
    const dir = runDir;
    dispatch({ type: "started", job, auto });
    setAnnounce("");
    setAskDownload(null);
    try {
      const value = await runPlayAlong(dir, job, (m) => {
        if (m.kind === "engine" && dirRef.current === dir) dispatch({ type: "event", event: m.event });
      }, lyrics);
      if (dirRef.current !== dir) return;
      if ((job === "tab_guitar" || job === "tab_bass") && !validTab(value, job === "tab_guitar" ? "guitar" : "bass")) {
        throw { kind: "bad_result", message: "The tab could not be read." };
      }
      dispatch({ type: "finished", job, value });
      setAnnounce(READY_WORDS[job]);
      // The engine wrote the sections again with the new chords or lyrics.
      if (job === "chords" || job === "lyrics") {
        loadPlayAlong(dir).then(
          (saved) => dirRef.current === dir && dispatch({ type: "sections", runDir: dir, sections: saved.sections ?? null }),
          () => undefined,
        );
      }
      if (!auto) refocus(job);
      if (job === "lyrics") refreshSpeech();
    } catch (err) {
      if (dirRef.current !== dir) return;
      const error = err as AppError;
      dispatch({ type: "failed", job, error });
      // The lookup found nothing and transcribing would download the speech model: ask.
      if (transcribes && job === "lyrics" && lyrics?.source === "lrclib" && error.engine_error_type === "source") setAskDownload("not_found");
      setAnnounce(error.kind === "cancelled" ? "Stopped." : `${playAlongError(job, error, transcribes).title}.`);
      if (!auto) refocus(job);
    }
  };

  const stop = () => {
    dispatch({ type: "cancelling" });
    void cancelPlayAlong().catch(() => undefined);
  };

  /**
   * Get the lyrics: a lookup first. Where the lookup finds nothing, the singing is transcribed,
   * but only when the speech model is already downloaded; else the user is asked first.
   */
  const getLyrics = (source: "auto" | "transcribe") => {
    if (source === "transcribe") {
      if (speechReady) void start("lyrics", lyricsQuery(state, "transcribe"));
      else setAskDownload("transcribe");
      return;
    }
    void start("lyrics", lyricsQuery(state, speechReady ? "auto" : "lrclib"));
  };

  // The key the chords were found in, else the one the separation run detected.
  const detected = result.description.key;
  // The line played from: the chords heard, or a pasted sheet's, with the chords fixed by hand.
  const line = useMemo(() => chordLine(state.chords, state.chordSheet, state.chordEdits), [state.chords, state.chordSheet, state.chordEdits]);
  const key = useMemo(
    () => line?.key ?? state.chords?.key ?? (detected ? { tonic: detected.tonic, mode: detected.mode, label: detected.label } : null),
    [line, state.chords, detected],
  );
  const name = useCallback((c: ChordSegment) => chordName(c, shift, key), [shift, key]);
  const jobArea = (job: Job) => (
    <JobArea job={job} state={state} transcribes={transcribes} onStop={stop} onRetry={() => (job === "lyrics" ? getLyrics("auto") : start(job))} />
  );
  const busyWith = (job: Job) => (state.running && state.running.job !== job ? state.running.job : null);

  // Only send metadata automatically when the user has enabled the lookup.
  const hasVocals = stems.some((s) => s.name === "vocals");
  const fetchedFor = useRef<string | null>(null);
  useEffect(() => {
    if (initial || !readAutoLyrics() || fetchedFor.current === runDir || !shouldFetchLyrics(state, hasVocals)) return;
    fetchedFor.current = runDir;
    void start("lyrics", lyricsQuery(state, "lrclib"), true);
    // Runs when the saved results are in, or once a job that was running ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.loaded, state.namesKnown, state.running === null, runDir]);

  const sections = useMemo(() => namedSections(state.sections), [state.sections]);
  useEffect(() => {
    onSections?.(sections);
  }, [sections, onSections]);

  // v0.4.1: two cards, Chords (the shapes, the chord line, the lyrics) and Tab (Beta) under it,
  // where v0.3 had one card with a Chords / Tab switch. Same content, same jobs, one state.
  return (
    <>
      <section className="sketch card playalong pa-chords-card" aria-labelledby="pa-chords-title" data-testid="playalong">
        <div className="pa-head">
          <h2 id="pa-chords-title" tabIndex={-1}>
            <button type="button" className="repeat-toggle" aria-expanded={chordsOpen} aria-controls="pa-chords-body" data-testid="chords-toggle" onClick={() => setChordsOpen(!chordsOpen)}>
              <span>Chords</span>
              <Icon name="pointer" size={18} className="repeat-caret" />
            </button>
          </h2>
          <span className="pa-head-more" hidden={!chordsOpen}>
            {keyName(key, transpose) && (
              <span className="soft pa-key">
                Key: {keyName(key, transpose)}
                {transpose !== 0 ? " (transposed)" : ""}
              </span>
            )}
            {state.chords && <InfoTip label="About the shapes">{SHAPES_NOTE}</InfoTip>}
            <CapoControl capo={capo} onCapo={setCapo} />
          </span>
        </div>
        <p className="visually-hidden" role="status">
          {state.running ? runningWords(state.running.job, state.running.message) : announce}
        </p>

        <div id="pa-chords-body" hidden={!chordsOpen}>
          {/* The sections are in "Play a part on repeat" under Utilities (v0.4.1, then Practice); shown here only
              where nothing else shows them. */}
          {!onSections && sections.length > 0 && <SectionsBar sections={sections} playhead={player.playhead} onSeek={player.seek} loop={loop} onLoop={onLoop} />}
          <div className="pa-section">
            {line && state.running?.job !== "chords" && state.running?.job !== "chord_sheet" ? (
              <ChordsView chords={line.chords} playhead={player.playhead} transpose={shift} name={name} onSeek={player.seek} paged={reduced} />
            ) : (
              state.running?.job !== "chords" &&
              !state.errors.chords && (
                <StartJob
                  action="Find the chords"
                  onStart={() => start("chords")}
                  busyWith={busyWith("chords")}
                  loaded={state.loaded}
                />
              )
            )}
            {jobArea("chords")}
            {jobArea("chord_sheet")}
            <ChordTools
              runDir={runDir}
              state={state}
              line={line}
              playhead={player.playhead}
              transpose={shift}
              dispatch={dispatch}
              onStart={(job) => void start(job)}
              chordModel={chordModel}
              onChordModel={(on) => {
                setChordModel(on);
                writeChordModel(on);
                // Find the chords again with (or without) the model, when they were found before.
                if (state.chords && !state.running) void start("chords", undefined, false, on);
              }}
            />
          </div>

          {/* ---------- Lyrics ---------- */}
          <LyricsSection
            chords={line?.chords ?? NONE}
            state={state}
            hasVocals={hasVocals}
            sections={sections}
            vocalsHeard={stems.some((s) => s.name === "vocals" && s.present)}
            playhead={player.playhead}
            name={name}
            reduced={reduced}
            onSeek={player.seek}
            onGet={getLyrics}
            busyWith={busyWith("lyrics")}
            jobArea={jobArea("lyrics")}
            dispatch={dispatch}
            askDownload={askDownload}
            transcribes={transcribes}
            onDownload={() => void start("lyrics", lyricsQuery(state, "transcribe"))}
            onNotNow={() => {
              setAskDownload(null);
              // The question and its buttons are gone: focus goes back to the section, not the page.
              requestAnimationFrame(() => document.getElementById("pa-lyrics-title")?.focus());
            }}
          />
        </div>
      </section>

      {/* ---------- Tab (its own card) ---------- */}
      <TabSection source={source} onSource={setSource} state={state} stems={stems} playhead={player.playhead} transpose={transpose} reduced={reduced} onSeek={player.seek} onStart={start} busyWith={busyWith} jobArea={jobArea} dispatch={dispatch} />
    </>
  );
}

/** "Capo: none" with - and +: the fret the capo is on, 0 to CAPO_MAX. */
function CapoControl({ capo, onCapo }: { capo: number; onCapo: (fret: number) => void }) {
  return (
    <span className="pa-capo" role="group" aria-labelledby="pa-capo-label" data-testid="capo">
      <span id="pa-capo-label" className="label">
        Capo
      </span>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-step"
        aria-label="Capo down a fret"
        title="Capo down a fret"
        aria-disabled={capo <= 0 || undefined}
        onClick={capo <= 0 ? undefined : () => onCapo(capo - 1)}
      >
        <Icon name="minus" size={18} />
      </button>
      <output className="pa-capo-value" aria-live="polite" onDoubleClick={() => onCapo(0)} title="Double-click: no capo">
        {capoWords(capo)}
      </output>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-step"
        aria-label="Capo up a fret"
        title="Capo up a fret"
        aria-disabled={capo >= CAPO_MAX || undefined}
        onClick={capo >= CAPO_MAX ? undefined : () => onCapo(capo + 1)}
      >
        <Icon name="plus" size={18} />
      </button>
    </span>
  );
}

function lyricsQuery(state: PlayAlongState, source: LyricsQuery["source"]): LyricsQuery {
  return { artist: state.artist.trim() || null, title: state.title.trim() || null, source };
}

/** The empty state of a section: the one button that makes it. */
function StartJob({ action, onStart, busyWith, loaded }: { action: string; onStart: () => void; busyWith: Job | null; loaded: boolean }) {
  return (
    <div className="pa-empty">
      <button type="button" className="btn btn-sm" onClick={onStart} disabled={!loaded || busyWith !== null}>
        {action}
      </button>
      {busyWith && <p className="hint">{jobWords(busyWith)}…</p>}
    </div>
  );
}

/** Progress with a Stop button while the job runs; what went wrong, and Try again, after. */
function JobArea({ job, state, transcribes, onStop, onRetry }: { job: Job; state: PlayAlongState; transcribes: boolean; onStop: () => void; onRetry: () => void }) {
  const stopRef = useRef<HTMLButtonElement>(null);
  const running = state.running?.job === job && !state.running.auto;
  // The button that started the job is gone: the focus goes to the one that stops it, without
  // scrolling the page (v0.1 used autoFocus, which jumped the page to it).
  useEffect(() => {
    if (!running) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) stopRef.current?.focus({ preventScroll: true });
  }, [running]);
  if (state.running?.job === job) {
    const pct = Math.round(state.running.percent);
    return (
      <div className="pa-progress" data-testid={`progress-${job}`}>
        <div className="progress-row">
          <ProgressBar fraction={state.running.percent / 100} label={jobWords(job)} />
          <span className="progress-pct">{pct}%</span>
          {/* The button that started the job is gone: the focus goes to the one that stops it. */}
          <button
            type="button"
            ref={stopRef}
            className="btn btn-sm"
            onClick={state.running.cancelling ? undefined : onStop}
            aria-disabled={state.running.cancelling || undefined}
          >
            {state.running.cancelling ? "Stopping…" : "Stop"}
          </button>
        </div>
        <p className="hint" aria-hidden="true">
          {runningWords(job, state.running.message)}
        </p>
      </div>
    );
  }
  const error = state.errors[job];
  if (!error) return null;
  const view = playAlongError(job, error, transcribes);
  return (
    <div className="sketch alert alert-danger pa-error" data-testid={`error-${job}`}>
      <Icon name="danger" />
      <div>
        <p>
          <strong>{view.title}.</strong> {view.message}
        </p>
        {view.hint && <p className="soft">{view.hint}</p>}
        {view.canRetry && (
          <button type="button" className="btn btn-sm pa-retry" onClick={onRetry} disabled={state.running !== null}>
            <Icon name="retry" size={18} />
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

export const SHAPES_NOTE =
  "Shapes in standard tuning (E A D G B E). Major, minor and power chords (E5: root and fifth): a seventh or a richer chord shows as the chord it is built on.";

/**
 * The song's sections in order: a click plays from a section's start, its loop button loops it
 * (the A-B loop of the player bar), pressed while that section loops. The one playing is marked.
 */
export function SectionsBar({
  sections,
  playhead,
  onSeek,
  loop,
  onLoop,
}: {
  sections: (Section & { name: string })[];
  playhead: Playhead;
  onSeek: (t: number) => void;
  loop?: LoopState;
  onLoop?: (start: number, end: number) => void;
}) {
  const now = usePlayheadValue(playhead, (t) => sectionAt(sections, t));
  const looping = (s: Section) => !!loop?.on && loop.a !== null && loop.b !== null && Math.abs(loop.a - s.start) < 0.01 && Math.abs(loop.b - s.end) < 0.01;
  return (
    <section className="pa-sections" aria-labelledby="pa-sections-title" data-testid="sections">
      <h3 id="pa-sections-title" className="visually-hidden">
        Sections
      </h3>
      <ol className="section-list">
        {sections.map((s, i) => {
          const on = looping(s);
          return (
            <li key={`${s.start}-${s.label}`} className={`section-item section-${s.label.toLowerCase()}${i === now ? " section-now" : ""}`}>
              <button type="button" className="section-go" aria-current={i === now ? "true" : undefined} onClick={() => onSeek(s.start)} title={`Play from ${clock(s.start)}`}>
                <span className="section-name">{s.name}</span>
                <span className="seek-time">{clock(s.start)}</span>
              </button>
              {onLoop && (
                <button
                  type="button"
                  className={`btn btn-icon btn-ghost btn-sm section-loop${on ? " on" : ""}`}
                  aria-pressed={on}
                  // With its times: a song has several choruses, and each button must be told apart.
                  aria-label={`Loop ${s.name}, ${clock(s.start)} to ${clock(s.end)}`}
                  title={on ? `Stop looping ${s.name}` : `Loop ${s.name} (${clock(s.start)} to ${clock(s.end)})`}
                  onClick={() => onLoop(s.start, s.end)}
                >
                  <Icon name="loop" size={16} />
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** No chord: a dash to see, "none" to hear. */
function None() {
  return (
    <>
      <span aria-hidden="true">–</span>
      <span className="visually-hidden">none</span>
    </>
  );
}

function ChordsView({
  chords,
  playhead,
  transpose,
  name,
  onSeek,
  paged,
}: {
  chords: ChordSegment[];
  playhead: Playhead;
  transpose: number;
  name: (c: ChordSegment) => string;
  onSeek: (t: number) => void;
  paged: boolean;
}) {
  const real = useMemo(() => chords.filter((c) => c.label !== "N"), [chords]);
  if (real.length === 0) return <p className="soft">No chords were found.</p>;
  return (
    <>
      <ChordShapes chords={real} transpose={transpose} name={name} playhead={playhead} />
      <NowAndNext chords={chords} playhead={playhead} name={name} />
      <ChordStrip chords={chords} playhead={playhead} name={name} onSeek={onSeek} paged={paged} />
    </>
  );
}

/** The chord now and the next one: re-rendered when the chord changes, not every frame. */
function NowAndNext({ chords, playhead, name }: { chords: ChordSegment[]; playhead: Playhead; name: (c: ChordSegment) => string }) {
  const at = usePlayheadValue(playhead, (t) => {
    const { now, next } = nowAndNext(chords, t);
    return `${now ? chords.indexOf(now) : -1}:${next ? chords.indexOf(next) : -1}`;
  });
  const [i, j] = at.split(":").map(Number);
  const now = i >= 0 ? chords[i] : null;
  const next = j >= 0 ? chords[j] : null;
  return (
    <p className="chord-now-next">
      <span className="label">Now</span>
      <span className="chord-now" data-testid="chord-now">
        {now && now.label !== "N" ? name(now) : <None />}
      </span>
      <span className="label">Next</span>
      <span className="chord-next">{next ? name(next) : <None />}</span>
    </p>
  );
}

type Dispatch = (a: Parameters<typeof playAlongReducer>[1]) => void;

function TabSection({
  source, onSource,
  state,
  stems,
  playhead,
  transpose,
  reduced,
  onSeek,
  onStart,
  busyWith,
  jobArea,
  dispatch,
}: {
  state: PlayAlongState;
  source: TabSource;
  onSource: (value: TabSource) => void;
  stems: EngineResult["stems"];
  playhead: Playhead;
  transpose: number;
  reduced: boolean;
  onSeek: (t: number) => void;
  onStart: (job: Job, options?: LyricsQuery) => void;
  busyWith: (job: Job) => Job | null;
  jobArea: (job: Job) => ReactElement;
  dispatch: Dispatch;
}) {
  const part = state.part;
  const job = jobForPart(part);
  const tab = part === "drums" ? null : state.tabs[part];
  const stem = tabStem(stems, part);
  const advice = part === "drums" ? null : transposeAdvice(part, transpose);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [textOpen, setTextOpen] = useState(false);
  useEffect(() => setCopied("idle"), [tab]);
  // Tab folded until opened (v0.4.1, round 3); not kept anywhere.
  const [open, setOpen] = useState(false);

  const parts = (
    <fieldset className="pa-parts">
      <legend className="visually-hidden">Instrument</legend>
      {(["guitar", "bass", "drums"] as const satisfies readonly TabPart[]).map((p) => (
        <label key={p} className="check">
          <input type="radio" name="pa-part" value={p} checked={part === p} onChange={() => dispatch({ type: "set_part", part: p })} />
          {p === "guitar" ? "Guitar" : p === "bass" ? "Bass" : "Drums"}
          {p === "drums" && <span className="badge-beta">Beta</span>}
        </label>
      ))}
    </fieldset>
  );

  const head = (
    <div className="pa-head">
      <h2 id="pa-tab-title" tabIndex={-1}>
        <button type="button" className="repeat-toggle" aria-expanded={open} aria-controls="pa-tab-body" data-testid="tab-toggle" onClick={() => setOpen(!open)}>
          <span>
            Tab <span className="badge-beta">Beta</span>
          </span>
          <Icon name="pointer" size={18} className="repeat-caret" />
        </button>
      </h2>
      <span className="pa-head-more" hidden={!open}>
        {parts}
      </span>
    </div>
  );

  if (part === "drums") {
    return (
      <section className="sketch card playalong pa-tab-card" aria-labelledby="pa-tab-title" data-testid="playalong-tab">
        {head}
        <div id="pa-tab-body" hidden={!open}>
          <DrumSheet state={state} stem={stem} playhead={playhead} reduced={reduced} onSeek={onSeek} onStart={() => onStart(job)} busyWith={busyWith(job)} />
          {jobArea(job)}
        </div>
      </section>
    );
  }

  const copy = async () => {
    if (!tab) return;
    if (await copyText(tabAsText(tab))) {
      // Empty the status line first, so a second copy is announced again.
      setCopied("idle");
      setTimeout(() => setCopied("done"), 100);
    } else {
      setCopied("failed");
      setTextOpen(true);
    }
  };

  return (
    <section className="sketch card playalong pa-tab-card" aria-labelledby="pa-tab-title" data-testid="playalong-tab">
      {head}
      <div id="pa-tab-body" hidden={!open}>

        {part === "guitar" && (
          <div className="pa-actions">
            <select className="select select-sm" aria-label="Guitar tab source" value={source} disabled={!!state.running}
              onChange={e => onSource(e.target.value as TabSource)}>
              <option value="auto">Auto</option>
              {["guitar", "other"].filter(n => stems.some(s => s.name === n)).map(n =>
                <option value={n} key={n}>{stemLabel(n)}</option>)}
              <option value="mix">All parts</option>
            </select>
            {tab && !state.errors[job] && <button type="button" className="btn btn-sm" disabled={!!state.running} onClick={() => onStart(job)}>Rebuild tab</button>}
          </div>
        )}
        {tab && state.running?.job !== job ? (
          <>
            {tab.notes.length > 0 && (
              <Notice tone="warning" testId="tab-draft">
                A draft: expect wrong, missing and extra notes.
              </Notice>
            )}
            {tab.stem !== part && <p className="soft">{tab.stem === "mix" ? "Made from all parts." : `Made from the ${stemLabel(tab.stem)} part.`}</p>}
            {advice && (
              <Notice tone="info" testId="tab-transpose">
                {advice}
              </Notice>
            )}
            {tab.notes.length === 0 ? (
              <div className="pa-actions">
                <span className="soft">No notes were found in this part.</span>
                {part === "guitar" && tab.stem !== "mix" && source === "auto" && !state.errors[job] && (
                  <button type="button" className="btn btn-sm" disabled={!!state.running} onClick={() => {
                    onSource("mix");
                    onStart("tab_guitar", { tab_source: "mix" });
                  }}>Try All parts</button>
                )}
              </div>
            ) : (
              <TabView tab={tab} playhead={playhead} onSeek={onSeek} paged={reduced} />
            )}
            <div className="pa-actions">
              {tab.notes.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={copy}>
                  Copy the tab as text
                </button>
              )}
              <InfoTip label="About this tab">
                {`${noteCount(tab.stats.notes)} in standard tuning (${tab.instrument.string_names.join(" ")})${tab.stats.highest_fret !== null ? `, up to fret ${tab.stats.highest_fret}` : ""}.${tab.notes.length > 0 ? " Click the tab to play from there." : ""}`}
              </InfoTip>
            </div>
            {tab.notes.length > 0 && (
              <div className="pa-actions">
                <span role="status" className="hint">
                  {copied === "done" ? "Copied." : copied === "failed" ? "Could not copy: select the text below instead." : ""}
                </span>
              </div>
            )}
            {tab.notes.length > 0 && (
              <details className="pa-more" open={textOpen} onToggle={(e) => setTextOpen(e.currentTarget.open)}>
                <summary>Show the tab as text</summary>
                {textOpen && <pre className="tab-text">{tabAsText(tab)}</pre>}
              </details>
            )}
          </>
        ) : !stem && !(part === "guitar" && source === "mix") ? (
          <p className="soft">This track has no {part} part.</p>
        ) : (
          state.running?.job !== job &&
          !state.errors[job] && (
            <>
              {stem && !stem.present && source === "auto" && <p className="soft">No {stemLabel(stem.name).toLowerCase()} was heard in this track.</p>}
              <StartJob
                action={`Build the ${part} tab`}
                onStart={() => onStart(job)}
                busyWith={busyWith(job)}
                loaded={state.loaded}
              />
            </>
          )
        )}
        {jobArea(job)}
      </div>
    </section>
  );
}

const SOURCE_WORDS: Record<LyricsResult["source"], string> = {
  lrclib: "Synced lyrics from lrclib.net.",
  lrclib_timed: "Lyrics from lrclib.net, timed by listening to the vocal part.",
  transcribed: "Heard by a speech model from the vocal part: expect misheard words.",
};

const NONE: never[] = [];

const NOTE_PLURAL = new Intl.PluralRules("en");
const noteCount = (n: number) => `${new Intl.NumberFormat("en").format(n)} ${NOTE_PLURAL.select(n) === "one" ? "note" : "notes"}`;

function LyricsSection({
  chords,
  state,
  hasVocals,
  sections,
  vocalsHeard,
  playhead,
  name,
  reduced,
  onSeek,
  onGet,
  busyWith,
  jobArea,
  dispatch,
  askDownload,
  transcribes,
  onDownload,
  onNotNow,
}: {
  state: PlayAlongState;
  chords: readonly ChordSegment[];
  hasVocals: boolean;
  sections: (Section & { name: string })[];
  vocalsHeard: boolean;
  playhead: Playhead;
  name: (c: ChordSegment) => string;
  reduced: boolean;
  onSeek: (t: number) => void;
  onGet: (source: "auto" | "transcribe") => void;
  busyWith: Job | null;
  jobArea: ReactElement;
  dispatch: Dispatch;
  askDownload: null | "transcribe" | "not_found";
  transcribes: boolean;
  onDownload: () => void;
  onNotNow: () => void;
}) {
  const lyrics = state.running?.job === "lyrics" ? null : state.lyrics;
  const [follow, setFollow] = useState(true);
  // Opened when the download question shows in it, and left as it is after: as an `open` prop,
  // answering the question would fold away the form the user had opened.
  const moreRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (askDownload && moreRef.current) moreRef.current.open = true;
  }, [askDownload]);
  const published = lyrics?.lines ?? NONE;
  const lines = useMemo(() => lyricLines(published), [published]);
  const placed = useMemo(() => {
    const ends = lineEnds(lines);
    return lines.map((l, i) => chordsOverLine(l, ends[i], chords, name, i === lines.length - 1));
  }, [lines, chords, name]);
  const withChords = chords.length > 0;
  // A pickup can sound in the intro while the line still opens the verse.
  const opens = useMemo(() => sectionOpenedBy(published, sections), [published, sections]);
  const lineName = useCallback(
    (line: LyricLine, i: number) => (opens[i] ? `${opens[i]}: ` : "") + lyricLineName(clock(line.start), placed[i], withChords),
    [placed, withChords, opens],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onGet("auto");
  };
  const busy = state.running !== null;
  const form = (
    <form className="pa-lyrics-form" onSubmit={submit}>
      <div className="pa-fields">
        <label className="field">
          <span className="label">Artist</span>
          <input className="input" name="artist" autoComplete="off" value={state.artist} onChange={(e) => dispatch({ type: "set_artist", artist: e.target.value })} />
        </label>
        <label className="field">
          <span className="label">Title</span>
          <input className="input" name="title" autoComplete="off" value={state.title} onChange={(e) => dispatch({ type: "set_title", title: e.target.value })} />
        </label>
      </div>
      <div className="pa-actions">
        <button type="submit" className="btn btn-sm" title="Look up artist and title on LRCLIB" disabled={busy || !state.loaded}>
          Get the lyrics
        </button>
        {transcribes && (
          <button type="button" className="btn btn-sm" disabled={busy || !state.loaded || !vocalsHeard} onClick={() => onGet("transcribe")}>
            Transcribe the singing
          </button>
        )}
      </div>
      {!vocalsHeard && <p className="hint">No singing was heard in the vocal part.</p>}
      {busyWith && <p className="hint">{jobWords(busyWith)}…</p>}
    </form>
  );
  const download = askDownload && vocalsHeard && !busy && (
    <DownloadQuestion reason={askDownload} onDownload={onDownload} onNotNow={onNotNow} takeFocus={askDownload === "transcribe"} />
  );

  return (
    <section className="pa-section" aria-labelledby="pa-lyrics-title">
      <div className="pa-section-head">
        <h3 id="pa-lyrics-title" tabIndex={-1}>
          Lyrics
        </h3>
        {lyrics && (
          <InfoTip label="Where the lyrics come from" testId="lyrics-source">
            {`${SOURCE_WORDS[lyrics.source]}${lyrics.lrclib && lyrics.source !== "transcribed" ? ` Found as ${lyrics.lrclib.artist} – ${lyrics.lrclib.title}.` : ""}${withChords ? " Chords above the words." : ""}`}
          </InfoTip>
        )}
        {lyrics && lines.length > 0 && (
          <label className="check pa-follow">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            Follow the music
          </label>
        )}
      </div>

      {!hasVocals && !lyrics ? (
        <p className="soft">This track has no vocal part.</p>
      ) : lyrics ? (
        <>
          {lyrics.note && <Notice tone="info">{lyrics.note}</Notice>}
          {lyrics.instrumental ? (
            <p className="soft">lrclib.net lists this song as an instrumental.</p>
          ) : lines.length === 0 ? (
            <p className="soft">No words were heard in the vocal part.</p>
          ) : (
            <LyricsList
              lines={lines}
              placed={placed}
              withChords={withChords}
              playhead={playhead}
              onSeek={onSeek}
              follow={follow}
              onFollow={setFollow}
              reduced={reduced}
              time={clock}
              lineName={lineName}
              sectionOf={(i) => opens[i] ?? null}
              pointer={<Icon name="pointer" size={18} className="lyric-pointer" />}
            />
          )}
          <details className="pa-more pa-wrong" ref={moreRef}>
            <summary>Wrong lyrics?</summary>
            {form}
            {download}
          </details>
        </>
      ) : (
        state.running?.job !== "lyrics" &&
        !state.errors.lyrics && (
          <details className="pa-more pa-wrong" ref={moreRef}>
            <summary>Get lyrics</summary>
            {form}
            {download}
          </details>
        )
      )}
      {jobArea}
      {state.errors.lyrics && !lyrics && (
        <>
          {download}
          <details className="pa-more">
            <summary>Change the artist and title</summary>
            {form}
          </details>
        </>
      )}
    </section>
  );
}

/**
 * Before the first transcription: the speech model is a large download. Said plainly, with the
 * choice, before anything starts (v0.1 started it from "Get the lyrics" without a word).
 */
export function DownloadQuestion({
  reason,
  onDownload,
  onNotNow,
  takeFocus = false,
}: {
  reason: "transcribe" | "not_found";
  onDownload: () => void;
  onNotNow: () => void;
  /** Asked from "Transcribe the singing": the question is the answer to that press, so it gets the focus. */
  takeFocus?: boolean;
}) {
  const download = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (takeFocus) download.current?.focus();
  }, [takeFocus]);
  return (
    <div className="sketch alert alert-info pa-download" role="group" aria-labelledby="pa-download-title" data-testid="speech-download">
      <Icon name="info" />
      <div>
        <p id="pa-download-title">
          <strong>{reason === "not_found" ? "lrclib.net has no lyrics for this song." : "Transcribing needs the speech model."}</strong>{" "}
          {reason === "not_found" ? "The singing can be transcribed instead. " : ""}
          The speech model is downloaded once (about {SPEECH_MODEL_MB} MB) and kept for next time. Transcribing then takes a minute or two, longer without a graphics
          card; the words may be misheard.
        </p>
        <div className="pa-actions">
          <button ref={download} type="button" className="btn btn-sm btn-primary" onClick={onDownload}>
            Download {SPEECH_MODEL_MB} MB and transcribe
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onNotNow}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * A lyric line's spoken name: its time and its words with spaces, then the chords that change on
 * it. Read from the drawn words, the words ran together ("WhenIfind") and the chords mixed in
 * among them (an "A" chord read as the word "a").
 */
export function lyricLineName(time: string, words: readonly { text: string; chord?: string | null }[], withChords: boolean): string {
  const text = words.map((w) => w.text).filter(Boolean).join(" "); // a chord between words has no text
  const chords = withChords ? words.map((w) => w.chord).filter((c): c is string => !!c && c.trim() !== "") : [];
  return `${time}, ${text}${chords.length > 0 ? `; chords ${chords.join(", ")}` : ""}`;
}

/** How many hits of each drum: "212 kick, 198 snare, 760 hi-hat". */
function hitCounts(result: DrumsResult): string {
  return [...DRUM_ROWS].reverse().map((d) => `${result.stats[d] ?? 0} ${d === "hihat" ? "hi-hat" : d}`).join(", ");
}

/** The drum sheet (Beta): its view, its text, or the button that builds it. */
function DrumSheet({
  state,
  stem,
  playhead,
  reduced,
  onSeek,
  onStart,
  busyWith,
}: {
  state: PlayAlongState;
  stem: EngineResult["stems"][number] | null;
  playhead: Playhead;
  reduced: boolean;
  onSeek: (t: number) => void;
  onStart: () => void;
  busyWith: Job | null;
}) {
  const result = state.drums;
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [textOpen, setTextOpen] = useState(false);
  useEffect(() => setCopied("idle"), [result]);
  const text = useMemo(() => (result && textOpen ? drumsAsText(result) : ""), [result, textOpen]);

  if (result && state.running?.job !== "drums") {
    const copy = async () => {
      if (await copyText(drumsAsText(result))) {
        setCopied("idle");
        setTimeout(() => setCopied("done"), 100);
      } else {
        setCopied("failed");
        setTextOpen(true);
      }
    };
    const hasGrid = result.hits.some((h) => h.step !== null);
    const legend = `${hitCounts(result)}. A cross is a hi-hat, a dot a drum, a small one a ghost note. ${
      hasGrid ? `In ${result.beats_per_bar}/4${result.bars_from === "assumed" ? " (a guess)" : ""}, on sixteenth notes.` : "No beat was found, so the hits are where they were heard."
    }${result.hits.length > 0 ? " Click the sheet to play from there." : ""}`;
    return (
      <>
        <Notice tone="warning" testId="drums-draft">
          A draft with the kick, the snare and the hi-hat only: expect missed and extra hits.
        </Notice>
        {result.hits.length === 0 ? (
          <p className="soft">No hits were found in the drum part.</p>
        ) : (
          <DrumView result={result} playhead={playhead} onSeek={onSeek} paged={reduced} />
        )}
        {hasGrid && result.hits.length > 0 ? null : (
          <div className="pa-actions">
            <InfoTip label="About this drum sheet">{legend}</InfoTip>
          </div>
        )}
        {hasGrid && result.hits.length > 0 && (
          <>
            <div className="pa-actions">
              <button type="button" className="btn btn-sm" onClick={copy}>
                Copy the drum sheet as text
              </button>
              <InfoTip label="About this drum sheet">{legend}</InfoTip>
              <span role="status" className="hint">
                {copied === "done" ? "Copied." : copied === "failed" ? "Could not copy: select the text below instead." : ""}
              </span>
            </div>
            <details className="pa-more" open={textOpen} onToggle={(e) => setTextOpen(e.currentTarget.open)}>
              <summary>Show the drum sheet as text</summary>
              {textOpen && <pre className="tab-text">{text}</pre>}
            </details>
          </>
        )}
      </>
    );
  }
  if (!stem) return <p className="soft">This track has no drum part.</p>;
  if (state.running?.job === "drums" || state.errors.drums) return null;
  return (
    <>
      {!stem.present && <p className="soft">No drums were heard in this track.</p>}
      <StartJob
        action="Build the drum sheet"
        onStart={onStart}
        busyWith={busyWith}
        loaded={state.loaded}
      />
    </>
  );
}

export { InfoTip };
