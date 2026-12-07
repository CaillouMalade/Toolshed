// The Fix menu, in the top bar: when a part did not come out right. Less bleed in a part, redo a
// part with the other 6-part model, pull the guitar or the piano out of Other, compare with the
// original, and the changes made (undo). Each repair opens a small dialog; the engine does the
// work (`rework`), the mixer keeps playing meanwhile, and the changed parts swap in where the
// playhead is. v0.2 had a Fix button on every mixer row; one menu replaces them (next-round.md).

import { useEffect, useId, useRef, useState, type CSSProperties, type Dispatch } from "react";
import type { EngineResult, ModelList } from "../contract";
import { stemLabel, stemStyle } from "../describe";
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
import { Modal } from "./Modal";
import { PICKER_MODELS } from "./ModelPicker";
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

export type FixMode = "bleed" | "redo" | "split" | "changes";

/** "Takes about 45 s." or nothing when the time is unknown. */
function takes(seconds: number | null): string {
  return seconds === null ? "" : `Takes ${formatEstimate(seconds)}.`;
}

/** The 6-part model a part is redone with: the picker's model that did not make the parts. */
export function otherSixPartModel(list: ModelList | null, current: string): string | null {
  const names = PICKER_MODELS.filter((n) => n !== current && (!list || list.models.some((m) => m.name === n)));
  return names[0] ?? null;
}

/** The parts that `model` can redo in this run. */
export function redoableParts(list: ModelList | null, result: EngineResult, model: string | null): string[] {
  if (!model) return [];
  const runParts = result.stems.map((s) => s.name);
  return runParts.filter((p) => redoModels(list, p, runParts, result.separator.name).some((m) => m.name === model));
}

/** What can pull an instrument out of Other in this run: a whole-track model (for a 4-part run) and the specialists. */
function otherSplits(list: ModelList | null, result: EngineResult) {
  const runParts = result.stems.map((s) => s.name);
  if (!runParts.includes("other")) return { finder: null, split: [] };
  return { finder: missingFinder(list, "other", runParts), split: splitModels(list, "other") };
}

/**
 * The top bar's Fix button and its menu (the ARIA menu button pattern: Enter, Space or Down opens
 * it on the first item, the arrows move, Escape closes it and gives the focus back).
 */
