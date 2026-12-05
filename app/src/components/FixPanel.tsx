// "Fix this part": opened from a mixer row when a part did not come out right. Hear it next to
// the original, nudge the bleed, redo it with another model, let a specialist look inside it,
// and undo. The engine does the work (`rework`); the mixer keeps playing meanwhile, and the
// changed parts swap in where the playhead is.

import { useEffect, useId, useRef, useState, type CSSProperties, type Dispatch } from "react";
import type { EngineResult, ModelList } from "../contract";
import { stemLabel } from "../describe";
import {
  BLEED_STEP,
  bleedWords,
  changeWords,
  currentBleed,
  doneWords,
  editLabel,
  instrumentsWords,
  missingFinder,
  modelName,
  partWords,
  progressWords,
  redoModels,
  reworkErrorView,
  specialistTarget,
  splitModels,
  type ReworkChange,
} from "../fixes";
import { formatEstimate } from "../estimate";
import type { Action, MixerState, ReworkState } from "../state";
import type { ModelsState } from "./Panels";
import { Icon } from "./Icon";
import { ProgressBar } from "./ProgressPanel";

/** What the panel needs from the app, the same for every part. */
export interface FixContext {
  result: EngineResult;
  models: ModelsState;
  rework: ReworkState;
  /** Seconds a change will take on this machine, or null when unknown. */
  estimate: (kind: "model" | "bleed", model: string | null) => number | null;
  onChange: (change: ReworkChange) => void;
  onCancel: () => void;
  onDismiss: () => void;
  onReloadModels: () => void;
  /** A panel opened: the model list is asked for the first time (it starts Python). */
  onOpen: () => void;
  /** The run kept its original track (else the A/B plays all the parts at full volume). */
  hasOriginal: boolean;
}

interface Props {
  part: string;
  id: string;
  mixer: MixerState;
  dispatch: Dispatch<Action>;
  fix: FixContext;
  onClose: () => void;
}

/** "Takes about 45 s." or nothing when the time is unknown. */
function takes(seconds: number | null): string {
  return seconds === null ? "" : `Takes ${formatEstimate(seconds)}.`;
}

