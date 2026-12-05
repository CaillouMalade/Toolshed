import { useEffect, useReducer, useRef, useState } from "react";
import { setupCancel, setupStart } from "../api";
import type { AppError, SetupRecord, SetupStatus, TorchBuild } from "../contract";
import { toAppError } from "../contract";
import {
  SPACE_MARGIN,
  STEP_LABELS,
  choiceText,
  defaultChoice,
  formatBytes,
  formatElapsed,
  initialSetup,
  lacksSpace,
  overallFraction,
  setupReducer,
} from "../setupState";
import { Icon, type IconName } from "./Icon";
import { Notice } from "./Panels";
import { lineCount, ProgressBar } from "./ProgressPanel";

interface Props {
  status: SetupStatus;
  /** "update": the engine works but the app was updated since it was set up. */
  mode: "setup" | "update";
  onDone: (record: SetupRecord) => void;
  /** Open Settings, to point the app at an engine installed some other way. */
  onOpenSettings: () => void;
  /** Leave without setting up: the update for later, or back to the start screen when the
   *  engine works and the setup was opened from Settings. Absent when there is no engine. */
  onLater?: (() => void) | null;
  /** The words on that button ("Update later", "Back to the start screen"). */
  laterLabel?: string;
  /** Opened on purpose (from Settings): take the focus to the heading at once. */
  focusOnMount?: boolean;
  /** Replaces the Tauri call in tests. */
  start?: typeof setupStart;
}

const CANCELLED = "Setup cancelled. What was already downloaded is kept, so starting again is quicker.";

const STEP_ICONS: Record<"done" | "active" | "todo", IconName> = { done: "tick", active: "dot", todo: "ring" };
const STEP_WORDS: Record<"done" | "active" | "todo", string> = { done: "done", active: "in progress", todo: "not started" };

/** Titles per failure reason; the message from the Rust side says what to do next. */
const FAILURE_TITLES: Record<string, string> = {
  network: "The download stopped",
  disk: "Not enough disk space",
  permission: "A file could not be written",
  damaged: "A download arrived damaged",
  unsupported: "This system is not supported",
};

/**
 * First launch of an installed app: download and install the engine, with clear progress and
 * errors that say what to do next. See src-tauri/src/setup.rs.
 */
