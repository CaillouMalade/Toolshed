import { readAutoLyrics, writeAutoLyrics } from "../prefs";
import { useState, type ReactNode } from "react";
import type { AppError, EngineModel, EngineStatus, ModelList } from "../contract";
import { stemLabel } from "../describe";
import { effectiveDefault, optionValue } from "../engineArgs";
import { APPEARANCES, type Appearance } from "../design/scheme";
import { chooseTheme, THEMES, useTheme } from "../design/theme";
import { errorMessage, explainError } from "../errors";
import { modelName } from "../fixes";
import { isMac, stepZoom, zoomPercent, ZOOM_STEPS } from "../zoom";
import { FileToPartsDoodle, Icon, type IconName } from "./Icon";
import { InfoTip } from "./InfoTip";
import { Modal } from "./Modal";
import { ModelPicker, pickerModels } from "./ModelPicker";
import { thisDevice } from "../mobile/android";

type Tone = "warning" | "success" | "danger" | "info";
const TONE_ICONS: Record<Tone, IconName> = { warning: "warning", success: "tick", danger: "danger", info: "info" };

/** A line of feedback: a drawn icon and same-hue dark text, so the tone never rides on colour alone. */
export function Notice({ tone, children, role, testId }: { tone: Tone; children: ReactNode; role?: "alert" | "status"; testId?: string }) {
  return (
    <p className={`notice notice-${tone}`} role={role} data-testid={testId}>
      <Icon name={TONE_ICONS[tone]} size={18} />
      <span>{children}</span>
    </p>
  );
}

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
  models = null,
  onOpenSettings,
  linkField,
  linkCard,
  returning = false,
  dropWords = true,
}: {
  onChoose: () => void;
  dragging: boolean;
  status: EngineStatus | null;
  /** The engine's models, to name the one in use (null until the engine has listed them). */
  models?: ModelList | null;
  onOpenSettings: () => void;
  /** The link field, shown next to "Choose a file…" (LinkPanel.tsx). */
  linkField?: ReactNode;
  /** What the link lookup found, under both. */
  linkCard?: ReactNode;
  /** The library has tracks: the drawing makes way, so the library shows without scrolling. */
  returning?: boolean;
  /** Files can be dropped on the window (not on a phone). */
  dropWords?: boolean;
}) {
  return (
    <section className={`sketch card dropzone${dragging ? " dragging" : ""}${returning ? " dropzone-returning" : ""}`} aria-labelledby="drop-title">
      {!returning && <FileToPartsDoodle />}
      <h2 id="drop-title" tabIndex={-1}>{dropWords ? "Find a song, paste a link or drop a file" : "Find a song or paste a link"}</h2>
      <div className="sources">
        <div className="source-file">
          <button type="button" className="btn btn-primary btn-lg" onClick={onChoose}>
            <Icon name="folder" />
            Choose a file…
          </button>
        </div>
        {linkField && (
          <>
            <span className="sources-or" aria-hidden>
              or
            </span>
            <div className="source-link">{linkField}</div>
          </>
        )}
      </div>
      {linkCard && <div className="link-result">{linkCard}</div>}
      <EngineLine status={status} models={models} onOpenSettings={onOpenSettings} />
    </section>
  );
}

/**
 * One line under the field: the engine is ready, with the model it will use by its readable
 * name, or it was not found. The command and the program's path are in Settings.
 */
function EngineLine({ status, models, onOpenSettings }: { status: EngineStatus | null; models: ModelList | null; onOpenSettings: () => void }) {
  if (!status) return null;
  const name = status.model ?? (models ? effectiveDefault(models, status.extra_args) : null);
  return (
    <p className={`engine-line notice ${status.found ? "notice-success" : "notice-warning"}`}>
      <Icon name={status.found ? "tick" : "warning"} size={18} />
      <span>
        {status.found ? (
          <>
            Ready
            {name && models ? <span data-testid="engine-model">: separating with {modelName(models, name)}</span> : null}.
          </>
        ) : (
          "The engine was not found."
        )}{" "}
        <button type="button" className="link" onClick={onOpenSettings} aria-label={status.found ? "Change: the engine settings" : "Set it up: the engine, in Settings"}>
          {status.found ? "Change" : "Set it up"}
        </button>
      </span>
    </p>
  );
}

