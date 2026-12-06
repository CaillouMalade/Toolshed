// "Play along": the chords, a guitar or bass tab and the lyrics of the open track, made by
// the engine on request (engine/CONTRACT.md, "Play along"), kept in the track's run folder so
// they reopen at once, and drawn in step with the player. One job runs at a time.

import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type ReactElement } from "react";
import type { AppError, EngineResult } from "../contract";
import { stemLabel } from "../describe";
import { cancelPlayAlong, loadPlayAlong, runPlayAlong } from "../playalong/api";
import {
  defaultPart,
  initialPlayAlong,
  jobForPart,
  jobWords,
  playAlongError,
  playAlongReducer,
  runningWords,
  tabStem,
  transposeAdvice,
  type PlayAlongState,
} from "../playalong/state";
import { chordName, chordsOverLine, clock, indexAt, keyName, lineEnds, nowAndNext, tabAsText } from "../playalong/timeline";
import type { ChordSegment, Job, LyricsQuery, LyricsResult } from "../playalong/types";
import { ChordStrip, SeekList, TabStrip, useFollow, useReducedMotion } from "../playalong/views";
import "../playalong/playalong.css";
import type { Player } from "../usePlayer";
import { usePlayheadValue } from "../playhead";
import { MAX_SPEED, MIN_SPEED } from "../mixer/gains";
import { formatLoopTime } from "../mixer/practice";
import { Icon } from "./Icon";
import { Notice } from "./Panels";
import { ProgressBar } from "./ProgressPanel";

interface Props {
  runDir: string;
  result: EngineResult;
  player: Pick<Player, "playhead" | "duration" | "playing" | "toggle" | "seek">;
  /** The mixer's transpose in semitones: chord names follow it, the tab says what to do. */
  transpose: number;
  /** The mixer's speed and loop, repeated here so they can be changed while reading the tab (null: not shown). */
  practice?: PracticeControls | null;
  /** Tests start from a given state instead of reading the run folder. */
  initial?: PlayAlongState;
}

export interface PracticeControls {
  speed: number;
  loopOn: boolean;
  /** Both loop points are set, so the loop can be turned on. */
  loopReady: boolean;
  /** The loop points (seconds), null while not set. */
  loopA: number | null;
  loopB: number | null;
  onSpeed: (speed: number) => void;
  onToggleLoop: () => void;
  /** Loop start or end at the playhead, as the mixer's Set A and Set B. */
  onSetPoint: (which: "a" | "b") => void;
}

const SPEED_STEP = 0.05;

const HEADINGS: Record<Job, string> = { chords: "pa-chords-title", tab_guitar: "pa-tab-title", tab_bass: "pa-tab-title", lyrics: "pa-lyrics-title" };

const READY_WORDS: Record<Job, string> = {
  chords: "The chords are ready.",
  tab_guitar: "The guitar tab is ready.",
  tab_bass: "The bass tab is ready.",
  lyrics: "The lyrics are ready.",
};

