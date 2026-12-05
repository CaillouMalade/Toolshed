import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { cancelRun, engineModels, engineStatus, inTauri, setEngineCommand, setEngineModel, startRun } from "./api";
import type { EngineStatus, RunMessage } from "./contract";
import { toAppError } from "./contract";
import { baseName } from "./describe";
import { errorMessage } from "./errors";
import { shortcutFor } from "./mixer/shortcuts";
import { initialState, reducer } from "./state";
import { usePlayer } from "./usePlayer";
import { DescriptionPanel } from "./components/DescriptionPanel";
import { ExportPanel } from "./components/ExportPanel";
import { Mixer } from "./components/Mixer";
import { Icon } from "./components/Icon";
import { LoadingPanel, ProgressPanel } from "./components/ProgressPanel";
import { ACCEPTED_EXTENSIONS, DropZone, ErrorPanel, SettingsPanel, type ModelsState } from "./components/Panels";

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [models, setModels] = useState<ModelsState>({ status: "idle" });
  const [dragging, setDragging] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const player = usePlayer(state, dispatch);
  const tauri = inTauri();

  const refreshStatus = useCallback(() => {
    if (!tauri) return;
    engineStatus().then(setStatus, (e) => console.error("engine_status failed", e));
  }, [tauri]);
  useEffect(refreshStatus, [refreshStatus]);

  // The engine's model list. Asked once per engine command (it takes a few
  // seconds: the engine has to start Python), when Settings is first opened.
  const modelsFor = useRef<string | null>(null);
  // `found` is part of the key: an engine installed after a failed lookup is asked again.
  const commandKey = status ? [String(status.found), ...status.command].join("\u0000") : null;
  const loadModels = useCallback(
    (force = false) => {
      if (!tauri || commandKey === null) return;
      if (!force && modelsFor.current === commandKey) return;
      modelsFor.current = commandKey;
      if (status && !status.found) {
        setModels({ status: "error", message: "The engine was not found, so its models cannot be listed." });
        return;
      }
      setModels({ status: "loading" });
      engineModels().then(
        (list) => modelsFor.current === commandKey && setModels({ status: "ready", list }),
        (e) => modelsFor.current === commandKey && setModels({ status: "error", message: errorMessage(e) }),
      );
    },
    [tauri, commandKey, status],
  );
  useEffect(() => {
    if (settingsOpen) loadModels();
  }, [settingsOpen, loadModels]);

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

  // Mixer keyboard shortcuts (the rules are in mixer/shortcuts.ts). Off while a dialog is open.
  const dialogOpen = settingsOpen || exportOpen;
  useEffect(() => {
    if (state.phase !== "ready" || dialogOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const shortcut = shortcutFor({
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        repeat: e.repeat,
        target: e.target instanceof HTMLElement ? e.target : null,
      });
      if (!shortcut) return;
      e.preventDefault();
      if (shortcut === "toggle_play") player.toggle();
      else if (shortcut === "mute" || shortcut === "solo") dispatch({ type: "toggle_focused", what: shortcut });
      else dispatch({ type: "focus_step", delta: shortcut === "row_up" ? -1 : 1 });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.phase, dialogOpen, player.toggle]);

  // The export dialog belongs to the loaded track: close it when the track goes away.
  useEffect(() => {
    if (state.phase !== "ready") setExportOpen(false);
  }, [state.phase]);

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
      reloadModels: () => loadModels(true),
    };
  }, [processFile, loadModels]);

  // The current track stays until a file is really picked (starting a run resets the state):
  // closing the file dialog must not throw away the track being listened to.
  const newFile = () => void choose();

  return (
    <div className={`app${dragging ? " app-dragging" : ""}`}>
      <header className="topbar">
        <div className="topbar-inner">
          <h1 className="brand">
            <span className="brand-dot" aria-hidden />
            Music Encoder
          </h1>
          {state.inputPath && <span className="current-file" title={state.inputPath}>{baseName(state.inputPath)}</span>}
          <div className="topbar-actions">
            {(state.phase === "ready" || state.phase === "error") && (
              <button type="button" className="btn btn-sm" onClick={newFile}>
                <Icon name="folder" size={18} />
                Open another file
              </button>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => { refreshStatus(); setSettingsOpen(true); }} disabled={!tauri}>
              <Icon name="settings" size={18} />
              Settings
            </button>
          </div>
        </div>
        <hr className="divider" />
      </header>

      <main>
        {!tauri && (
          <div className="sketch alert alert-warning">
            <Icon name="warning" />
            <p>
              Running in a plain browser: file processing needs the desktop app (<code>npm run tauri dev</code>).
            </p>
          </div>
        )}
        {state.warnings.map((w) => (
          <div key={w} className="sketch alert alert-warning" role="status">
            <Icon name="warning" />
            <p>{w}</p>
          </div>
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

        {state.phase === "loading_audio" && state.result && <LoadingPanel loaded={player.loaded} total={state.result.stems.length} />}

        {state.phase === "ready" && state.result && (
          <div className="results">
            <DescriptionPanel result={state.result} />
            <Mixer stems={state.result.stems} mixer={state.mixer} player={player} dispatch={dispatch} onExport={() => setExportOpen(true)} />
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
          <span className="drop-overlay-text">Drop to process this file</span>
        </div>
      )}

      {exportOpen && state.phase === "ready" && state.result && (
        <ExportPanel result={state.result} inputPath={state.inputPath} mixer={state.mixer} player={player} onClose={() => setExportOpen(false)} />
      )}

      {settingsOpen && (
        <SettingsPanel
          status={status}
          models={models}
          onClose={() => setSettingsOpen(false)}
          onSave={async (command, extraArgs) => {
            // A new engine command means a new model list: the effect above reloads it.
            setStatus(await setEngineCommand(command, extraArgs));
          }}
          onChooseModel={async (model) => {
            setStatus(await setEngineModel(model));
          }}
          onReloadModels={() => loadModels(true)}
        />
      )}
    </div>
  );
}
