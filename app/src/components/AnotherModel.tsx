// "Try another model": separate the whole loaded track again with a model picked here, from the
// original the run kept (nothing is fetched again). The new separation is a new library track;
// the one in the mixer stays in the library, so comparing and going back cost nothing.

import { useState } from "react";
import type { EngineModel, ModelList } from "../contract";
import { stemLabel } from "../describe";
import { formatEstimate } from "../estimate";
import { isSpecialist, modelName } from "../fixes";
import { Modal } from "./Modal";
import { modelDownloadNote, Notice, offeredModels, type ModelsState } from "./Panels";

/** Whole-track separators other than `current`: no specialist (two parts, one instrument), no model the engine could not read. */
export function wholeTrackModels(list: ModelList, current: string, devBuild: boolean): EngineModel[] {
  return offeredModels(list, null, devBuild).filter((m) => m.name !== current && m.sources !== null && !isSpecialist(m));
}

export function AnotherModelDialog({
  models,
  current,
  estimate,
  onReload,
  onStart,
  onClose,
}: {
  models: ModelsState;
  /** The model that made the parts in the mixer. */
  current: string;
  estimate: (model: string) => number | null;
  onReload: () => void;
  onStart: (model: string) => void;
  onClose: () => void;
}) {
  const list = models.status === "ready" ? models.list : null;
  const offered = list ? wholeTrackModels(list, current, import.meta.env.DEV) : [];
  const [picked, setPicked] = useState<string | null>(null);
  const choice = offered.find((m) => m.name === picked) ?? offered[0] ?? null;

  return (
    <Modal titleId="another-model-title" closeLabel="Close model choice" className="another-model" onClose={onClose}>
      <h2 id="another-model-title">Separate the track again</h2>
      <p className="hint">
        The parts in the mixer were made by {modelName(list, current)}. Another model separates the original again; nothing is downloaded
        again, and these parts stay in your library.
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
      ) : offered.length === 0 ? (
        <p className="hint">This engine has no other model that separates a whole track.</p>
      ) : (
        <fieldset className="model-choices">
          <legend className="label">Model</legend>
          {offered.map((m) => {
            const seconds = estimate(m.name);
            const facts = [
              `${m.sources!.length} parts: ${m.sources!.map(stemLabel).join(", ")}`,
              seconds === null ? null : `takes ${formatEstimate(seconds)}`,
              modelDownloadNote(m),
            ].filter(Boolean);
            return (
              <label key={m.name} className="model-choice">
                <input type="radio" name="another-model" value={m.name} checked={choice?.name === m.name} onChange={() => setPicked(m.name)} />
                <span>
                  <span className="model-choice-name">{modelName(list, m.name)}</span>
                  <span className="hint">{facts.join(" · ")}</span>
                  {m.description && <span className="hint">{m.description}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      <div className="actions">
        <button type="button" className="btn btn-primary" disabled={!choice} onClick={() => choice && onStart(choice.name)}>
          Separate again
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
