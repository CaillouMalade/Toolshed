//! Toolshed on Android: the desktop app (App.tsx, the same commands and the same library),
//! with what a phone cannot run replaced underneath (docs/mobile/ANDROID.md):
//!
//! - the separation runs in process (toolshed-sep: HT Demucs 6 through ONNX Runtime on the
//!   processor) instead of the Python engine; HT Demucs 6 is the phone's only model;
//! - the desktop engine's links code (search, links, the fetch with yt-dlp) runs in Python
//!   inside the app (Chaquopy), and the model's weights download on the first run as the
//!   engine downloads them, both through the Kotlin side (`ToolshedPlugin`);
//! - playback is native (toolshed-player), so it goes on with the screen locked;
//! - the desktop engine's analyses (describe: tempo, beats, meter, key, loudness) run in that
//!   same Python, on NumPy with engine/android/phone_compat standing in for librosa, SciPy,
//!   pyloudnorm and soundfile (`analysis`).
//!
//! The commands keep the desktop's names, arguments and answers (src/api.ts). The Kotlin side
//! reads the run and the player through the JNI functions in `jni.rs`.

mod export;
mod playalong;
mod jni;
mod rework;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::ipc::Channel;
use tauri::plugin::PluginHandle;
use tauri::{AppHandle, Manager, Wry};
use toolshed_player::Player;
use toolshed_sep::chunks::{can_resume, Hooks};
use toolshed_sep::model::{ModelFiles, OnnxDemucs, WindowModel};
use toolshed_sep::pipeline::{process, ModelReport, RESULT_FILE, WORK_DIR};
use toolshed_sep::decode::RATE;
use toolshed_sep::weights::{verify_download, Manifest};
use toolshed_sep::SepError;

use crate::config::CommandSource;
use crate::contract::{parse_resolve, EngineEvent, EventKind, ModelInfo, ModelList};
use crate::error::{AppError, ErrorKind};
use crate::runner::RunMessage;
use crate::{activity, config, library, links, paper, setup, EngineStatus, RunOutcome};

/// The network without its weights (sep/export/export_graph.py writes it to gen/model).
const GRAPH: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/model/htdemucs_6s.graph.onnx"));
/// Where the weights come from and where each tensor goes (same script).
const MANIFEST: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/model/htdemucs_6s.manifest.json"));
const GRAPH_FILE: &str = "htdemucs_6s.graph.onnx";
/// The phone's one model, named as the engine names it.
const MODEL: &str = "htdemucs_6s";
/// ONNX Runtime from its Android package, loaded by name from the app's libraries.
const RUNTIME: &str = "libonnxruntime.so";
/// The input is moved into its run folder under this name (plus its extension), so a run the
/// system stopped can carry on, and removed when the parts are written.
const INPUT_STEM: &str = "input";
/// ONNX Runtime's threads: the phone's big cores, leaving the rest to the system.
const MAX_THREADS: usize = 4;
/// What the progress bar gives each stage before the separation's own (engine progress.py).
const FETCH_SPAN: (f64, f64) = (0.0, 4.0);
const LOAD_SPAN: (f64, f64) = (5.0, 10.0);
/// How often the Rust side asks Kotlin how a download is going.
const POLL: Duration = Duration::from_millis(250);

// ---------- state shared with the Kotlin side ----------

/// The separation in progress: its cancel flag and its folder.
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
    /// The parts' files and `separator.stem_gain`, for the export.
    paths: Vec<PathBuf>,
    stem_gain: f32,
    /// The original (`mix.flac`) plays as one more source after the parts, silent unless it is
    /// listened to (the desktop's A/B). Runs from before the phone kept it have none.
    original: bool,
    listen_original: bool,
    /// The mixer's gains by part name, as last set.
    gains: HashMap<String, f32>,
}

impl OpenTrack {
    /// The gains to the player: the parts as mixed, or the original alone; without a kept
    /// original, "the original" is every part at full volume (audioEngine.ts `applyGains`).
    fn apply_gains(&mut self) {
        let listen = self.listen_original;
        let mut g: Vec<f32> = self
            .names
            .iter()
            .map(|n| if listen { if self.original { 0.0 } else { 1.0 } } else { self.gains.get(n).copied().unwrap_or(0.0) })
            .collect();
        if self.original {
            g.push(if listen { 1.0 } else { 0.0 });
        }
        self.player.set_gains(&g);
    }
}

static PLAYER: Mutex<Option<OpenTrack>> = Mutex::new(None);

/// ToolshedPlugin.kt, registered when the app starts.
/// The app, for the activity log of a run.
static APP: OnceLock<AppHandle> = OnceLock::new();
static ANDROID: OnceLock<PluginHandle<Wry>> = OnceLock::new();

