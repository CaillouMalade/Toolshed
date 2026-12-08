import { useEffect, useRef, useState, type CSSProperties } from "react";
import { baseName, stageChecklist, stageLabel } from "../describe";
import { FACT_SECONDS, SEPARATION_FACTS } from "../content/facts";
import { formatEstimate, remainingFromPace, remainingWords, separationFraction } from "../estimate";
import type { ModelList } from "../contract";
import { progressWords } from "../fixes";
import type { Progress } from "../state";
import { Icon, type IconName } from "./Icon";

interface Props {
  inputPath: string | null;
  /** Shown instead of the file name (a link's "Artist - Title"). */
  inputLabel?: string | null;
  /** A link run: the checklist starts with fetching the audio. */
  isLink?: boolean;
  progress: Progress;
  onCancel: () => void;
  cancelling: boolean;
  /** How long the run should take (seconds) and when that clock started (ms); null when unknown. */
  /** `wording` "up to": the time is only a bound (estimate.ts, the Apple GPU). */
  estimate?: { seconds: number; since: number; wording?: "about" | "up to" } | null;
  /** The engine's models, to name them in the progress line (null: their ids are shown). */
  models?: ModelList | null;
}

const STAGE_ICONS: Record<"done" | "active" | "todo", IconName> = { done: "tick", active: "dot", todo: "ring" };
/** Read out with each stage, so the state is never carried by the icon and the colour alone. */
const STAGE_WORDS: Record<"done" | "active" | "todo", string> = { done: "done", active: "in progress", todo: "not started" };

/** "1 line", "12 lines". */
export function lineCount(n: number): string {
  return `${n} ${n === 1 ? "line" : "lines"}`;
}

/** A drawn bar: a pencil box, hatched in as the work advances. `fraction` is 0..1. */
export function ProgressBar({ fraction, label }: { fraction: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div className="sketch progress-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      {/* Its full width, clipped to the done part: moving the clip only repaints, where a changing
          width laid the page out again on every progress event. */}
      <div className="progress-fill" style={{ "--pct": `${Math.min(1, Math.max(0, fraction)) * 100}%` } as CSSProperties} />
    </div>
  );
}

/**
 * "About 2 min left", counted down once a second; nothing once the estimate is overdue. Once
 * the separation is 15 % done, the time left comes from its own pace instead (estimate.ts
 * `remainingFromPace`), so a run slower than the earlier ones (another program on the graphics
 * card) says so instead of running out its estimate.
 */
export function TimeLeft({
  seconds,
  since,
  pace,
  durationS,
  wording = "about",
  now: fixedNow,
}: {
  seconds: number;
  since: number;
  wording?: "about" | "up to";
  /** The separation's share done and when it started (ms), once it has started. */
  pace: { fraction: number; since: number } | null;
  durationS: number;
  /** For tests: the clock (ms). */
  now?: number;
}) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return;
    const t = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [fixedNow]);
  const now = fixedNow ?? tick;
  const fromPace = pace ? remainingFromPace(pace.fraction, (now - pace.since) / 1000, durationS) : null;
  const left = fromPace !== null ? remainingWords(fromPace, 0) : remainingWords(seconds, (now - since) / 1000, wording);
  const title =
    fromPace !== null
      ? "From the separation's pace so far"
      : wording === "up to"
        ? `No earlier runs on this Mac yet: ${formatEstimate(seconds, wording)} in all`
        : `Estimated from this machine's earlier runs: ${formatEstimate(seconds)} in all`;
  return (
    <p className="progress-time soft" data-testid="time-left" title={title}>
      {left ? `${left[0].toUpperCase()}${left.slice(1)}` : fromPace !== null ? "Nearly there" : "Nearly there, or taking longer than usual"}
    </p>
  );
}

