import { useMemo, useRef, useState } from "react";
import { exportAbort, exportBegin, exportStems, writeExport } from "../api";
import type { EngineResult } from "../contract";
import { stemLabel } from "../describe";
import { errorMessage } from "../errors";
import {
  attenuationDb,
  defaultStemSelection,
  exportMix,
  exportSelectedStems,
  formatBytes,
  type ExportStep,
} from "../exportFlow";
import { formatTime } from "../mixer/clock";
import { isUnitySpeed } from "../mixer/exportMix";
import { effectiveGains, formatDb, isAudible } from "../mixer/gains";
import { WAV_FORMATS, type WavFormat } from "../mixer/wav";
import type { MixerState } from "../state";
import type { Player } from "../usePlayer";

interface Props {
  result: EngineResult;
  inputPath: string | null;
  mixer: MixerState;
  player: Player;
  onClose: () => void;
}

type Status =
  | { kind: "idle" }
  | { kind: "working"; what: "mix" | "stems"; label: string; fraction: number | null }
  | { kind: "done"; lines: string[] }
  | { kind: "error"; message: string };

const STEP_LABELS: Record<ExportStep, string> = {
  choosing: "Waiting for you to choose where to save...",
  rendering: "Rendering the mix",
  encoding: "Writing the WAV data",
  writing: "Saving the file",
};