fn lock<T>(m: &'static Mutex<T>) -> MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Ask the Kotlin side (blocks until it answers: never on the main thread).
fn android<T: DeserializeOwned>(command: &str, payload: serde_json::Value) -> Result<T, AppError> {
    let handle = ANDROID.get().ok_or_else(|| AppError::new(ErrorKind::Io, "The Android side is not ready yet."))?;
    handle
        .run_mobile_plugin(command, payload)
        .map_err(|e| AppError::new(ErrorKind::Io, format!("Android ({command}): {e}")))
}

/// Start or stop a foreground service; the app works without one (no notification permission).
fn service(start: bool, kind: &str, title: &str) {
    let _ = android::<serde_json::Value>(if start { "serviceStart" } else { "serviceStop" }, json!({"kind": kind, "title": title}));
}

// ---------- folders and settings ----------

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

// ---------- the engine, as the desktop's Settings and start screen see it ----------

fn status(app: &AppHandle) -> Result<EngineStatus, AppError> {
    Ok(EngineStatus {
        command: vec!["toolshed-sep".into()],
        extra_args: vec![],
        model: Some(MODEL.into()),
        source: CommandSource::Default,
        saved_command: None,
        saved_extra_args: None,
        resolved_program: Some("toolshed-sep".into()),
        found: true,
        runs_dir: runs_root(app)?.to_string_lossy().into_owned(),
        installed_engine: String::new(),
    })
}

#[tauri::command]
fn engine_status(app: AppHandle) -> Result<EngineStatus, AppError> {
    status(&app)
}

/// The engine is part of the phone app: there is no command line to set.
#[tauri::command]
fn set_engine_command(app: AppHandle, command: Option<String>, extra_args: Option<String>) -> Result<EngineStatus, AppError> {
    let _ = (command, extra_args);
    status(&app)
}

#[tauri::command]
fn set_engine_model(app: AppHandle, model: Option<String>) -> Result<EngineStatus, AppError> {
    checked_model(model)?;
    status(&app)
}

fn checked_model(model: Option<String>) -> Result<(), AppError> {
    match model.as_deref().map(str::trim) {
        None | Some("") | Some(MODEL) => Ok(()),
        Some(other) => Err(AppError::new(ErrorKind::InvalidInput, format!("The phone separates with HT Demucs only, not {other}."))),
    }
}

fn weights_path(app: &AppHandle, m: &Manifest) -> Result<PathBuf, AppError> {
    Ok(model_dir(app)?.join(&m.download.file))
}

fn weights_ready(app: &AppHandle, m: &Manifest) -> bool {
    weights_path(app, m).is_ok_and(|p| std::fs::metadata(p).is_ok_and(|md| md.len() == m.download.size))
}

/// The engine's `models --json` for the phone: HT Demucs 6 alone, with the desktop's words.
#[tauri::command]
fn engine_models(app: AppHandle) -> Result<ModelList, AppError> {
    let m = manifest();
    Ok(ModelList {
        default: Some(MODEL.into()),
        default_cpu: Some(MODEL.into()),
        note: None,
        models: vec![ModelInfo {
            name: MODEL.into(),
            default: true,
            sources: Some(m.sources.clone()),
            uses_accelerator: Some(false),
            development_only: false,
            description: String::new(),
            problem: None,
            label: Some("HT Demucs (6 parts, fast)".into()),
            download_mb: Some((m.download.size as f64 / 1e6).round()),
            licence: Some(
                "No clear licence on the weights: treat as non-commercial, personal use only. Code MIT; author: weights likely CC BY-NC."
                    .into(),
            ),
            downloaded: Some(weights_ready(&app, &m)),
        }],
    })
}

/// The desktop's engine setup installs Python and PyTorch: the phone has nothing to set up.
#[tauri::command]
fn setup_status(app: AppHandle) -> Result<setup::SetupStatus, AppError> {
    Ok(setup::SetupStatus {
        available: false,
        unavailable_reason: Some("The phone app's engine is built in.".into()),
        installed: None,
        update_available: false,
        gpu: None,
        recommended: None,
        recommendation_note: None,
        choices: vec![],
        install_dir: app_dir(&app)?.to_string_lossy().into_owned(),
        free_bytes: None,
        running: false,
        platform: "android".into(),
    })
}

// ---------- Settings: appearance and interface size, saved as on the desktop ----------
// The same settings file and checks as the desktop (config.rs, paper.rs); Android applies them its
// own way: the night mode of the app's DayNight theme (the page's `prefers-color-scheme` follows it)
// and the WebView's text zoom (wry has no page zoom on Android). The page reads both once at start,
// which is when the saved ones are applied.

fn settings_file(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(app_dir(app)?.join("settings.json"))
}

fn apply_look(appearance: Option<&str>, zoom: Option<f64>) {
    if let Err(e) = android::<serde_json::Value>("look", json!({"appearance": appearance, "zoom": zoom})) {
        eprintln!("{}", e.message);
    }
}

#[tauri::command]
async fn get_appearance(app: AppHandle) -> Result<String, AppError> {
    let saved = config::load_settings(&settings_file(&app)?).appearance;
    let saved = paper::checked_appearance(saved.as_deref()).ok().flatten();
    apply_look(Some(saved.as_deref().unwrap_or("system")), None);
    Ok(saved.unwrap_or_else(|| "system".into()))
}

#[tauri::command]
async fn set_appearance(app: AppHandle, appearance: String) -> Result<String, AppError> {
    let saved = paper::checked_appearance(Some(&appearance)).map_err(|m| AppError::new(ErrorKind::InvalidInput, m))?;
    let path = settings_file(&app)?;
    let mut settings = config::load_settings(&path);
    settings.appearance = saved.clone();
    config::save_settings(&path, &settings)?;
    apply_look(Some(saved.as_deref().unwrap_or("system")), None);
    Ok(saved.unwrap_or_else(|| "system".into()))
}

#[tauri::command]
async fn get_interface_zoom(app: AppHandle) -> Result<f64, AppError> {
    let zoom = paper::zoom_for(config::load_settings(&settings_file(&app)?).interface_zoom);
    apply_look(None, Some(zoom));
    Ok(zoom)
}

#[tauri::command]
async fn set_interface_zoom(app: AppHandle, zoom: f64) -> Result<f64, AppError> {
    let saved = paper::checked_zoom(zoom).map_err(|m| AppError::new(ErrorKind::InvalidInput, m))?;
    let path = settings_file(&app)?;
    let mut settings = config::load_settings(&path);
    settings.interface_zoom = saved;
    config::save_settings(&path, &settings)?;
    let applied = saved.unwrap_or(1.0);
    apply_look(None, Some(applied));
    Ok(applied)
}

// ---------- The activity log: the desktop's (activity.rs), in the app's folder ----------

/// One line from the page, as on the desktop (lib.rs `activity_note`).
#[tauri::command]
fn activity_note(app: AppHandle, kind: String, message: String) {
    crate::activity_note(app, kind, message);
}

/// The log, with the desktop's header and redaction, handed to Android's share sheet (save it to
/// Files or Drive, mail it...), the phone's way of saving a file. Always `None`: the sheet
/// answers nothing back.
#[tauri::command]
async fn activity_save(app: AppHandle) -> Result<Option<String>, AppError> {
    let name = activity::suggested_name(SystemTime::now());
    let log = crate::activity_log(&app).map(|l| l.read_all()).unwrap_or_default();
    let header = vec![
        format!("Saved {} by Toolshed {}", activity::iso_utc(SystemTime::now()), app.package_info().version),
        format!("System: {} {}", std::env::consts::OS, std::env::consts::ARCH),
    ];
    let (home, user) = activity::home_and_user();
    // The desktop's words, said of the phone.
    let text = activity::report(&log, &header, home.as_deref(), user.as_deref()).replace("on your computer", "on your phone");
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| AppError::new(ErrorKind::Io, format!("no app cache folder: {e}")))?
        .join("shared");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::io("saving the activity log", e))?;
    let dest = dir.join(&name);
    std::fs::write(&dest, text).map_err(|e| AppError::io("saving the activity log", e))?;
    android::<serde_json::Value>("shareFile", json!({"path": dest.to_string_lossy(), "mime": "text/plain", "title": "Save the activity log"}))?;
    // The share sheet does not say where the file went, or whether it went anywhere.
    Ok(None)
}

