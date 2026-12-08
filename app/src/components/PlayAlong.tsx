// "Play along": the chords (with how to play each), the lyrics with the chords over the words,
// and a guitar or bass tab of the open track, made by the engine on request (engine/CONTRACT.md,
// "Play along"), kept in the track's run folder so they reopen at once, and drawn in step with
// the player. One job runs at a time. Play, the speed and the loop are in the player bar at the
// bottom of the window, always in view.
//
// v0.3: two tabs, Chords (the shapes, the chord line and the lyrics under them) first, and Tab,
// marked Beta. The lyrics are looked up by themselves when the track has an artist and a title.
// v0.3.2: Tab also offers the drum sheet (kick, snare, hi-hat), Beta too.

import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from "react";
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
  type PlayAlongState,
} from "../playalong/state";
import { chordName, chordsOverLine, clock, keyName, lineEnds, namedSections, nowAndNext, sectionAt, sectionOpenedBy, tabAsText } from "../playalong/timeline";
import type { ChordSegment, ChordsResult, DrumsResult, Job, LyricLine, LyricsQuery, LyricsResult, Section, TabPart } from "../playalong/types";
import type { LoopState } from "../mixer/practice";
import { ChordStrip, DrumView, LyricsList, TabView, useReducedMotion } from "../playalong/views";
import { DRUM_ROWS, drumsAsText } from "../playalong/drumSheet";
import { ChordShapes } from "../playalong/ChordDiagrams";
import { chordLine } from "../playalong/chordEdits";
import { readChordModel, writeChordModel } from "../prefs";
import { ChordTools } from "./ChordTools";
import "../playalong/playalong.css";
import type { Player } from "../usePlayer";
import { usePlayheadValue, type Playhead } from "../playhead";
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

