import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { cancelRun, engineModels, engineStatus, inTauri, linkFromShortcut, resolveLink, setEngineCommand, setEngineModel, startRun } from "./api";
import type { EngineStatus, RunMessage } from "./contract";
import { toAppError } from "./contract";
import { baseName } from "./describe";
import { errorMessage } from "./errors";
import { linkFromText } from "./links";
import { chosenUpload, initialLinkState, linkReducer } from "./linkState";
import { shortcutFor } from "./mixer/shortcuts";
import { initialState, reducer } from "./state";
import { usePlayer } from "./usePlayer";
import { DescriptionPanel } from "./components/DescriptionPanel";
import { ExportPanel } from "./components/ExportPanel";
import { Mixer } from "./components/Mixer";
import { Icon } from "./components/Icon";
import { LoadingPanel, ProgressPanel } from "./components/ProgressPanel";
import { ACCEPTED_EXTENSIONS, DropZone, ErrorPanel, SettingsPanel, type ModelsState } from "./components/Panels";
import { LinkCard, LinkField } from "./components/LinkPanel";
import { Modal } from "./components/Modal";

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [models, setModels] = useState<ModelsState>({ status: "idle" });
  const [dragging, setDragging] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [link, linkDispatch] = useReducer(linkReducer, initialLinkState);
  // The link field over the mixer: a dialog, so a paste never throws away the loaded track.
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  // Focus the card's main button when a lookup started from the keyboard or a paste ends.
  const [focusCard, setFocusCard] = useState(false);
  const lookupSeq = useRef(0);
  const player = usePlayer(state, dispatch);
  const playerRef = useRef(player);
  playerRef.current = player;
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

  const stateRef = useRef(state);
  stateRef.current = state;
  const linkRef = useRef(link);
  linkRef.current = link;

  const busy = state.phase === "running" || state.phase === "loading_audio";
  const busyRef = useRef(busy);
  busyRef.current = busy;

  /** Run the engine on a file path or a link (`label` names a link's run). */
  const processInput = useCallback(async (input: string, opts: { label?: string | null; isLink?: boolean } = {}) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setCancelling(false);
    setLinkDialogOpen(false);
    dispatch({ type: "run_requested", inputPath: input, label: opts.label ?? null, isLink: opts.isLink ?? false });
    const onMessage = (m: RunMessage) => {
      if (m.kind === "started") dispatch({ type: "run_started", runDir: m.run_dir });
      else if (m.kind === "engine") dispatch({ type: "engine_event", event: m.event });
      else dispatch({ type: "stderr", line: m.line });
    };
    try {
      const outcome = await startRun(input, onMessage, opts.isLink ? opts.label : null);
      dispatch({ type: "run_succeeded", outcome });
    } catch (err) {
      dispatch({ type: "run_failed", error: toAppError(err) });
    } finally {
      setCancelling(false);
    }
  }, []);
  const processFile = useCallback((path: string) => processInput(path), [processInput]);

  // ---------- links ----------

  /** Ask the engine what a link would fetch. Text that holds no link fails at once, plainly. */
  const lookUp = useCallback(
    (text: string, opts: { fromCollection?: boolean; focus?: boolean } = {}) => {
      if (!tauri) return;
      const url = linkFromText(text);
      const seq = ++lookupSeq.current;
      linkDispatch({ type: "lookup_started", url: url ?? text.trim(), seq, fromCollection: opts.fromCollection });
      setFocusCard(opts.focus ?? true);
      if (!url) {
        linkDispatch({
          type: "lookup_failed",
          seq,
          error: { kind: "invalid_input", message: "Not a usable link: it should start with https://.", reason: "unsupported" },
        });
        return;
      }
      resolveLink(url).then(
        (resolved) => linkDispatch({ type: "lookup_done", seq, resolved }),
        (err) => linkDispatch({ type: "lookup_failed", seq, error: toAppError(err) }),
      );
    },
    [tauri],
  );

  /** A link arrived by paste, drop or shortcut file: show it where the user is. */
  const openLink = useCallback(
    (url: string) => {
      if (busyRef.current) return;
      if (stateRef.current.phase === "ready") setLinkDialogOpen(true);
      else if (stateRef.current.phase === "error") dispatch({ type: "reset" });
      lookUp(url);
    },
    [lookUp],
  );

  const startLink = useCallback(() => {
    const upload = chosenUpload(linkRef.current);
    if (upload) void processInput(upload.url, { label: upload.title, isLink: true });
  }, [processInput]);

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
          const path = p.paths[0];
          if (!path) return;
          // A dropped Internet shortcut (.url from a browser, .webloc on macOS) is a link.
          if (/\.(url|webloc)$/i.test(path)) {
            linkFromShortcut(path).then((url) => (url ? openLink(url) : void processFile(path)), () => void processFile(path));
          } else void processFile(path);
        }
      });
    } catch (err) {
      console.warn("drag and drop unavailable:", err);
      return;
    }
    return () => {
      void unlisten.then((f) => f());
    };
  }, [tauri, processFile, openLink]);

  // Ctrl+V anywhere: a link in the clipboard is looked up at once. Pasting into another field
  // (Settings) is left alone; pasting into the link field replaces its text and looks it up.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const field = target?.closest("input, textarea, select, [contenteditable='true']");
      if (field && field.id !== "link-input") return;
      if (settingsOpen || exportOpen) return;
      const url = linkFromText(e.clipboardData?.getData("text/plain") ?? "");
      if (!url) return;
      e.preventDefault();
      openLink(url);
    };
    // A link dragged from a browser, where the webview delivers it as text (the browser preview).
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("text/uri-list")) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      const url = linkFromText(e.dataTransfer?.getData("text/uri-list")?.split(/\r?\n/).find((l) => l && !l.startsWith("#")) ?? "");
      if (!url) return;
      e.preventDefault();
      openLink(url);
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [openLink, settingsOpen, exportOpen]);

  // Mixer keyboard shortcuts (the rules are in mixer/shortcuts.ts). Off while a dialog is open.
  const dialogOpen = settingsOpen || exportOpen || linkDialogOpen;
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
        shiftKey: e.shiftKey,
        target: e.target instanceof HTMLElement ? e.target : null,
      });
      if (!shortcut) return;
      e.preventDefault();
      switch (shortcut) {
        case "toggle_play":
          return player.toggle();
        case "mute":
        case "solo":
          return dispatch({ type: "toggle_focused", what: shortcut });
        case "row_up":
        case "row_down":
          return dispatch({ type: "focus_step", delta: shortcut === "row_up" ? -1 : 1 });
        case "extend_up":
        case "extend_down":
          return dispatch({ type: "focus_step", delta: shortcut === "extend_up" ? -1 : 1, extend: true });
        case "select":
          return dispatch({ type: "select_focused" });
        case "select_all":
          return dispatch({ type: "select_all" });
        case "select_none":
          return dispatch({ type: "select_none" });
        case "loop_a":
        case "loop_b":
          return dispatch({
            type: "set_loop_point",
            which: shortcut === "loop_a" ? "a" : "b",
            time: playerRef.current.position,
            duration: playerRef.current.duration,
          });
        case "toggle_loop":
          return dispatch({ type: "toggle_loop" });
      }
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
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as Record<string, unknown>).__musicEncoderTest = {
      processFile: (path: string) => processFile(path),
      lookUp: (text: string) => openLink(text),
      link: () => linkRef.current,
      chooseMatch: (url: string) => linkDispatch({ type: "choose", url }),
      startLink: () => startLink(),
      state: () => stateRef.current,
      player: () => {
        const { peaks, ...rest } = playerRef.current;
        return { ...rest, peakCounts: Object.fromEntries(Object.entries(peaks).map(([k, v]) => [k, v.length])) };
      },
      dispatch,
      reloadModels: () => loadModels(true),
    };
  }, [processFile, loadModels, openLink, startLink]);

  const linkField = (label?: string) => (
    <LinkField
      link={link}
      label={label}
      disabled={!tauri}
      onText={(text) => linkDispatch({ type: "text", text })}
      onSubmit={(text) => lookUp(text)}
      onClear={() => linkDispatch({ type: "clear" })}
    />
  );
  const linkCard = (visible: boolean) =>
    visible ? (
      <LinkCard
        link={link}
        autoFocus={focusCard}
        onChoose={(url) => linkDispatch({ type: "choose", url })}
        onStart={startLink}
        onPickTrack={(url) => lookUp(url, { fromCollection: true })}
        onBackToCollection={() => linkDispatch({ type: "back_to_collection" })}
        onClear={() => linkDispatch({ type: "clear" })}
      />
    ) : null;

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
          {state.inputPath && (
            <span className="current-file" title={state.inputPath}>
              {state.inputLabel ?? baseName(state.inputPath)}
            </span>
          )}
          <div className="topbar-actions">
            {(state.phase === "ready" || state.phase === "error") && (
              <>
                <button type="button" className="btn btn-sm" onClick={newFile}>
                  <Icon name="folder" size={18} />
                  Open another file
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setLinkDialogOpen(true)} disabled={!tauri}>
                  <Icon name="link" size={18} />
                  Open a link
                </button>
              </>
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
          <DropZone
            onChoose={choose}
            dragging={dragging}
            status={status}
            onOpenSettings={() => setSettingsOpen(true)}
            linkField={linkField()}
            linkCard={linkCard(!linkDialogOpen)}
          />
        )}

        {state.phase === "running" && (
          <ProgressPanel
            inputPath={state.inputPath}
            inputLabel={state.inputLabel}
            isLink={state.inputIsLink}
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
            <Mixer
              stems={state.result.stems}
              mixer={state.mixer}
              player={player}
              dispatch={dispatch}
              onExport={() => setExportOpen(true)}
              tempoBpm={state.result.description.tempo_bpm}
            />
          </div>
        )}

        {state.phase === "error" && state.error && (
          <ErrorPanel
            error={state.error}
            onRetry={state.inputPath ? () => processInput(state.inputPath!, { label: state.inputLabel, isLink: state.inputIsLink }) : null}
            onNewFile={newFile}
            onOpenSettings={() => setSettingsOpen(true)}
            onBackToLink={state.inputIsLink && link.lookup.status !== "empty" ? () => dispatch({ type: "reset" }) : null}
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

      {linkDialogOpen && (
        <Modal titleId="link-dialog-title" closeLabel="Close" className="link-dialog" onClose={() => setLinkDialogOpen(false)}>
          <h2 id="link-dialog-title">Open a link</h2>
          <p className="hint">The track in the mixer stays until the new one starts.</p>
          {linkField("Link")}
          {linkCard(true)}
        </Modal>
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