#[tauri::command]
fn link_from_shortcut(_path: String) -> Option<String> {
    None
}

// ---------- links: the desktop engine's code, in Python on the phone ----------

#[derive(Deserialize)]
struct PyAnswer {
    json: String,
}

/// What a link would fetch (`resolve --json`), read with the desktop's parser.
#[tauri::command]
async fn resolve_link(url: String) -> Result<serde_json::Value, AppError> {
    let url = links::check_link(&url)?;
    let answer = tauri::async_runtime::spawn_blocking(move || android::<PyAnswer>("links", json!({"op": "resolve", "text": url})))
        .await
        .map_err(|e| AppError::new(ErrorKind::Io, e.to_string()))??;
    parse_resolve(&answer.json)
}

/// Songs by artist or title (`search --json`, Deezer), with the desktop's checks.
#[tauri::command]
async fn search_tracks(query: String) -> Result<serde_json::Value, AppError> {
    let query = query.split_whitespace().collect::<Vec<_>>().join(" ");
    if query.is_empty() {
        return Err(AppError::new(ErrorKind::InvalidInput, "Type an artist or a song title to search."));
    }
    if query.chars().count() > 200 || query.chars().any(|c| c.is_control()) {
        return Err(AppError::new(ErrorKind::InvalidInput, "That search is too long: use a few words of the artist or the title."));
    }
    let answer = tauri::async_runtime::spawn_blocking(move || android::<PyAnswer>("links", json!({"op": "search", "text": query, "limit": 10})))
        .await
        .map_err(|e| AppError::new(ErrorKind::Io, e.to_string()))??;
    parse_resolve(&answer.json)
}

#[derive(Deserialize)]
struct FetchStatus {
    fraction: f64,
    message: String,
    result: Option<String>,
}