export function FixPanel({ part, id, mixer, dispatch, fix, onClose }: Props) {
  const { result, rework } = fix;
  const edits = result.edits ?? [];
  const list: ModelList | null = fix.models.status === "ready" ? fix.models.list : null;
  const running = rework.status === "running";
  const headingId = `${id}-title`;
  const uid = useId();

  // ---- bleed ----
  const inForce = currentBleed(edits, part);
  const [bleed, setBleed] = useState(inForce);
  useEffect(() => setBleed(inForce), [inForce]);

  // ---- another model ----
  const redo = redoModels(list, part, result.stems.map((s) => s.name), result.separator.name);
  const [redoWith, setRedoWith] = useState<string>("");
  useEffect(() => {
    if (!redo.some((m) => m.name === redoWith)) setRedoWith(redo[0]?.name ?? "");
  }, [redo, redoWith]);

  const split = splitModels(list, part);
  const runParts = result.stems.map((s) => s.name);
  const finder = missingFinder(list, part, runParts);

  // ---- going back ----
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => setConfirmReset(false), [edits.length]);

  // ---- where the keyboard focus goes when the button it is on goes away or is disabled ----
  const panelRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const confirmOpened = useRef(false);
  useEffect(() => {
    if (confirmReset) keepRef.current?.focus();
    else if (confirmOpened.current && !panelRef.current?.contains(document.activeElement)) backRef.current?.focus();
    confirmOpened.current = confirmReset;
  }, [confirmReset]);
  const lost = () => {
    const a = document.activeElement;
    return !a || a === document.body || (a instanceof HTMLButtonElement && a.disabled);
  };
  useEffect(() => {
    // A change starts: the pressed button is now disabled, so the focus goes to Stop. It ends:
    // Stop is gone, so the focus goes to the panel's title (the list of changes follows it).
    const panel = panelRef.current;
    if (!panel) return;
    if (running && (lost() || panel.contains(document.activeElement))) panel.querySelector<HTMLButtonElement>("[data-stop]")?.focus();
    else if (!running && lost()) headingRef.current?.focus();
  }, [running]);

  const soloAlone = mixer.channels.every((c) => c.solo === (c.name === part));
  const original = mixer.listen === "original";

  return (
    <section className="fix-panel" id={id} aria-labelledby={headingId} ref={panelRef}>
      <div className="fix-head">
        <h3 id={headingId} ref={headingRef} tabIndex={-1}>
          <Icon name="wrench" size={20} />
          Fix {partWords(part)}
        </h3>
        <button type="button" className="btn btn-icon btn-sm btn-ghost" aria-label={`Close fixing ${partWords(part)}`} title="Close" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="fix-groups">
        <div className="fix-group" role="group" aria-labelledby={`${uid}-compare`}>
          <h4 id={`${uid}-compare`} className="label">
            Compare
          </h4>
          <div className="fix-actions">
            <button
              type="button"
              className={`btn btn-sm btn-toggle-text${soloAlone && !original ? " on" : ""}`}
              aria-pressed={soloAlone && !original}
              onClick={() => (soloAlone && !original ? dispatch({ type: "clear_solo" }) : dispatch({ type: "hear_alone", name: part }))}
            >
              Hear it alone
            </button>
            <button
              type="button"
              className={`btn btn-sm btn-toggle-text${original ? " on" : ""}`}
              aria-pressed={original}
              title="Original or parts (O)"
              onClick={() => dispatch({ type: "set_listen", listen: original ? "parts" : "original" })}
            >
              <Icon name="compare" size={18} />
              Original
            </button>
          </div>
          <p className="hint">
            {fix.hasOriginal
              ? "Switch back and forth with O while it plays: what is missing or extra stands out."
              : "This track was separated before the app kept the original, so Original plays every part at full volume."}
          </p>
        </div>

        <div className="fix-group" role="group" aria-labelledby={`${uid}-bleed`}>
          <h4 id={`${uid}-bleed`} className="label">
            Bleed
          </h4>
          {/* The scale and its two ends stay on one line; Apply and the setting in words follow.
              One way only, from the part as separated to less bleed: "more complete" was
              dropped in cycle 6 (app.md 47), it did not help even a thin part on MUSDB. */}
          <div className="bleed-scale">
            <span className="soft bleed-end" aria-hidden>
              As separated
            </span>
            <input
              type="range"
              className="slider bleed"
              min={0}
              max={1}
              step={BLEED_STEP}
              value={Math.max(0, -bleed)}
              style={{ "--mark": "0.5" } as CSSProperties}
              aria-label={`Bleed of ${partWords(part)}`}
              aria-valuetext={bleedWords(bleed)}
              aria-describedby={`${uid}-bleed-hint`}
              onChange={(e) => setBleed(-Number(e.target.value))}
              onDoubleClick={() => setBleed(0)}
            />
            <span className="soft bleed-end" aria-hidden>
              Less bleed
            </span>
          </div>
          <div className="fix-actions">
            <button type="button" className="btn btn-sm" disabled={running || bleed === inForce} onClick={() => fix.onChange({ action: "bleed", part, amount: bleed })}>
              Apply
            </button>
            <span className="soft hint-inline">{bleedWords(bleed)}</span>
          </div>
          <p className="hint" id={`${uid}-bleed-hint`}>
            Takes out sound that belongs to the other parts. The more you take, the thinner the part can sound: try 50%, the mark, first. If
            the part sounds thin or has gaps, redo it with another model below. {takes(fix.estimate("bleed", null))}
          </p>
        </div>

        <div className="fix-group" role="group" aria-labelledby={`${uid}-redo`}>
          <h4 id={`${uid}-redo`} className="label">
            Another model
          </h4>
          {fix.models.status === "ready" ? (
            redo.length > 0 ? (
              <>
                <div className="fix-actions">
                  <label className="visually-hidden" htmlFor={`${uid}-redo-model`}>
                    Model to redo {partWords(part)} with
                  </label>
                  <select id={`${uid}-redo-model`} className="select select-sm" value={redoWith} onChange={(e) => setRedoWith(e.target.value)}>
                    {redo.map((m) => (
                      <option key={m.name} value={m.name}>
                        {modelName(list, m.name)}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-sm" disabled={running || !redoWith} onClick={() => fix.onChange({ action: "redo", part, model: redoWith })}>
                    Redo {partWords(part)}
                  </button>
                </div>
                <p className="hint">
                  The model separates the original again and only this part is replaced; the difference goes back to the others.{" "}
                  {takes(fix.estimate("model", redoWith || null))}
                </p>
              </>
            ) : (
              <p className="hint">No other model makes {partWords(part)}.</p>
            )
          ) : fix.models.status === "error" ? (
            <p className="hint">
              The models could not be listed: {fix.models.message}{" "}
              <button type="button" className="link" onClick={fix.onReloadModels}>
                List them again
              </button>
            </p>
          ) : (
            <p className="hint">Listing the models…</p>
          )}
        </div>

        {fix.models.status === "ready" && (
          <div className="fix-group" role="group" aria-labelledby={`${uid}-split`}>
            <h4 id={`${uid}-split`} className="label">
              Look inside
            </h4>
            {split.length > 0 || finder ? (
              <>
                <div className="fix-actions">
                  {finder && (
                    <button type="button" className="btn btn-sm" disabled={running} onClick={() => fix.onChange({ action: "split", part, model: finder.model.name })}>
                      Find {instrumentsWords(finder.finds)} in {partWords(part)}
                    </button>
                  )}
                  {split.map((m) => (
                    <button key={m.name} type="button" className="btn btn-sm" disabled={running} onClick={() => fix.onChange({ action: "split", part, model: m.name })}>
                      Find the {stemLabel(specialistTarget(m)).toLowerCase()} in {partWords(part)}
                    </button>
                  ))}
                </div>
                {finder && (
                  <p className="hint" data-testid="finder-hint">
                    {modelName(list, finder.model.name)} looks for {instrumentsWords(finder.finds)}; each becomes its own part, and the other parts
                    stay as they are. {takes(fix.estimate("model", finder.model.name))}
                  </p>
                )}
                {split.length > 0 && (
                  <p className="hint">
                    {finder ? "The other buttons look for one instrument: what they find" : "What it finds"} becomes its own part
                    {result.stems.some((s) => split.some((m) => specialistTarget(m) === s.name)) ? ", or is added to it" : ""}.{" "}
                    {takes(fix.estimate("model", split[0].name))}
                  </p>
                )}
              </>
            ) : (
              <p className="hint">No model can look inside {partWords(part)}.</p>
            )}
          </div>
        )}
      </div>

      <ReworkStatus rework={rework} models={list} onCancel={fix.onCancel} onDismiss={() => { fix.onDismiss(); requestAnimationFrame(() => headingRef.current?.focus()); }} />

      <div className="fix-changes">
        <h4 className="label">Changes</h4>
        {edits.length === 0 ? (
          <p className="hint">None yet: these are the parts as first separated.</p>
        ) : (
          <>
            <ol className="change-list">
              {edits.map((e) => (
                <li key={e.id}>{editLabel(e, list)}</li>
              ))}
            </ol>
            {confirmReset ? (
              <div className="fix-actions" role="group" aria-label="Go back to the first separation?">
                <span className="hint-inline">
                  {new Intl.PluralRules("en").select(edits.length) === "one" ? "This removes the change." : `This removes all ${edits.length} changes.`}
                </span>
                <button type="button" className="btn btn-sm btn-danger" disabled={running} onClick={() => fix.onChange({ action: "reset" })}>
                  Remove the changes
                </button>
                <button ref={keepRef} type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmReset(false)}>
                  Keep them
                </button>
              </div>
            ) : (
              <div className="fix-actions">
                <button type="button" className="btn btn-sm" disabled={running} onClick={() => fix.onChange({ action: "undo" })}>
                  <Icon name="undo" size={18} />
                  Undo the last change
                </button>
                <button ref={backRef} type="button" className="btn btn-sm btn-ghost" disabled={running} onClick={() => setConfirmReset(true)}>
                  Back to the first separation…
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** A change in progress, or one that failed (with what to do next), or the one just done. */
export function ReworkStatus({
  rework,
  models,
  onCancel,
  onDismiss,
}: {
  rework: ReworkState;
  models: ModelList | null;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  if (rework.status === "running") {
    return (
      <div className="fix-status" data-testid="rework-running">
        <p className="fix-status-line">
          <strong>{changeWords(rework.change, models)}…</strong>
          {rework.message && progressWords(models, rework.message) ? <span className="soft"> {progressWords(models, rework.message)}</span> : null}
        </p>
        <div className="progress-row">
          <ProgressBar fraction={rework.percent / 100} label={changeWords(rework.change, models)} />
          <button type="button" className="btn btn-sm" data-stop onClick={rework.cancelling ? undefined : onCancel} aria-disabled={rework.cancelling || undefined}>
            {rework.cancelling ? "Stopping…" : "Stop"}
          </button>
        </div>
      </div>
    );
  }
  if (rework.status === "error") {
    const view = reworkErrorView(rework.error);
    return (
      <div className="fix-status notice notice-danger" data-testid="rework-error">
        <Icon name="danger" size={18} />
        <div>
          <p>
            <strong>{view.title}.</strong> {view.hint}
          </p>
          <details className="log">
            <summary>What the engine said</summary>
            <pre>{rework.error.message}</pre>
          </details>
          <button type="button" className="btn btn-sm" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
    );
  }
  if (rework.done) {
    return (
      <p className="fix-status notice notice-success" data-testid="rework-done">
        <Icon name="tick" size={18} />
        <span>{doneWords(rework.done, models, rework.status === "idle" ? rework.added : undefined)}</span>
      </p>
    );
  }
  return null;
}

/**
 * What screen readers hear about changes, from one region that is always there (a region
 * mounted with its text is not reliably read): the start, the end, and failures.
 */
export function reworkAnnouncement(rework: ReworkState, models: ModelList | null): string {
  if (rework.status === "running") return `${changeWords(rework.change, models)}.`;
  if (rework.status === "error") {
    const view = reworkErrorView(rework.error);
    return `${view.title}. ${view.hint}`;
  }
  if (rework.stopped) return "Stopped.";
  return rework.done ? doneWords(rework.done, models, rework.added) : "";
}
