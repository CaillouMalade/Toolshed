import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { activityNote, exportAbort, exportBegin, exportStems, writeExport } from "../api";
import type { EngineResult } from "../contract";
import { stemLabel, stemStyle } from "../describe";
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
import { isUnitySpeed, mixFileName } from "../mixer/exportMix";
import { semitoneWords } from "../mixer/practice";
import { effectiveGains, formatDb, isAudible } from "../mixer/gains";
import { WAV_FORMATS, type WavFormat } from "../mixer/wav";
import type { MixerState } from "../state";
import { playedStems, type Player } from "../usePlayer";
import { isAndroidApp } from "../mobile/android";
import { Icon } from "./Icon";
import { InfoTip } from "./InfoTip";
import { Modal } from "./Modal";
import { Notice } from "./Panels";
import { ProgressBar } from "./ProgressPanel";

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
  choosing: "Waiting for you to choose where to save…",
  rendering: "Rendering the mix",
  encoding: "Writing the WAV data",
  writing: "Saving the file",
};

export const READING_LABEL = "Reading the parts…";

/** Export dialog: the current mix as one WAV, or chosen parts as separate files. */
export function ExportPanel({ result, inputPath, mixer, player, onClose }: Props) {
  const gains = useMemo(() => effectiveGains(mixer.channels), [mixer.channels]);
  const anySolo = mixer.channels.some((c) => c.solo);
  const included = new Set((player.saveMix ? result.stems : playedStems(result.stems)).map(s => s.name));
  const inMix = mixer.channels.filter((c) => included.has(c.name) && isAudible(c, anySolo) && (gains[c.name] ?? 0) > 0);
  const leftOut = mixer.channels.filter((c) => !inMix.includes(c));
  const keepPitch = mixer.keepPitch && player.pitchCorrectionAvailable;
  const unity = isUnitySpeed(mixer.speed);
  // Transpose needs the pitch shifter; without it playback is not transposed either.
  const semitones = player.pitchCorrectionAvailable ? mixer.transpose : 0;

  const [format, setFormat] = useState<WavFormat>("pcm16");
  const [selected, setSelected] = useState<string[]>(() => defaultStemSelection(result.stems, gains));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const cancelRef = useRef(false);
  const attempt = useRef(0);
  const working = status.kind === "working";
  // The buttons that start an export are disabled while it runs, which drops the keyboard focus
  // to the page. While it runs the focus goes to Cancel export (the parts have none: to the
  // status); when it ends, cancelled, closed without saving, done or failed, back to the button
  // that started it, and the status region says how it ended.
  const statusRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const mixButtonRef = useRef<HTMLButtonElement>(null);
  const stemsButtonRef = useRef<HTMLButtonElement>(null);
  const starterRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    const lost =
      !active || active === document.body || active === statusRef.current || active.tagName === "DIALOG" || (active as HTMLButtonElement).disabled === true;
    if (!lost) return;
    if (status.kind === "working") (status.what === "mix" ? cancelButtonRef.current : statusRef.current)?.focus();
    else starterRef.current?.focus();
  }, [status.kind, status.kind === "working" ? status.what : null]);

  /** The phone: the native player renders and saves it (usePlayer.ts `saveMix`). */
  const saveMixNative = async (save: NonNullable<Player["saveMix"]>) => {
    const onStep = (step: ExportStep, fraction: number) =>
      setStatus({ kind: "working", what: "mix", label: STEP_LABELS[step], fraction: step === "rendering" || step === "writing" ? fraction : null });
    try {
      const outcome = await save({
        settings: { gains, speed: mixer.speed, keepPitch, semitones },
        format,
        suggestedName: mixFileName(inputPath, mixer.speed, semitones),
        onStep,
      });
      if (outcome.status === "saved") setStatus({ kind: "done", lines: savedLines(outcome) });
      else setStatus({ kind: "idle" });
    } catch (err) {
      if (cancelRef.current) return setStatus({ kind: "idle" });
      setStatus({ kind: "error", message: `The mix could not be saved: ${errorMessage(err)}` });
      activityNote("export", `The mix could not be saved: ${errorMessage(err)}`);
    }
  };

  const saveMix = async () => {
    starterRef.current = mixButtonRef.current;
    cancelRef.current = false;
    if (player.saveMix) return saveMixNative(player.saveMix);
    const current = ++attempt.current;
    const cancelled = () => current !== attempt.current || cancelRef.current;
    // When the audio device runs at another rate than the files, the parts are read again first
    // (a second or two): said at once, so the press is answered and cannot be made twice.
    setStatus({ kind: "working", what: "mix", label: READING_LABEL, fraction: null });
    try {
      const audio = await player.audioForExport(cancelled);
      if (current !== attempt.current) return;
      if (cancelRef.current) return setStatus({ kind: "idle" });
      if (!audio) throw new Error("The parts are not loaded yet.");
      setStatus({ kind: "working", what: "mix", label: STEP_LABELS.choosing, fraction: null });
      const outcome = await exportMix(
        {
          stems: audio.stems,
          settings: { gains, speed: mixer.speed, keepPitch, semitones },
          sampleRate: audio.sampleRate,
          format,
          inputPath,
          isCancelled: cancelled,
          onStep: (step, fraction) =>
            setStatus({
              kind: "working",
              what: "mix",
              label: STEP_LABELS[step],
              fraction: step === "rendering" || step === "writing" ? fraction : null,
            }),
        },
        { begin: exportBegin, write: (bytes, progress) => writeExport(bytes, progress, cancelled), abort: exportAbort },
      );
      if (outcome.status === "saved") {
        setStatus({ kind: "done", lines: savedLines(outcome) });
      } else {
        setStatus({ kind: "idle" });
      }
    } catch (err) {
      if (current !== attempt.current) return;
      if (cancelRef.current) return setStatus({ kind: "idle" });
      setStatus({ kind: "error", message: `The mix could not be saved: ${errorMessage(err)}` });
      activityNote("export", `The mix could not be saved: ${errorMessage(err)}`);
    }
  };

  const saveStems = async () => {
    starterRef.current = stemsButtonRef.current;
    setStatus({ kind: "working", what: "stems", label: "Waiting for you to choose a folder…", fraction: null });
    try {
      const done = await exportSelectedStems(result.stems, selected, inputPath, exportStems);
      if (!done) setStatus({ kind: "idle" });
      else setStatus({ kind: "done", lines: [`Saved ${done.files.length} file${done.files.length === 1 ? "" : "s"} to ${done.folder}`, ...done.files.map(fileName)] });
    } catch (err) {
      setStatus({ kind: "error", message: `The parts could not be saved: ${errorMessage(err)}` });
      activityNote("export", `The parts could not be saved: ${errorMessage(err)}`);
    }
  };

  const toggle = (name: string) => setSelected((cur) => (cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]));
  const close = () => {
    cancelRef.current = true; // stops a render in progress; its partial file is removed
    onClose();
  };

  return (
    <Modal titleId="export-title" closeLabel="Close export" className="export-panel" onClose={close} canClose={!working}>
      <h2 id="export-title">Export</h2>

      <h3>Full track from the mixer parts</h3>
      {inMix.length > 0 ? (
        <p data-testid="mix-summary">
          <strong>In the mix:</strong> {inMix.map((c) => `${stemLabel(c.name)} (${formatDb(c.volumeDb)})`).join(", ")}.
          {leftOut.length > 0 && (
            <>
              {" "}
              <span className="soft">Left out: {leftOut.map((c) => stemLabel(c.name)).join(", ")}.</span>
            </>
          )}
        </p>
      ) : (
        <Notice tone="warning" testId="mix-summary">
          Every part is muted or at minimum volume: the mix would be silent. Unmute a part first.
        </Notice>
      )}
      <p className="hint">
        {unity
          ? `Original speed, ${formatTime(player.duration)} long.`
          : `Speed ${mixer.speed.toFixed(2)}x: ${formatTime(player.duration / mixer.speed)} long, ${
              keepPitch ? "pitch kept" : "pitch follows the speed"
            }.`}
        {semitones !== 0 && ` Transposed ${semitones > 0 ? "up" : "down"} ${semitoneWords(semitones)}.`}
      </p>
      <div className="field field-inline">
        <label className="label" htmlFor="export-format">
          Format
        </label>
        <select id="export-format" className="select" value={format} disabled={working} onChange={(e) => setFormat(e.target.value as WavFormat)}>
          {WAV_FORMATS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label} ({f.hint})
            </option>
          ))}
        </select>
      </div>
      <div className="actions">
        <button ref={mixButtonRef} type="button" className="btn btn-primary" data-testid="export-mix" disabled={working || inMix.length === 0} onClick={saveMix}>
          <Icon name="export" size={18} />
          Save mix as WAV…
        </button>
      </div>

      <hr className="divider" />

      <div className="export-head">
        <h3>Separate parts, one file each</h3>
        <InfoTip label="About the separate parts">
          {isAndroidApp()
            ? "The separated parts as 32-bit float WAV files, without the mixer's volume or speed."
            : "Copies of the separated files as the engine wrote them (32-bit float WAV), without the mixer's volume or speed."}
        </InfoTip>
      </div>
      <ul className="export-stems">
        {result.stems.map((s) => (
          <li key={s.name} style={stemStyle(s.name) as CSSProperties}>
            <label className="check">
              <input type="checkbox" checked={selected.includes(s.name)} disabled={working} onChange={() => toggle(s.name)} />
              <span className="swatch" aria-hidden />
              <span>
                {stemLabel(s.name)}
                {!s.present && <span className="channel-note">not detected</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button ref={stemsButtonRef} type="button" className="btn btn-secondary" data-testid="export-stems" disabled={working || selected.length === 0} onClick={saveStems}>
          <Icon name="folder" size={18} />
          {selected.length === 0 ? "Tick a part to export" : `Save ${selected.length} part${selected.length === 1 ? "" : "s"} to a folder…`}
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={working} onClick={() => setSelected(result.stems.map((s) => s.name))}>
          Select all
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={working} onClick={() => setSelected([])}>
          Select none
        </button>
      </div>

      <div ref={statusRef} tabIndex={-1} className="export-status" aria-live="polite" data-testid="export-status" data-state={status.kind}>
        {status.kind === "working" && (
          <>
            <p>
              {status.label}
              {/* The step is announced, not each percent (one per block of about 6 s of audio). */}
              {status.fraction !== null ? <span aria-hidden="true">{` ${Math.round(status.fraction * 100)}%`}</span> : ""}
            </p>
            {status.fraction !== null && <ProgressBar fraction={status.fraction} label="Export progress" />}
          </>
        )}
        {status.kind === "done" && (
          <div className="export-done">
            <Icon name="tick" size={20} />
            <div>
              {status.lines.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
          </div>
        )}
        {status.kind === "error" && (
          <Notice tone="danger">
            {status.message}
          </Notice>
        )}
      </div>

      <div className="dialog-actions">
        {working && status.what === "mix" && (
          <button
            ref={cancelButtonRef}
            type="button"
            className="btn"
            onClick={() => {
              cancelRef.current = true;
              if (!player.saveMix && status.label === READING_LABEL) {
                // A native read may still settle after a retry. Ignore that attempt.
                attempt.current++;
                setStatus({ kind: "idle" });
              }
              player.cancelSaveMix?.();
            }}
          >
            Cancel export
          </button>
        )}
        <button type="button" className="btn" onClick={close} disabled={working}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** What the dialog says once the mix is saved. */
function savedLines(outcome: { path: string; seconds: number; bytes: number; gain: number }): string[] {
  const lines = [`Saved ${outcome.path}`, `${formatTime(outcome.seconds)} long, ${formatBytes(outcome.bytes)}.`];
  const down = attenuationDb(outcome.gain);
  if (down) lines.push(`The mix peaked above full scale, so the 16-bit file was turned down by ${down} to avoid clipping.`);
  return lines;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