/// The engine's `fetch` stage: download the link's audio into `dir`, reporting as the engine
/// does. Returns the file (decoded to WAV by the phone when the Rust core cannot read it).
fn fetch(text: &str, dir: &Path, cancel: &AtomicBool, emit: &dyn Fn(&str, f64, String)) -> Result<PathBuf, AppError> {
    let job = dir_id(dir);
    let dest = dir.join("fetch");
    std::fs::create_dir_all(&dest).map_err(|e| AppError::io("creating the fetch folder", e))?;
    android::<serde_json::Value>("fetchStart", json!({"job": job, "text": text, "dest": dest.to_string_lossy()}))?;
    let mut asked_to_stop = false;
    loop {
        std::thread::sleep(POLL);
        if cancel.load(Ordering::SeqCst) && !asked_to_stop {
            asked_to_stop = true;
            let _ = android::<serde_json::Value>("fetchCancel", json!({"job": job}));
        }
        let s: FetchStatus = android("fetchStatus", json!({"job": job}))?;
        if let Some(result) = s.result {
            if cancel.load(Ordering::SeqCst) {
                return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
            }
            let value = parse_resolve(&result).map_err(|e| {
                let message = format!("{} (stage: fetch)", e.message);
                AppError { message, ..e }
            })?;
            let file = value["file"].as_str().map(PathBuf::from).filter(|p| p.is_file());
            return file.ok_or_else(|| AppError::new(ErrorKind::EngineFailed, "The download finished without an audio file (stage: fetch)."));
        }
        emit("fetch", FETCH_SPAN.0 + (FETCH_SPAN.1 - FETCH_SPAN.0) * s.fraction.clamp(0.0, 1.0), s.message);
    }
}

// ---------- the desktop engine's analyses, in Python ----------

/// Run one of the engine's analyses (toolshed_android.analysis: "describe") in the app's Python
/// and wait for its JSON answer. `cancel` stops the waiting; Python finishes on its own and its
/// answer is dropped.
fn analysis(op: &str, args: serde_json::Value, cancel: &AtomicBool) -> Result<serde_json::Value, AppError> {
    analysis_job(op, args, cancel, false, &mut |_| {})
}

/// `analysis`, with each new message of the job (a play-along command's event lines) passed to
/// `on_message`. With `wait_when_cancelled`, a cancel asks Python to stop (it does at its next
/// event) and waits for it, so nothing is left running in the background.
fn analysis_job(
    op: &str,
    args: serde_json::Value,
    cancel: &AtomicBool,
    wait_when_cancelled: bool,
    on_message: &mut dyn FnMut(&str),
) -> Result<serde_json::Value, AppError> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let job = format!("{op}-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    android::<serde_json::Value>("analysisStart", json!({"job": job, "op": op, "args": args.to_string()}))?;
    let (mut asked_to_stop, mut last) = (false, String::new());
    loop {
        std::thread::sleep(POLL);
        if cancel.load(Ordering::SeqCst) {
            if !wait_when_cancelled {
                return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
            }
            if !asked_to_stop {
                asked_to_stop = true;
                let _ = android::<serde_json::Value>("fetchCancel", json!({"job": job}));
            }
        }
        let s: FetchStatus = android("analysisStatus", json!({"job": job}))?;
        if !s.message.is_empty() && s.message != last {
            on_message(&s.message);
            last = s.message;
        }
        if let Some(result) = s.result {
            if asked_to_stop {
                return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
            }
            return serde_json::from_str(&result).map_err(|e| AppError::new(ErrorKind::EngineFailed, format!("{op}: {e}")));
        }
    }
}

/// What the desktop's description of a track holds in memory at its fullest, per stereo frame
/// (its analyses keep several float copies of the track at once): about 1.4 GB more than the
/// app already used for an 8-minute song on the emulator.
const DESCRIBE_BYTES_PER_FRAME: u64 = 64;
/// In the work folder while the description runs: a run Android stopped there (out of memory)
/// carries on without it rather than being stopped again at the same place.
const DESCRIBING: &str = "describing";

/// MemAvailable from /proc/meminfo, in bytes.
fn memory_available() -> Option<u64> {
    let text = std::fs::read_to_string("/proc/meminfo").ok()?;
    let line = text.lines().find(|l| l.starts_with("MemAvailable:"))?;
    let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb * 1024)
}

/// The desktop's description of a separated track (pipeline::Describe), or None with the reason
/// in the activity log: the run is kept without tempo and key.
fn describe_run(app: &AppHandle, work: &Path, names: &[String], cancel: &AtomicBool) -> Option<serde_json::Value> {
    let note = |why: String| crate::activity_note(app.clone(), "engine".into(), format!("The track's tempo and key could not be measured: {why}"));
    let marker = work.join(DESCRIBING);
    if marker.exists() {
        note("the app was stopped while measuring them before (the phone may have run out of memory)".into());
        return None;
    }
    let frames = std::fs::metadata(toolshed_sep::chunks::raw_path(work, toolshed_sep::pipeline::RAW_MIX)).map_or(0, |m| m.len() / 8);
    let needed = frames * DESCRIBE_BYTES_PER_FRAME;
    if let Some(free) = memory_available().filter(|&free| free < needed) {
        let mb = |b: u64| (b as f64 / 1e6).round();
        note(format!("measuring a song this long needs about {} MB of memory, and the phone has {} MB free", mb(needed), mb(free)));
        return None;
    }
    let _ = std::fs::write(&marker, b"");
    let t = std::time::Instant::now();
    let answer = analysis("describe", json!({"work": work.to_string_lossy(), "names": names, "sr": RATE}), cancel);
    let _ = std::fs::remove_file(&marker);
    let why = match answer {
        Ok(v) if v["ok"] == true => {
            crate::activity_note(app.clone(), "engine".into(), format!("Described the track in {:.1} s", t.elapsed().as_secs_f64()));
            return Some(v);
        }
        Ok(v) => v["message"].as_str().unwrap_or("no answer").to_string(),
        Err(e) => e.message,
    };
    note(why);
    None
}

