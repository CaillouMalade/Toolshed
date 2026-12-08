//! Toolshed on Android (docs/mobile/MOBILE-PLAN.md): the same library and result.json as the
//! desktop, with the separation done in process by toolshed-sep (HT Demucs 6 through ONNX
//! Runtime on the processor) and the playback by toolshed-player (six FLAC parts in one audio
//! callback). The desktop's engine process, setup and exports are not part of the phone app.
//!
//! The Kotlin side (gen/android) picks and receives files, downloads the model's weights, and
//! keeps the process in the foreground while a separation runs or a track plays; it reaches
//! the run and the player through the JNI functions in `jni.rs`.

mod jni;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use toolshed_player::Player;
use toolshed_sep::chunks::{can_resume, Hooks};
use toolshed_sep::model::{ModelFiles, OnnxDemucs, WindowModel};
use toolshed_sep::pipeline::{process, ModelReport, RESULT_FILE, WORK_DIR};
use toolshed_sep::weights::{verify_download, Manifest};
use toolshed_sep::SepError;

use crate::contract::{EngineEvent, EventKind};
use crate::error::{AppError, ErrorKind};
use crate::runner::RunMessage;
use crate::{config, library, RunOutcome};

/// The network without its weights (sep/export/export_graph.py writes it to gen/model).
const GRAPH: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/model/htdemucs_6s.graph.onnx"));
/// Where the weights come from and where each tensor goes (same script).
const MANIFEST: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/model/htdemucs_6s.manifest.json"));
const GRAPH_FILE: &str = "htdemucs_6s.graph.onnx";
/// ONNX Runtime from its Android package, loaded by name from the app's libraries.
const RUNTIME: &str = "libonnxruntime.so";
/// The input is moved into its run folder under this name (plus its extension), so a run the
/// system stopped can carry on, and removed when the parts are written.
const INPUT_STEM: &str = "input";
/// ONNX Runtime's threads: the phone's big cores, leaving the rest to the system.
const MAX_THREADS: usize = 4;

// ---------- state shared with the Kotlin side ----------

/// The separation in progress: its cancel flag and its percent, for the notification.
struct ActiveRun {
    cancel: Arc<AtomicBool>,
    dir: PathBuf,
}

static RUN: Mutex<Option<ActiveRun>> = Mutex::new(None);
/// Percent of the run in progress (0..100), -1 when none runs: read by the notification.
static RUN_PERCENT: AtomicI32 = AtomicI32::new(-1);
/// How the last separation ended: 0 none yet, 1 finished, 2 failed or stopped.
static LAST_OUTCOME: AtomicI32 = AtomicI32::new(0);
/// PowerManager.getThermalHeadroom from the notification's poll, as f32 bits (0 = cool).
static THERMAL: AtomicU32 = AtomicU32::new(0);

/// The track open in the player.
struct OpenTrack {
    player: Player,
    names: Vec<String>,
    run_dir: PathBuf,
}

static PLAYER: Mutex<Option<OpenTrack>> = Mutex::new(None);

fn lock<T>(m: &'static Mutex<T>) -> MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------- folders ----------

fn app_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::new(ErrorKind::Io, format!("no app data folder: {e}")))
}

fn runs_root(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(app_dir(app)?.join("runs"))
}

fn model_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(app_dir(app)?.join("model"))
}

fn manifest() -> Manifest {
    Manifest::parse(MANIFEST).expect("the embedded manifest is valid")
}

fn sep_error(e: SepError) -> AppError {
    if e.kind == "cancelled" {
        return AppError::new(ErrorKind::Cancelled, "Stopped");
    }
    AppError::new(ErrorKind::EngineFailed, e.message).with_engine_error_type(Some(e.kind.to_string()))
}

// ---------- the model ----------

#[derive(Serialize)]
struct ModelStatus {
    /// The weights are downloaded and checked.
    ready: bool,
    url: String,
    /// Where the download goes; `mobile_model_check` checks it and moves it in place.
    download_path: String,
    size: u64,
}