/** Export dialog: the current mix as one WAV, or chosen parts as separate files. */
export function ExportPanel({ result, inputPath, mixer, player, onClose }: Props) {
  const gains = useMemo(() => effectiveGains(mixer.channels), [mixer.channels]);
  const anySolo = mixer.channels.some((c) => c.solo);
  const inMix = mixer.channels.filter((c) => isAudible(c, anySolo) && (gains[c.name] ?? 0) > 0);
  const leftOut = mixer.channels.filter((c) => !inMix.includes(c));
  const keepPitch = mixer.keepPitch && player.pitchCorrectionAvailable;
  const unity = isUnitySpeed(mixer.speed);

  const [format, setFormat] = useState<WavFormat>("pcm16");
  const [selected, setSelected] = useState<string[]>(() => defaultStemSelection(result.stems, gains));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const cancelRef = useRef(false);
  const working = status.kind === "working";

  const saveMix = async () => {
    const audio = player.audioForExport();
    if (!audio) {
      setStatus({ kind: "error", message: "The parts are not loaded yet." });
      return;
    }
    cancelRef.current = false;
    setStatus({ kind: "working", what: "mix", label: STEP_LABELS.choosing, fraction: null });
    try {
      const outcome = await exportMix(
        {
          stems: audio.stems,
          settings: { gains, speed: mixer.speed, keepPitch },
          sampleRate: audio.sampleRate,
          format,
          inputPath,
          isCancelled: () => cancelRef.current,
          onStep: (step, fraction) =>
            setStatus({
              kind: "working",
              what: "mix",
              label: STEP_LABELS[step],
              fraction: step === "rendering" || step === "writing" ? fraction : null,
            }),
        },
        { begin: exportBegin, write: writeExport, abort: exportAbort },
      );
      if (outcome.status === "saved") {
        const lines = [`Saved ${outcome.path}`, `${formatTime(outcome.seconds)} long, ${formatBytes(outcome.bytes)}.`];
        const down = attenuationDb(outcome.gain);
        if (down) lines.push(`The mix peaked above full scale, so the 16-bit file was turned down by ${down} to avoid clipping.`);
        setStatus({ kind: "done", lines });
      } else {
        setStatus({ kind: "idle" });
      }
    } catch (err) {
      setStatus({ kind: "error", message: `The mix could not be saved: ${errorMessage(err)}` });
    }
  };

  const saveStems = async () => {
    setStatus({ kind: "working", what: "stems", label: "Waiting for you to choose a folder...", fraction: null });
    try {
      const done = await exportSelectedStems(result.stems, selected, inputPath, exportStems);
      if (!done) setStatus({ kind: "idle" });
      else setStatus({ kind: "done", lines: [`Saved ${done.files.length} file${done.files.length === 1 ? "" : "s"} to ${done.folder}`, ...done.files.map(fileName)] });
    } catch (err) {
      setStatus({ kind: "error", message: `The parts could not be saved: ${errorMessage(err)}` });
    }
  };

  const toggle = (name: string) => setSelected((cur) => (cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]));
  const close = () => {
    cancelRef.current = true; // stops a render in progress; its partial file is removed
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={working ? undefined : close}>
      <section className="panel modal export-panel" role="dialog" aria-labelledby="export-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="export-title">Export</h2>

        <h3>The mix you hear, as one file</h3>
        {inMix.length > 0 ? (
          <p className="small" data-testid="mix-summary">
            <strong>In the mix:</strong> {inMix.map((c) => `${stemLabel(c.name)} (${formatDb(c.volumeDb)})`).join(", ")}.
            {leftOut.length > 0 && (
              <>
                {" "}
                <span className="muted">Left out: {leftOut.map((c) => stemLabel(c.name)).join(", ")}.</span>
              </>
            )}
          </p>
        ) : (
          <p className="warn small" data-testid="mix-summary">
            Every part is muted or at minimum volume: the mix would be silent. Unmute a part first.
          </p>
        )}
        <p className="small muted">
          {unity
            ? `Original speed, ${formatTime(player.duration)} long.`
            : `Speed ${mixer.speed.toFixed(2)}x: ${formatTime(player.duration / mixer.speed)} long, ${
                keepPitch ? "pitch kept (same correction as playback)" : "pitch changes with the speed, like a tape"
              }.`}
        </p>
        <label className="field field-inline">
          <span>Format</span>
          <select value={format} disabled={working} onChange={(e) => setFormat(e.target.value as WavFormat)}>
            {WAV_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label} ({f.hint})
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button className="btn btn-primary" data-testid="export-mix" disabled={working || inMix.length === 0} onClick={saveMix}>
            Save mix as WAV...
          </button>
        </div>

        <h3>Separate parts, one file each</h3>
        <p className="small muted">Copies of the separated files as the engine wrote them (32-bit float WAV), without the mixer's volume or speed.</p>
        <ul className="export-stems">
          {result.stems.map((s) => (
            <li key={s.name}>
              <label>
                <input type="checkbox" checked={selected.includes(s.name)} disabled={working} onChange={() => toggle(s.name)} />
                {stemLabel(s.name)}
                {!s.present && <span className="tag">not detected</span>}
              </label>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button className="btn btn-primary" data-testid="export-stems" disabled={working || selected.length === 0} onClick={saveStems}>
            {selected.length === 0 ? "Tick a part to export" : `Save ${selected.length} part${selected.length === 1 ? "" : "s"} to a folder...`}
          </button>
          <button className="btn btn-small" disabled={working} onClick={() => setSelected(result.stems.map((s) => s.name))}>
            All
          </button>
          <button className="btn btn-small" disabled={working} onClick={() => setSelected([])}>
            None
          </button>
        </div>

        <div className="export-status" aria-live="polite" data-testid="export-status" data-state={status.kind}>
          {status.kind === "working" && (
            <>
              <p className="small">
                {status.label}
                {status.fraction !== null ? ` ${Math.round(status.fraction * 100)}%` : ""}
              </p>
              {status.fraction !== null && (
                <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(status.fraction * 100)}>
                  <div className="progress-fill" style={{ width: `${status.fraction * 100}%` }} />
                </div>
              )}
            </>
          )}
          {status.kind === "done" && (
            <div className="ok small">
              {status.lines.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
          )}
          {status.kind === "error" && (
            <p className="warn small" role="alert">
              {status.message}
            </p>
          )}
        </div>

        <div className="actions">
          {working && status.what === "mix" && (
            <button className="btn" onClick={() => (cancelRef.current = true)}>
              Cancel export
            </button>
          )}
          <button className="btn" onClick={close} disabled={working}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
