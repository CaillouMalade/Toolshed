import { baseName, stageChecklist, stageLabel } from "../describe";
import type { Progress } from "../state";
import { Icon, type IconName } from "./Icon";

interface Props {
  inputPath: string | null;
  /** Shown instead of the file name (a link's "Artist - Title"). */
  inputLabel?: string | null;
  /** A link run: the checklist starts with fetching the audio. */
  isLink?: boolean;
  progress: Progress;
  onCancel: () => void;
  cancelling: boolean;
  stderrTail: string[];
}

const STAGE_ICONS: Record<"done" | "active" | "todo", IconName> = { done: "tick", active: "dot", todo: "ring" };
/** Read out with each stage, so the state is never carried by the icon and the colour alone. */
const STAGE_WORDS: Record<"done" | "active" | "todo", string> = { done: "done", active: "in progress", todo: "not started" };

/** A drawn bar: a pencil box, hatched in as the work advances. `fraction` is 0..1. */
export function ProgressBar({ fraction, label }: { fraction: number; label: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div className="sketch progress-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div className="progress-fill" style={{ width: `${Math.min(1, Math.max(0, fraction)) * 100}%` }} />
    </div>
  );
}

export function ProgressPanel({ inputPath, inputLabel, isLink, progress, onCancel, cancelling, stderrTail }: Props) {
  const pct = Math.round(progress.percent);
  const name = inputLabel ?? (inputPath ? baseName(inputPath) : null);
  return (
    <section className="sketch card progress-panel" aria-labelledby="progress-title">
      <h2 id="progress-title">Processing {name ? <span className="filename">{name}</span> : null}</h2>
      <div className="progress-row">
        <ProgressBar fraction={progress.percent / 100} label="Processing progress" />
        <span className="progress-pct">{pct}%</span>
      </div>
      <p className="progress-message" role="status">
        <strong>{stageLabel(progress.stage)}</strong>
        {progress.message ? ` - ${progress.message}` : ""}
      </p>
      <ol className="stage-list">
        {stageChecklist(progress.stage, isLink || progress.stages.includes("fetch")).map((s) => (
          <li key={s.id} className={`stage stage-${s.state}`} aria-current={s.state === "active" ? "step" : undefined}>
            <Icon name={STAGE_ICONS[s.state]} size={20} className="stage-mark" />
            <span className="stage-label">{s.label}</span>
            <span className="visually-hidden">, {STAGE_WORDS[s.state]}</span>
          </li>
        ))}
      </ol>
      <div className="actions">
        <button type="button" className="btn" onClick={onCancel} disabled={cancelling}>
          {cancelling ? "Cancelling…" : "Cancel"}
        </button>
      </div>
      {stderrTail.length > 0 && (
        <details className="log">
          <summary>Engine log ({stderrTail.length} lines)</summary>
          <pre>{stderrTail.join("\n")}</pre>
        </details>
      )}
    </section>
  );
}

/** Shown between "engine done" and "mixer ready", while the webview decodes the stems. */
export function LoadingPanel({ loaded, total }: { loaded: number; total: number }) {
  return (
    <section className="sketch card progress-panel" aria-labelledby="loading-title">
      <h2 id="loading-title">Loading the parts into the mixer</h2>
      <div className="progress-row">
        <ProgressBar fraction={total > 0 ? loaded / total : 0} label="Parts loaded" />
        <span className="progress-pct">
          {loaded} / {total}
        </span>
      </div>
      <p className="progress-message muted" role="status">
        Decoded {loaded} of {total} parts…
      </p>
    </section>
  );
}