// ---------- the model's weights, downloaded on the first run ----------

#[derive(Deserialize)]
struct DownloadStatus {
    #[serde(default)]
    received: u64,
    finished: bool,
    error: Option<String>,
}

/// Download and check the weights (the engine's "Loading the model" stage, 0 to 90 % of it).
fn download_weights(m: &Manifest, weights: &Path, cancel: &AtomicBool, emit: &dyn Fn(&str, f64, String)) -> Result<(), SepError> {
    let part = part_path(weights);
    let mb = |b: u64| (b as f64 / 1e6).round();
    android::<serde_json::Value>("modelDownloadStart", json!({"url": m.download.url, "dest": part.to_string_lossy(), "size": m.download.size}))
        .map_err(|e| SepError::model(e.message))?;
    loop {
        std::thread::sleep(POLL);
        if cancel.load(Ordering::SeqCst) {
            let _ = android::<serde_json::Value>("modelDownloadCancel", json!({}));
            return Err(SepError::cancelled());
        }
        let s: DownloadStatus = android("modelDownloadStatus", json!({})).map_err(|e| SepError::model(e.message))?;
        if s.finished {
            if let Some(e) = s.error {
                return Err(SepError::model(format!("The model could not be downloaded: {e}")));
            }
            break;
        }
        let fraction = s.received as f64 / m.download.size.max(1) as f64;
        emit(
            "load_model",
            LOAD_SPAN.0 + (LOAD_SPAN.1 - LOAD_SPAN.0) * 0.9 * fraction.clamp(0.0, 1.0),
            format!("Downloading the model: {} of {} MB", mb(s.received), mb(m.download.size)),
        );
    }
    if let Err(e) = verify_download(&part, m) {
        let _ = std::fs::remove_file(&part);
        return Err(SepError::model(format!("The model's download is damaged: {}", e.message)));
    }
    std::fs::rename(&part, weights).map_err(|e| SepError::io(format!("saving the model: {e}")))
}

fn part_path(path: &Path) -> PathBuf {
    let mut p = path.as_os_str().to_owned();
    p.push(".part");
    PathBuf::from(p)
}

/// The graph on disk for ONNX Runtime, rewritten when the app brings a different one.
fn graph_file(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = model_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| AppError::io("creating the model folder", e))?;
    let path = dir.join(GRAPH_FILE);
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

fn engine_event(event: EventKind, stage: &str, percent: f64, message: String) -> EngineEvent {
    EngineEvent { event, stage: stage.into(), percent, message, result_path: None, error_type: None, reason: None, duration_s: None }
}

fn to_engine_event(e: &toolshed_sep::Event) -> EngineEvent {
    EngineEvent {
        result_path: e.result_path.clone(),
        duration_s: e.duration_s,
        ..engine_event(
            match e.event {
                "done" => EventKind::Done,
                "error" => EventKind::Error,
                _ => EventKind::Progress,
            },
            e.stage,
            e.percent,
            e.message.clone(),
        )
    }
}

/// The run's events to the page, the percent never going back (the contract), and to the notification.
struct Events<'a> {
    channel: &'a Channel<RunMessage>,
    last: Mutex<f64>,
}

impl Events<'_> {
    fn send(&self, mut event: EngineEvent) {
        {
            let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
            event.percent = event.percent.max(*last);
            *last = event.percent;
        }
        RUN_PERCENT.store(event.percent.round().clamp(0.0, 100.0) as i32, Ordering::Relaxed);
        let _ = self.channel.send(RunMessage::Engine { event });
    }

    fn progress(&self, stage: &str, percent: f64, message: String) {
        self.send(engine_event(EventKind::Progress, stage, percent, message));
    }
}

/// The input kept in a run folder, if it is still there.
fn kept_input(run_dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(run_dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.is_file() && p.file_stem().is_some_and(|s| s == INPUT_STEM)
    })
}

/// Move (or copy) the file into its run folder.
fn keep_input(file: &Path, run_dir: &Path) -> Result<PathBuf, AppError> {
    let ext = file.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let dest = run_dir.join(format!("{INPUT_STEM}{ext}"));
    if std::fs::rename(file, &dest).is_err() {
        std::fs::copy(file, &dest).map_err(|e| AppError::io("keeping the file", e))?;
        let _ = std::fs::remove_file(file);
    }
    Ok(dest)
}