fn weights_path(app: &AppHandle, m: &Manifest) -> Result<PathBuf, AppError> {
    Ok(model_dir(app)?.join(&m.download.file))
}

#[tauri::command]
fn mobile_model_status(app: AppHandle) -> Result<ModelStatus, AppError> {
    let m = manifest();
    let path = weights_path(&app, &m)?;
    std::fs::create_dir_all(model_dir(&app)?).map_err(|e| AppError::io("creating the model folder", e))?;
    let ready = std::fs::metadata(&path).is_ok_and(|md| md.len() == m.download.size);
    Ok(ModelStatus {
        ready,
        url: m.download.url.clone(),
        download_path: part_path(&path).to_string_lossy().into_owned(),
        size: m.download.size,
    })
}

fn part_path(path: &Path) -> PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".part");
    PathBuf::from(p)
}

/// Check the finished download against its pinned size and SHA-256, then put it in place. A
/// file that does not match is deleted.
#[tauri::command(async)]
fn mobile_model_check(app: AppHandle) -> Result<bool, AppError> {
    let m = manifest();
    let path = weights_path(&app, &m)?;
    let part = part_path(&path);
    if let Err(e) = verify_download(&part, &m) {
        let _ = std::fs::remove_file(&part);
        return Err(AppError::new(ErrorKind::SetupFailed, format!("The download is damaged: {}", e.message)));
    }
    std::fs::rename(&part, &path).map_err(|e| AppError::io("saving the model", e))?;
    Ok(true)
}

/// The graph on disk for ONNX Runtime, rewritten when the app brings a different one.
fn graph_file(app: &AppHandle) -> Result<PathBuf, AppError> {
    let path = model_dir(app)?.join(GRAPH_FILE);
    let same = std::fs::metadata(&path).is_ok_and(|md| md.len() == GRAPH.len() as u64)
        && std::fs::read(&path).is_ok_and(|b| b == GRAPH);
    if !same {
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, GRAPH).map_err(|e| AppError::io("writing the network", e))?;
        std::fs::rename(&tmp, &path).map_err(|e| AppError::io("writing the network", e))?;
    }
    Ok(path)
}

fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, MAX_THREADS)
}

// ---------- separating ----------

/// Between windows: a phone near its thermal limit rests, rather than being throttled hard.
fn pace() {
    let headroom = f32::from_bits(THERMAL.load(Ordering::Relaxed));
    let rest = if headroom >= 1.0 {
        5.0
    } else if headroom >= 0.9 {
        2.0
    } else {
        0.0
    };
    if rest > 0.0 {
        std::thread::sleep(Duration::from_secs_f32(rest));
    }
}

fn to_engine_event(e: &toolshed_sep::Event) -> EngineEvent {
    EngineEvent {
        event: match e.event {
            "done" => EventKind::Done,
            "error" => EventKind::Error,
            _ => EventKind::Progress,
        },
        stage: e.stage.to_string(),
        percent: e.percent,
        message: e.message.clone(),
        result_path: e.result_path.clone(),
        error_type: None,
        reason: None,
        duration_s: e.duration_s,
    }
}

/// The input kept in a run folder, if it is still there.
fn kept_input(run_dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(run_dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.is_file() && p.file_stem().is_some_and(|s| s == INPUT_STEM)
    })
}

/// Move (or copy) the received file into its run folder.
fn keep_input(file: &Path, run_dir: &Path) -> Result<PathBuf, AppError> {
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let dest = run_dir.join(format!("{INPUT_STEM}{ext}"));
    if std::fs::rename(file, &dest).is_err() {
        std::fs::copy(file, &dest).map_err(|e| AppError::io("keeping the file", e))?;
        let _ = std::fs::remove_file(file);
    }
    Ok(dest)
}