export function FixMenu({
  fix,
  mixer,
  dispatch,
  onPick,
  onAnotherModel,
  defaultOpen = false,
}: {
  fix: FixContext;
  mixer: Pick<MixerState, "listen">;
  dispatch: Dispatch<Action>;
  onPick: (mode: FixMode) => void;
  /** Separate the whole track again with the other model; null while a change runs. */
  onAnotherModel: (() => void) | null;
  /** Tests render it open. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const list = fix.models.status === "ready" ? fix.models.list : null;
  const other = otherSixPartModel(list, fix.result.separator.name);
  const hasOther = fix.result.stems.some((s) => s.name === "other");
  const edits = fix.result.edits ?? [];
  const original = mixer.listen === "original";

  const items: { key: string; label: string; run: () => void; checked?: boolean; disabled?: boolean }[] = [
    { key: "bleed", label: "Less bleed in a part…", run: () => onPick("bleed") },
    { key: "redo", label: `Redo a part with ${other ? modelName(list, other) : "the other model"}…`, run: () => onPick("redo"), disabled: !other },
    ...(hasOther ? [{ key: "split", label: "Pull guitar or piano out of Other…", run: () => onPick("split") }] : []),
    { key: "compare", label: "Compare with the original", checked: original, run: () => dispatch({ type: "set_listen", listen: original ? "parts" : "original" }) },
    ...(edits.length > 0 ? [{ key: "changes", label: `Changes made (${edits.length})…`, run: () => onPick("changes") }] : []),
    ...(onAnotherModel ? [{ key: "again", label: `Separate the whole track with ${other ? modelName(list, other) : "another model"}…`, run: onAnotherModel }] : []),
  ];

  const focusItem = (i: number) => {
    const all = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
    if (all.length) all[(i + all.length) % all.length].focus();
  };
  const show = (at: number) => {
    fix.onOpen();
    setOpen(true);
    requestAnimationFrame(() => focusItem(at));
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  return (
    <div className="fix-menu">
      <button
        ref={button}
        type="button"
        className={`btn btn-sm${open ? " on" : ""}`}
        id={FIX_BUTTON_ID}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid="fix-menu"
        onClick={() => (open ? close(false) : show(0))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show(e.key === "ArrowDown" ? 0 : -1);
          }
        }}
      >
        <Icon name="wrench" size={18} />
        Fix
        {original && <span className="fix-menu-flag">original</span>}
      </button>
      {open && (
        <ul
          ref={menu}
          id={menuId}
          role="menu"
          aria-label="Fix"
          className="sketch menu"
          onKeyDown={(e) => {
            const all = Array.from(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
            const at = all.indexOf(document.activeElement as HTMLElement);
            if (e.key === "ArrowDown") focusItem(at + 1);
            else if (e.key === "ArrowUp") focusItem(at - 1);
            else if (e.key === "Home") focusItem(0);
            else if (e.key === "End") focusItem(-1);
            else if (e.key === "Escape") close();
            else if (e.key === "Tab") setOpen(false);
            else return;
            if (e.key !== "Tab") e.preventDefault();
            e.stopPropagation();
          }}
        >
          {items.map((it) => (
            <li key={it.key} role="none">
              <button
                type="button"
                role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={it.checked}
                aria-disabled={it.disabled || undefined}
                tabIndex={-1}
                className="menu-item"
                data-testid={`fix-${it.key}`}
                onClick={() => {
                  if (it.disabled) return;
                  close(it.key === "compare");
                  it.run();
                }}
              >
                {it.label}
                {/* After the words, so the one checkable item lines up with the others. */}
                {it.checked !== undefined && <span className="menu-check" aria-hidden>{it.checked ? <Icon name="tick" size={16} /> : null}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The top bar's Fix button, where the focus returns when a repair's dialog closes. */
export const FIX_BUTTON_ID = "fix-menu-button";

const TITLES: Record<FixMode, string> = {
  bleed: "Less bleed in a part",
  redo: "Redo a part",
  split: "Pull an instrument out of Other",
  changes: "Changes made to the parts",
};

/** One repair from the Fix menu, in a dialog: the part to fix (where it is a choice), the action, its progress. */
export function FixDialog({ mode, fix, mixer, onClose }: { mode: FixMode; fix: FixContext; mixer: MixerState; onClose: () => void }) {
  const { result, rework } = fix;
  const edits = result.edits ?? [];
  const list: ModelList | null = fix.models.status === "ready" ? fix.models.list : null;
  const running = rework.status === "running";
  const uid = useId();
  const titleId = `${uid}-title`;
  const other = otherSixPartModel(list, result.separator.name);
  const parts = mode === "redo" ? redoableParts(list, result, other) : result.stems.map((s) => s.name);
  // The part the dialog opens on: the one highlighted in the mixer, when it can be fixed here.
  const [part, setPart] = useState<string>(() => (mixer.focused && parts.includes(mixer.focused) ? mixer.focused : (parts[0] ?? "")));
  useEffect(() => {
    if (!parts.includes(part) && parts[0]) setPart(parts[0]);
  }, [parts, part]);

  // ---- bleed ----
  const inForce = currentBleed(edits, part);
  const [bleed, setBleed] = useState(inForce);
  useEffect(() => setBleed(inForce), [inForce]);

  // ---- going back ----
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => setConfirmReset(false), [edits.length]);

  const { finder, split } = otherSplits(list, result);
  const modelsPending = fix.models.status !== "ready";

  // A repair starts: the pressed button is now disabled, so the focus goes to Stop. It ends (or
  // the last change is removed and its buttons go): the focus goes to the dialog's title, not
  // to the page behind the dialog.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const seen = useRef({ running, edits: edits.length });
  useEffect(() => {
    // Only on a change: the dialog places the focus itself when it opens.
    if (seen.current.running === running && seen.current.edits === edits.length) return;
    seen.current = { running, edits: edits.length };
    const a = document.activeElement;
    const lost = !a || a === document.body || (a instanceof HTMLButtonElement && a.disabled);
    const box = headingRef.current?.closest<HTMLElement>(".fix-dialog");
    if (running && (lost || box?.contains(a))) box?.querySelector<HTMLButtonElement>("[data-stop]")?.focus();
    else if (!running && lost) headingRef.current?.focus();
  }, [running, edits.length]);

  return (
    // Opened from a menu item that closed with its menu: the focus comes back to the Fix button.
    <Modal titleId={titleId} closeLabel="Close" className="fix-dialog" onClose={onClose} returnFocus={FIX_BUTTON_ID}>
      <h2 id={titleId} ref={headingRef} tabIndex={-1}>
        <Icon name="wrench" size={22} />
        {TITLES[mode]}
      </h2>
      {/* The mixer's own announcement is behind the dialog, out of reach of a screen reader
          while the dialog is open: the dialog says each change start, end or fail itself. */}
      <p className="visually-hidden" role="status" data-testid="fix-dialog-announcement">
        {reworkAnnouncement(rework, list)}
      </p>

      {(mode === "bleed" || mode === "redo") && parts.length > 0 && (
        <fieldset className="part-choices">
          <legend className="label">Part</legend>
          {parts.map((p) => (
            <label key={p} className={`btn btn-sm part-chip part-choice${p === part ? " on" : ""}`} style={stemStyle(p) as CSSProperties}>
              <input type="radio" name={`${uid}-part`} value={p} checked={p === part} onChange={() => setPart(p)} className="visually-hidden" />
              {p === part ? <Icon name="tick" size={16} /> : <span className="swatch" aria-hidden />}
              {stemLabel(p)}
            </label>
          ))}
        </fieldset>
      )}

      {mode === "bleed" && part && (
        <div className="fix-group">
          {/* One way only, from the part as separated to less bleed: "more complete" was dropped
              in cycle 6 (app.md 47), it did not help even a thin part on MUSDB. */}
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
            <button type="button" className="btn btn-sm btn-primary" disabled={running || bleed === inForce} onClick={() => fix.onChange({ action: "bleed", part, amount: bleed })}>
              Apply to {partWords(part)}
            </button>
            <span className="soft hint-inline">{bleedWords(bleed)}</span>
          </div>
          <p className="hint" id={`${uid}-bleed-hint`}>
            Takes out sound that belongs to the other parts. The more you take, the thinner the part can sound: try 50%, the mark, first. If the
            part sounds thin or has gaps, redo it with the other model instead. {takes(fix.estimate("bleed", null))}
          </p>
        </div>
      )}

      {mode === "redo" &&
        (modelsPending ? (
          <ModelsPending fix={fix} />
        ) : !other || parts.length === 0 ? (
          <p className="hint">No other 6-part model can redo a part of this track.</p>
        ) : (
          <div className="fix-group">
            <div className="fix-actions">
              <button type="button" className="btn btn-sm btn-primary" disabled={running || !part} onClick={() => fix.onChange({ action: "redo", part, model: other })}>
                Redo {partWords(part)} with {modelName(list, other)}
              </button>
            </div>
            <p className="hint">
              {modelName(list, other)} separates the original again and only this part is replaced; the difference goes back to the others.{" "}
              {takes(fix.estimate("model", other))}
            </p>
          </div>
        ))}

      {mode === "split" &&
        (modelsPending ? (
          <ModelsPending fix={fix} />
        ) : split.length > 0 || finder ? (
          <div className="fix-group">
            <div className="fix-actions">
              {finder && (
                <button type="button" className="btn btn-sm btn-primary" disabled={running} onClick={() => fix.onChange({ action: "split", part: "other", model: finder.model.name })}>
                  Find {instrumentsWords(finder.finds)} in Other
                </button>
              )}
              {split.map((m) => (
                <button key={m.name} type="button" className="btn btn-sm" disabled={running} onClick={() => fix.onChange({ action: "split", part: "other", model: m.name })}>
                  Find the {stemLabel(specialistTarget(m)).toLowerCase()} in Other
                </button>
              ))}
            </div>
            {finder && (
              <p className="hint" data-testid="finder-hint">
                {modelName(list, finder.model.name)} looks for {instrumentsWords(finder.finds)}; each becomes its own part, and the other parts stay
                as they are. {takes(fix.estimate("model", finder.model.name))}
              </p>
            )}
            {split.length > 0 && (
              <p className="hint">
                {finder ? "The other buttons look for one instrument: what they find" : "What it finds"} becomes its own part
                {result.stems.some((s) => split.some((m) => specialistTarget(m) === s.name)) ? ", or is added to it" : ""}.{" "}
                {takes(fix.estimate("model", split[0].name))}
              </p>
            )}
          </div>
        ) : (
          <p className="hint">No model can look inside Other for this track.</p>
        ))}

      {mode === "changes" && (
        <div className="fix-changes">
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
                  <button type="button" className="btn btn-sm btn-ghost" autoFocus onClick={() => setConfirmReset(false)}>
                    Keep them
                  </button>
                </div>
              ) : (
                <div className="fix-actions">
                  <button type="button" className="btn btn-sm" disabled={running} onClick={() => fix.onChange({ action: "undo" })}>
                    <Icon name="undo" size={18} />
                    Undo the last change
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" disabled={running} onClick={() => setConfirmReset(true)}>
                    Back to the first separation…
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <ReworkStatus rework={rework} models={list} onCancel={fix.onCancel} onDismiss={fix.onDismiss} />

      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>
          {running ? "Close (it keeps going)" : "Done"}
        </button>
      </div>
    </Modal>
  );
}

function ModelsPending({ fix }: { fix: FixContext }) {
  return fix.models.status === "error" ? (
    <p className="hint">
      The models could not be listed: {fix.models.message}{" "}
      <button type="button" className="link" onClick={fix.onReloadModels}>
        List them again
      </button>
    </p>
  ) : (
    <p className="hint">Listing the models…</p>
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
