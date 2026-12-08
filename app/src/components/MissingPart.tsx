// "A part is missing", the Fix menu's third item (v0.4.1): a part the engine did not find (too
// little sound, for too short a time: `present: false`). What can bring it back, best first:
//
// 1. Try the bigger or the smaller model (the Fix menu's wording): the original is separated
//    again and only this part is replaced (`rework --redo`). The two models hear differently; where one finds nothing, the
//    other can find the part. The engine then says again whether it is there.
// 2. A guitar or a piano: look for it in Other, with the specialist for that instrument
//    (`rework --split`): it is often mixed into Other rather than missing.
// 3. Show what was found anyway: the engine always writes the part's file; it only counts it as
//    missing. This brings the row back for the session, with what little sound the file holds.
//    It is "lower the detection threshold" without asking the engine anything: the threshold
//    decides only what is shown, not what is separated, so lowering it cannot add sound.

import { useEffect, useId, useState, type CSSProperties } from "react";
import type { EngineResult, ModelList } from "../contract";
import { stemLabel, stemStyle } from "../describe";
import { modelsBySize, partWords, specialistTarget, splitModels, tryModelLabel } from "../fixes";
import { FIX_BUTTON_ID, ModelsPending, redoableParts, ReworkStatus, takes, type FixContext } from "./FixPanel";
import { Icon } from "./Icon";
import { InfoTip } from "./InfoTip";
import { Modal } from "./Modal";

/** The parts the engine did not find, in the result's order. */
export function missingNames(result: EngineResult): string[] {
  return result.stems.filter((s) => s.present === false).map((s) => s.name);
}

/** What can bring `part` back in this run, best first. */
export function missingRepairs(part: string, list: ModelList | null, result: EngineResult) {
  const redo = modelsBySize(list, result.separator.sources, result.separator.name).filter((t) => redoableParts(list, result, t.model.name).includes(part));
  const hasOther = result.stems.some((s) => s.name === "other" && s.present !== false);
  const split = hasOther && (part === "guitar" || part === "piano") ? splitModels(list, "other").filter((m) => specialistTarget(m) === part) : [];
  return { redo, split };
}

export function MissingPartDialog({ fix, onShow, onClose }: { fix: FixContext; onShow: (part: string) => void; onClose: () => void }) {
  const { result, rework } = fix;
  const list: ModelList | null = fix.models.status === "ready" ? fix.models.list : null;
  const running = rework.status === "running";
  const uid = useId();
  const titleId = `${uid}-title`;
  const names = missingNames(result);
  const [chosen, setChosen] = useState(names[0] ?? "");
  // Found by a change (or shown): the next one still missing, or none.
  const part = names.includes(chosen) ? chosen : (names[0] ?? "");
  const { redo, split } = part ? missingRepairs(part, list, result) : { redo: [], split: [] };
  const the = partWords(part);
  // Opened from the mixer's line as well as from the menu: the models are listed either way.
  const { onOpen } = fix;
  useEffect(() => onOpen(), [onOpen]);

  return (
    <Modal titleId={titleId} closeLabel="Close" className="fix-dialog" onClose={onClose} returnFocus={FIX_BUTTON_ID}>
      <h2 id={titleId} tabIndex={-1}>
        <Icon name="wrench" size={22} />
        A part is missing
      </h2>
      <p className="visually-hidden" role="status" data-testid="missing-announcement">
        {rework.status === "running" ? "Looking for the part." : ""}
      </p>

      {names.length === 0 ? (
        <p className="hint" data-testid="missing-none">
          Every part is there now.
        </p>
      ) : (
        <>
          {names.length > 1 && (
            <fieldset className="part-choices" data-testid="missing-which">
              <legend className="label">Which part?</legend>
              {names.map((p) => (
                <label key={p} className={`btn btn-sm part-chip part-choice${p === part ? " on" : ""}`} style={stemStyle(p) as CSSProperties}>
                  <input type="radio" name={`${uid}-part`} value={p} checked={p === part} onChange={() => setChosen(p)} className="visually-hidden" />
                  {p === part ? <Icon name="tick" size={16} /> : <span className="swatch" aria-hidden />}
                  {stemLabel(p)}
                </label>
              ))}
            </fieldset>
          )}

          {fix.models.status !== "ready" && <ModelsPending fix={fix} />}

          {redo.length > 0 && (
            <div className="fix-group" data-testid="missing-redo">
              <div className="fix-actions">
                {redo.map((t, i) => (
                  <button key={t.model.name} type="button" className={`btn btn-sm${i === 0 ? " btn-primary" : ""}`} disabled={running} onClick={() => fix.onChange({ action: "redo", part, model: t.model.name })}>
                    {tryModelLabel(list, t)}
                  </button>
                ))}
                <InfoTip label="About trying another model">
                  {`Another model listens differently and often finds a part this one missed. It separates the original again and replaces only ${the}. ${takes(fix.estimate("model", redo[0].model.name))}`.trim()}
                </InfoTip>
              </div>
            </div>
          )}

          {split.length > 0 && (
            <div className="fix-group" data-testid="missing-split">
              <div className="fix-actions">
                {split.map((m) => (
                  <button key={m.name} type="button" className={`btn btn-sm${redo.length > 0 ? "" : " btn-primary"}`} disabled={running} onClick={() => fix.onChange({ action: "split", part: "other", model: m.name })}>
                    Look for {the} in Other
                  </button>
                ))}
                <InfoTip label="About looking in Other">
                  {`A ${stemLabel(part).toLowerCase()} often ends up mixed into Other. What the ${stemLabel(part).toLowerCase()} model finds there is moved into this part. ${takes(fix.estimate("model", split[0].name))}`.trim()}
                </InfoTip>
              </div>
            </div>
          )}

          <div className="fix-group" data-testid="missing-show">
            <div className="fix-actions">
              <button
                type="button"
                className={`btn btn-sm${redo.length > 0 || split.length > 0 ? " btn-ghost" : " btn-primary"}`}
                disabled={running}
                onClick={() => {
                  onShow(part);
                  onClose();
                }}
              >
                Show what was found anyway
              </button>
              <InfoTip label="About showing what was found">
                {`The file for ${the} is always kept, even when it counts as missing. This puts its row back in the mixer until you close the track. It may be close to silent.`}
              </InfoTip>
            </div>
          </div>
        </>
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
