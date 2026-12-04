import { baseName, stageChecklist, stageLabel } from "../describe";
import type { Progress } from "../state";

interface Props {
  inputPath: string | null;
  progress: Progress;
  onCancel: () => void;
  cancelling: boolean;
  stderrTail: string[];
}

export function ProgressPanel({ inputPath, progress, onCancel, cancelling, stderrTail }: Props) {
  const pct = Math.round(progress.percent);
  return (
    <section className="panel progress-panel" aria-live="polite">
      <h2>Processing {inputPath ? <span className="filename">{baseName(inputPath)}</span> : null}</h2>
      <div className="progress-row">
        <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
        </div>
        <span className="progress-pct">{pct}%</span>
      </div>
      <p className="progress-message">
        <strong>{stageLabel(progress.stage)}</strong>
        {progress.message ? ` - ${progress.message}` : ""}
      </p>
      <ol className="stage-list">
        {stageChecklist(progress.stage).map((s) => (
          <li key={s.id} className={`stage stage-${s.state}`}>
            <span className="stage-mark" aria-hidden>
              {s.state === "done" ? "✓" : s.state === "active" ? "●" : "○"}
            </span>
            {s.label}
          </li>
        ))}
      </ol>
      <div className="actions">
        <button className="btn" onClick={onCancel} disabled={cancelling}>
          {cancelling ? "Cancelling..." : "Cancel"}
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
