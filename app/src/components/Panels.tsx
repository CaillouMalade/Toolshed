import { useState } from "react";
import type { AppError, EngineStatus } from "../contract";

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
      <code>{status.command.join(" ")}</code>{" "}
      <button className="link" onClick={onOpenSettings}>
        {status.found ? "change" : "configure"}
      </button>
    </p>
  );
}

const HINTS: Partial<Record<AppError["kind"], string>> = {
  engine_not_found: "Set the engine command in Settings (or the MUSIC_ENCODER_ENGINE environment variable).",
  spawn_failed: "The engine program exists but could not start. Check the command in Settings.",
  bad_result: "The engine finished but its output does not match what this app expects. The app and engine versions may differ.",
  invalid_input: "Pick a file that exists and contains audio.",
  busy: "Wait for the current track to finish or cancel it.",
};

const ENGINE_HINTS: Record<string, string> = {
  input: "The file could not be used as input.",
  decode: "ffmpeg could not read audio from this file. Is there an audio track?",
  device: "The GPU was not usable. The engine can run on CPU instead.",
  model: "The separator model could not be loaded (first run downloads it: check the connection).",
  separation: "Separation failed part-way.",
  io: "The engine could not write its output.",
};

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
  const hint = (error.engine_error_type && ENGINE_HINTS[error.engine_error_type]) || HINTS[error.kind];
  return (
    <section className="panel error-panel" role="alert">
      <h2>Something went wrong</h2>
      <p className="error-message">{error.message}</p>
      {hint && <p className="muted">{hint}</p>}
      <div className="actions">
        {onRetry && (
          <button className="btn btn-primary" onClick={onRetry}>
            Try again
          </button>
        )}
        <button className="btn" onClick={onNewFile}>
          Choose another file
        </button>
        {(error.kind === "engine_not_found" || error.kind === "spawn_failed") && (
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

export function SettingsPanel({
  status,
  onSave,
  onClose,
}: {
  status: EngineStatus | null;
  onSave: (command: string | null, extraArgs: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(status && status.source === "settings" ? status.command.join(" ") : "");
  const [extra, setExtra] = useState(status ? status.extra_args.join(" ") : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (command: string | null, extraArgs: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await onSave(command, extraArgs);
    } catch (e) {
      setError(e instanceof Error ? e.message : (e as { message?: string }).message ?? String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="panel modal" role="dialog" aria-labelledby="settings-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="settings-title">Settings</h2>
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
          The app runs <code>&lt;command&gt; process &lt;file&gt; --out &lt;folder&gt; --json &lt;extra options&gt;</code>. Use quotes around paths with
          spaces. Example for the mock engine: <code>node "C:\path\to\app\mock-engine\mock-engine.mjs"</code>
        </p>
        {status && (
          <dl className="status-list small">
            <dt>In use</dt>
            <dd>
              <code>{[...status.command, "...", ...status.extra_args].join(" ")}</code> (from{" "}
              {status.source === "env" ? "MUSIC_ENCODER_ENGINE" : status.source})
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