/// What a run separates: a file already in its folder, or a link to fetch first.
enum Source {
    File(PathBuf),
    Link(String),
}

/// Fetch (a link), download the weights (the first run), separate into `run_dir`: on this
/// thread, a blocking one.
fn separate(app: &AppHandle, source: Source, display: &str, run_dir: &Path, cancel: &AtomicBool, events: &Events<'_>) -> Result<RunOutcome, AppError> {
    let emit = |stage: &str, percent: f64, message: String| events.progress(stage, percent, message);
    let input = match source {
        Source::File(file) => file,
        Source::Link(url) => {
            emit("fetch", FETCH_SPAN.0, "Reading the page".into());
            let fetched = fetch(&url, run_dir, cancel, &emit)?;
            let kept = keep_input(&fetched, run_dir)?;
            let _ = std::fs::remove_dir_all(run_dir.join("fetch"));
            kept
        }
    };
    let m = manifest();
    let weights = weights_path(app, &m)?;
    let graph = graph_file(app)?;
    let threads = threads();
    let mut load = || {
        let first_download = !weights_ready(app, &m);
        if first_download {
            download_weights(&m, &weights, cancel, &emit)?;
        }
        let files = ModelFiles { runtime: Path::new(RUNTIME), graph: &graph, manifest: &m, safetensors: &weights };
        let model: Box<dyn WindowModel> = Box::new(OnnxDemucs::load(&files, threads)?);
        Ok((model, ModelReport { name: m.model.clone(), runtime: "onnxruntime".into(), threads, first_download }))
    };
    let progress = |_done: usize, _all: usize| {};
    let hooks = Hooks { progress: &progress, cancel, pace: &pace };
    let describe = |work: &Path, names: &[String]| describe_run(app, work, names, cancel);
    process(&input, display, run_dir, &mut load, &hooks, Some(&describe), &|e: toolshed_sep::Event| events.send(to_engine_event(&e)))
        .map_err(sep_error)?;
    let _ = std::fs::remove_file(&input);
    let (dir, result) = library::open(&runs_root(app)?, &dir_id(run_dir))?;
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result })
}

fn dir_id(dir: &Path) -> String {
    dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Claim the one run slot for `dir`, run `work` on a blocking thread with the separation's
/// notification up, release the slot.
async fn run_in(
    dir: PathBuf,
    title: String,
    on_event: Channel<RunMessage>,
    work: impl FnOnce(&AtomicBool, &Events<'_>) -> Result<RunOutcome, AppError> + Send + 'static,
) -> Result<RunOutcome, AppError> {
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut run = lock(&RUN);
        if run.is_some() {
            return Err(AppError::new(ErrorKind::Busy, "A track is already being processed."));
        }
        *run = Some(ActiveRun { cancel: cancel.clone(), dir: dir.clone() });
    }
    RUN_PERCENT.store(0, Ordering::Relaxed);
    let log = APP.get().and_then(crate::activity_log);
    let run_log = activity::RunLog::new(log.as_deref(), format!("separation of {title}"));
    let _ = on_event.send(RunMessage::Started { run_dir: dir.to_string_lossy().into_owned(), command: "toolshed-sep".into() });
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        service(true, "separation", &title);
        let events = Events { channel: &on_event, last: Mutex::new(0.0) };
        work(&cancel, &events)
    })
    .await;
    let outcome = outcome.unwrap_or_else(|e| Err(AppError::new(ErrorKind::EngineFailed, format!("The separation stopped unexpectedly: {e}"))));
    run_log.end(&outcome);
    LAST_OUTCOME.store(if outcome.is_ok() { 1 } else { 2 }, Ordering::Relaxed);
    *lock(&RUN) = None;
    RUN_PERCENT.store(-1, Ordering::Relaxed);
    outcome
}

/// As on the desktop: `input` is a file path (picked or shared, copied into the app by the
/// Kotlin side) or an http(s) link; `title` names a link's run folder; `meta` is what the app
/// knows about a link, kept in `track.json`.
#[tauri::command]
async fn start_run(
    app: AppHandle,
    input: String,
    title: Option<String>,
    meta: Option<library::RunMeta>,
    model: Option<String>,
    on_event: Channel<RunMessage>,
) -> Result<RunOutcome, AppError> {
    checked_model(model)?;
    let is_link = links::is_link(&input);
    let input = if is_link { links::check_link(&input)? } else { input };
    let file = PathBuf::from(&input);
    if !is_link && !file.is_file() {
        return Err(AppError::new(ErrorKind::InvalidInput, "The file did not arrive. Try sharing it again."));
    }
    let name = if is_link {
        title.clone().filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "link".into())
    } else {
        file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "track".into())
    };
    let root = runs_root(&app)?;
    std::fs::create_dir_all(&root).map_err(|e| AppError::io("creating the runs folder", e))?;
    let run_dir = config::new_run_dir_named(&root, &name, SystemTime::now());
    std::fs::create_dir_all(&run_dir).map_err(|e| AppError::io("creating the run folder", e))?;
    let info = if is_link {
        library::track_info_for(&input, true, meta)
    } else {
        // The file is moved into the run: it is known by its name, as the user saw it.
        library::TrackInfo { input: name.clone(), title: Some(name.clone()), ..library::track_info_for(&input, false, None) }
    };
    let _ = library::write_track_info(&run_dir, &info);
    let source = if is_link { Source::Link(input) } else { Source::File(keep_input(&file, &run_dir)?) };
    let dir = run_dir.clone();
    let display = name.clone();
    let outcome = run_in(run_dir.clone(), name, on_event, move |cancel, events| separate(&app, source, &display, &dir, cancel, events)).await;
    // A folder that already holds its result is a finished track, whatever went wrong after.
    if outcome.is_err() && !run_dir.join(RESULT_FILE).is_file() {
        // Stopped or failed: the file goes back where it was given, as on the desktop where it
        // never moves, so Try again finds it; the folder goes with its partial parts, which on a
        // full phone are what took the room.
        if !is_link {
            if let Some(kept) = kept_input(&run_dir) {
                give_back(&kept, &file);
            }
        }
        let _ = std::fs::remove_dir_all(&run_dir);
    }
    outcome
}

