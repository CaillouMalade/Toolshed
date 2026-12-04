import { useState } from "react";
import type { AppError, EngineModel, EngineStatus, ModelList } from "../contract";
import { stemLabel } from "../describe";
import { effectiveDefault, optionValue } from "../engineArgs";
import { errorMessage, explainError } from "../errors";

/** What the app knows about the engine's separators. */
export type ModelsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; list: ModelList }
  | { status: "error"; message: string };

export const ACCEPTED_EXTENSIONS = ["mp4", "m4v", "mov", "mkv", "webm", "avi", "mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "aiff", "aif"];

export function DropZone({
  onChoose,
  dragging,
  status,
  onOpenSettings,
}: {
  onChoose: () => void;
  dragging: boolean;
  status: EngineStatus | null;
  onOpenSettings: () => void;
}) {
  return (
    <section className={`panel dropzone${dragging ? " dragging" : ""}`}>
      <div className="drop-icon" aria-hidden>
        ♫
      </div>
      <h2>Drop a video or audio file here</h2>
      <p className="muted">MP4, MOV, MKV, MP3, WAV, FLAC... The app separates it into parts and describes the track.</p>
      <button className="btn btn-primary" onClick={onChoose}>
        Choose a file...
      </button>
      <EngineLine status={status} onOpenSettings={onOpenSettings} />
    </section>
  );
}

function EngineLine({ status, onOpenSettings }: { status: EngineStatus | null; onOpenSettings: () => void }) {
  if (!status) return null;
  return (
    <p className={`engine-line ${status.found ? "ok" : "warn"}`}>
      {status.found ? "Engine ready: " : "Engine not found: "}
      <code>{status.command.join(" ")}</code>
      {status.found && <span data-testid="engine-model"> · model: {status.model ?? "engine default"}</span>}{" "}
      <button className="link" onClick={onOpenSettings}>
        {status.found ? "change" : "configure"}
      </button>
    </p>
  );
}

export function ErrorPanel({
  error,
  onRetry,
  onNewFile,
  onOpenSettings,
}: {
  error: AppError;
  onRetry: (() => void) | null;
  onNewFile: () => void;
  onOpenSettings: () => void;
}) {
  const view = explainError(error);
  const retry = view.canRetry ? onRetry : null;
  return (
    <section className="panel error-panel" role="alert" data-kind={error.kind} data-engine-error={error.engine_error_type ?? undefined}>
      <h2>{view.title}</h2>
      <p className="error-message">{error.message}</p>
      {view.hint && <p className="muted">{view.hint}</p>}
      <div className="actions">
        {retry && (
          <button className="btn btn-primary" onClick={retry}>
            Try again
          </button>
        )}
        <button className={retry ? "btn" : "btn btn-primary"} onClick={onNewFile}>
          Choose another file
        </button>
        {view.showSettings && (
          <button className="btn" onClick={onOpenSettings}>
            Settings
          </button>
        )}
      </div>
      {error.details && (
        <details className="log">
          <summary>Details</summary>
          <pre>{error.details}</pre>
        </details>
      )}
    </section>
  );
}

/** Models a user may pick: development helpers only show in development builds, or when already chosen. */
export function offeredModels(list: ModelList, current: string | null, devBuild: boolean): EngineModel[] {
  return list.models.filter((m) => !m.development_only || devBuild || m.name === current);
}

export function modelOptionLabel(m: EngineModel): string {
  const parts = m.sources ? `${m.sources.length} parts: ${m.sources.map(stemLabel).join(", ")}` : "parts unknown";
  const dev = m.development_only ? " [development]" : "";
  // With a readable name from the engine, the technical name follows it; the parts are listed either way.
  return m.label ? `${m.label} - ${m.name} (${parts})${dev}` : `${m.name} (${parts})${dev}`;
}

/** "Downloads about 667 MB the first time it is used." or null when nothing is downloaded or the size is unknown. */
export function modelDownloadNote(m: EngineModel): string | null {
  const mb = m.download_mb;
  if (typeof mb !== "number" || !(mb > 0)) return null;
  const size = mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
  return `Downloads about ${size} the first time it is used.`;
}

function ModelField({
  status,
  models,
  onChoose,
  onReload,
}: {
  status: EngineStatus | null;
  models: ModelsState;
  onChoose: (model: string | null) => Promise<void>;
  onReload: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = status?.model ?? null;
  const choose = async (value: string) => {
    setSaving(true);
    setError(null);
    try {
      await onChoose(value === "" ? null : value);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const list = models.status === "ready" ? models.list : null;
  const offered = list ? offeredModels(list, current, import.meta.env.DEV) : [];
  const known = current === null || offered.some((m) => m.name === current);
  // What the engine will really run comes from its arguments: extra options can force the
  // processor (then the engine's default is its faster model) or name a model themselves.
  const extraArgs = status?.extra_args ?? [];
  const engineDefault = list ? effectiveDefault(list, extraArgs) : null;
  const forcedOntoCpu = list !== null && engineDefault !== list.default;
  const chosen = offered.find((m) => m.name === (current ?? engineDefault));
  const overridden = optionValue(extraArgs, "--model") !== null;

  return (
    <div className="field" data-testid="model-field" data-state={models.status}>
      <label htmlFor="model-select">
        <span>Separation model</span>
      </label>
      {models.status === "loading" && <p className="muted small">Asking the engine which models it has (a few seconds)...</p>}
      {models.status === "error" && (
        <p className="warn small">
          {models.message}{" "}
          <button className="link" onClick={onReload}>
            Try again
          </button>
        </p>
      )}
      {list && (
        <>
          <select id="model-select" value={current ?? ""} disabled={saving} onChange={(e) => void choose(e.target.value)}>
            <option value="">Engine default{engineDefault ? ` (${engineDefault})` : ""}</option>
            {!known && current && <option value={current}>{current} (not offered by this engine)</option>}
            {offered.map((m) => (
              <option key={m.name} value={m.name} disabled={m.sources === null}>
                {modelOptionLabel(m)}
              </option>
            ))}
          </select>
          {list.note && (
            <p className="muted small" data-testid="model-list-note">
              {list.note}
            </p>
          )}
          {forcedOntoCpu && (
            <p className="muted small" data-testid="model-cpu-note">
              The extra engine options below force the processor (--device cpu), where the engine's default is {engineDefault}{" "}
              instead of {list.default}.
            </p>
          )}
          {chosen?.description && <p className="muted small">{chosen.description}</p>}
          {chosen && (modelDownloadNote(chosen) || chosen.licence) && (
            <p className="muted small" data-testid="model-notes">
              {[modelDownloadNote(chosen), chosen.licence ? `Licence: ${chosen.licence}` : null].filter(Boolean).join(" ")}
            </p>
          )}
          {chosen?.problem && <p className="warn small">The engine could not load this model's details: {chosen.problem}</p>}
          {!known && (
            <p className="warn small">
              The saved model "{current}" is not in this engine's list. Processing will fail until you pick another one.
            </p>
          )}
          <p className="muted small">
            <button className="link" data-testid="model-reload" disabled={saving} onClick={onReload}>
              Ask the engine again
            </button>{" "}
            (after installing or updating it)
          </p>
        </>
      )}
      {!list && current && models.status !== "loading" && (
        <p className="small">
          Saved choice: <code>{current}</code>{" "}
          <button className="link" disabled={saving} onClick={() => void choose("")}>
            use the engine default
          </button>
        </p>
      )}
      {overridden && <p className="warn small">The extra engine options below also contain --model, which takes priority over this choice.</p>}
      {error && <p className="warn small">{error}</p>}
    </div>
  );
}

const SOURCE_LABELS: Record<EngineStatus["source"], string> = {
  env: "MUSIC_ENCODER_ENGINE",
  settings: "these settings",
  dev_venv: "engine/.venv of this source checkout",
  default: "the default: PATH",
};

export function SettingsPanel({
  status,
  models,
  onSave,
  onChooseModel,
  onReloadModels,
  onClose,
}: {
  status: EngineStatus | null;
  models: ModelsState;
  onSave: (command: string | null, extraArgs: string | null) => Promise<void>;
  onChooseModel: (model: string | null) => Promise<void>;
  onReloadModels: () => void;
  onClose: () => void;
}) {
  // The fields show what is saved, exactly as it was typed. Rebuilding them from the command
  // in use would drop the quotes around a path with spaces (saving again then broke it) and
  // would copy options that come from the environment into the settings file.
  const [value, setValue] = useState(status?.saved_command ?? "");
  const [extra, setExtra] = useState(status?.saved_extra_args ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (command: string | null, extraArgs: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await onSave(command, extraArgs);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="panel modal" role="dialog" aria-labelledby="settings-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="settings-title">Settings</h2>
        <ModelField status={status} models={models} onChoose={onChooseModel} onReload={onReloadModels} />
        <label className="field">
          <span>Engine command</span>
          <input
            type="text"
            value={value}
            placeholder="music-encoder-engine"
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Extra engine options</span>
          <input
            type="text"
            value={extra}
            placeholder="for example --device cpu"
            spellCheck={false}
            onChange={(e) => setExtra(e.target.value)}
          />
        </label>
        <p className="muted small">
          The app runs <code>&lt;command&gt; process &lt;file&gt; --out &lt;folder&gt; --json [--model &lt;model&gt;] &lt;extra options&gt;</code>. Use quotes around paths with
          spaces. Example for the mock engine: <code>node "C:\path\to\app\mock-engine\mock-engine.mjs"</code>
        </p>
        {status && (
          <dl className="status-list small">
            <dt>In use</dt>
            <dd>
              <code>{[...status.command, "...", ...status.extra_args].join(" ")}</code> (from{" "}
              {SOURCE_LABELS[status.source]})
            </dd>
            <dt>Program</dt>
            <dd>{status.found ? <code>{status.resolved_program}</code> : <span className="warn">not found</span>}</dd>
            <dt>Runs folder</dt>
            <dd>
              <code>{status.runs_dir}</code>
            </dd>
          </dl>
        )}
        {status?.source === "env" && (
          <p className="warn small">MUSIC_ENCODER_ENGINE is set, so it overrides the command saved here.</p>
        )}
        {error && <p className="warn small">{error}</p>}
        <div className="actions">
          <button className="btn btn-primary" disabled={saving} onClick={() => save(value.trim() || null, extra.trim() || null)}>
            Save
          </button>
          <button className="btn" disabled={saving} onClick={() => save(null, null).then(() => { setValue(""); setExtra(""); })}>
            Use default
          </button>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