export function PlayAlong({ runDir, result, player, transpose, initial, speechReady: speechGiven, onChords, loop, onLoop }: Props) {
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
  const cardRef = useRef<HTMLElement | null>(null);
  const [refocusAfter, setRefocusAfter] = useState<{ job: Job } | null>(null);
  const refocus = (job: Job) => setRefocusAfter({ job });
  useEffect(() => {
    if (refocusAfter) refocusTarget(cardRef.current, document.activeElement, document.body, refocusAfter.job)?.focus();
  }, [refocusAfter]);

  /** `auto`: started by itself (the lyrics lookup), so the focus is left where it is. */
  // The optional chord model, turned on by the user (a download the first time).
  const [chordModel, setChordModel] = useState(readChordModel);
  const start = async (job: Job, lyrics?: LyricsQuery, auto = false, model = chordModel) => {
    if (state.running) return;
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
      if (job === "lyrics" && lyrics?.source === "lrclib" && error.engine_error_type === "source") setAskDownload("not_found");
      setAnnounce(error.kind === "cancelled" ? "Stopped." : `${playAlongError(job, error).title}.`);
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
  const name = useCallback((c: ChordSegment) => chordName(c, transpose, key), [transpose, key]);
  const jobArea = (job: Job) => (
    <JobArea job={job} state={state} onStop={stop} onRetry={() => (job === "lyrics" ? getLyrics("auto") : start(job))} />
  );
  const busyWith = (job: Job) => (state.running && state.running.job !== job ? state.running.job : null);

  // The lyrics of a named track are looked up by themselves, once per track.
  const hasVocals = stems.some((s) => s.name === "vocals");
  const fetchedFor = useRef<string | null>(null);
  useEffect(() => {
    if (initial || fetchedFor.current === runDir || !shouldFetchLyrics(state, hasVocals)) return;
    fetchedFor.current = runDir;
    void start("lyrics", lyricsQuery(state, "lrclib"), true);
    // Runs when the saved results are in, or once a job that was running ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.loaded, state.namesKnown, state.running === null, runDir]);

  const sections = useMemo(() => namedSections(state.sections), [state.sections]);
  const [view, setView] = useState<"chords" | "tab">("chords");
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const views = ["chords", "tab"] as const;
  const onTabKey = (e: ReactKeyboardEvent, i: number) => {
    const to = e.key === "ArrowRight" ? (i + 1) % 2 : e.key === "ArrowLeft" ? (i + 1) % 2 : e.key === "Home" ? 0 : e.key === "End" ? 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setView(views[to]);
    tabs.current[to]?.focus();
  };

  return (
    <section ref={cardRef} className="sketch card playalong" aria-labelledby="playalong-title" data-testid="playalong">
      <div className="pa-head">
        <h2 id="playalong-title">Play along</h2>
        <div className="pa-tabs" role="tablist" aria-label="Play along">
          {views.map((v, i) => (
            <button
              key={v}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`pa-tab-${v}`}
              aria-selected={view === v}
              aria-controls={`pa-panel-${v}`}
              tabIndex={view === v ? 0 : -1}
              className={`btn btn-sm btn-toggle-text pa-tab${view === v ? " on" : ""}`}
              data-testid={`pa-tab-${v}`}
              onClick={() => setView(v)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              {v === "chords" ? "Chords" : "Tab"}
              {v === "tab" && <span className="badge-beta">Beta</span>}
            </button>
          ))}
        </div>
      </div>
      <p className="visually-hidden" role="status">
        {state.running ? runningWords(state.running.job, state.running.message) : announce}
      </p>

      <div role="tabpanel" id="pa-panel-chords" aria-labelledby="pa-tab-chords" hidden={view !== "chords"}>
        {sections.length > 0 && <SectionsBar sections={sections} playhead={player.playhead} onSeek={player.seek} loop={loop} onLoop={onLoop} />}
      {/* ---------- Chords ---------- */}
      <section className="pa-section" aria-labelledby="pa-chords-title">
        <div className="pa-section-head">
          <h3 id="pa-chords-title" tabIndex={-1}>
            Chords
          </h3>
          {keyName(key, transpose) && (
            <span className="soft pa-key">
              Key: {keyName(key, transpose)}
              {transpose !== 0 ? " (transposed)" : ""}
            </span>
          )}
          {state.chords && <InfoTip label="About the shapes">{SHAPES_NOTE}</InfoTip>}
        </div>
        {line && state.running?.job !== "chords" && state.running?.job !== "chord_sheet" ? (
          <ChordsView chords={line.chords} playhead={player.playhead} transpose={transpose} name={name} onSeek={player.seek} paged={reduced} />
        ) : (
          state.running?.job !== "chords" &&
          !state.errors.chords && (
            <StartJob
              text="A shape for each chord of the song, and a line of chords that moves with the music."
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
          transpose={transpose}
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
      </section>

      {/* ---------- Lyrics ---------- */}
      <LyricsSection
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
        speechReady={speechReady}
        askDownload={askDownload}
        onDownload={() => void start("lyrics", lyricsQuery(state, "transcribe"))}
        onNotNow={() => {
          setAskDownload(null);
          // The question and its buttons are gone: focus goes back to the section, not the page.
          requestAnimationFrame(() => document.getElementById("pa-lyrics-title")?.focus());
        }}
      />

      </div>

      {/* ---------- Tab ---------- */}
      <div role="tabpanel" id="pa-panel-tab" aria-labelledby="pa-tab-tab" hidden={view !== "tab"}>
        <TabSection state={state} stems={stems} playhead={player.playhead} transpose={transpose} reduced={reduced} onSeek={player.seek} onStart={start} busyWith={busyWith} jobArea={jobArea} dispatch={dispatch} />
      </div>
    </section>
  );
}

function lyricsQuery(state: PlayAlongState, source: LyricsQuery["source"]): LyricsQuery {
  return { artist: state.artist.trim() || null, title: state.title.trim() || null, source };
}

/** The empty state of a section: what it will show, and the one button that makes it. */
function StartJob({ text, action, onStart, busyWith, loaded }: { text: string; action: string; onStart: () => void; busyWith: Job | null; loaded: boolean }) {
  return (
    <div className="pa-empty">
      <p className="soft">{text}</p>
      <button type="button" className="btn btn-sm" onClick={onStart} disabled={!loaded || busyWith !== null}>
        {action}
      </button>
      {busyWith && <p className="hint">{jobWords(busyWith)} first: this can start once that is done.</p>}
    </div>
  );
}

/** Progress with a Stop button while the job runs; what went wrong, and Try again, after. */
function JobArea({ job, state, onStop, onRetry }: { job: Job; state: PlayAlongState; onStop: () => void; onRetry: () => void }) {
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
  const view = playAlongError(job, error);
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

/** A small (i) button that shows a note beside it: open on click, closed on Escape or a click elsewhere. */
export function InfoTip({ label, children, defaultOpen = false }: { label: string; children: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  return (
    <span className="info-tip" ref={box}>
      <button type="button" className="btn btn-icon btn-ghost btn-sm" aria-label={label} aria-expanded={open} aria-controls={id} title={children} onClick={() => setOpen((o) => !o)}>
        <Icon name="info" size={18} />
      </button>
      <span id={id} className="sketch info-tip-pop" role="note" hidden={!open}>
        {children}
      </span>
    </span>
  );
}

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
  if (real.length === 0) return <p className="soft">No chords were found: the harmonic parts are silent or too quiet.</p>;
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
  stems: EngineResult["stems"];
  playhead: Playhead;
  transpose: number;
  reduced: boolean;
  onSeek: (t: number) => void;
  onStart: (job: Job) => void;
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

  if (part === "drums") {
    return (
      <section className="pa-section" aria-labelledby="pa-tab-title">
        <div className="pa-section-head">
          <h3 id="pa-tab-title" tabIndex={-1}>
            Tab
          </h3>
          {parts}
        </div>
        <DrumSheet state={state} stem={stem} playhead={playhead} reduced={reduced} onSeek={onSeek} onStart={() => onStart(job)} busyWith={busyWith(job)} />
        {jobArea(job)}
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
    <section className="pa-section" aria-labelledby="pa-tab-title">
      <div className="pa-section-head">
        <h3 id="pa-tab-title" tabIndex={-1}>
          Tab
        </h3>
        {parts}
      </div>

      {tab && state.running?.job !== job ? (
        <>
          <Notice tone="warning" testId="tab-draft">
            A draft to correct: a program picked these notes and frets from the separated {stemLabel(tab.stem).toLowerCase()} part. Expect wrong, missing
            and extra notes.
          </Notice>
          {tab.stem !== part && <p className="soft">This track has no {part} part of its own, so the tab is made from the {stemLabel(tab.stem)} part.</p>}
          {advice && (
            <Notice tone="info" testId="tab-transpose">
              {advice}
            </Notice>
          )}
          {tab.notes.length === 0 ? (
            <p className="soft">No notes were found in this part.</p>
          ) : (
            <TabView tab={tab} playhead={playhead} onSeek={onSeek} paged={reduced} />
          )}
          <p className="hint">
            {noteCount(tab.stats.notes)} in standard tuning ({tab.instrument.string_names.join(" ")})
            {tab.stats.highest_fret !== null ? `, up to fret ${tab.stats.highest_fret}` : ""}.{tab.notes.length > 0 ? " Click the tab to play from there." : ""}
          </p>
          {tab.notes.length > 0 && (
            <div className="pa-actions">
              <button type="button" className="btn btn-sm" onClick={copy}>
                Copy the tab as text
              </button>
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
      ) : !stem ? (
        <p className="soft">This track has no {part} part, so there is no {part} tab.</p>
      ) : (
        state.running?.job !== job &&
        !state.errors[job] && (
          <>
            {!stem.present && <p className="soft">No {stemLabel(stem.name).toLowerCase()} was heard in this track, so the tab may come out nearly empty.</p>}
            <StartJob
              text={`The notes of the ${stemLabel(stem.name).toLowerCase()} part on frets in standard tuning, chosen to keep the hand's moves small, scrolling with the music.`}
              action={`Build the ${part} tab`}
              onStart={() => onStart(job)}
              busyWith={busyWith(job)}
              loaded={state.loaded}
            />
          </>
        )
      )}
      {jobArea(job)}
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
  speechReady,
  askDownload,
  onDownload,
  onNotNow,
}: {
  state: PlayAlongState;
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
  speechReady: boolean | null;
  askDownload: null | "transcribe" | "not_found";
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
  const chords = state.chords?.chords ?? NONE;
  const lines = lyrics?.lines ?? NONE;
  const placed = useMemo(() => {
    const ends = lineEnds(lines);
    return lines.map((l, i) => chordsOverLine(l, ends[i], chords, name));
  }, [lines, chords, name]);
  const withChords = chords.length > 0;
  const opens = useMemo(() => sectionOpenedBy(lines, sections), [lines, sections]);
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
      <p className="hint">
        Looking the song up sends its artist and title to lrclib.net.{" "}
        {speechReady
          ? "Without them, or when it has no lyrics, the singing is transcribed on this computer."
          : `When it has no lyrics, the singing can be transcribed on this computer, after a one-time download of about ${SPEECH_MODEL_MB} MB.`}
      </p>
      <div className="pa-actions">
        <button type="submit" className="btn btn-sm" disabled={busy || !state.loaded}>
          Get the lyrics
        </button>
        <button type="button" className="btn btn-sm" disabled={busy || !state.loaded || !vocalsHeard} onClick={() => onGet("transcribe")}>
          Transcribe the singing
        </button>
      </div>
      {!vocalsHeard && <p className="hint">No singing was heard in the vocal part, so there is nothing to transcribe: only a lookup can find the words.</p>}
      {busyWith && <p className="hint">{jobWords(busyWith)} first: this can start once that is done.</p>}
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
        {lyrics && lines.length > 0 && (
          <label className="check pa-follow">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            Follow the music
          </label>
        )}
      </div>

      {!hasVocals && !lyrics ? (
        <p className="soft">This track has no vocal part, so there are no lyrics to get.</p>
      ) : lyrics ? (
        <>
          <p className="hint" data-testid="lyrics-source">
            {SOURCE_WORDS[lyrics.source]}
            {lyrics.lrclib && lyrics.source !== "transcribed" ? ` Found as ${lyrics.lrclib.artist} – ${lyrics.lrclib.title}.` : ""}
            {withChords ? " Chords above the words." : ""}
          </p>
          {lyrics.note && <Notice tone="info">{lyrics.note}</Notice>}
          {lyrics.instrumental ? (
            <p className="soft">lrclib.net lists this song as an instrumental: it has no lyrics.</p>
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
          <div className="pa-empty">
            <p className="soft">The words with the chords over them, moving with the song.</p>
            {form}
            {download}
          </div>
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
  const text = words.map((w) => w.text).join(" ");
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
    return (
      <>
        <Notice tone="warning" testId="drums-draft">
          A draft to check by ear: a program picked out the kick, the snare and the hi-hat from the separated drum part. Toms and other cymbals are left out;
          expect missed and extra hits.
        </Notice>
        {result.hits.length === 0 ? (
          <p className="soft">No hits were found in the drum part.</p>
        ) : (
          <DrumView result={result} playhead={playhead} onSeek={onSeek} paged={reduced} />
        )}
        <p className="hint" data-testid="drums-legend">
          {hitCounts(result)}. A cross is a hi-hat, a dot a drum, a small one a ghost note. {hasGrid ? `In ${result.beats_per_bar}/4${result.bars_from === "assumed" ? " (a guess)" : ""}, on sixteenth notes.` : "No beat was found, so the hits are where they were heard."}
          {result.hits.length > 0 ? " Click the sheet to play from there." : ""}
        </p>
        {hasGrid && result.hits.length > 0 && (
          <>
            <div className="pa-actions">
              <button type="button" className="btn btn-sm" onClick={copy}>
                Copy the drum sheet as text
              </button>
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
  if (!stem) return <p className="soft">This track has no drum part, so there is no drum sheet.</p>;
  if (state.running?.job === "drums" || state.errors.drums) return null;
  return (
    <>
      {!stem.present && <p className="soft">No drums were heard in this track, so the sheet may come out nearly empty.</p>}
      <StartJob
        text="The kick, the snare and the hi-hat of the drum part as a drum tab, in bars, scrolling with the music. Nothing to download: it takes a few seconds."
        action="Build the drum sheet"
        onStart={onStart}
        busyWith={busyWith}
        loaded={state.loaded}
      />
    </>
  );
}
