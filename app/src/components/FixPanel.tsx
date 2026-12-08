// The Fix menu, in the top bar: when the parts did not come out right. Two items (v0.3.2): the
// whole track again with the heavier model (HeavierModel.tsx), or one part, where the app picks
// the repair from at most one question (less bleed, redo with the other model, pull the guitar
// or the piano out of Other). The engine does the work (`rework`), the mixer keeps playing
// meanwhile, and the changed parts swap in where the playhead is. The changes made, with undo,
// are at the bottom of that dialog. v0.3.1 listed every repair in the menu, plus compare with
// the original (the O key now) and the changes made. v0.4.1 adds a third: a part the engine did
// not find (MissingPart.tsx).

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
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
import type { MixerState, ReworkState } from "../state";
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

export type FixMode = "part" | "heavier" | "missing";

/** The heavier of the two models the picker offers: slower, cleaner (fixes.ts MODEL_TITLES). */
export const HEAVY_MODEL = "bs_roformer_sw";

/** "Takes about 45 s." or nothing when the time is unknown. */
export function takes(seconds: number | null): string {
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

/** What can be wrong with a part, each with its repair: bleed (less bleed), thin (redo with the other model), hiding (pull out of Other). */
export type Problem = "bleed" | "thin" | "hiding";

/**
 * The problems the app can repair in `part`, in the words a musician would use. Less bleed
 * always works; a redo needs the other model to make this part; only Other can hide an
 * instrument. With one problem only, the app repairs it without asking.
 */
export function problemsFor(part: string, list: ModelList | null, result: EngineResult): { key: Problem; label: string }[] {
  const the = partWords(part);
  const out: { key: Problem; label: string }[] = [{ key: "bleed", label: `I can hear other instruments in ${the}` }];
  if (redoableParts(list, result, otherSixPartModel(list, result.separator.name)).includes(part)) {
    const plural = part === "drums" || part === "vocals";
    out.push({ key: "thin", label: `${capitalise(the)} ${plural ? "sound" : "sounds"} thin or watery, or ${plural ? "have" : "has"} gaps` });
  }
  if (part === "other") {
    const { finder, split } = otherSplits(list, result);
    if (finder || split.length > 0) out.push({ key: "hiding", label: "A guitar or a piano is still mixed into it" });
  }
  return out;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Why "separate again" cannot be offered now, or null when it can. */
export function heavierBlocked(fix: FixContext): string | null {
  if (fix.rework.status === "running") return "Wait for the change in progress to finish.";
  return null;
}

/**
 * The menu's first item (v0.4.1): with the A/B switch there, hear the other version; else make
 * it, the heavier model from the faster one's parts, or the faster one to compare with the
 * heavier one's (v0.3.2 offered only the heavier, and nothing once the parts came from it).
 */
export function againItem(fix: FixContext, compare: { model: string; ready: boolean } | null): { label: string; note?: string; compare: boolean } {
  const list = fix.models.status === "ready" ? fix.models.list : null;
  if (compare)
    return {
      label: `Compare with ${modelName(list, compare.model)}`,
      note: compare.ready ? "Switches the mixer to the other version, like the A/B switch above the parts." : "Its parts are loading.",
      compare: true,
    };
  if (fix.result.separator.name === HEAVY_MODEL) return { label: `Separate again with ${modelName(list, "htdemucs_6s")} to compare`, compare: false };
  return { label: "Sound not great? Separate again with the heavier model", compare: false };
}

/**
 * The top bar's Fix button and its menu (the ARIA menu button pattern: Enter, Space or Down opens
 * it on the first item, the arrows move, Escape closes it and gives the focus back). Two items
 * (v0.3.2), and "A part is missing" (v0.4.1): the whole track again with the heavier model, one
 * part, or a part the engine did not find. Comparing with the
 * original is the O key and the player's own business, not a repair.
 */
export function FixMenu({
  fix,
  onPick,
  compare = null,
  onCompare,
  defaultOpen = false,
}: {
  fix: FixContext;
  onPick: (mode: FixMode) => void;
  /** The other model's version, when the A/B switch has it, and what switching does. */
  compare?: { model: string; ready: boolean } | null;
  onCompare?: () => void;
  /** Tests render it open. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const blocked = heavierBlocked(fix);
  const noneMissing = !fix.result.stems.some((s) => s.present === false);

  const items: { key: string; label: string; note?: string; run: () => void; disabled?: boolean }[] = [
    (() => {
      const again = againItem(fix, compare);
      if (again.compare) return { key: "compare", label: again.label, note: again.note, run: () => onCompare?.(), disabled: !compare?.ready };
      return { key: "heavier", label: again.label, note: blocked ?? undefined, run: () => onPick("heavier"), disabled: blocked !== null };
    })(),
    { key: "part", label: "One part isn’t separated well…", run: () => onPick("part") },
    {
      key: "missing",
      label: "A part is missing…",
      note: noneMissing ? "Every part was found in this track." : undefined,
      run: () => onPick("missing"),
      disabled: noneMissing,
    },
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
                role="menuitem"
                aria-disabled={it.disabled || undefined}
                tabIndex={-1}
                className="menu-item"
                data-testid={`fix-${it.key}`}
                onClick={() => {
                  if (it.disabled) return;
                  close(false);
                  it.run();
                }}
              >
                <span>{it.label}</span>
                {/* Part of the item's name: why it cannot be picked is heard with it. */}
                {it.note && <span className="menu-item-note">{it.note}</span>}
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

/**
 * "One part isn't separated well": the part, then at most one question (what is wrong with it),
 * then the repair that answers it. Where only one repair fits the part, there is no question.
 * The changes made so far, with undo, are at the bottom.
 */
export function FixDialog({
  fix,
  mixer,
  onClose,
  initialProblem = null,
}: {
  fix: FixContext;
  mixer: MixerState;
  onClose: () => void;
  /** Tests open it on an answer. */
  initialProblem?: Problem | null;
}) {
  const { result, rework } = fix;
  const edits = result.edits ?? [];
  const list: ModelList | null = fix.models.status === "ready" ? fix.models.list : null;
  const running = rework.status === "running";
  const uid = useId();
  const titleId = `${uid}-title`;
  const other = otherSixPartModel(list, result.separator.name);
  const parts = result.stems.map((s) => s.name);
  // The part the dialog opens on: the one highlighted in the mixer.
  const [part, setPart] = useState<string>(() => (mixer.focused && parts.includes(mixer.focused) ? mixer.focused : ""));
  const problems = part ? problemsFor(part, list, result) : [];
  const [asked, setAsked] = useState<Problem | null>(initialProblem);
  // One fitting repair: no question. Otherwise the answer picks it.
  const problem: Problem | null = problems.length === 1 ? problems[0].key : problems.some((p) => p.key === asked) ? asked : null;
  // Another part: the question is asked again (not on the first render, which keeps `initialProblem`).
  const firstPart = useRef(part);
  useEffect(() => {
    if (part !== firstPart.current) setAsked(null);
  }, [part]);

  // ---- bleed ----
  const inForce = currentBleed(edits, part);
  const [bleed, setBleed] = useState(inForce);
  useEffect(() => setBleed(inForce), [inForce]);

  // ---- going back ----
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => setConfirmReset(false), [edits.length]);
  // "Keep them" goes away with the question: the focus goes back to the button that asked it,
  // not to the page behind the dialog.
  const backButton = useRef<HTMLButtonElement>(null);
  const keptChanges = useRef(false);
  useEffect(() => {
    if (confirmReset || !keptChanges.current) return;
    keptChanges.current = false;
    backButton.current?.focus();
  }, [confirmReset]);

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
        One part isn’t separated well
      </h2>
      {/* The mixer's own announcement is behind the dialog, out of reach of a screen reader
          while the dialog is open: the dialog says each change start, end or fail itself. */}
      <p className="visually-hidden" role="status" data-testid="fix-dialog-announcement">
        {reworkAnnouncement(rework, list)}
      </p>

      <fieldset className="part-choices" data-testid="fix-which-part">
        <legend className="label">Which part?</legend>
        {parts.map((p) => (
          <label key={p} className={`btn btn-sm part-chip part-choice${p === part ? " on" : ""}`} style={stemStyle(p) as CSSProperties}>
            <input type="radio" name={`${uid}-part`} value={p} checked={p === part} onChange={() => setPart(p)} className="visually-hidden" />
            {p === part ? <Icon name="tick" size={16} /> : <span className="swatch" aria-hidden />}
            {stemLabel(p)}
          </label>
        ))}
      </fieldset>

      {part && problems.length > 1 && (
        <fieldset className="field fix-question" data-testid="fix-question">
          <legend className="label">What’s wrong with {partWords(part)}?</legend>
          {problems.map((p) => (
            <label key={p.key} className="check">
              <input type="radio" name={`${uid}-problem`} value={p.key} checked={problem === p.key} onChange={() => setAsked(p.key)} />
              {p.label}
            </label>
          ))}
        </fieldset>
      )}
      {part && problems.length === 1 && modelsPending && <ModelsPending fix={fix} />}

      {problem === "bleed" && (
        <div className="fix-group" data-testid="fix-bleed">
          {problems.length === 1 && <p className="hint">The app takes out of {partWords(part)} the sound that belongs to the other parts.</p>}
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
            The more you take, the thinner the part can sound: try 50%, the mark, first. {takes(fix.estimate("bleed", null))}
          </p>
        </div>
      )}

      {problem === "thin" && other && (
        <div className="fix-group" data-testid="fix-redo">
          <div className="fix-actions">
            <button type="button" className="btn btn-sm btn-primary" disabled={running} onClick={() => fix.onChange({ action: "redo", part, model: other })}>
              Redo {partWords(part)} with {modelName(list, other)}
            </button>
          </div>
          <p className="hint">
            {modelName(list, other)}, the other model, separates the original again and only this part is replaced; the difference goes back to the
            others. {takes(fix.estimate("model", other))}
          </p>
        </div>
      )}

      {problem === "hiding" && (
        <div className="fix-group" data-testid="fix-split">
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
              {modelName(list, finder.model.name)} looks for {instrumentsWords(finder.finds)}; each becomes its own part, and the other parts stay as
              they are. {takes(fix.estimate("model", finder.model.name))}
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
      )}

      <ReworkStatus rework={rework} models={list} onCancel={fix.onCancel} onDismiss={fix.onDismiss} />

      {edits.length > 0 && (
        <details className="fix-changes" data-testid="fix-changes" open={rework.status === "idle" && !!rework.done ? true : undefined}>
          <summary>Changes made ({edits.length})</summary>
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
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                autoFocus
                onClick={() => {
                  keptChanges.current = true;
                  setConfirmReset(false);
                }}
              >
                Keep them
              </button>
            </div>
          ) : (
            <div className="fix-actions">
              <button type="button" className="btn btn-sm" disabled={running} onClick={() => fix.onChange({ action: "undo" })}>
                <Icon name="undo" size={18} />
                Undo the last change
              </button>
              <button type="button" ref={backButton} className="btn btn-sm btn-ghost" disabled={running} onClick={() => setConfirmReset(true)}>
                Back to the first separation…
              </button>
            </div>
          )}
        </details>
      )}

      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>
          {running ? "Close (it keeps going)" : "Done"}
        </button>
      </div>
    </Modal>
  );
}

export function ModelsPending({ fix }: { fix: FixContext }) {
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