/// Move a run's kept input back to where it arrived.
fn give_back(kept: &Path, to: &Path) {
    if let Some(parent) = to.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if std::fs::rename(kept, to).is_err() && std::fs::copy(kept, to).is_ok() {
        let _ = std::fs::remove_file(kept);
    }
}

/// Separating again with another model needs the desktop engine (the phone has HT Demucs only).
#[tauri::command]
fn separate_again() -> Result<RunOutcome, AppError> {
    Err(AppError::new(ErrorKind::InvalidInput, "The phone separates with HT Demucs only."))
}

/// The Fix menu's less bleed, undo and reset (rework.rs).
#[tauri::command]
async fn rework_track(app: AppHandle, id: String, change: crate::runner::ReworkAction, on_event: Channel<RunMessage>) -> Result<RunOutcome, AppError> {
    rework::rework_track(app, id, change, on_event).await
}

/// The runs Android stopped half way that can carry on (their input and checkpoint are there).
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
    let dir = run_dir.clone();
    let display = name.clone();
    let outcome = run_in(run_dir.clone(), name, on_event, move |cancel, events| separate(&app, Source::File(input), &display, &dir, cancel, events)).await;
    // Stopped by the user this time: gone, as a new run that is stopped. A run that failed (no
    // room yet, say) stays, for Try again or the start screen's Carry on, or its Remove.
    if outcome.as_ref().is_err_and(|e| e.kind == ErrorKind::Cancelled) && !run_dir.join(RESULT_FILE).is_file() {
        let _ = std::fs::remove_dir_all(&run_dir);
    }
    outcome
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
fn library_find(app: AppHandle, inputs: Vec<String>) -> Result<Option<library::LibraryEntry>, AppError> {
    Ok(library::find(&runs_root(&app)?, &inputs))
}

#[tauri::command(async)]
fn library_open(app: AppHandle, id: String) -> Result<RunOutcome, AppError> {
    let (dir, result) = library::open(&runs_root(&app)?, &id)?;
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result })
}