/// Run the separation into `run_dir` on this thread (a blocking one).
fn separate(app: &AppHandle, input: &Path, display: &str, run_dir: &Path, cancel: &AtomicBool, on_event: &Channel<RunMessage>) -> Result<RunOutcome, AppError> {
    let m = manifest();
    let weights = weights_path(app, &m)?;
    if !weights.is_file() {
        return Err(AppError::new(ErrorKind::SetupFailed, "The separation model is not downloaded yet."));
    }
    let graph = graph_file(app)?;
    let threads = threads();
    let mut load = || {
        let files = ModelFiles { runtime: Path::new(RUNTIME), graph: &graph, manifest: &m, safetensors: &weights };
        let model: Box<dyn WindowModel> = Box::new(OnnxDemucs::load(&files, threads)?);
        Ok((model, ModelReport { name: m.model.clone(), runtime: "onnxruntime".into(), threads, first_download: false }))
    };
    let progress = |_done: usize, _all: usize| {};
    let hooks = Hooks { progress: &progress, cancel, pace: &pace };
    let emit = |e: toolshed_sep::Event| {
        RUN_PERCENT.store(e.percent.round().clamp(0.0, 100.0) as i32, Ordering::Relaxed);
        let _ = on_event.send(RunMessage::Engine { event: to_engine_event(&e) });
    };
    process(input, display, run_dir, &mut load, &hooks, &emit).map_err(sep_error)?;
    let _ = std::fs::remove_file(input);
    let (dir, result) = library::open(&runs_root(app)?, &dir_id(run_dir))?;
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result })
}

fn dir_id(dir: &Path) -> String {
    dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Claim the one run slot for `dir`, run `work` on a blocking thread, release the slot.
async fn run_in(dir: PathBuf, work: impl FnOnce(&AtomicBool) -> Result<RunOutcome, AppError> + Send + 'static) -> Result<RunOutcome, AppError> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut run = lock(&RUN);
        if run.is_some() {
            return Err(AppError::new(ErrorKind::Busy, "A track is already being processed."));
        }
        *run = Some(ActiveRun { cancel: cancel.clone(), dir });
    }
    RUN_PERCENT.store(0, Ordering::Relaxed);
    let outcome = tauri::async_runtime::spawn_blocking(move || work(&cancel)).await;
    let outcome = outcome.unwrap_or_else(|e| Err(AppError::new(ErrorKind::EngineFailed, format!("The separation stopped unexpectedly: {e}"))));
    LAST_OUTCOME.store(if outcome.is_ok() { 1 } else { 2 }, Ordering::Relaxed);
    *lock(&RUN) = None;
    RUN_PERCENT.store(-1, Ordering::Relaxed);
    outcome
}

/// Separate a file the Kotlin side copied into the app (picker or share sheet). `title`: the
/// file's name as the user knows it.
#[tauri::command]
async fn mobile_start_run(app: AppHandle, path: String, title: Option<String>, on_event: Channel<RunMessage>) -> Result<RunOutcome, AppError> {
    let file = PathBuf::from(&path);
    if !file.is_file() {
        return Err(AppError::new(ErrorKind::InvalidInput, "The file did not arrive. Try sharing it again."));
    }
    let name = title.clone().unwrap_or_else(|| file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());
    let root = runs_root(&app)?;
    std::fs::create_dir_all(&root).map_err(|e| AppError::io("creating the runs folder", e))?;
    let run_dir = config::new_run_dir_named(&root, &name, SystemTime::now());
    std::fs::create_dir_all(&run_dir).map_err(|e| AppError::io("creating the run folder", e))?;
    let info = library::TrackInfo { input: name.clone(), is_link: false, title: Some(name.clone()), ..Default::default() };
    let _ = library::write_track_info(&run_dir, &info);
    let input = keep_input(&file, &run_dir)?;
    let _ = on_event.send(RunMessage::Started { run_dir: run_dir.to_string_lossy().into_owned(), command: "toolshed-sep".into() });
    let dir = run_dir.clone();
    let outcome = run_in(run_dir.clone(), move |cancel| separate(&app, &input, &name, &dir, cancel, &on_event)).await;
    if outcome.as_ref().is_err_and(|e| e.kind == ErrorKind::Cancelled) {
        let _ = std::fs::remove_dir_all(&run_dir);
    }
    outcome
}