export function ProgressPanel({ inputPath, inputLabel, isLink, progress, onCancel, cancelling, estimate, models = null }: Props) {
  const pct = Math.round(progress.percent);
  const words = progress.message ? progressWords(models, progress.message) : "";
  // When the separation started, for the time left from its pace.
  const separationStart = useRef<number | null>(null);
  if (progress.stage === "separate" && separationStart.current === null) separationStart.current = Date.now();
  const fraction = separationFraction(progress.stage, progress.percent);
  const pace = fraction !== null && separationStart.current !== null ? { fraction, since: separationStart.current } : null;
  const name = inputLabel ?? (inputPath ? baseName(inputPath) : null);
  return (
    <section className="sketch card progress-panel" aria-labelledby="progress-title">
      <h2 id="progress-title" tabIndex={-1}>Processing {name ? <span className="filename">{name}</span> : null}</h2>
      <div className="progress-row">
        <ProgressBar fraction={progress.percent / 100} label="Processing progress" />
        <span className="progress-pct">{pct}%</span>
      </div>
      {estimate && <TimeLeft seconds={estimate.seconds} since={estimate.since} wording={estimate.wording} pace={pace} durationS={progress.durationS ?? 0} />}
      <p className="progress-message">
        <strong>{stageLabel(progress.stage)}</strong>
        {words ? ` - ${words}` : ""}
      </p>
      {/* Announced only when the stage changes, not at every piece ("3 of 10 pieces"): the
          detail is on screen, and the percentage is in the progress bar. */}
      <p className="visually-hidden" role="status" data-testid="stage-announce">
        {stageLabel(progress.stage)}
      </p>
      <ol className="stage-list">
        {stageChecklist(progress.stage, isLink || progress.stages.includes("fetch")).map((s) => (
          <li key={s.id} className={`stage stage-${s.state}`} aria-current={s.state === "active" ? "step" : undefined}>
            <Icon name={STAGE_ICONS[s.state]} size={20} className="stage-mark" />
            <span className="stage-label">{s.label}</span>
            <span className="visually-hidden">, {STAGE_WORDS[s.state]}</span>
          </li>
        ))}
      </ol>
      <SeparationFact />
      <div className="actions">
        {/* aria-disabled, not disabled: a disabled button drops the keyboard focus to the page. */}
        <button type="button" className="btn" onClick={cancelling ? undefined : onCancel} aria-disabled={cancelling || undefined}>
          {cancelling ? "Cancelling…" : "Cancel"}
        </button>
      </div>
    </section>
  );
}

/** Shown between "engine done" and "mixer ready", while the webview decodes the stems. */
export function LoadingPanel({ loaded, total }: { loaded: number; total: number }) {
  return (
    <section className="sketch card progress-panel" aria-labelledby="loading-title">
      <h2 id="loading-title">Loading the parts into the mixer</h2>
      <div className="progress-row">
        <ProgressBar fraction={total > 0 ? loaded / total : 0} label="Parts loaded" />
        <span className="progress-pct">
          {loaded} / {total}
        </span>
      </div>
      <p className="progress-message muted">
        Decoded {loaded} of {total} parts…
      </p>
    </section>
  );
}

/**
 * One short fact or tip at a time while the track separates, changing every FACT_SECONDS: quiet
 * text under the stages, never announced (easy to ignore). It starts at a random one, so a
 * second run does not repeat the first; with reduced motion it changes without fading.
 */
export function SeparationFact({ facts = SEPARATION_FACTS, start }: { facts?: readonly string[]; start?: number }) {
  const [index, setIndex] = useState(() => start ?? Math.floor(Math.random() * Math.max(1, facts.length)));
  useEffect(() => {
    if (facts.length < 2) return;
    const id = setInterval(() => setIndex((i) => (i + 1) % facts.length), FACT_SECONDS * 1000);
    return () => clearInterval(id);
  }, [facts.length]);
  if (facts.length === 0) return null;
  return (
    <p className="separation-fact" data-testid="separation-fact">
      <Icon name="info" size={16} className="separation-fact-mark" />
      {/* The key makes each new fact fade in (styles.css; none with reduced motion). */}
      <span key={index % facts.length}>{facts[index % facts.length]}</span>
    </p>
  );
}
