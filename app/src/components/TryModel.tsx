// "Try the bigger model (…)" or "Try the smaller model (…)", from the Fix menu (v0.4.1): the
// whole loaded track again with the nearest bigger or smaller model (fixes.ts modelsBySize),
// from the original the run kept, so nothing is fetched again. The result opens when it is
// done; the track in the mixer stays in the library. v0.3.2 offered only the heavier model.

import { formatEstimate } from "../estimate";
import { tryModelLabel, type SizedModel } from "../fixes";
import { Modal } from "./Modal";
import { modelDownloadNote, Notice, type ModelsState } from "./Panels";

export function TryModelDialog({
  models,
  target,
  estimate,
  wording = () => "about",
  onReload,
  onStart,
  onClose,
}: {
  models: ModelsState;
  /** The model to try, or null while the list is not there (or no longer offers one). */
  target: SizedModel | null;
  estimate: (model: string) => number | null;
  /** "up to" when a model's time here is only a bound (estimate.ts). */
  wording?: (model: string) => "about" | "up to";
  onReload: () => void;
  onStart: (model: string) => void;
  onClose: () => void;
}) {
  const list = models.status === "ready" ? models.list : null;
  const seconds = target ? estimate(target.model.name) : null;
  const facts = target
    ? [seconds === null ? null : `This track takes ${formatEstimate(seconds, wording(target.model.name))}.`, modelDownloadNote(target.model)].filter(Boolean).join(" ")
    : "";

  return (
    <Modal titleId="try-model-title" closeLabel="Close" className="heavier-model" onClose={onClose}>
      <h2 id="try-model-title">{target ? tryModelLabel(list, target) : "Try another model"}</h2>
      {models.status === "loading" || models.status === "idle" ? (
        <p className="hint">Listing the models…</p>
      ) : models.status === "error" ? (
        <Notice tone="warning">
          {models.message}{" "}
          <button type="button" className="link" onClick={onReload}>
            List them again
          </button>
        </Notice>
      ) : !target ? (
        <Notice tone="warning">This engine has no other model for these parts.</Notice>
      ) : (
        facts && <p data-testid="try-model-facts">{facts}</p>
      )}
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={!target} onClick={() => target && onStart(target.model.name)}>
          Separate again
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
