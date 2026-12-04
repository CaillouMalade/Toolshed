import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { cancelRun, engineStatus, inTauri, setEngineCommand, startRun } from "./api";
import type { EngineStatus, RunMessage } from "./contract";
import { toAppError } from "./contract";
import { baseName } from "./describe";
import { initialState, reducer } from "./state";
import { usePlayer } from "./usePlayer";
import { DescriptionPanel } from "./components/DescriptionPanel";
import { Mixer } from "./components/Mixer";
import { ProgressPanel } from "./components/ProgressPanel";
import { ACCEPTED_EXTENSIONS, DropZone, ErrorPanel, SettingsPanel } from "./components/Panels";

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const player = usePlayer(state, dispatch);
  const tauri = inTauri();

  const refreshStatus = useCallback(() => {
    if (!tauri) return;
    engineStatus().then(setStatus, (e) => console.error("engine_status failed", e));
  }, [tauri]);
  useEffect(refreshStatus, [refreshStatus]);

  const busy = state.phase === "running" || state.phase === "loading_audio";
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const processFile = useCallback(async (path: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setCancelling(false);
    dispatch({ type: "run_requested", inputPath: path });
    const onMessage = (m: RunMessage) => {
      if (m.kind === "started") dispatch({ type: "run_started", runDir: m.run_dir });
      else if (m.kind === "engine") dispatch({ type: "engine_event", event: m.event });
      else dispatch({ type: "stderr", line: m.line });
    };
    try {
      const outcome = await startRun(path, onMessage);
      dispatch({ type: "run_succeeded", outcome });
    } catch (err) {
      dispatch({ type: "run_failed", error: toAppError(err) });
    } finally {
      setCancelling(false);
    }
  }, []);

  const choose = useCallback(async () => {
    if (!tauri || busyRef.current) return;
    const picked = await open({
      multiple: false,
      directory: false,
      title: "Choose a video or audio file",
      filters: [
        { name: "Video or audio", extensions: ACCEPTED_EXTENSIONS },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (typeof picked === "string") void processFile(picked);
  }, [tauri, processFile]);

  const cancel = useCallback(() => {
    setCancelling(true);
    cancelRun().catch((e) => console.error("cancel failed", e));
  }, []);

  // OS drag and drop (Tauri gives real file paths; HTML5 drop events do not).
  useEffect(() => {
    if (!tauri) return;
    let unlisten: Promise<() => void>;
    try {
      unlisten = getCurrentWebview().onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") setDragging(!busyRef.current);
        else if (p.type === "leave") setDragging(false);
        else if (p.type === "drop") {
          setDragging(false);
          if (p.paths.length > 0) void processFile(p.paths[0]);
        }
      });
    } catch (err) {
      console.warn("drag and drop unavailable:", err);
      return;
    }
    return () => {
      void unlisten.then((f) => f());
    };
  }, [tauri, processFile]);

  // Space bar = play/pause (unless typing in a text field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || state.phase !== "ready") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" && (t as HTMLInputElement).type === "text")) return;
      e.preventDefault();
      player.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.phase, player.toggle]);

  // Test hook for automated end-to-end checks in development builds only:
  // lets a script start a run on a known file and read the UI state.
  const stateRef = useRef(state);
  stateRef.current = state;
  const playerRef = useRef(player);
  playerRef.current = player;
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as Record<string, unknown>).__musicEncoderTest = {
      processFile: (path: string) => processFile(path),
      state: () => stateRef.current,
      player: () => {
        const { peaks, ...rest } = playerRef.current;
        return { ...rest, peakCounts: Object.fromEntries(Object.entries(peaks).map(([k, v]) => [k, v.length])) };
      },
      dispatch,
    };
  }, [processFile]);

  const newFile = () => {
    dispatch({ type: "reset" });
    void choose();
  };

  return (
    <div className={`app${dragging ? " app-dragging" : ""}`}>
      <header className="topbar">
        <h1>Music Encoder</h1>
        {state.inputPath && <span className="current-file" title={state.inputPath}>{baseName(state.inputPath)}</span>}
        <div className="topbar-actions">
          {(state.phase === "ready" || state.phase === "error") && (
            <button className="btn" onClick={newFile}>
              Open another file
            </button>
          )}
          <button className="btn" onClick={() => { refreshStatus(); setSettingsOpen(true); }} disabled={!tauri}>
            Settings
          </button>
        </div>
      </header>

      <main>
        {!tauri && (
          <p className="warn panel">
            Running in a plain browser: file processing needs the desktop app (<code>npm run tauri dev</code>).
          </p>
        )}
        {state.warnings.map((w) => (
          <p key={w} className="warn panel">
            {w}
          </p>
        ))}

        {state.phase === "idle" && (
          <DropZone onChoose={choose} dragging={dragging} status={status} onOpenSettings={() => setSettingsOpen(true)} />
        )}

        {state.phase === "running" && (
          <ProgressPanel
            inputPath={state.inputPath}
            progress={state.progress}
            onCancel={cancel}
            cancelling={cancelling}
            stderrTail={state.stderrTail}
          />
        )}

        {state.phase === "loading_audio" && state.result && (
          <section className="panel progress-panel" aria-live="polite">
            <h2>Loading the parts into the mixer</h2>
            <p className="muted">
              Decoded {player.loaded} of {state.result.stems.length} stems...
            </p>
          </section>
        )}

        {state.phase === "ready" && state.result && (
          <div className="results">
            <DescriptionPanel result={state.result} />
            <Mixer stems={state.result.stems} mixer={state.mixer} player={player} dispatch={dispatch} />
          </div>
        )}

        {state.phase === "error" && state.error && (
          <ErrorPanel
            error={state.error}
            onRetry={state.inputPath ? () => processFile(state.inputPath!) : null}
            onNewFile={newFile}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
      </main>

      {dragging && state.phase !== "idle" && (
        <div className="drop-overlay" aria-hidden>
          Drop to process this file
        </div>
      )}

      {settingsOpen && (
        <SettingsPanel
          status={status}
          onClose={() => setSettingsOpen(false)}
          onSave={async (command, extraArgs) => {
            setStatus(await setEngineCommand(command, extraArgs));
          }}
        />
      )}
    </div>
  );
}
