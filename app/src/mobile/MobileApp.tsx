// Toolshed on Android: the desktop's reducer and components (the library, the progress, the
// mixer, the player bar) around the phone's native separation and playback, in one column.

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { cancelRun, libraryDelete, libraryList, libraryOpen } from "../api";
import { toAppError, type LibraryEntry, type RunMessage, type RunOutcome } from "../contract";
import { explainError } from "../errors";
import { Icon } from "../components/Icon";
import { LibraryPanel, type LibraryState } from "../components/Library";
import { LogoMark } from "../components/Logo";
import { Mixer } from "../components/Mixer";
import { PlayerBar } from "../components/PlayerBar";
import { LoadingPanel, ProgressBar, ProgressPanel } from "../components/ProgressPanel";
import { downloadSize } from "../components/Panels";
import { initialState, reducer } from "../state";
import { androidBridge, onAndroidEvent } from "./android";
import { modelCheck, modelStatus, resumable, resumeRun, startRun, type ModelStatus, type Resumable } from "./nativeApi";
import { useNativePlayer } from "./useNativePlayer";
import "./mobile.css";

type ModelState =
  | { status: "checking" }
  | { status: "ready" }
  | { status: "missing"; info: ModelStatus }
  | { status: "downloading"; info: ModelStatus; done: number }
  | { status: "verifying"; info: ModelStatus }
  | { status: "failed"; info: ModelStatus; message: string };

function message(err: unknown): string {
  return toAppError(err).message;
}