export function PlayAlong({ runDir, result, player, transpose, practice = null, initial }: Props) {
  const stems = result.stems;
  const [state, dispatch] = useReducer(playAlongReducer, initial ?? { ...initialPlayAlong, runDir, part: defaultPart(stems) });
  const [announce, setAnnounce] = useState("");
  const reduced = useReducedMotion();
  const t = usePlayheadValue(player.playhead, (x) => x);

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
  // when there is one, else on the section's heading (a focus left elsewhere stays there).
  const cardRef = useRef<HTMLElement | null>(null);
  const refocus = (job: Job) =>
    requestAnimationFrame(() => {
      const card = cardRef.current;
      const active = document.activeElement;
      if (!card || (active && active !== document.body && active.isConnected)) return;
      const target = card.querySelector<HTMLElement>(`[data-testid="error-${job}"] .pa-retry`) ?? card.querySelector<HTMLElement>(`#${HEADINGS[job]}`);
      target?.focus();
    });

  const start = async (job: Job, lyrics?: LyricsQuery) => {
    if (state.running) return;
    const dir = runDir;
    dispatch({ type: "started", job });
    setAnnounce("");
    try {
      const value = await runPlayAlong(dir, job, (m) => {
        if (m.kind === "engine" && dirRef.current === dir) dispatch({ type: "event", event: m.event });
      }, lyrics);
      if (dirRef.current !== dir) return;
      dispatch({ type: "finished", job, value });
      setAnnounce(READY_WORDS[job]);
      refocus(job);
    } catch (err) {
      if (dirRef.current !== dir) return;
      const error = err as AppError;
      dispatch({ type: "failed", job, error });
      setAnnounce(error.kind === "cancelled" ? "Stopped." : `${playAlongError(job, error).title}.`);
      refocus(job);
    }
  };

  const stop = () => {
    dispatch({ type: "cancelling" });
    void cancelPlayAlong().catch(() => undefined);
  };

  // The key the chords were found in, else the one the separation run detected.
  const detected = result.description.key;
  const key = useMemo(
    () => state.chords?.key ?? (detected ? { tonic: detected.tonic, mode: detected.mode, label: detected.label } : null),
    [state.chords, detected],
  );
  const name = useCallback((c: ChordSegment) => chordName(c, transpose, key), [transpose, key]);
  const jobArea = (job: Job) => <JobArea job={job} state={state} onStop={stop} onRetry={() => start(job, job === "lyrics" ? lyricsQuery(state, "auto") : undefined)} />;
  const busyWith = (job: Job) => (state.running && state.running.job !== job ? state.running.job : null);

  return (
    <section ref={cardRef} className="sketch card playalong" aria-labelledby="playalong-title" data-testid="playalong">
      <div className="pa-head">
        <h2 id="playalong-title">Play along</h2>
        <div className="pa-transport">
          <button type="button" className="btn btn-icon btn-sm" onClick={player.toggle} aria-label={player.playing ? "Pause" : "Play"} title="Play / pause (Space)">
            <Icon name={player.playing ? "pause" : "play"} size={18} />
          </button>
          <span className="time">
            {clock(t)} / {clock(player.duration)}
          </span>
          {practice && <PracticeBar {...practice} />}
        </div>
        <p className="hint pa-intro">
          The chords, a tab and the lyrics, made from this track's parts on request and saved with it. They follow the player: its speed, the loop and
          where you jump to.
        </p>
      </div>
      <p className="visually-hidden" role="status">
        {state.running ? runningWords(state.running.job, state.running.message) : announce}
      </p>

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
        </div>
        {state.chords && state.running?.job !== "chords" ? (
          <ChordsView chords={state.chords.chords} t={t} name={name} onSeek={player.seek} paged={reduced} />
        ) : (
          state.running?.job !== "chords" &&
          !state.errors.chords && (
            <StartJob
              text="A line of chords that moves with the music, found from the harmony of the separated parts in the key of the track."
              action="Find the chords"
              onStart={() => start("chords")}
              busyWith={busyWith("chords")}
              loaded={state.loaded}
            />
          )
        )}
        {jobArea("chords")}
      </section>

      {/* ---------- Tab ---------- */}
      <TabSection state={state} stems={stems} t={t} transpose={transpose} reduced={reduced} onSeek={player.seek} onStart={start} busyWith={busyWith} jobArea={jobArea} dispatch={dispatch} />

      {/* ---------- Lyrics ---------- */}
      <LyricsSection
        state={state}
        hasVocals={stems.some((s) => s.name === "vocals")}
        vocalsHeard={stems.some((s) => s.name === "vocals" && s.present)}
        t={t}
        name={name}
        reduced={reduced}
        onSeek={player.seek}
        onStart={start}
        busyWith={busyWith("lyrics")}
        jobArea={jobArea("lyrics")}
        dispatch={dispatch}
      />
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
            className="btn btn-sm"
            onClick={state.running.cancelling ? undefined : onStop}
            aria-disabled={state.running.cancelling || undefined}
            autoFocus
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

/** No chord: a dash to see, "none" to hear. */
function None() {
  return (
    <>
      <span aria-hidden="true">–</span>
      <span className="visually-hidden">none</span>
    </>
  );
}

function ChordsView({ chords, t, name, onSeek, paged }: { chords: ChordSegment[]; t: number; name: (c: ChordSegment) => string; onSeek: (t: number) => void; paged: boolean }) {
  const { now, next } = nowAndNext(chords, t);
  const real = useMemo(() => chords.filter((c) => c.label !== "N"), [chords]);
  if (real.length === 0) return <p className="soft">No chords were found: the harmonic parts are silent or too quiet.</p>;
  return (
    <>
      <p className="chord-now-next">
        <span className="label">Now</span>
        <span className="chord-now" data-testid="chord-now">
          {now && now.label !== "N" ? name(now) : <None />}
        </span>
        <span className="label">Next</span>
        <span className="chord-next">{next ? name(next) : <None />}</span>
      </p>
      <ChordStrip chords={chords} t={t} name={name} onSeek={onSeek} paged={paged} />
      <details className="pa-more">
        <summary>Every chord, in order ({real.length})</summary>
        <SeekList
          className="seek-list chord-list"
          items={real}
          current={indexAt(real, t)}
          label="Chords: choose one to play from there"
          onSeek={onSeek}
          render={(c) => (
            <>
              <span className="seek-time">{clock(c.start)}</span> {name(c)}
            </>
          )}
        />
      </details>
      <p className="hint">Major and minor chords only: a seventh or a richer chord shows as the major or minor chord it is built on.</p>
    </>
  );
}

type Dispatch = (a: Parameters<typeof playAlongReducer>[1]) => void;

function TabSection({
  state,
  stems,
  t,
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
  t: number;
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
  const tab = state.tabs[part];
  const stem = tabStem(stems, part);
  const advice = transposeAdvice(part, transpose);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const [textOpen, setTextOpen] = useState(false);
  useEffect(() => setCopied("idle"), [tab]);

  const copy = async () => {
    if (!tab) return;
    try {
      await navigator.clipboard.writeText(tabAsText(tab));
      // Empty the status line first, so a second copy is announced again.
      setCopied("idle");
      setTimeout(() => setCopied("done"), 100);
    } catch {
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
        <fieldset className="pa-parts">
          <legend className="visually-hidden">Instrument</legend>
          {(["guitar", "bass"] as const).map((p) => (
            <label key={p} className="check">
              <input type="radio" name="pa-part" value={p} checked={part === p} onChange={() => dispatch({ type: "set_part", part: p })} />
              {p === "guitar" ? "Guitar" : "Bass"}
            </label>
          ))}
        </fieldset>
      </div>

      {tab && state.running?.job !== job ? (
        <>
          <Notice tone="warning" testId="tab-draft">
            A draft to correct. A program picked these notes out of the separated {stemLabel(tab.stem).toLowerCase()} part and chose the frets, so expect
            wrong, missing and extra notes, and fingerings you would play differently.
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
            <TabStrip tab={tab} t={t} onSeek={onSeek} paged={reduced} />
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
  vocalsHeard,
  t,
  name,
  reduced,
  onSeek,
  onStart,
  busyWith,
  jobArea,
  dispatch,
}: {
  state: PlayAlongState;
  hasVocals: boolean;
  vocalsHeard: boolean;
  t: number;
  name: (c: ChordSegment) => string;
  reduced: boolean;
  onSeek: (t: number) => void;
  onStart: (job: Job, lyrics?: LyricsQuery) => void;
  busyWith: Job | null;
  jobArea: ReactElement;
  dispatch: Dispatch;
}) {
  const lyrics = state.running?.job === "lyrics" ? null : state.lyrics;
  const [follow, setFollow] = useState(true);
  const listRef = useRef<HTMLOListElement | null>(null);
  const chords = state.chords?.chords ?? NONE;
  const lines = lyrics?.lines ?? NONE;
  const placed = useMemo(() => {
    const ends = lineEnds(lines);
    return lines.map((l, i) => chordsOverLine(l, ends[i], chords, name));
  }, [lines, chords, name]);
  const current = indexAt(lines, t);
  useFollow(listRef, current, follow, reduced);
  const withChords = chords.length > 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onStart("lyrics", lyricsQuery(state, "auto"));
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
      <p className="hint">Looking the song up sends its artist and title to lrclib.net. Without them, or when it has no lyrics, the singing is transcribed on this computer.</p>
      <div className="pa-actions">
        <button type="submit" className="btn btn-sm" disabled={busy || !state.loaded}>
          Get the lyrics
        </button>
        <button type="button" className="btn btn-sm" disabled={busy || !state.loaded || !vocalsHeard} onClick={() => onStart("lyrics", lyricsQuery(state, "transcribe"))}>
          Transcribe the singing
        </button>
      </div>
      {!vocalsHeard && <p className="hint">No singing was heard in the vocal part, so there is nothing to transcribe: only a lookup can find the words.</p>}
      {busyWith && <p className="hint">{jobWords(busyWith)} first: this can start once that is done.</p>}
    </form>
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
            <SeekList
              listRef={listRef}
              className={`seek-list lyric-list${withChords ? " lyric-list-chords" : ""}`}
              items={lines}
              current={current}
              label="Lyrics: choose a line to play from there"
              onSeek={onSeek}
              itemLabel={(line, i) => lyricLineName(clock(line.start), placed[i], withChords)}
              render={(line, i) => (
                <>
                  {i === current && <Icon name="pointer" size={18} className="lyric-pointer" />}
                  <span className="seek-time">{clock(line.start)}</span>
                  <span className="lyric-words">
                    {placed[i].map((w, j) => (
                      <Fragment key={j}>
                        {j > 0 && " "}
                        <span className={i === current && w.start > t ? "lyric-word lyric-word-ahead" : "lyric-word"}>
                          {withChords && (
                            <span className="lyric-chord" aria-hidden="true">
                              {w.chord ?? " "}
                            </span>
                          )}
                          <span>{w.text}</span>
                        </span>
                      </Fragment>
                    ))}
                  </span>
                </>
              )}
            />
          )}
          <details className="pa-more">
            <summary>Other lyrics: look the song up again or transcribe it</summary>
            {form}
          </details>
        </>
      ) : (
        state.running?.job !== "lyrics" &&
        !state.errors.lyrics && (
          <div className="pa-empty">
            <p className="soft">The words, line by line, moving with the song.</p>
            {form}
          </div>
        )
      )}
      {jobArea}
      {state.errors.lyrics && !lyrics && (
        <details className="pa-more">
          <summary>Change the artist and title</summary>
          {form}
        </details>
      )}
    </section>
  );
}

/**
 * The mixer's speed and loop, next to the tab and the lyrics: changing them no longer means
 * scrolling a screen up to the mixer and losing your place (cycle 6 review). The same state as
 * the mixer's controls; the loop points are set there (or with [ and ]).
 */
/** The line under the loop buttons: what to do, then where the points are. */
export function loopWords(a: number | null, b: number | null): string {
  if (a === null && b === null) return "Set A, then B, to loop a passage.";
  return `A ${a === null ? "not set" : formatLoopTime(a)} · B ${b === null ? "not set" : formatLoopTime(b)}`;
}

function PracticeBar({ speed, loopOn, loopReady, loopA, loopB, onSpeed, onToggleLoop, onSetPoint }: PracticeControls) {
  // Said once per press: the speed shown is a plain span, since an <output> would also speak at
  // every step of the mixer's own speed slider, which says it already.
  const [said, setSaid] = useState("");
  const slowest = speed <= MIN_SPEED + 1e-9;
  const fastest = speed >= MAX_SPEED - 1e-9;
  const step = (delta: number) => {
    const next = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round((speed + delta) / SPEED_STEP) * SPEED_STEP));
    onSpeed(next);
    setSaid(`${next.toFixed(2)}x`);
  };
  // At the limits the buttons stay focusable (aria-disabled): a disabled button drops the focus.
  return (
    <div className="pa-practice" role="group" aria-label="Speed and loop">
      <button type="button" className="btn btn-icon btn-sm btn-step" aria-label="Slower" title="Slower" aria-disabled={slowest || undefined} onClick={slowest ? undefined : () => step(-SPEED_STEP)}>
        <Icon name="minus" size={18} />
      </button>
      <span className="pa-speed" data-testid="pa-speed">
        {speed.toFixed(2)}x
      </span>
      <button type="button" className="btn btn-icon btn-sm btn-step" aria-label="Faster" title="Faster" aria-disabled={fastest || undefined} onClick={fastest ? undefined : () => step(SPEED_STEP)}>
        <Icon name="plus" size={18} />
      </button>
      <span className="visually-hidden" role="status">
        {said}
      </span>
      <button type="button" className="btn btn-sm loop-point" title="Loop start at the playhead ([)" onClick={() => onSetPoint("a")}>
        Set A
      </button>
      <button type="button" className="btn btn-sm loop-point" title="Loop end at the playhead (]): the loop starts" onClick={() => onSetPoint("b")}>
        Set B
      </button>
      <button
        type="button"
        className={`btn btn-sm btn-toggle-text${loopOn ? " on" : ""}`}
        aria-pressed={loopOn}
        aria-disabled={!loopReady || undefined}
        aria-describedby={loopReady ? undefined : "pa-loop-hint"}
        title="Loop on or off (L)"
        onClick={loopReady ? onToggleLoop : undefined}
      >
        <Icon name="loop" size={18} />
        Loop
      </button>
      {/* Always there, so setting A or B here (or in the mixer) is seen and heard. */}
      <span id="pa-loop-hint" className="soft hint-inline" role="status" data-testid="pa-loop">
        {loopWords(loopA, loopB)}
      </span>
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
