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
  target = HEAVY_MODEL,
  estimate,
  wording = () => "about",
  onReload,
  onStart,
  onClose,
}: {
  models: ModelsState;
  /** The model that made the parts in the mixer. */
  current: string;
  /** The model to separate with: the heavier one, or (from its parts) the faster one, to compare (v0.4.1). */
  target?: string;
  estimate: (model: string) => number | null;
  /** "up to" when a model's time here is only a bound (estimate.ts). */
  wording?: (model: string) => "about" | "up to";
  onReload: () => void;
  onStart: (model: string) => void;
  onClose: () => void;
}) {
  const list = models.status === "ready" ? models.list : null;
  const heavier = target === HEAVY_MODEL;
  const heavy = heavier ? heavierModel(list) : (list?.models.find((m) => m.name === target && m.sources !== null) ?? null);
  const seconds = heavy ? estimate(heavy.name) : null;
  const heavyName = modelName(list, target);

  return (
    <Modal titleId="heavier-model-title" closeLabel="Close" className="heavier-model" onClose={onClose}>
      <h2 id="heavier-model-title">{heavier ? "Separate again with the heavier model" : `Separate again with ${heavyName}`}</h2>
      {heavier ? (
        <p>
          {heavyName} separates the whole track again, more slowly than {modelName(list, current)} and usually more cleanly. You hear less of one
          instrument in another, and fewer watery sounds.
        </p>
      ) : (
        <p>
          {heavyName} separates the whole track again, much faster than {modelName(list, current)}. It is less clean, but it can hear some parts
          differently.
        </p>
      )}
      <p className="hint">Both versions stay in your library. The mixer then has an A/B switch to hear one or the other at the same place.</p>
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
          Nothing is fetched again.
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