#[tauri::command(async)]
fn library_delete(app: AppHandle, id: String, unfinished_only: Option<bool>) -> Result<library::Library, AppError> {
    let root = runs_root(&app)?;
    let active = lock(&RUN).as_ref().map(|r| r.dir.clone());
    if unfinished_only.unwrap_or(false) {
        library::delete_unfinished(&root, &id, active.as_deref())?;
        return Ok(library::scan(&root, active.as_deref()));
    }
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

// ---------- the player ----------

#[derive(Serialize)]
struct Opened {
    duration_s: f64,
    /// Each part's peaks over `buckets` slices of the track, in the result's order.
    peaks: HashMap<String, Vec<f32>>,
    /// The run kept its original, for the A/B.
    original: bool,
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

/// Open a finished run's parts in the player (the one before is closed), with their peaks;
/// the playback notification (lock screen controls) comes up with it.
#[tauri::command(async)]
fn player_open(app: AppHandle, run_dir: String, title: Option<String>, buckets: Option<usize>) -> Result<Opened, AppError> {
    *lock(&PLAYER) = None;
    let root = runs_root(&app)?;
    let dir = library::run_dir_of(&root, &dir_id(Path::new(&run_dir)))?;
    let text = std::fs::read_to_string(dir.join(RESULT_FILE)).map_err(|e| AppError::io("reading result.json", e))?;
    let raw: serde_json::Value = serde_json::from_str(&text).map_err(|e| AppError::new(ErrorKind::BadResult, e.to_string()))?;
    let result = crate::contract::load_result(&text, &dir)?;
    let stem_gain = raw["separator"]["stem_gain"].as_f64().unwrap_or(1.0) as f32;
    let names: Vec<String> = result.stems.iter().map(|s| s.name.clone()).collect();
    let paths: Vec<PathBuf> = result.stems.iter().map(|s| PathBuf::from(&s.path)).collect();
    let original = result.mix.as_ref().map(|m| PathBuf::from(&m.path)).filter(|p| p.is_file());
    let buckets = buckets.unwrap_or(600).clamp(16, 4000);
    // Each part is decoded whole for its peaks: one thread a part, so a long song opens in the
    // time of its longest part rather than of all six.
    let found: Vec<Result<Vec<f32>, AppError>> = std::thread::scope(|scope| {
        let jobs: Vec<_> = names
            .iter()
            .zip(&paths)
            .map(|(name, path)| {
                scope.spawn(move || {
                    toolshed_player::source::peaks(path, buckets).map_err(|e| AppError::new(ErrorKind::Io, format!("reading the {name} part: {e}")))
                })
            })
            .collect();
        jobs.into_iter()
            .map(|j| j.join().unwrap_or_else(|_| Err(AppError::new(ErrorKind::Io, "reading a part stopped unexpectedly"))))
            .collect()
    });
    let mut peaks = HashMap::new();
    for (name, p) in names.iter().zip(found) {
        peaks.insert(name.clone(), p?);
    }
    let mut sources = paths.clone();
    sources.extend(original.clone());
    let player = Player::open(&sources, stem_gain).map_err(|e| AppError::new(ErrorKind::Io, format!("The audio output did not start: {e}")))?;
    let duration_s = player.status().duration_s;
    let gains = names.iter().map(|n| (n.clone(), 1.0)).collect();
    let mut track = OpenTrack { player, names, run_dir: dir, paths, stem_gain, original: original.is_some(), listen_original: false, gains };
    track.apply_gains();
    *lock(&PLAYER) = Some(track);
    service(true, "playback", title.as_deref().unwrap_or("Toolshed"));
    Ok(Opened { duration_s, peaks, original: original.is_some() })
}

fn with_player<R>(f: impl FnOnce(&mut OpenTrack) -> R) -> Option<R> {
    lock(&PLAYER).as_mut().map(f)
}

#[tauri::command(async)]
fn player_close() {
    *lock(&PLAYER) = None;
    service(false, "playback", "");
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
        t.gains = gains;
        t.apply_gains();
    });
}

/// Hear the original instead of the parts, and back (the desktop's A/B, `setListenOriginal`).
/// Answers whether the run kept its original (else the parts at full volume stand in).
#[tauri::command]
fn player_set_listen(original: bool) -> bool {
    with_player(|t| {
        t.listen_original = original;
        t.apply_gains();
        t.original
    })
    .unwrap_or(false)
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

/// The metronome (the desktop's `setBeats`, `setMetronome` and `setMetronomeVolume` at once):
/// the track's beats in seconds, whether it clicks, and the volume slider in dB.
#[tauri::command]
fn player_set_metronome(beats: Vec<f64>, on: bool, db: f64) {
    with_player(|t| t.player.set_metronome(&beats, on, db));
}

#[tauri::command]
fn player_status() -> Option<PlayerStatus> {
    with_player(|t| {
        let s = t.player.status();
        PlayerStatus { playing: s.playing, ended: s.ended, position_s: s.position_s, duration_s: s.duration_s, failed: t.player.output_failed() }
    })
}

// ---------- the app ----------

fn android_plugin() -> tauri::plugin::TauriPlugin<Wry> {
    tauri::plugin::Builder::new("toolshed")
        .setup(|_app, api| {
            let handle = api.register_android_plugin("dev.musicencoder.app", "ToolshedPlugin")?;
            let _ = ANDROID.set(handle);
            Ok(())
        })
        .build()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(android_plugin())
        .setup(|app| {
            let _ = APP.set(app.handle().clone());
            // The activity log, next to the settings file as on the desktop.
            if let Ok(dir) = app_dir(app.handle()) {
                let log = activity::ActivityLog::new(dir);
                log.note("app", &format!("Toolshed {} started ({} {})", app.package_info().version, std::env::consts::OS, std::env::consts::ARCH));
                app.manage(log);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_status,
            set_engine_command,
            set_engine_model,
            engine_models,
            setup_status,
            get_appearance,
            set_appearance,
            get_interface_zoom,
            set_interface_zoom,
            activity_note,
            activity_save,
            link_from_shortcut,
            resolve_link,
            search_tracks,
            start_run,
            separate_again,
            rework_track,
            mobile_resumable,
            mobile_resume_run,
            cancel_run,
            library_list,
            library_find,
            library_open,
            library_delete,
            player_open,
            player_close,
            player_play,
            player_pause,
            player_seek,
            player_set_gains,
            player_set_speed,
            player_set_semitones,
            player_set_loop,
            player_set_metronome,
            player_set_listen,
            player_status,
            export::export_mix_native,
            export::export_mix_cancel,
            export::export_stems,
            playalong::speech_model_ready,
            playalong::playalong_load,
            playalong::playalong_run,
            playalong::chord_sheet_save,
            playalong::chord_edits_save,
            playalong::practice_load,
            playalong::practice_save,
            playalong::drills_load,
            playalong::drills_save,
            playalong::playalong_cancel
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Toolshed app");
}