export function EngineSetup({
  status,
  mode,
  onDone,
  onOpenSettings,
  onLater = null,
  laterLabel = "Update later",
  focusOnMount = false,
  start = setupStart,
}: Props) {
  const [view, dispatch] = useReducer(setupReducer, initialSetup);
  const [picked, setPicked] = useState<TorchBuild | null>(() => defaultChoice(status, status.installed?.torch ?? null)?.torch ?? null);
  const [now, setNow] = useState(() => Date.now());
  const [cancelling, setCancelling] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const choice = status.choices.find((c) => c.torch === picked) ?? defaultChoice(status, null);

  // The elapsed time moves once a second while the setup runs.
  useEffect(() => {
    if (view.phase !== "running") return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [view.phase]);

  // A new phase gets a new heading: move the focus there so a screen reader hears it. Not when
  // the app opens on this screen (nothing has happened yet), unless it was opened on purpose.
  const shownPhase = useRef<typeof view.phase | null>(focusOnMount ? null : view.phase);
  useEffect(() => {
    if (view.phase !== "running") setCancelling(false);
    if (shownPhase.current === view.phase) return;
    shownPhase.current = view.phase;
    headingRef.current?.focus();
  }, [view.phase]);

  async function begin() {
    if (!choice) return;
    dispatch({ type: "start", choice, now: Date.now() });
    setNow(Date.now());
    try {
      const record = await start(choice.torch, (event) => dispatch({ type: "event", event }));
      dispatch({ type: "done" });
      onDone(record);
    } catch (err) {
      dispatch({ type: "failed", error: toAppError(err) });
    }
  }

  const title =
    view.phase === "running"
      ? mode === "update" ? "Updating the engine" : "Setting up the engine"
      : view.phase === "failed"
        ? FAILURE_TITLES[view.error?.reason ?? ""] ?? "The setup stopped"
        : view.phase === "done"
          ? "The engine is ready"
          : mode === "update" ? "Update the engine" : "Set up the engine";

  // Screen readers hear each step as it starts and the end, not every line uv prints. The
  // region is always there, empty at first, so its first change is announced.
  const active = view.steps.find((s) => s.state === "active");
  const announce =
    view.phase === "running" && active
      ? `${STEP_LABELS[active.step]}.`
      : view.phase === "done"
        ? "The engine is ready."
        : view.phase === "choose" && view.cancelled
          ? CANCELLED
          : "";

  return (
    <section className="sketch card setup-card" aria-labelledby="setup-title" data-testid="engine-setup">
      <h2 id="setup-title" ref={headingRef} tabIndex={-1}>
        {title}
      </h2>
      <p className="visually-hidden" role="status" data-testid="setup-announce">
        {announce}
      </p>

      {view.phase === "choose" && (
        <ChooseStep
          status={status}
          mode={mode}
          picked={choice?.torch ?? null}
          onPick={setPicked}
          cancelled={view.cancelled}
          onStart={begin}
          onOpenSettings={onOpenSettings}
          onLater={onLater}
          laterLabel={laterLabel}
        />
      )}

      {(view.phase === "running" || view.phase === "done") && (
        <>
          <div className="progress-row">
            <ProgressBar fraction={overallFraction(view)} label="Setup progress" />
            <span className="progress-pct">{Math.round(overallFraction(view) * 100)}%</span>
          </div>
          <p className="progress-message">
            {view.message}
            {view.doneBytes !== null && view.totalBytes ? ` (${formatBytes(view.doneBytes)} of ${formatBytes(view.totalBytes)})` : ""}
          </p>
          {view.startedAt !== null && view.phase === "running" && (
            <p className="hint setup-elapsed">Running for {formatElapsed(now - view.startedAt)}. You can keep this window open and do something else.</p>
          )}
          <StepList view={view} />
          {view.phase === "running" && (
            <div className="actions">
              <button
                type="button"
                className="btn"
                aria-disabled={cancelling || undefined}
                onClick={() => {
                  if (cancelling) return;
                  setCancelling(true);
                  setupCancel().catch(() => setCancelling(false));
                }}
              >
                {cancelling ? "Cancelling…" : "Cancel the setup"}
              </button>
            </div>
          )}
        </>
      )}

      {view.phase === "failed" && view.error && (
        <Failure
          error={view.error}
          onRetry={begin}
          onBack={() => dispatch({ type: "back" })}
          onOpenSettings={onOpenSettings}
          onLater={onLater}
          laterLabel={laterLabel}
        />
      )}

      {view.phase !== "choose" && view.steps.length > 0 && view.phase === "failed" && <StepList view={view} />}

      {view.log.length > 0 && (
        <details className="log">
          <summary>Setup log ({lineCount(view.log.length)})</summary>
          <pre>{view.log.join("\n")}</pre>
        </details>
      )}
    </section>
  );
}

function ChooseStep({
  status,
  mode,
  picked,
  onPick,
  cancelled,
  onStart,
  onOpenSettings,
  onLater,
  laterLabel,
}: {
  status: SetupStatus;
  mode: "setup" | "update";
  picked: TorchBuild | null;
  onPick: (t: TorchBuild) => void;
  cancelled: boolean;
  onStart: () => void;
  onOpenSettings: () => void;
  onLater: (() => void) | null;
  laterLabel: string;
}) {
  const choice = status.choices.find((c) => c.torch === picked) ?? null;
  const tooSmall = choice !== null && lacksSpace(choice, status);
  return (
    <>
      {mode === "update" ? (
        <p className="lead setup-lead">
          The app was updated, and its engine needs the matching update. Usually only a small part is downloaded again.
        </p>
      ) : (
        <p className="lead setup-lead">
          The app separates songs with an engine that runs on this computer. It needs a one-time download. After that, files work
          offline; links and search still need the internet.
        </p>
      )}
      {cancelled && <Notice tone="info">{CANCELLED}</Notice>}

      {status.choices.length > 1 ? (
        <fieldset className="setup-choices">
          <legend className="label">Which version to install</legend>
          {status.choices.map((c) => {
            const text = choiceText(c, status);
            const id = `setup-choice-${c.torch}`;
            return (
              <label key={c.torch} className={`sketch setup-choice${picked === c.torch ? " is-picked" : ""}`} htmlFor={id}>
                <input
                  id={id}
                  type="radio"
                  name="setup-choice"
                  value={c.torch}
                  checked={picked === c.torch}
                  onChange={() => onPick(c.torch)}
                />
                <span className="setup-choice-text">
                  <span className="setup-choice-title">
                    {text.title}
                    {status.recommended === c.torch && <span className="setup-badge">Recommended</span>}
                  </span>
                  <span className="setup-choice-detail">{text.detail}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : (
        choice && <p className="setup-single">{`${choiceText(choice, status).title}. ${choiceText(choice, status).detail}`}</p>
      )}

      {status.recommendation_note && <Notice tone="warning">{status.recommendation_note}</Notice>}
      {!status.gpu && status.platform === "windows" && (
        <p className="hint">No NVIDIA graphics card was found, so the processor version is the one to use.</p>
      )}

      <dl className="facts setup-facts">
        <div className="fact">
          <dt>Installs into</dt>
          <dd className="setup-path">{status.install_dir}</dd>
        </div>
        <div className="fact">
          <dt>Free space there</dt>
          <dd>{status.free_bytes === null ? "unknown" : formatBytes(status.free_bytes)}</dd>
        </div>
      </dl>
      {tooSmall && choice && (
        <Notice tone="danger" role="alert">
          {`This needs about ${formatBytes(choice.disk_bytes * SPACE_MARGIN)} of free space. Free some space on that disk, then set up.`}
        </Notice>
      )}

      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={onStart} disabled={!choice}>
          <Icon name="export" size={18} />
          {mode === "update" ? "Download and update" : "Download and set up"}
        </button>
        {onLater && (
          <button type="button" className="btn" onClick={onLater}>
            {laterLabel}
          </button>
        )}
        {mode === "setup" && (
          <button type="button" className="btn btn-ghost" onClick={onOpenSettings}>
            <Icon name="settings" size={18} />
            Use an engine installed another way
          </button>
        )}
      </div>
      <p className="hint setup-sources">
        Downloads come from GitHub (the uv installer{status.platform === "windows" ? ", FFmpeg" : ""} and Python), PyPI and
        download.pytorch.org. Each file is checked against a checksum fixed in this version of the app. Separation models are
        downloaded later, the first time each one is used.
      </p>
    </>
  );
}

function StepList({ view }: { view: { steps: { step: keyof typeof STEP_LABELS; state: "todo" | "active" | "done" }[] } }) {
  return (
    <ol className="stage-list setup-steps">
      {view.steps.map((s) => (
        <li key={s.step} className={`stage stage-${s.state}`} aria-current={s.state === "active" ? "step" : undefined}>
          <Icon name={STEP_ICONS[s.state]} size={20} className="stage-mark" />
          <span className="stage-label">{STEP_LABELS[s.step]}</span>
          <span className="visually-hidden">, {STEP_WORDS[s.state]}</span>
        </li>
      ))}
    </ol>
  );
}

function Failure({
  error,
  onRetry,
  onBack,
  onOpenSettings,
  onLater,
  laterLabel,
}: {
  error: AppError;
  onRetry: () => void;
  onBack: () => void;
  onOpenSettings: () => void;
  onLater: (() => void) | null;
  laterLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  const details = [error.message, error.details].filter(Boolean).join("\n\n");
  return (
    <>
      <div className="sketch alert alert-danger" role="alert">
        <Icon name="warning" />
        <p>{error.message}</p>
      </div>
      <div className="actions">
        {error.reason !== "unsupported" && (
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            <Icon name="retry" size={18} />
            Try again
          </button>
        )}
        <button type="button" className="btn" onClick={onBack}>
          Choose another version
        </button>
        {onLater && (
          <button type="button" className="btn" onClick={onLater}>
            {laterLabel}
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={onOpenSettings}>
          <Icon name="settings" size={18} />
          Use an engine installed another way
        </button>
      </div>
      {error.details && (
        <details className="log">
          <summary>Details</summary>
          <pre>{error.details}</pre>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              void navigator.clipboard?.writeText(details).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            Copy the details
          </button>
          <span className="hint" role="status">
            {copied ? "Copied." : ""}
          </span>
        </details>
      )}
    </>
  );
}