/// The runs the system stopped half way that can carry on (their input and checkpoint are there).
#[derive(Serialize)]
struct Resumable {
    id: String,
    title: String,
}

#[tauri::command(async)]
fn mobile_resumable(app: AppHandle) -> Result<Vec<Resumable>, AppError> {
    let root = runs_root(&app)?;
    let active = lock(&RUN).as_ref().map(|r| r.dir.clone());
    let mut out = vec![];
    for entry in std::fs::read_dir(&root).into_iter().flatten().flatten() {
        let dir = entry.path();
        if Some(&dir) == active.as_ref() || dir.join(RESULT_FILE).is_file() || kept_input(&dir).is_none() {
            continue;
        }
        if !can_resume(&dir.join(WORK_DIR)) {
            continue;
        }
        let title = library::read_track_info(&dir).and_then(|i| i.title).unwrap_or_else(|| dir_id(&dir));
        out.push(Resumable { id: dir_id(&dir), title });
    }
    out.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(out)
}

#[tauri::command]
async fn mobile_resume_run(app: AppHandle, id: String, on_event: Channel<RunMessage>) -> Result<RunOutcome, AppError> {
    let run_dir = library::run_dir_of(&runs_root(&app)?, &id)?;
    let input = kept_input(&run_dir).ok_or_else(|| AppError::new(ErrorKind::InvalidInput, "This track's file is gone; share it again."))?;
    let name = library::read_track_info(&run_dir).and_then(|i| i.title).unwrap_or_else(|| id.clone());
    let _ = on_event.send(RunMessage::Started { run_dir: run_dir.to_string_lossy().into_owned(), command: "toolshed-sep".into() });
    let dir = run_dir.clone();
    run_in(run_dir, move |cancel| separate(&app, &input, &name, &dir, cancel, &on_event)).await
}

#[tauri::command]
fn cancel_run() -> bool {
    match lock(&RUN).as_ref() {
        Some(run) => {
            run.cancel.store(true, Ordering::SeqCst);
            true
        }
        None => false,
    }
}

// ---------- the library (library.rs, as on the desktop) ----------

#[tauri::command(async)]
fn library_list(app: AppHandle) -> Result<library::Library, AppError> {
    let active = lock(&RUN).as_ref().map(|r| r.dir.clone());
    Ok(library::scan(&runs_root(&app)?, active.as_deref()))
}

#[tauri::command(async)]
fn library_open(app: AppHandle, id: String) -> Result<RunOutcome, AppError> {
    let (dir, result) = library::open(&runs_root(&app)?, &id)?;
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result })
}

#[tauri::command(async)]
fn library_delete(app: AppHandle, id: String) -> Result<library::Library, AppError> {
    let root = runs_root(&app)?;
    let active = lock(&RUN).as_ref().map(|r| r.dir.clone());
    let dir = library::run_dir_of(&root, &id)?;
    // The track in the player goes first: its files are open.
    {
        let mut player = lock(&PLAYER);
        if player.as_ref().is_some_and(|t| t.run_dir == dir) {
            *player = None;
        }
    }
    library::delete(&root, &id, active.as_deref())?;
    Ok(library::scan(&root, active.as_deref()))
}

/// The desktop writes these to its activity log; the phone has none yet.
#[tauri::command]
fn activity_note(_kind: String, _message: String) {}

// ---------- the player ----------

#[derive(Serialize)]
struct Opened {
    duration_s: f64,
    /// Each part's peaks over `buckets` slices of the track, in the result's order.
    peaks: HashMap<String, Vec<f32>>,
}

#[derive(Serialize)]
struct PlayerStatus {
    playing: bool,
    ended: bool,
    position_s: f64,
    duration_s: f64,
    /// The audio output stopped (a device change it could not follow).
    failed: bool,
}

