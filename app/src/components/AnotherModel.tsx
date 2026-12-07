// "Try another model": separate the whole loaded track again with a model picked here, from the
// original the run kept (nothing is fetched again). The new separation is a new library track;
// the one in the mixer stays in the library, so comparing and going back cost nothing.

import { useState } from "react";
import type { EngineModel, ModelList } from "../contract";
import { formatEstimate } from "../estimate";
import { modelName } from "../fixes";
import { Modal } from "./Modal";
import { ModelPicker, pickerModels } from "./ModelPicker";
import { modelDownloadNote, Notice, type ModelsState } from "./Panels";

/** The picker's models other than `current`, and none the engine could not read. */
export function wholeTrackModels(list: ModelList, current: string, devBuild: boolean): EngineModel[] {
  return pickerModels(list, devBuild).filter((m) => m.name !== current && m.sources !== null);
}

export function AnotherModelDialog({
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
        <ModelPicker
          list={list}
          models={offered}
          value={choice?.name ?? null}
          name="another-model"
          legend="Model"
          onChange={setPicked}
          extra={(m) => {
            const seconds = estimate(m.name);
            return [seconds === null ? null : `This track takes ${formatEstimate(seconds, wording(m.name))}.`, modelDownloadNote(m)].filter(Boolean).join(" ") || null;
          }}
        />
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
