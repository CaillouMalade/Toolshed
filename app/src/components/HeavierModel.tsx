// "Sound not great? Separate again with the heavier model" (the Fix menu, v0.3.2): the whole
// loaded track again with BS-RoFormer SW, from the original the run kept (nothing is fetched
// again). The new separation is a new library track; the one in the mixer stays in the library,
// so comparing and going back cost nothing. v0.3.1 offered a picker of every other model here;
// with two models in the app, the only step up is the heavier one, and the menu says so when the
// parts already come from it (FixPanel.tsx heavierBlocked).

import type { ModelList } from "../contract";
import { formatEstimate } from "../estimate";
import { modelName } from "../fixes";
import { HEAVY_MODEL } from "./FixPanel";
import { Modal } from "./Modal";
import { modelDownloadNote, Notice, type ModelsState } from "./Panels";

/** The heavier model in this engine's list, or null when the engine does not have it. */
export function heavierModel(list: ModelList | null) {
  return list?.models.find((m) => m.name === HEAVY_MODEL && m.sources !== null) ?? null;
}

export function HeavierModelDialog({
  models,
  current,
  estimate,
  wording = () => "about",
  onReload,
  onStart,
  onClose,
}: {
  models: ModelsState;
  /** The model that made the parts in the mixer. */
  current: string;
  estimate: (model: string) => number | null;
  /** "up to" when a model's time here is only a bound (estimate.ts). */
  wording?: (model: string) => "about" | "up to";
  onReload: () => void;
  onStart: (model: string) => void;
  onClose: () => void;
}) {
  const list = models.status === "ready" ? models.list : null;
  const heavy = heavierModel(list);
  const seconds = heavy ? estimate(heavy.name) : null;
  const heavyName = modelName(list, HEAVY_MODEL);

  return (
    <Modal titleId="heavier-model-title" closeLabel="Close" className="heavier-model" onClose={onClose}>
      <h2 id="heavier-model-title">Separate again with the heavier model</h2>
      <p>
        {heavyName} separates the whole track again, more slowly than {modelName(list, current)} and usually more cleanly: less of one
        instrument in another, fewer watery sounds.
      </p>
      {models.status === "loading" || models.status === "idle" ? (
        <p className="hint">Listing the models (a few seconds)…</p>
      ) : models.status === "error" ? (
        <Notice tone="warning">
          {models.message}{" "}
          <button type="button" className="link" onClick={onReload}>
            List them again
          </button>
        </Notice>
      ) : !heavy ? (
        <Notice tone="warning">This engine does not have {heavyName}.</Notice>
      ) : (
        <p className="hint" data-testid="heavier-facts">
          {[seconds === null ? null : `This track takes ${formatEstimate(seconds, wording(heavy.name))}.`, modelDownloadNote(heavy)].filter(Boolean).join(" ")}{" "}
          The parts in the mixer stay in your library, and nothing is fetched again.
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={!heavy} onClick={() => heavy && onStart(heavy.name)}>
          Separate again
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