/// Open a finished run's parts in the player (the one before is closed), with their peaks.
#[tauri::command(async)]
fn player_open(app: AppHandle, run_dir: String, buckets: Option<usize>) -> Result<Opened, AppError> {
    *lock(&PLAYER) = None;
    let root = runs_root(&app)?;
    let dir = library::run_dir_of(&root, &dir_id(Path::new(&run_dir)))?;
    let text = std::fs::read_to_string(dir.join(RESULT_FILE)).map_err(|e| AppError::io("reading result.json", e))?;
    let raw: serde_json::Value = serde_json::from_str(&text).map_err(|e| AppError::new(ErrorKind::BadResult, e.to_string()))?;
    let result = crate::contract::load_result(&text, &dir)?;
    let stem_gain = raw["separator"]["stem_gain"].as_f64().unwrap_or(1.0) as f32;
    let names: Vec<String> = result.stems.iter().map(|s| s.name.clone()).collect();
    let paths: Vec<PathBuf> = result.stems.iter().map(|s| PathBuf::from(&s.path)).collect();
    let buckets = buckets.unwrap_or(600).clamp(16, 4000);
    let mut peaks = HashMap::new();
    for (name, path) in names.iter().zip(&paths) {
        let p = toolshed_player::source::peaks(path, buckets).map_err(|e| AppError::new(ErrorKind::Io, format!("reading the {name} part: {e}")))?;
        peaks.insert(name.clone(), p);
    }
    let player = Player::open(&paths, stem_gain).map_err(|e| AppError::new(ErrorKind::Io, format!("The audio output did not start: {e}")))?;
    let duration_s = player.status().duration_s;
    *lock(&PLAYER) = Some(OpenTrack { player, names, run_dir: dir });
    Ok(Opened { duration_s, peaks })
}

fn with_player<R>(f: impl FnOnce(&mut OpenTrack) -> R) -> Option<R> {
    lock(&PLAYER).as_mut().map(f)
}

#[tauri::command]
fn player_close() {
    *lock(&PLAYER) = None;
}

#[tauri::command]
fn player_play() {
    with_player(|t| t.player.play());
}

#[tauri::command]
fn player_pause() {
    with_player(|t| t.player.pause());
}

#[tauri::command]
fn player_seek(seconds: f64) {
    with_player(|t| t.player.seek(seconds));
}

/// Linear gains by part name (mixer/gains.ts `effectiveGains`); a part not named is silent.
#[tauri::command]
fn player_set_gains(gains: HashMap<String, f32>) {
    with_player(|t| {
        let g: Vec<f32> = t.names.iter().map(|n| gains.get(n).copied().unwrap_or(0.0)).collect();
        t.player.set_gains(&g);
    });
}

#[tauri::command]
fn player_set_speed(speed: f64, keep_pitch: bool) {
    with_player(|t| {
        t.player.set_keep_pitch(keep_pitch);
        t.player.set_speed(speed);
    });
}

#[tauri::command]
fn player_set_semitones(semitones: f64) {
    with_player(|t| t.player.set_semitones(semitones));
}

#[tauri::command]
fn player_set_loop(start: Option<f64>, end: Option<f64>) {
    with_player(|t| {
        t.player.set_loop(match (start, end) {
            (Some(a), Some(b)) if b > a => Some((a, b)),
            _ => None,
        })
    });
}

#[tauri::command]
fn player_status() -> Option<PlayerStatus> {
    with_player(|t| {
        let s = t.player.status();
        PlayerStatus { playing: s.playing, ended: s.ended, position_s: s.position_s, duration_s: s.duration_s, failed: t.player.output_failed() }
    })
}

// ---------- the app ----------

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            mobile_model_status,
            mobile_model_check,
            mobile_start_run,
            mobile_resumable,
            mobile_resume_run,
            cancel_run,
            library_list,
            library_open,
            library_delete,
            activity_note,
            player_open,
            player_close,
            player_play,
            player_pause,
            player_seek,
            player_set_gains,
            player_set_speed,
            player_set_semitones,
            player_set_loop,
            player_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Toolshed app");
}