export function MobileApp() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [library, setLibrary] = useState<LibraryState>({ status: "loading" });
  const [libraryProblem, setLibraryProblem] = useState<string | null>(null);
  const [model, setModel] = useState<ModelState>({ status: "checking" });
  const [resumes, setResumes] = useState<Resumable[]>([]);
  const [arriving, setArriving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  /** A file that came while the model was missing: separated once it is in. */
  const [waiting, setWaiting] = useState<{ path: string; name: string } | null>(null);
  const player = useNativePlayer(state, dispatch, state.inputLabel ?? "");

  const refreshLibrary = useCallback(() => {
    libraryList().then(
      (l) => setLibrary({ status: "ready", library: l }),
      (e) => setLibrary({ status: "error", message: message(e) }),
    );
    resumable().then(setResumes, () => setResumes([]));
  }, []);
  useEffect(refreshLibrary, [refreshLibrary]);

  const refreshModel = useCallback(() => {
    modelStatus().then(
      (info) => setModel(info.ready ? { status: "ready" } : { status: "missing", info }),
      (e) => setNotice(message(e)),
    );
  }, []);
  useEffect(refreshModel, [refreshModel]);

  const busy = state.phase === "running" || state.phase === "loading_audio";
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const onMessage = useCallback((m: RunMessage) => {
    if (m.kind === "started") dispatch({ type: "run_started", runDir: m.run_dir });
    else if (m.kind === "engine") dispatch({ type: "engine_event", event: m.event });
  }, []);

  const run = useCallback(
    async (label: string, inputPath: string, work: () => Promise<RunOutcome>) => {
      setNotice(null);
      dispatch({ type: "run_requested", inputPath, label });
      androidBridge()?.separationStarted(label);
      try {
        dispatch({ type: "run_succeeded", outcome: await work() });
      } catch (err) {
        dispatch({ type: "run_failed", error: toAppError(err) });
      } finally {
        setCancelling(false);
        refreshLibrary();
      }
    },
    [refreshLibrary],
  );

  const separate = useCallback(
    (file: { path: string; name: string }) => run(file.name, file.path, () => startRun(file.path, file.name, onMessage)),
    [run, onMessage],
  );

  // Files from the picker and the share sheet.
  const modelRef = useRef(model);
  modelRef.current = model;
  useEffect(
    () =>
      onAndroidEvent((ev) => {
        switch (ev.type) {
          case "file_arriving":
            setArriving(true);
            break;
          case "pick_cancelled":
            setArriving(false);
            break;
          case "file_failed":
            setArriving(false);
            setNotice(`That file could not be read: ${ev.message}`);
            break;
          case "file":
            setArriving(false);
            if (busyRef.current) setNotice("One song at a time: share it again when this one is done.");
            else if (modelRef.current.status !== "ready") setWaiting({ path: ev.path, name: ev.name });
            else void separate(ev);
            break;
          case "download":
            setModel((m) => (m.status === "downloading" ? { ...m, done: ev.done } : m));
            break;
          case "download_done": {
            const m = modelRef.current;
            if (m.status !== "downloading") break;
            setModel({ status: "verifying", info: m.info });
            modelCheck().then(
              () => setModel({ status: "ready" }),
              (e) => setModel({ status: "failed", info: m.info, message: message(e) }),
            );
            break;
          }
          case "download_failed":
            setModel((m) => (m.status === "downloading" ? { status: "failed", info: m.info, message: ev.message } : m));
            break;
        }
      }),
    [separate],
  );

  // The model is in: the file that was waiting for it goes now.
  useEffect(() => {
    if (model.status !== "ready" || !waiting || busy) return;
    const file = waiting;
    setWaiting(null);
    void separate(file);
  }, [model.status, waiting, busy, separate]);

  const download = () => {
    if (model.status !== "missing" && model.status !== "failed") return;
    const info = model.info;
    setModel({ status: "downloading", info, done: 0 });
    androidBridge()?.downloadModel(info.url, info.download_path, info.size);
  };

  const openEntry = useCallback(
    async (entry: LibraryEntry) => {
      if (busyRef.current) return;
      setLibraryProblem(null);
      try {
        const outcome = await libraryOpen(entry.id);
        dispatch({ type: "library_opened", outcome, entry, inputPath: entry.input, label: entry.title });
      } catch (err) {
        setLibraryProblem(`“${entry.title}” could not be opened: ${message(err)}`);
        refreshLibrary();
      }
    },
    [refreshLibrary],
  );

  const deleteRuns = useCallback(
    async (ids: string[]) => {
      try {
        for (const id of ids) await libraryDelete(id);
      } finally {
        refreshLibrary();
      }
      if (state.phase === "ready" && state.runDir && ids.some((id) => state.runDir!.endsWith(id))) dispatch({ type: "reset" });
    },
    [refreshLibrary, state.phase, state.runDir],
  );

  const cancel = () => {
    setCancelling(true);
    void cancelRun();
  };

  const pick = () => androidBridge()?.pickFile();

  const libraryPanel = (
    <div className="sketch card library-card">
      <LibraryPanel
        state={library}
        filter=""
        openRunDir={state.phase === "ready" ? state.runDir : null}
        onOpen={(e) => void openEntry(e)}
        onDelete={deleteRuns}
        problem={libraryProblem}
      />
    </div>
  );

  const modelCard = model.status !== "ready" && model.status !== "checking" && (
    <section className="sketch card model-card" aria-labelledby="model-title">
      <h2 id="model-title">The separation model</h2>
      <p>
        HT Demucs 6 separates drums, bass, vocals, guitar, piano and the rest on this phone. It downloads about {downloadSize(model.info.size / 1e6)} first (once), from Hugging
        Face, checked against a checksum fixed in this version of the app.
      </p>
      {model.status === "downloading" || model.status === "verifying" ? (
        <div className="progress-row">
          <ProgressBar fraction={model.status === "downloading" ? model.done / model.info.size : 1} label="Download" />
          <span className="progress-pct">{model.status === "downloading" ? `${Math.round((100 * model.done) / model.info.size)}%` : "Checking"}</span>
        </div>
      ) : (
        <>
          {model.status === "failed" && (
            <p className="model-failed" role="alert">
              {model.message}
            </p>
          )}
          <button type="button" className="btn btn-primary" onClick={download}>
            {model.status === "failed" ? "Try again" : "Download"}
          </button>
        </>
      )}
    </section>
  );

  const ready = state.phase === "ready" && state.result;
  return (
    <div className={`app mobile-app${ready ? " app-with-player" : ""}`}>
      <header className="topbar">
        <div className="topbar-inner">
          <h1 className="brand">
            <LogoMark size={30} />
            Toolshed
          </h1>
          {(state.phase === "ready" || state.phase === "error") && (
            <button type="button" className="btn btn-sm btn-ghost mobile-back" onClick={() => dispatch({ type: "reset" })}>
              <Icon name="folder" size={18} />
              Library
            </button>
          )}
        </div>
        <hr className="divider" />
      </header>

      <main className="mobile-main">
        {notice && (
          <div className="sketch alert alert-warning" role="alert">
            <Icon name="warning" />
            <p>{notice}</p>
          </div>
        )}

        {state.phase === "idle" && (
          <div className="mobile-start">
            <div className="mobile-start-side">
              {modelCard}
              <section className="sketch card add-card" aria-label="Add a song">
                <button type="button" className="btn btn-primary btn-lg" onClick={pick} disabled={arriving}>
                  <Icon name="plus" size={20} />
                  {arriving ? "Opening…" : waiting ? `Waiting for the model: ${waiting.name}` : "Choose a song"}
                </button>
              </section>
              {resumes.map((r) => (
                <section key={r.id} className="sketch card resume-card" aria-label={`${r.title}, stopped half way`}>
                  <p>
                    <strong>{r.title}</strong> stopped half way.
                  </p>
                  <button type="button" className="btn btn-sm" disabled={model.status !== "ready"} onClick={() => void run(r.title, r.id, () => resumeRun(r.id, onMessage))}>
                    Carry on
                  </button>
                </section>
              ))}
            </div>
            {libraryPanel}
          </div>
        )}

        {state.phase === "running" && (
          <ProgressPanel inputPath={state.inputPath} inputLabel={state.inputLabel} progress={state.progress} onCancel={cancel} cancelling={cancelling} />
        )}

        {state.phase === "loading_audio" && state.result && <LoadingPanel loaded={0} total={state.result.stems.length} />}

        {ready && (
          <div className="mobile-track">
            <div className="mobile-track-main">
              <h2 className="mobile-title">{state.inputLabel}</h2>
              <Mixer stems={state.result!.stems} mixer={state.mixer} player={player} dispatch={dispatch} fix={null} />
              <label className="check keep-pitch mobile-keep-pitch">
                <input type="checkbox" checked={state.mixer.keepPitch} onChange={(e) => dispatch({ type: "set_keep_pitch", keepPitch: e.target.checked })} />
                Keep pitch
              </label>
            </div>
          </div>
        )}

        {state.phase === "error" && state.error && (
          <section className="sketch card alert-danger error-panel" aria-labelledby="error-title">
            <h2 id="error-title">{explainError(state.error).title}</h2>
            <p>{state.error.message}</p>
            <div className="actions">
              <button type="button" className="btn btn-primary" onClick={pick}>
                Choose another song
              </button>
            </div>
          </section>
        )}
      </main>

      {ready && <PlayerBar player={player} mixer={state.mixer} dispatch={dispatch} />}
    </div>
  );
}