export function ErrorPanel({
  error,
  onRetry,
  onNewFile,
  onOpenSettings,
  onBackToLink,
  alternative,
}: {
  error: AppError;
  onRetry: (() => void) | null;
  onNewFile: () => void;
  onOpenSettings: () => void;
  /** A link run failed: back to its card (to pick another upload, or another link). */
  onBackToLink?: (() => void) | null;
  /** Another way to the same parts, such as a lighter model after the graphics card ran out of memory. */
  alternative?: { label: string; why: string; run: () => void } | null;
}) {
  const view = explainError(error);
  const retry = view.canRetry ? onRetry : null;
  return (
    <section
      className="sketch card alert-danger error-panel"
      aria-labelledby="error-title"
      data-kind={error.kind}
      data-engine-error={error.engine_error_type ?? undefined}
    >
      <div className="error-head">
        <Icon name="danger" size={28} />
        <h2 id="error-title" tabIndex={-1}>{view.title}</h2>
      </div>
      <p className="error-message">{error.message}</p>
      {view.hint && <p className="error-hint">{view.hint}</p>}
      {alternative && <p className="error-hint">{alternative.why}</p>}
      <div className="actions">
        {retry && (
          <button type="button" className="btn btn-primary" onClick={retry}>
            <Icon name="retry" size={18} />
            Try again
          </button>
        )}
        {alternative && (
          <button type="button" className={retry ? "btn" : "btn btn-primary"} onClick={alternative.run} data-testid="error-alternative">
            {alternative.label}
          </button>
        )}
        {onBackToLink && (
          <button type="button" className={retry ? "btn" : "btn btn-primary"} onClick={onBackToLink}>
            <Icon name="link" size={18} />
            Back to the link
          </button>
        )}
        <button type="button" className={retry || onBackToLink ? "btn" : "btn btn-primary"} onClick={onNewFile}>
          {onBackToLink ? "Choose a file instead" : "Choose another file"}
        </button>
        {view.showSettings && (
          <button type="button" className="btn" onClick={onOpenSettings}>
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
  const parts = m.sources ? m.sources.map((s) => stemLabel(s)).join(", ") : "parts unknown";
  const dev = m.development_only ? " [development]" : "";
  // The readable name from the engine when it has one (its technical name only otherwise); the parts either way.
  return `${m.label?.trim() || m.name}: ${parts}${dev}`;
}

/** "667 MB", "1.2 GB": a model's download. */
export function downloadSize(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/**
 * "Downloads about 667 MB first (once)." when the engine says the weights are not on this
 * machine, "Downloads about 667 MB the first time it is used." when it does not say, and null
 * when they are already here or nothing is downloaded.
 */
export function modelDownloadNote(m: EngineModel): string | null {
  const mb = m.download_mb;
  if (typeof mb !== "number" || !(mb > 0) || m.downloaded === true) return null;
  return m.downloaded === false
    ? `Downloads about ${downloadSize(mb)} first (once).`
    : `Downloads about ${downloadSize(mb)} the first time it is used.`;
}

function ModelField({
  status,
  models,
  onChoose,
  onReload,
  timing,
}: {
  status: EngineStatus | null;
  models: ModelsState;
  onChoose: (model: string | null) => Promise<void>;
  onReload: () => void;
  timing?: (model: string) => string | null;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = status?.model ?? null;
  const list = models.status === "ready" ? models.list : null;
  // What the engine will really run comes from its arguments: extra options can force the
  // processor (then the engine's default is its faster model) or name a model themselves.
  const extraArgs = status?.extra_args ?? [];
  const engineDefault = list ? effectiveDefault(list, extraArgs) : null;
  const forcedOntoCpu = list !== null && engineDefault !== list.default;
  const offered = list ? pickerModels(list, import.meta.env.DEV) : [];
  // A model saved in an older version that the picker no longer offers (a 4-part or
  // single-instrument one): runs keep using it until another is picked.
  const retired = current !== null && !offered.some((m) => m.name === current);
  const shown = retired ? null : (current ?? engineDefault);
  const overridden = optionValue(extraArgs, "--model") !== null;
  // Picking the engine's default saves no choice: the default then follows the machine (the
  // faster model when the processor is forced).
  const choose = async (model: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await onChoose(model === null || model === engineDefault ? null : model);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="field" data-testid="model-field" data-state={models.status} data-saved={current ?? ""} aria-busy={saving || undefined}>
      {models.status === "loading" && (
        <>
          <p className="label">Separation model</p>
          <p className="hint">Listing the models…</p>
          </>
      )}
      {models.status === "error" && (
        <>
          <p className="label">Separation model</p>
          <Notice tone="warning">
            {models.message}{" "}
            <button type="button" className="link" onClick={onReload}>
              Try again
            </button>
          </Notice>
        </>
      )}
      {list && (
        <>
          <ModelPicker
            list={list}
            models={offered}
            value={shown}
            name="separation-model"
            legend="Separation model"
            disabled={saving}
            onChange={(m) => void choose(m)}
            timing={timing}
            extra={(m) =>
              [
                m.name === engineDefault ? `The default on this ${thisDevice()}.` : null,
                modelDownloadNote(m),
                m.problem ? `The engine could not load its details: ${m.problem}` : null,
              ]
                .filter(Boolean)
                .join(" ") || null
            }
          />
          {list.note && <DefaultNote list={list} />}
          {forcedOntoCpu && (
            <p className="hint" data-testid="model-cpu-note">
              The extra engine options below include --device cpu. On the processor, the default is {modelName(list, engineDefault)}, not{" "}
              {modelName(list, list.default)}.
            </p>
          )}
          {retired && (
            <Notice tone="info" testId="model-retired">
              Your saved model, {modelName(list, current)}, is no longer offered. New tracks still use it until you pick one above.
            </Notice>
          )}
        </>
      )}
      {!list && current && models.status !== "loading" && (
        <p className="hint">
          Saved choice: <code>{current}</code>{" "}
          <button type="button" className="link" aria-disabled={saving || undefined} onClick={saving ? undefined : () => void choose(null)}>
            use the engine default
          </button>
        </p>
      )}
      {overridden && <Notice tone="warning">The extra engine options below also set --model. The engine uses that model, not this choice.</Notice>}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
    </div>
  );
}

/**
 * Why the default model is not BS-RoFormer SW on this computer, as a short callout: one plain
 * sentence (v0.4.1, round 3), or the engine's own (`list.note`) when its list has no BS-RoFormer SW.
 */
export function DefaultNote({ list }: { list: ModelList }) {
  const known = list.models.some((m) => m.name === "bs_roformer_sw");
  const text = known ? "BS-RoFormer SW separates better but is slower." : (list.note ?? "");
  return (
    <p className="default-note" data-testid="model-list-note">
      <Icon name="info" size={16} />
      <span>{text}</span>
    </p>
  );
}

/**
 * What the engine's commands and options do, folded inside the advanced settings for whoever
 * runs the engine by hand (engine/CONTRACT.md has every detail).
 */
export function EngineDocs() {
  return (
    <details className="engine-docs" data-testid="engine-docs">
      <summary>What do these do?</summary>
      <dl className="engine-docs-list">
        <dt>
          <code>process &lt;file or link&gt; --out &lt;folder&gt;</code>
        </dt>
        <dd>Separates a track into parts and writes them to the folder, with result.json. It also finds the chords.</dd>
        <dt>
          <code>--model &lt;name&gt;</code>
        </dt>
        <dd>The separation model: bs_roformer_sw or htdemucs_6s. Without it, the engine picks the default for this computer.</dd>
        <dt>
          <code>--device auto|cuda|mps|cpu</code>
        </dt>
        <dd>Where the model runs. auto uses a CUDA graphics card, else the Apple GPU on a Mac, else the processor.</dd>
        <dt>
          <code>--json</code>
        </dt>
        <dd>Progress as one JSON line per event, which the app reads. Without it, the engine prints lines for people.</dd>
        <dt>
          <code>rework &lt;run folder&gt;</code>
        </dt>
        <dd>Changes the parts of a separated track: --redo, --split, --bleed, --undo and --reset. The Fix menu uses it.</dd>
        <dt>
          <code>chords</code>, <code>tab --part guitar|bass</code>, <code>drums</code>, <code>lyrics</code>
        </dt>
        <dd>Play along: the chords, a tab, the drum sheet and the lyrics of a separated track.</dd>
        <dt>
          <code>resolve &lt;link&gt;</code>, <code>search &lt;words&gt;</code>
        </dt>
        <dd>Finds what a link points to, or searches for a song, without downloading any audio.</dd>
        <dt>
          <code>models</code>, <code>version</code>
        </dt>
        <dd>Lists the separation models, or prints the engine's version.</dd>
      </dl>
    </details>
  );
}

const SOURCE_LABELS: Record<EngineStatus["source"], string> = {
  env: "MUSIC_ENCODER_ENGINE",
  settings: "these settings",
  dev_venv: "engine/.venv of this source checkout",
  installed: "the engine installed for this app",
  default: "the default: PATH",
};

/** Settings: Light, Dark or System, applied at once (the window follows, title bar included). */
export function AppearanceField({ value, onChange }: { value: Appearance | null; onChange: (a: Appearance) => void }) {
  return (
    <fieldset className="field" data-testid="appearance" aria-describedby="appearance-hint">
      <legend className="label">Appearance</legend>
      <div className="radio-row">
        {APPEARANCES.map((a) => (
          <label key={a.value} className="check">
            <input type="radio" name="appearance" value={a.value} checked={value === a.value} onChange={() => onChange(a.value)} />
            {a.label}
          </label>
        ))}
      </div>
      <p className="visually-hidden" id="appearance-hint">
        System follows your {thisDevice()}&apos;s light or dark setting.
      </p>
    </fieldset>
  );
}

/** Settings: the look, one of the registry's themes (design/theme.ts, Sienna Grit first and the
 *  default), applied at once and kept on this computer. Each follows Appearance for light or dark. */
export function ThemeField() {
  const theme = useTheme();
  return (
    <fieldset className="field" data-testid="theme">
      <legend className="label">Theme</legend>
      <div className="radio-row">
        {THEMES.map((t) => (
          <label key={t.id} className="check">
            <input type="radio" name="theme" value={t.id} checked={theme === t.id} onChange={() => chooseTheme(t.id)} />
            {t.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Settings: the size of everything in the window, in steps, saved; Ctrl or Cmd with - + 0 too. */
export function InterfaceSizeField({ value, onChange }: { value: number | null; onChange: (zoom: number) => void }) {
  const zoom = value ?? 1;
  const smallest = zoom <= ZOOM_STEPS[0] + 1e-6;
  const largest = zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1] - 1e-6;
  const mod = isMac() ? "Cmd" : "Ctrl";
  return (
    <div className="field" data-testid="interface-size">
      <p className="label" id="interface-size-label">
        Interface size
      </p>
      <div className="interface-size" role="group" aria-labelledby="interface-size-label" aria-describedby="interface-size-hint">
        <button
          type="button"
          className="btn btn-icon btn-sm btn-step"
          aria-label="Smaller"
          title="Smaller"
          aria-disabled={smallest || undefined}
          onClick={smallest ? undefined : () => onChange(stepZoom(zoom, -1))}
        >
          <Icon name="minus" size={18} />
        </button>
        <output className="interface-size-value" aria-live="polite">
          {zoomPercent(zoom)}
        </output>
        <button
          type="button"
          className="btn btn-icon btn-sm btn-step"
          aria-label="Larger"
          title="Larger"
          aria-disabled={largest || undefined}
          onClick={largest ? undefined : () => onChange(stepZoom(zoom, 1))}
        >
          <Icon name="plus" size={18} />
        </button>
        <button type="button" className="link" aria-disabled={zoom === 1 || undefined} onClick={zoom === 1 ? undefined : () => onChange(1)}>
          Reset to 100%
        </button>
      </div>
      <p className="visually-hidden" id="interface-size-hint">
        Changes the size of all text and controls.{thisDevice() === "phone" ? "" : ` Shortcuts: ${mod} and +, ${mod} and -, and ${mod} and 0 for 100%.`}
      </p>
    </div>
  );
}

const ACTIVITY_LOG_NOTE =
  "A text file of what the app and the engine did recently, to attach to a bug report. It leaves out your home folder and user name from paths and removes web links. Track names may remain. Review it before sharing. Nothing is sent anywhere. You choose where to save it.";

const ENGINE_COMMAND_NOTE =
  "The app runs <command> process <file> --out <folder> --json [--model <model>] <extra options>. Put quotes around a path with spaces.";

type LogSave = { state: "idle" } | { state: "saving" } | { state: "saved"; path: string } | { state: "failed"; message: string };

/** Settings: save the activity log (what the app and the engine did lately) for a bug report. */
export function ActivityLogField({ onSave }: { onSave: () => Promise<string | null> }) {
  const [save, setSave] = useState<LogSave>({ state: "idle" });
  const run = async () => {
    setSave({ state: "saving" });
    try {
      const path = await onSave();
      setSave(path ? { state: "saved", path } : { state: "idle" });
    } catch (e) {
      setSave({ state: "failed", message: errorMessage(e) });
    }
  };
  return (
    <div className="field" data-testid="activity-log">
      <p className="label">Activity log</p>
      <p className="visually-hidden" id="activity-log-hint">
        {ACTIVITY_LOG_NOTE}
      </p>
      <div className="actions">
        <button
          type="button"
          className="btn"
          aria-describedby="activity-log-hint"
          onClick={save.state === "saving" ? undefined : run}
          aria-disabled={save.state === "saving" || undefined}
        >
          <Icon name="export" size={18} />
          {save.state === "saving" ? "Saving…" : "Save the activity log…"}
        </button>
        <InfoTip label="About the activity log">{ACTIVITY_LOG_NOTE}</InfoTip>
      </div>
      <p className="hint" role="status">
        {save.state === "saved" && (
          <>
            Saved to <code>{save.path}</code>.
          </>
        )}
      </p>
      {save.state === "failed" && (
        <Notice tone="danger" role="alert">
          Could not save the log: {save.message}
        </Notice>
      )}
    </div>
  );
}

export function SettingsPanel({
  status,
  models,
  onSave,
  onChooseModel,
  onReloadModels,
  onClose,
  letterShortcuts,
  onLetterShortcuts,
  onSetUpEngine = null,
  modelTiming,
  onSaveActivityLog = null,
  appearance = null,
  onAppearance = null,
  zoom = null,
  onZoom = null,
  phone = false,
}: {
  status: EngineStatus | null;
  models: ModelsState;
  /** This computer's own time for a model (estimate.ts ownTiming), else null. */
  modelTiming?: (model: string) => string | null;
  /** M, S, L, O, [ and ] as mixer shortcuts. */
  letterShortcuts: boolean;
  onLetterShortcuts: (on: boolean) => void;
  onSave: (command: string | null, extraArgs: string | null) => Promise<void>;
  onChooseModel: (model: string | null) => Promise<void>;
  onReloadModels: () => void;
  onClose: () => void;
  /** Open the engine setup screen; null where the app cannot set its engine up (a development build). */
  onSetUpEngine?: (() => void) | null;
  /** Save the activity log (api.activitySave); null where there is none (a browser tab). */
  onSaveActivityLog?: (() => Promise<string | null>) | null;
  /** The saved appearance; null while unknown or where it cannot be set (a browser tab). */
  appearance?: Appearance | null;
  onAppearance?: ((a: Appearance) => void) | null;
  /** The interface size as a zoom factor; null while unknown. */
  zoom?: number | null;
  /** Change the interface size; null where it cannot be set (a browser tab). */
  onZoom?: ((zoom: number) => void) | null;
  /** The Android app: no keyboard shortcuts, and its engine is built in (no command to set). */
  phone?: boolean;
}) {
  // The fields show what is saved, exactly as it was typed. Rebuilding them from the command
  // in use would drop the quotes around a path with spaces (saving again then broke it) and
  // would copy options that come from the environment into the settings file.
  const [autoLyrics, setAutoLyrics] = useState(readAutoLyrics);
  const [value, setValue] = useState(status?.saved_command ?? "");
  const [extra, setExtra] = useState(status?.saved_extra_args ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const advancedOpen = !!status && (!status.found || status.source === "env" || !!status.saved_command || !!status.saved_extra_args);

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
    <Modal titleId="settings-title" closeLabel="Close settings" className="settings-panel" onClose={onClose}>
      <h2 id="settings-title">Settings</h2>
      <ModelField status={status} models={models} onChoose={onChooseModel} onReload={onReloadModels} timing={modelTiming} />
      <hr className="divider" />
      {onAppearance && (
        <>
          <AppearanceField value={appearance} onChange={onAppearance} />
          <hr className="divider" />
        </>
      )}
      <ThemeField />
      <hr className="divider" />
      {onZoom && (
        <>
          <InterfaceSizeField value={zoom} onChange={onZoom} />
          <hr className="divider" />
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={autoLyrics} onChange={e => {
          if (writeAutoLyrics(e.target.checked)) setAutoLyrics(e.target.checked);
          else setError("Could not save the lyrics preference.");
        }} />
        Automatically look up lyrics by artist and title on LRCLIB
      </label>
      {!phone && (
        <>
          <div className="field">
            <label className="check">
              <input type="checkbox" checked={letterShortcuts} aria-describedby="letter-keys-hint" onChange={(e) => onLetterShortcuts(e.target.checked)} />
              Letter keys as mixer shortcuts
            </label>
            <p className="visually-hidden" id="letter-keys-hint">
              M takes a part out, S plays it alone, [ and ] set a loop, L turns the loop on or off, and O switches to the original. Turn them off if you use
              speech input or they get in the way. Space, the arrows and Enter keep working.
            </p>
          </div>
          <hr className="divider" />
        </>
      )}
      {onSaveActivityLog && (
        <>
          <ActivityLogField onSave={onSaveActivityLog} />
          <hr className="divider" />
        </>
      )}
      {onSetUpEngine && status && (
        <div className="setup-from-settings" data-testid="set-up-engine">
          {!status.found && <p className="hint">The engine is not set up yet.</p>}
          <button type="button" className="btn" onClick={onSetUpEngine}>
            <Icon name="export" size={18} />
            {status.found ? "Set up the engine again" : "Set up the engine"}
          </button>
        </div>
      )}
      {!onSetUpEngine && status && !status.found && (
        <Notice tone="info" testId="install-engine">
          To install the engine for this app, run <code>engine/scripts/install-for-app.ps1</code> (Windows) or{" "}
          <code>engine/scripts/install-for-app.sh</code> (macOS, Linux) from the project. It goes to{" "}
          {status.installed_engine ? <code>{status.installed_engine}</code> : "the app's data folder"}, where the app finds it by itself.
        </Notice>
      )}
      {/* The command and the paths are for whoever installs the engine by hand; a musician never
          needs them, so they stay folded unless something about them needs attention. */}
      {!phone && (
        <details className="settings-advanced" open={advancedOpen}>
          <summary>Advanced engine settings</summary>
          <div className="field">
            <span className="label-row">
              <label className="label" htmlFor="engine-command">
                Engine command
              </label>
              <InfoTip label="How the app runs the engine">{ENGINE_COMMAND_NOTE}</InfoTip>
            </span>
            <input
              id="engine-command"
              className="input"
              type="text"
              value={value}
              placeholder="music-encoder-engine"
              spellCheck={false}
              autoComplete="off"
              aria-describedby="engine-command-hint"
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="engine-options">
              Extra engine options
            </label>
            <input
              id="engine-options"
              className="input"
              type="text"
              value={extra}
              placeholder="for example --device cpu"
              spellCheck={false}
              autoComplete="off"
              aria-describedby="engine-command-hint"
              onChange={(e) => setExtra(e.target.value)}
            />
          </div>
          <p className="visually-hidden" id="engine-command-hint">
            The app runs <code>&lt;command&gt; process &lt;file&gt; --out &lt;folder&gt; --json [--model &lt;model&gt;] &lt;extra options&gt;</code>. Put quotes around a path
            with spaces.
            {import.meta.env.DEV && (
              <>
                {" "}
                Example for the mock engine: <code>node "C:\path\to\app\mock-engine\mock-engine.mjs"</code>
              </>
            )}
          </p>
          <EngineDocs />
          {status && (
            <dl className="status-list">
              <dt>In use</dt>
              <dd>
                <code>{[...status.command, "...", ...status.extra_args].join(" ")}</code> (from{" "}
                {SOURCE_LABELS[status.source]})
              </dd>
              <dt>Program</dt>
              <dd>{!status.found ? <span className="status-missing">not found</span> : status.resolved_program ? <code>{status.resolved_program}</code> : "-"}</dd>
              <dt>Runs folder</dt>
              <dd>
                <code>{status.runs_dir}</code>
              </dd>
            </dl>
          )}
          {status?.source === "env" && <Notice tone="warning">MUSIC_ENCODER_ENGINE is set, so it overrides the command saved here.</Notice>}
          {error && (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          )}
          <div className="settings-advanced-actions">
            <button type="button" className="btn btn-sm btn-ghost" aria-disabled={saving || undefined} onClick={saving ? undefined : () => save(null, null).then(() => { setValue(""); setExtra(""); })}>
              Use default
            </button>
            <button type="button" className="btn btn-sm" aria-disabled={saving || undefined} onClick={saving ? undefined : () => save(value.trim() || null, extra.trim() || null)}>
              Save the command
            </button>
          </div>
        </details>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
