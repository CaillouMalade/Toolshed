//! Tauri core: commands the UI calls (see src/api.ts).
//!
//! - `engine_status` / `set_engine_command` / `set_engine_model`: which engine and
//!   model will run, and whether the engine exists.
//! - `engine_models`: the separators the engine offers (`<engine> models --json`).
//! - `start_run`: run the engine on one file or link, streaming progress over a Channel;
//!   resolves with the parsed result.json once the engine exits.
//! - `resolve_link`: what a link would fetch (`<engine> resolve <link> --json`).
//! - `search_tracks`: songs by artist or title (`<engine> search --json -- <words>`).
//! - `library_list` / `library_find` / `library_open` / `library_delete`: the tracks already
//!   separated (library.rs). Nothing is ever deleted unless the user asks.
//! - `link_from_shortcut`: the link inside a dropped `.url` / `.webloc` shortcut.
//! - `separate_again`: a library track separated again with another model, from its kept original.
//! - `rework_track`: change a library track's parts (`<engine> rework`): redo, split, bleed, undo.
//! - `cancel_run`: kill the running engine.
//! - `read_stem_pcm`: a stem ready to play: decoded, measured for its waveform and converted to
//!   the audio device's rate (toolshed-pcm), as one binary block.
//! - `export_begin` / `export_chunk` / `export_finish` / `export_abort`: save the
//!   mix rendered by the webview to a file the user picks in a native dialog.
//! - `export_stems`: copy chosen stem files into a folder the user picks.
//! - `playalong_load` / `playalong_run` / `playalong_cancel`: chords, a draft tab and lyrics
//!   for the track in the mixer (playalong.rs).
//! - `setup_status` / `setup_start` / `setup_cancel`: the first-launch setup of the engine
//!   (setup.rs): what it would download, running it with progress over a Channel, stopping it.

// The phone build uses only part of the desktop's commands (mobile/mod.rs).
#![cfg_attr(target_os = "android", allow(dead_code, unused_imports))]

pub mod activity;
pub mod config;
pub mod contract;
pub mod error;
pub mod export;
pub mod library;
pub mod links;
#[cfg(target_os = "android")]
mod mobile;
pub mod paper;
pub mod playalong;
pub mod runner;
pub mod setup;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use config::{CommandInputs, CommandSource};
use contract::{EngineResult, ModelList};
use error::{AppError, ErrorKind};
use export::ActiveExport;
use runner::{CancelToken, RunMessage, RunSpec};

#[derive(Default)]
struct RunState {
    active: Mutex<Option<Arc<CancelToken>>>,
    /// The folder the run in progress writes to: not listed in the library, never deleted.
    active_dir: Mutex<Option<PathBuf>>,
}

impl RunState {
    fn active_dir(&self) -> Option<PathBuf> {
        self.active_dir.lock().unwrap().clone()
    }
}

/// Clears the "run in progress" slot however `start_run` exits.
struct ActiveGuard<'a>(&'a RunState);

impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        *self.0.active.lock().unwrap() = None;
        *self.0.active_dir.lock().unwrap() = None;
    }
}

/// The engine setup in progress, if any (one at a time, never during a run).
#[derive(Default)]
struct SetupState {
    active: Mutex<Option<Arc<setup::SetupCancel>>>,
}

/// Clears the "setup in progress" slot however `setup_start` exits.
struct SetupGuard<'a>(&'a SetupState);

impl Drop for SetupGuard<'_> {
    fn drop(&mut self) {
        *self.0.active.lock().unwrap() = None;
    }
}

/// The export being written, if any (one at a time).
#[derive(Default)]
struct ExportState {
    active: Mutex<Option<ActiveExport>>,
}

#[derive(Debug, Serialize)]
struct EngineStatus {
    command: Vec<String>,
    extra_args: Vec<String>,
    /// Model chosen in Settings; `None` = the engine's default.
    model: Option<String>,
    source: CommandSource,
    /// The command line and extra options exactly as saved in settings.json (`None` = not
    /// set). The Settings fields are filled from these, never from `command`/`extra_args`,
    /// which have lost their quotes and may come from the environment instead.
    saved_command: Option<String>,
    saved_extra_args: Option<String>,
    resolved_program: Option<String>,
    found: bool,
    runs_dir: String,
    /// Where `install-for-app` puts the engine; the app finds it there by itself.
    installed_engine: String,
}

#[derive(Debug, Serialize)]
struct RunOutcome {
    run_dir: String,
    result: EngineResult,
}

/// The app's folders (config::data_dirs): `MUSIC_ENCODER_DATA_DIR` if set, else per source
/// checkout in a development build, else the platform's.
fn data_dirs(app: &AppHandle) -> Result<config::DataDirs, AppError> {
    let path = app.path();
    let folder = |r: tauri::Result<PathBuf>, what: &str| r.map_err(|e| AppError::new(ErrorKind::Io, format!("no app {what} folder: {e}")));
    Ok(config::data_dirs(
        std::env::var(config::ENV_DATA_DIR).ok().as_deref(),
        &folder(path.app_data_dir(), "data")?,
        &folder(path.app_config_dir(), "config")?,
        &folder(path.app_local_data_dir(), "local data")?,
        config::dev_checkout().as_deref(),
    ))
}

fn runs_root(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(data_dirs(app)?.runs)
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(data_dirs(app)?.settings)
}

fn local_data_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    Ok(data_dirs(app)?.local)
}

fn current_command(app: &AppHandle) -> Result<config::EngineCommand, AppError> {
    let settings = config::load_settings(&settings_path(app)?);
    let env = std::env::var(config::ENV_VAR).ok();
    let env_args = std::env::var(config::ENV_VAR_ARGS).ok();
    let dev_program = config::dev_engine_program();
    let installed_program = local_data_dir(app).ok().and_then(|d| config::installed_engine_in(&d));
    config::resolve_command(CommandInputs {
        env: env.as_deref(),
        settings: settings.engine_command.as_deref(),
        extra_env: env_args.as_deref(),
        extra_settings: settings.engine_extra_args.as_deref(),
        model: settings.engine_model.as_deref(),
        dev_program: dev_program.as_deref(),
        installed_program: installed_program.as_deref(),
    })
}

fn setup_layout(app: &AppHandle) -> Result<setup::Layout, AppError> {
    Ok(setup::Layout::new(&local_data_dir(app)?))
}

fn setup_platform() -> Result<setup::Platform, String> {
    #[cfg(target_os = "macos")]
    {
        let version = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .map_err(|_| "Could not check the macOS version.".to_string())?;
        setup::check_macos(&String::from_utf8_lossy(&version.stdout))?;
    }
    setup::platform(std::env::consts::OS, std::env::consts::ARCH)
}

fn setup_manifest(app: &AppHandle) -> Result<(PathBuf, setup::Manifest), String> {
    let bundle = app
        .path()
        .resource_dir()
        .map_err(|_| "The app cannot find its own files.".to_string())?
        .join(setup::BUNDLE_DIR);
    setup::load_manifest(&bundle).map(|m| (bundle, m))
}

/// Environment for every engine process: the ffmpeg the setup installed (or the macOS app
/// carries), unless the user set MUSIC_ENCODER_FFMPEG.
pub(crate) fn engine_env(app: &AppHandle) -> Vec<(String, String)> {
    let user_set = std::env::var_os("MUSIC_ENCODER_FFMPEG").is_some_and(|v| !v.is_empty());
    match setup_layout(app) {
        Ok(layout) => setup::engine_env(&layout, app.path().resource_dir().ok().as_deref(), cfg!(windows), user_set),
        Err(_) => vec![],
    }
}

fn status(app: &AppHandle) -> Result<EngineStatus, AppError> {
    let cmd = current_command(app)?;
    let settings = config::load_settings(&settings_path(app)?);
    let resolved = config::find_program(&cmd.program);
    Ok(EngineStatus {
        command: cmd.argv(),
        extra_args: cmd.extra_args.clone(),
        model: cmd.model.clone(),
        source: cmd.source,
        saved_command: settings.engine_command,
        saved_extra_args: settings.engine_extra_args,
        found: resolved.is_some(),
        resolved_program: resolved.map(|p| p.to_string_lossy().into_owned()),
        runs_dir: runs_root(app)?.to_string_lossy().into_owned(),
        installed_engine: local_data_dir(app)
            .map(|d| config::installed_engine_path(&d).to_string_lossy().into_owned())
            .unwrap_or_default(),
    })
}

#[tauri::command]
fn engine_status(app: AppHandle) -> Result<EngineStatus, AppError> {
    status(&app)
}

/// Save the engine command line and extra options in settings.json
/// (`None` or empty = back to default).
#[tauri::command]
fn set_engine_command(app: AppHandle, command: Option<String>, extra_args: Option<String>) -> Result<EngineStatus, AppError> {
    let clean = |v: Option<String>| v.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    let (command, extra_args) = (clean(command), clean(extra_args));
    for (what, v) in [("engine command", &command), ("extra arguments", &extra_args)] {
        if let Some(c) = v {
            config::split_command_line(c).map_err(|e| AppError::new(ErrorKind::InvalidInput, format!("{what}: {e}")))?;
        }
    }
    let path = settings_path(&app)?;
    let mut settings = config::load_settings(&path);
    settings.engine_command = command;
    settings.engine_extra_args = extra_args;
    config::save_settings(&path, &settings)?;
    status(&app)
}

/// Save the separation model (`None` or empty = the engine's default).
#[tauri::command]
fn set_engine_model(app: AppHandle, model: Option<String>) -> Result<EngineStatus, AppError> {
    let model = model.map(|m| m.trim().to_string()).filter(|m| !m.is_empty());
    if let Some(m) = &model {
        // A model name becomes a command-line argument: keep it to one plain word.
        if m.starts_with('-') || m.chars().any(|c| c.is_whitespace() || c == '"') {
            return Err(AppError::new(ErrorKind::InvalidInput, format!("Not a model name: {m:?}")));
        }
    }
    let path = settings_path(&app)?;
    let mut settings = config::load_settings(&path);
    settings.engine_model = model;
    config::save_settings(&path, &settings)?;
    status(&app)
}

/// The saved appearance: `light`, `dark`, or `system` (Settings, Appearance).
#[tauri::command]
fn get_appearance(app: AppHandle) -> Result<String, AppError> {
    let settings = config::load_settings(&settings_path(&app)?);
    Ok(paper::checked_appearance(settings.appearance.as_deref()).ok().flatten().unwrap_or_else(|| "system".into()))
}

/// Save the appearance and apply it at once: the window's theme (title bar, and the page's
/// `prefers-color-scheme` through it) and its paper.
#[tauri::command]
fn set_appearance(app: AppHandle, appearance: String) -> Result<String, AppError> {
    let saved = paper::checked_appearance(Some(&appearance)).map_err(|m| AppError::new(ErrorKind::InvalidInput, m))?;
    let path = settings_path(&app)?;
    let mut settings = config::load_settings(&path);
    settings.appearance = saved.clone();
    config::save_settings(&path, &settings)?;
    if let Some(window) = app.get_webview_window("main") {
        paper::apply(&window, paper::theme_for(saved.as_deref()));
    }
    Ok(saved.unwrap_or_else(|| "system".into()))
}

/// The saved interface size as a zoom factor (1.0 = 100 %; Settings, Interface size).
#[tauri::command]
fn get_interface_zoom(app: AppHandle) -> Result<f64, AppError> {
    Ok(paper::zoom_for(config::load_settings(&settings_path(&app)?).interface_zoom))
}

/// Save the interface size and apply it at once (the webview's zoom, like a browser's).
#[tauri::command]
fn set_interface_zoom(app: AppHandle, zoom: f64) -> Result<f64, AppError> {
    let saved = paper::checked_zoom(zoom).map_err(|m| AppError::new(ErrorKind::InvalidInput, m))?;
    let path = settings_path(&app)?;
    let mut settings = config::load_settings(&path);
    settings.interface_zoom = saved;
    config::save_settings(&path, &settings)?;
    let applied = saved.unwrap_or(1.0);
    if let Some(window) = app.get_webview_window("main") {
        window.set_zoom(applied).map_err(|e| AppError::new(ErrorKind::Io, format!("Could not change the interface size: {e}")))?;
    }
    Ok(applied)
}

/// The separators the configured engine offers.
#[tauri::command]
async fn engine_models(app: AppHandle) -> Result<ModelList, AppError> {
    let cmd = current_command(&app)?;
    if config::find_program(&cmd.program).is_none() {
        return Err(AppError::new(ErrorKind::EngineNotFound, format!("Engine not found: '{}'.", cmd.program)));
    }
    runner::list_models(&cmd, &engine_env(&app), runner::MODELS_TIMEOUT).await
}

/// What a link would fetch, from the engine (src/contract.ts `Resolved`). Takes a few seconds.
#[tauri::command]
async fn resolve_link(app: AppHandle, url: String) -> Result<serde_json::Value, AppError> {
    let url = links::check_link(&url)?;
    let cmd = current_command(&app)?;
    if config::find_program(&cmd.program).is_none() {
        return Err(AppError::new(ErrorKind::EngineNotFound, format!("Engine not found: '{}'.", cmd.program)));
    }
    runner::resolve_link(&cmd, &url, &engine_env(&app), runner::RESOLVE_TIMEOUT).await
}

/// Songs matching an artist or a title, from the engine (src/contract.ts `SearchResults`).
#[tauri::command]
async fn search_tracks(app: AppHandle, query: String) -> Result<serde_json::Value, AppError> {
    let query = query.split_whitespace().collect::<Vec<_>>().join(" ");
    if query.is_empty() {
        return Err(AppError::new(ErrorKind::InvalidInput, "Type an artist or a song title to search."));
    }
    if query.chars().count() > 200 || query.chars().any(|c| c.is_control()) {
        return Err(AppError::new(ErrorKind::InvalidInput, "That search is too long: use a few words of the artist or the title."));
    }
    let cmd = current_command(&app)?;
    if config::find_program(&cmd.program).is_none() {
        return Err(AppError::new(ErrorKind::EngineNotFound, format!("Engine not found: '{}'.", cmd.program)));
    }
    runner::search_tracks(&cmd, &query, &engine_env(&app), runner::RESOLVE_TIMEOUT).await
}

// ---------- the library ----------

/// Every track already separated, newest first, and the folders of runs that never finished.
#[tauri::command(async)]
fn library_list(app: AppHandle, state: State<'_, RunState>) -> Result<library::Library, AppError> {
    Ok(library::scan(&runs_root(&app)?, state.active_dir().as_deref()))
}

/// The newest finished run of a file or a link (any of `inputs`), if there is one.
#[tauri::command(async)]
fn library_find(app: AppHandle, inputs: Vec<String>) -> Result<Option<library::LibraryEntry>, AppError> {
    Ok(library::find(&runs_root(&app)?, &inputs))
}

/// Open a finished run: the same answer as `start_run`, read from disk.
#[tauri::command(async)]
fn library_open(app: AppHandle, id: String) -> Result<RunOutcome, AppError> {
    let (dir, result) = library::open(&runs_root(&app)?, &id)?;
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result })
}

/// Delete a run folder because the user asked to; returns the library as it is now.
#[tauri::command(async)]
fn library_delete(app: AppHandle, state: State<'_, RunState>, id: String, unfinished_only: Option<bool>) -> Result<library::Library, AppError> {
    let root = runs_root(&app)?;
    let active = state.active_dir();
    if unfinished_only.unwrap_or(false) {
        library::delete_unfinished(&root, &id, active.as_deref())?;
    } else {
        library::delete(&root, &id, active.as_deref())?;
    }
    Ok(library::scan(&root, active.as_deref()))
}

/// The http(s) link inside an Internet shortcut dropped on the window (`.url`, `.webloc`).
/// `None` for any other file, so the caller treats it as a normal file.
#[tauri::command]
fn link_from_shortcut(path: String) -> Option<String> {
    let path = PathBuf::from(path);
    let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
    if !matches!(ext.as_deref(), Some("url") | Some("webloc")) {
        return None;
    }
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > 64 * 1024 {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    links::url_from_shortcut(&String::from_utf8_lossy(&bytes))
}

/// `input` is a file path or an http(s) link. `title` names the run folder of a link; `meta`
/// is what the app knows about a link (title, artist, picture), kept in the run's `track.json`.
#[tauri::command]
async fn start_run(
    app: AppHandle,
    state: State<'_, RunState>,
    input: String,
    title: Option<String>,
    meta: Option<library::RunMeta>,
    model: Option<String>,
    on_event: Channel<RunMessage>,
) -> Result<RunOutcome, AppError> {
    let is_link = links::is_link(&input);
    let model = checked_model(model)?;
    let input = if is_link {
        links::check_link(&input)?
    } else {
        if !Path::new(&input).is_file() {
            return Err(missing_file(&input));
        }
        input
    };
    let folder = if is_link {
        FolderName::Named(title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "link".into()))
    } else {
        FolderName::FromFile
    };
    let info = library::track_info_for(&input, is_link, meta);
    process_into_library(&app, state.inner(), &input, folder, info, model, on_event).await
}

/// Separate a library track again with `model` (the whole track), from the original it kept
/// (`mix.wav`): nothing is fetched or decoded again. Without a kept original, from the file or
/// link it came from. The first separation stays in the library next to the new one.
#[tauri::command]
async fn separate_again(
    app: AppHandle,
    state: State<'_, RunState>,
    id: String,
    model: Option<String>,
    on_event: Channel<RunMessage>,
) -> Result<RunOutcome, AppError> {
    let root = runs_root(&app)?;
    let (dir, result) = library::open(&root, &id)?;
    let info = library::read_track_info(&dir).unwrap_or_else(|| library::track_info_for(&result.input.path, links::is_link(&result.input.path), None));
    let input = match &result.mix {
        Some(mix) => mix.path.clone(),
        None if info.is_link => links::check_link(&info.input)?,
        None if Path::new(&info.input).is_file() => info.input.clone(),
        None => {
            return Err(AppError::new(
                ErrorKind::InvalidInput,
                "This track was separated before the app kept a copy of the original, and its file is no longer where it was. Open the file again to separate it.",
            ))
        }
    };
    let model = checked_model(model)?;
    let title = library::read_entry(&dir).map(|e| e.title).unwrap_or_else(|| "track".into());
    process_into_library(&app, state.inner(), &input, FolderName::Named(title), info, model, on_event).await
}

/// Change the parts of a library track (`<engine> rework`): redo one with another model, split
/// one with a specialist, less bleed or more complete, undo. Only the changed parts are computed;
/// the first separation's files are never overwritten (engine/CONTRACT.md).
#[tauri::command]
async fn rework_track(
    app: AppHandle,
    state: State<'_, RunState>,
    id: String,
    change: runner::ReworkAction,
    on_event: Channel<RunMessage>,
) -> Result<RunOutcome, AppError> {
    let root = runs_root(&app)?;
    let dir = library::run_dir_of(&root, &id)?;
    let cmd = found_command(&app)?;
    let args = runner::rework_args(&dir, &change, &cmd.extra_args)?;
    let token = claim_run(&app, state.inner())?;
    let _guard = ActiveGuard(state.inner());
    *state.active_dir.lock().unwrap() = Some(dir.clone());
    let mut argv = cmd.argv();
    argv.extend(args.iter().cloned());
    let log = activity_log(&app);
    let run = activity::RunLog::new(log.as_deref(), format!("change of parts ({})", change.summary()));
    let started = RunMessage::Started { run_dir: dir.to_string_lossy().into_owned(), command: argv.join(" ") };
    run.message(&started);
    let _ = on_event.send(started);
    let before = library::saved_result(&dir).map(|r| r.stem_revision);
    let result = runner::run_engine_args(&cmd, &args, &dir, &engine_env(&app), token, |m| {
        run.message(&m);
        let _ = on_event.send(m);
    })
    .await;
    // Failed or stopped after the new parts were saved: the old ones may be gone, so show the new.
    let result = or_saved(result, &dir, &run, |now| before.as_ref().is_some_and(|b| *b != now.stem_revision));
    run.end(&result);
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result: result? })
}

/// What a run ended with, or the result it had already saved. The engine writes result.json
/// before its last, optional work (the chords, tidying up): an error or a stop that comes after
/// that must not lose a finished track. `is_new` says whether what is on disk is this run's.
fn or_saved(
    outcome: Result<EngineResult, AppError>,
    dir: &Path,
    log: &activity::RunLog,
    is_new: impl FnOnce(&EngineResult) -> bool,
) -> Result<EngineResult, AppError> {
    let e = match outcome {
        Ok(result) => return Ok(result),
        Err(e) => e,
    };
    match library::saved_result(dir).filter(is_new) {
        Some(result) => {
            log.message(&RunMessage::Stderr { line: format!("The result was already saved, so it is kept. What ended the run: {}", e.message) });
            Ok(result)
        }
        None => Err(e),
    }
}

/// After a new run failed or was stopped: a stopped run's partial output is useless and is
/// removed; a failed one stays for a look. A folder holding a result.json is never removed.
fn clean_up_run(mut e: AppError, run_dir: &Path) -> AppError {
    if e.kind == ErrorKind::Cancelled && !library::holds_result(run_dir) {
        let _ = std::fs::remove_dir_all(run_dir);
        return e;
    }
    let folder = format!("Output folder: {}", run_dir.display());
    e.details = Some(match e.details.take() {
        Some(d) => format!("{folder}\n\n{d}"),
        None => folder,
    });
    e
}

/// A model name for one run (instead of the one in Settings): one plain word, or none.
fn checked_model(model: Option<String>) -> Result<Option<String>, AppError> {
    let model = model.map(|m| m.trim().to_string()).filter(|m| !m.is_empty());
    if let Some(m) = &model {
        if m.starts_with('-') || m.chars().any(|c| c.is_whitespace() || c == '"') {
            return Err(AppError::new(ErrorKind::InvalidInput, format!("Not a model name: {m:?}")));
        }
    }
    Ok(model)
}

/// How a new run folder is named.
enum FolderName {
    /// After the file's name.
    FromFile,
    /// After a title (a link's "Artist - Title", or the track a run separates again).
    Named(String),
}

/// The configured engine, or a clear "not found".
fn found_command(app: &AppHandle) -> Result<config::EngineCommand, AppError> {
    let cmd = current_command(app)?;
    if config::find_program(&cmd.program).is_none() {
        return Err(AppError::new(
            ErrorKind::EngineNotFound,
            format!(
                "Engine not found: '{}'. Set the engine up from the start screen or Settings (Set up the engine), or set the engine command in Settings or the {} environment variable.",
                cmd.program,
                config::ENV_VAR
            ),
        ));
    }
    Ok(cmd)
}

/// `Busy` while the engine is being set up: it is being replaced under the run.
pub(crate) fn refuse_during_setup(app: &AppHandle) -> Result<(), AppError> {
    if app.try_state::<SetupState>().is_some_and(|s| s.active.lock().unwrap().is_some()) {
        return Err(AppError::new(ErrorKind::Busy, "The engine is being set up. Wait for the setup to finish, then try again."));
    }
    Ok(())
}

/// Take the one "run in progress" slot (a separation or a change of parts), or say it is taken.
fn claim_run(app: &AppHandle, state: &RunState) -> Result<Arc<CancelToken>, AppError> {
    refuse_during_setup(app)?;
    let token = Arc::new(CancelToken::default());
    let mut active = state.active.lock().unwrap();
    if active.is_some() {
        return Err(AppError::new(ErrorKind::Busy, "A track is already being processed."));
    }
    *active = Some(token.clone());
    Ok(token)
}

/// Run `process` into a new run folder of the library, with `info` as its track.json and
/// `model` instead of the one chosen in Settings when given.
async fn process_into_library(
    app: &AppHandle,
    state: &RunState,
    input: &str,
    folder: FolderName,
    info: library::TrackInfo,
    model: Option<String>,
    on_event: Channel<RunMessage>,
) -> Result<RunOutcome, AppError> {
    let mut cmd = found_command(app)?;
    if model.is_some() {
        cmd.model = model;
    }
    let token = claim_run(app, state)?;
    let _guard = ActiveGuard(state);

    let root = runs_root(app)?;
    std::fs::create_dir_all(&root).map_err(|e| AppError::io("creating the runs folder", e))?;
    // Earlier runs are the library: they stay until the user deletes them (library.rs).
    let run_dir = match folder {
        FolderName::Named(name) => config::new_run_dir_named(&root, &name, SystemTime::now()),
        FolderName::FromFile => config::new_run_dir(&root, Path::new(input), SystemTime::now()),
    };
    std::fs::create_dir_all(&run_dir).map_err(|e| AppError::io("creating the run folder", e))?;
    *state.active_dir.lock().unwrap() = Some(run_dir.clone());
    // Where the track came from, so the library can name it and find it again. A failure to
    // write it costs only that, not the run.
    if let Err(e) = library::write_track_info(&run_dir, &info) {
        eprintln!("warning: {}", e.message);
    }

    let mut argv = cmd.argv();
    argv.extend(runner::engine_args(input, &run_dir, cmd.model.as_deref(), &cmd.extra_args));
    let log = activity_log(app);
    let run = activity::RunLog::new(log.as_deref(), format!("separation with {}", cmd.model.as_deref().unwrap_or("the default model")));
    let started = RunMessage::Started { run_dir: run_dir.to_string_lossy().into_owned(), command: argv.join(" ") };
    run.message(&started);
    let _ = on_event.send(started);

    let outcome = runner::run_engine(
        RunSpec { command: &cmd, input, run_dir: &run_dir, extra_env: engine_env(app) },
        token,
        |m| {
            run.message(&m);
            let _ = on_event.send(m);
        },
    )
    .await;
    let outcome = or_saved(outcome, &run_dir, &run, |_| true);
    run.end(&outcome);

    match outcome {
        Ok(result) => Ok(RunOutcome { run_dir: run_dir.to_string_lossy().into_owned(), result }),
        Err(e) => Err(clean_up_run(e, &run_dir)),
    }
}

#[tauri::command]
fn cancel_run(state: State<'_, RunState>) -> bool {
    match state.active.lock().unwrap().as_ref() {
        Some(token) => {
            token.cancel();
            true
        }
        None => false,
    }
}

/// A stem ready for playback (toolshed-pcm): read (WAV or FLAC, at the track's level), its waveform measured, and converted to
/// `target_rate` (the audio device's rate) when that differs from the file's. `buckets` peaks
/// are measured on the file as read. Only files inside the runs folder are served.
#[tauri::command]
async fn read_stem_pcm(app: AppHandle, path: String, target_rate: Option<u32>, buckets: Option<u32>) -> Result<Response, AppError> {
    let root = runs_root(&app)?;
    let file = checked_stem_path(&root, Path::new(&path))?;
    let bytes = tokio::fs::read(&file).await.map_err(|e| AppError::io("reading a stem", e))?;
    let buckets = buckets.unwrap_or(0).min(100_000) as usize;
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    // 16-bit FLAC parts are stored at the run's gain (storage prototype): played at the track's level.
    let unscale = 1.0 / contract::stored_gain(&file);
    let out = tokio::task::spawn_blocking(move || toolshed_pcm::prepare_scaled(&bytes, target_rate, buckets, unscale))
        .await
        .map_err(|e| AppError::new(ErrorKind::Io, format!("reading {name}: {e}")))?
        .map_err(|e| AppError::new(ErrorKind::InvalidInput, format!("{name}: {e}")))?;
    Ok(Response::new(out))
}

fn checked_stem_path(root: &Path, path: &Path) -> Result<PathBuf, AppError> {
    let denied = || AppError::new(ErrorKind::InvalidInput, format!("Refusing to read outside the runs folder: {}", path.display()));
    let root = dunce::canonicalize(root).map_err(|_| denied())?;
    let file = dunce::canonicalize(path).map_err(|e| AppError::io("opening a stem", e))?;
    if file.starts_with(&root) && file.is_file() {
        Ok(file)
    } else {
        Err(denied())
    }
}

// ---------- export ----------

#[derive(Debug, Serialize)]
struct ExportTarget {
    path: String,
}

#[derive(Debug, Serialize)]
struct ExportDone {
    path: String,
    bytes: u64,
}

#[derive(Debug, Deserialize)]
struct StemRef {
    name: String,
    path: String,
}

#[derive(Debug, Serialize)]
struct StemsExported {
    folder: String,
    files: Vec<String>,
}

/// Folder for exports without a dialog, when `MUSIC_ENCODER_EXPORT_DIR` is set (automation).
fn export_dir_override() -> Result<Option<PathBuf>, AppError> {
    match std::env::var(export::ENV_EXPORT_DIR) {
        Ok(dir) if !dir.trim().is_empty() => {
            let dir = PathBuf::from(dir.trim());
            std::fs::create_dir_all(&dir).map_err(|e| AppError::io("creating the export folder", e))?;
            Ok(Some(dir))
        }
        _ => Ok(None),
    }
}

/// Ask where to save the mix and open the file. `None` = the user closed the dialog.
/// (`async` attribute: runs off the main thread, as the blocking dialog requires.)
#[tauri::command(async)]
fn export_begin(app: AppHandle, state: State<'_, ExportState>, suggested_name: String) -> Result<Option<ExportTarget>, AppError> {
    let name = export::safe_wav_name(&suggested_name);
    let dest = match export_dir_override()? {
        Some(dir) => export::unique_path(&dir, &name),
        None => {
            let picked = app
                .dialog()
                .file()
                .set_title("Save the mix")
                .set_file_name(&name)
                .add_filter("WAV audio", &["wav"])
                .blocking_save_file();
            let Some(picked) = picked else { return Ok(None) };
            let path = picked
                .into_path()
                .map_err(|e| AppError::new(ErrorKind::InvalidInput, format!("Cannot save to that location: {e}")))?;
            export::with_wav_extension(path)
        }
    };
    let export = ActiveExport::begin(dest)?;
    let target = ExportTarget { path: export.dest().to_string_lossy().into_owned() };
    // A previous export that never finished is abandoned.
    if let Some(old) = state.active.lock().unwrap().replace(export) {
        old.abort();
    }
    Ok(Some(target))
}

/// Append raw bytes (the request body) to the export in progress.
#[tauri::command]
fn export_chunk(request: Request<'_>, state: State<'_, ExportState>) -> Result<u64, AppError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::new(ErrorKind::InvalidInput, "export_chunk expects raw bytes"));
    };
    let mut active = state.active.lock().unwrap();
    let Some(export) = active.as_mut() else {
        return Err(AppError::new(ErrorKind::InvalidInput, "No export is in progress."));
    };
    match export.write(bytes) {
        Ok(total) => Ok(total),
        Err(e) => {
            if let Some(failed) = active.take() {
                failed.abort();
            }
            Err(e)
        }
    }
}

#[tauri::command]
fn export_finish(state: State<'_, ExportState>) -> Result<ExportDone, AppError> {
    let Some(export) = state.active.lock().unwrap().take() else {
        return Err(AppError::new(ErrorKind::InvalidInput, "No export is in progress."));
    };
    let (path, bytes) = export.finish()?;
    Ok(ExportDone { path: path.to_string_lossy().into_owned(), bytes })
}

#[tauri::command]
fn export_abort(state: State<'_, ExportState>) -> bool {
    match state.active.lock().unwrap().take() {
        Some(export) => {
            export.abort();
            true
        }
        None => false,
    }
}

/// Copy the chosen stems (files inside the runs folder) into a folder the user
/// picks. `None` = the user closed the dialog. The phone has its own (mobile/export.rs).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
fn export_stems(app: AppHandle, stems: Vec<StemRef>, base_name: String) -> Result<Option<StemsExported>, AppError> {
    let root = runs_root(&app)?;
    let mut sources = Vec::with_capacity(stems.len());
    for stem in &stems {
        sources.push((stem.name.clone(), checked_stem_path(&root, Path::new(&stem.path))?));
    }
    if sources.is_empty() {
        return Err(AppError::new(ErrorKind::InvalidInput, "No part was selected for export."));
    }
    let folder = match export_dir_override()? {
        Some(dir) => dir,
        None => {
            let picked = app.dialog().file().set_title("Choose a folder for the parts").blocking_pick_folder();
            let Some(picked) = picked else { return Ok(None) };
            picked
                .into_path()
                .map_err(|e| AppError::new(ErrorKind::InvalidInput, format!("Cannot save to that location: {e}")))?
        }
    };
    let base = export::safe_wav_name(&base_name);
    let base = base.trim_end_matches(".wav");
    let files = export::copy_stems(&sources, &folder, base)?;
    Ok(Some(StemsExported {
        folder: folder.to_string_lossy().into_owned(),
        files: files.into_iter().map(|p| p.to_string_lossy().into_owned()).collect(),
    }))
}

// ---------- the engine setup ----------

/// What the first-launch setup would do on this machine, and whether it has run.
#[tauri::command]
async fn setup_status(app: AppHandle, state: State<'_, SetupState>) -> Result<setup::SetupStatus, AppError> {
    let layout = setup_layout(&app)?;
    let platform = setup_platform();
    let gpu = match &platform {
        Ok(p) if p.builds.contains(&setup::TorchBuild::Cuda) => setup::detect_nvidia(p.windows).await,
        _ => None,
    };
    let running = state.active.lock().unwrap().is_some();
    let found = status(&app).map(|s| s.found && s.source == CommandSource::Installed).unwrap_or(false);
    Ok(setup::status(
        platform,
        setup_manifest(&app).map(|(_, m)| m),
        &layout,
        gpu,
        running,
        found,
        std::env::consts::OS.to_string(),
    ))
}

/// Download and install the engine with the chosen PyTorch build, streaming progress.
#[tauri::command]
async fn setup_start(
    app: AppHandle,
    state: State<'_, SetupState>,
    runs: State<'_, RunState>,
    torch: setup::TorchBuild,
    on_event: Channel<setup::SetupEvent>,
) -> Result<setup::SetupRecord, AppError> {
    if runs.active.lock().unwrap().is_some() {
        return Err(AppError::new(ErrorKind::Busy, "A track is being separated. Wait for it to finish, then set up the engine."));
    }
    if app.try_state::<playalong::PlayAlongState>().is_some_and(|s| s.is_busy()) {
        return Err(AppError::new(ErrorKind::Busy, "Chords, a tab or lyrics are being made. Wait for them, or stop them, then set up the engine."));
    }
    let platform = setup_platform().map_err(|r| setup::failure("unsupported", r, ""))?;
    let (bundle, manifest) = setup_manifest(&app).map_err(|r| setup::failure("unsupported", r, ""))?;
    if !platform.builds.contains(&torch) {
        return Err(AppError::new(ErrorKind::InvalidInput, "That version of the engine is not offered on this system."));
    }
    let token = Arc::new(setup::SetupCancel::default());
    {
        let mut active = state.active.lock().unwrap();
        if active.is_some() {
            return Err(AppError::new(ErrorKind::Busy, "The engine is already being set up."));
        }
        *active = Some(token.clone());
    }
    let _guard = SetupGuard(state.inner());
    let plan = setup::SetupPlan {
        platform,
        layout: setup_layout(&app)?,
        bundle,
        manifest,
        torch,
        resource_dir: app.path().resource_dir().ok(),
    };
    let emit = move |event: setup::SetupEvent| {
        let _ = on_event.send(event);
    };
    setup::run_setup(&plan, &token, &emit).await
}

#[tauri::command]
fn setup_cancel(state: State<'_, SetupState>) -> bool {
    match state.active.lock().unwrap().as_ref() {
        Some(token) => {
            token.cancel();
            true
        }
        None => false,
    }
}

/// Kill the engine if a track is being processed. Called when the window or the app goes
/// away: nothing would read the result, and the separator would keep the GPU busy for minutes.
fn kill_running_engine(app: &AppHandle) {
    if let Some(state) = app.try_state::<RunState>() {
        if let Some(token) = state.active.lock().unwrap().as_ref() {
            token.kill_now();
        }
    }
    if let Some(state) = app.try_state::<playalong::PlayAlongState>() {
        state.kill_now();
    }
    if let Some(state) = app.try_state::<SetupState>() {
        if let Some(token) = state.active.lock().unwrap().as_ref() {
            token.kill_now();
        }
    }
}

/// The activity log (activity.rs), kept next to the settings; none before `setup` made it.
pub(crate) fn activity_log(app: &AppHandle) -> Option<State<'_, activity::ActivityLog>> {
    app.try_state::<activity::ActivityLog>()
}

/// One line from the page: an app event worth having in a bug report (a failed export, audio
/// that would not start...). `kind` is one short word.
#[tauri::command]
fn activity_note(app: AppHandle, kind: String, message: String) {
    let kind: String = kind.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(12).collect();
    let kind = if kind.is_empty() { "app".to_string() } else { kind };
    if let Some(log) = activity_log(&app) {
        log.note(&kind, &message.chars().take(4000).collect::<String>());
    }
}

/// Ask where to save the activity log and write it there, the home folder and user name
/// hidden. `None` = the user closed the dialog. (`async`: the dialog blocks.)
#[tauri::command(async)]
fn activity_save(app: AppHandle) -> Result<Option<String>, AppError> {
    let name = activity::suggested_name(SystemTime::now());
    let dest = match export_dir_override()? {
        Some(dir) => export::unique_path(&dir, &name),
        None => {
            let picked = app
                .dialog()
                .file()
                .set_title("Save the activity log")
                .set_file_name(&name)
                .add_filter("Text", &["txt"])
                .blocking_save_file();
            let Some(picked) = picked else { return Ok(None) };
            picked
                .into_path()
                .map_err(|e| AppError::new(ErrorKind::InvalidInput, format!("Cannot save to that location: {e}")))?
        }
    };
    let log = activity_log(&app).map(|l| l.read_all()).unwrap_or_default();
    let header = vec![
        format!("Saved {} by Toolshed {}", activity::iso_utc(SystemTime::now()), app.package_info().version),
        format!("System: {} {}", std::env::consts::OS, std::env::consts::ARCH),
    ];
    let (home, user) = activity::home_and_user();
    let text = activity::report(&log, &header, home.as_deref(), user.as_deref());
    std::fs::write(&dest, text).map_err(|e| AppError::io("saving the activity log", e))?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The phone app: in-process separation and playback, no engine process (mobile/mod.rs).
    #[cfg(target_os = "android")]
    mobile::run();
    #[cfg(not(target_os = "android"))]
    desktop();
}

#[cfg(any(windows, target_os = "macos"))]
mod updates;

#[cfg(not(target_os = "android"))]
fn desktop() {
    let builder = tauri::Builder::default();
    #[cfg(any(windows, target_os = "macos"))]
    let builder = updates::register(builder);
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(RunState::default())
        .manage(ExportState::default())
        .manage(playalong::PlayAlongState::default())
        .manage(playalong::CloseGate::default())
        .manage(SetupState::default())
        .setup(|app| {
            // The activity log lives next to the settings file (the same folder in every build).
            if let Some(dir) = settings_path(app.handle()).ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
                let log = activity::ActivityLog::new(dir);
                log.note("app", &format!("Toolshed {} started ({} {})", app.package_info().version, std::env::consts::OS, std::env::consts::ARCH));
                app.manage(log);
            }
            // The main window is made here, not from the config ("create": false), so that it
            // starts in the saved appearance: hidden, given its paper, then shown (paper.rs).
            // The interface size too, before the window is shown, so the page never jumps size.
            let saved = settings_path(app.handle()).ok().map(|p| config::load_settings(&p)).unwrap_or_default();
            let theme = paper::theme_for(saved.appearance.as_deref());
            let zoom = paper::zoom_for(saved.interface_zoom);
            if let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() {
                let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.theme(theme).build()?;
                if zoom != 1.0 {
                    if let Err(e) = window.set_zoom(zoom) {
                        eprintln!("interface size: {e}");
                    }
                }
                paper::show_on_paper(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Destroyed => kill_running_engine(window.app_handle()),
            // Practice memory (a prototype, only when the page asked): the page writes first.
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if playalong::hold_close(window.app_handle(), playalong::HeldClose::Window(window.label().to_string())) {
                    api.prevent_close();
                }
            }
            // The system switched between light and dark: the page follows by itself
            // (design/night.css), the window behind it here.
            tauri::WindowEvent::ThemeChanged(theme) => {
                if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                    let _ = webview.set_background_color(Some(paper::paper(*theme)));
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(any(windows, target_os = "macos"))]
            updates::check_update,
            #[cfg(any(windows, target_os = "macos"))]
            updates::install_update,
            engine_status,
            set_engine_command,
            set_engine_model,
            engine_models,
            resolve_link,
            search_tracks,
            library_list,
            library_find,
            library_open,
            library_delete,
            link_from_shortcut,
            start_run,
            separate_again,
            rework_track,
            cancel_run,
            read_stem_pcm,
            export_begin,
            export_chunk,
            export_finish,
            export_abort,
            export_stems,
            playalong::playalong_load,
            playalong::playalong_run,
            playalong::playalong_cancel,
            playalong::chord_sheet_save,
            playalong::chord_edits_save,
            playalong::practice_load,
            playalong::practice_save,
            playalong::drills_load,
            playalong::drills_save,
            playalong::practice_watch_close,
            playalong::practice_flushed,
            playalong::speech_model_ready,
            setup_status,
            setup_start,
            setup_cancel,
            activity_note,
            activity_save,
            get_appearance,
            set_appearance,
            get_interface_zoom,
            set_interface_zoom
        ])
        .build(tauri::generate_context!())
        .expect("error while running the Toolshed app")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => kill_running_engine(app),
            tauri::RunEvent::ExitRequested { code, api, .. } => {
                if playalong::hold_close(app, playalong::HeldClose::Exit(code.unwrap_or(0))) {
                    api.prevent_exit();
                }
            }
            _ => {}
        });
}

/// A file that is not there (moved, deleted, or a folder): its name in the message, which the
/// error panel shows, and the full path in the details under it.
fn missing_file(input: &str) -> AppError {
    let name = Path::new(input)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| input.to_string());
    AppError::new(
        ErrorKind::InvalidInput,
        format!("“{name}” is not there any more: it was moved, renamed or deleted."),
    )
    .with_details(format!("Path: {input}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One run of the real mock engine as `process_into_library` ends it: the engine, what it had
    /// saved, the clean-up. `None` without node. `stop` cancels at the first event it accepts.
    async fn mock_run(run_dir: &Path, env: &[(&str, &str)], stop: Option<fn(&contract::EngineEvent) -> bool>) -> Option<Result<EngineResult, AppError>> {
        config::find_program("node")?;
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("mock-engine").join("mock-engine.mjs");
        let command = config::EngineCommand {
            program: "node".into(),
            args: vec![script.to_string_lossy().into_owned()],
            extra_args: vec!["--device".into(), "cpu".into()],
            model: None,
            source: config::CommandSource::Env,
        };
        std::fs::create_dir_all(run_dir).unwrap();
        let input = run_dir.with_extension("mp4");
        std::fs::write(&input, b"not really a video").unwrap();
        let mut extra_env = vec![("MOCK_ENGINE_DURATION".to_string(), "2".to_string()), ("MOCK_ENGINE_STEP_MS".into(), "1".into())];
        extra_env.extend(env.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        let token = Arc::new(CancelToken::default());
        let outcome = runner::run_engine(
            RunSpec { command: &command, input: &input.to_string_lossy(), run_dir, extra_env },
            token.clone(),
            |m| {
                if let (RunMessage::Engine { event }, Some(stop)) = (&m, stop) {
                    if stop(event) {
                        token.cancel();
                    }
                }
            },
        )
        .await;
        let log = activity::RunLog::new(None, "a test");
        Some(or_saved(outcome, run_dir, &log, |_| true).map_err(|e| clean_up_run(e, run_dir)))
    }

    #[tokio::test]
    async fn an_error_a_crash_or_a_stop_after_the_result_keeps_the_finished_song() {
        let root = tempfile::tempdir().unwrap();
        let finding_chords: fn(&contract::EngineEvent) -> bool = |e| e.message == "Finding the chords";
        for (name, after, stop) in [
            ("20261225-100000-failed", "fail", None),
            ("20261225-100001-crashed", "crash", None),
            ("20261225-100002-stopped", "hang", Some(finding_chords)),
        ] {
            let dir = root.path().join(name);
            let Some(outcome) = mock_run(&dir, &[("MOCK_ENGINE_AFTER_RESULT", after)], stop).await else { return eprintln!("node not found; skipped") };
            let result = outcome.unwrap_or_else(|e| panic!("{name}: {}", e.message));
            assert_eq!(result.stems.len(), 6, "{name}");
            assert!(result.stems.iter().all(|s| Path::new(&s.path).is_file()), "{name}");
        }
        let lib = library::scan(root.path(), None);
        assert_eq!((lib.entries.len(), lib.unfinished.len(), lib.damaged.len()), (3, 0, 0));
    }

    #[tokio::test]
    async fn a_run_that_ends_before_its_result_is_cleaned_up_as_before() {
        let root = tempfile::tempdir().unwrap();
        let stopped = root.path().join("20261225-100000-stopped");
        let Some(outcome) = mock_run(&stopped, &[("MOCK_ENGINE_STEP_MS", "50")], Some(|e| e.stage == "separate")).await else { return };
        assert_eq!(outcome.unwrap_err().kind, ErrorKind::Cancelled);
        assert!(!stopped.exists());

        let failed = root.path().join("20261225-100001-failed");
        let e = mock_run(&failed, &[("MOCK_ENGINE_FAIL", "separate")], None).await.unwrap().unwrap_err();
        assert_eq!(e.kind, ErrorKind::EngineFailed);
        assert!(e.details.unwrap().starts_with("Output folder: "));
        let lib = library::scan(root.path(), None);
        assert_eq!((lib.entries.len(), lib.unfinished.len(), lib.damaged.len()), (0, 1, 0));
    }

    #[test]
    fn a_stop_never_removes_a_result_that_does_not_open() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("20261225-100000-x");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(library::RESULT_FILE), "{oops").unwrap();
        let log = activity::RunLog::new(None, "a test");
        let e = or_saved(Err(runner::cancelled()), &dir, &log, |_| true).unwrap_err();
        assert_eq!(clean_up_run(e, &dir).kind, ErrorKind::Cancelled);
        assert!(dir.exists());
        assert_eq!(library::scan(root.path(), None).damaged.len(), 1);
    }

    #[tokio::test]
    async fn a_change_of_parts_is_only_taken_as_saved_when_the_revision_moved() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("20261225-100000-x");
        let Some(first) = mock_run(&dir, &[], None).await else { return };
        let before = first.unwrap().stem_revision;
        let log = activity::RunLog::new(None, "a test");
        let stopped = || or_saved(Err(runner::cancelled()), &dir, &log, |now| before != now.stem_revision);
        assert_eq!(stopped().unwrap_err().kind, ErrorKind::Cancelled);
        let path = dir.join(library::RESULT_FILE);
        let mut saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        saved["stem_revision"] = "new".into();
        std::fs::write(&path, saved.to_string()).unwrap();
        assert_eq!(stopped().unwrap().stem_revision.as_deref(), Some("new"));
    }

    #[test]
    fn a_missing_file_is_named_and_its_path_kept_in_the_details() {
        // A full path in the platform's own form: the message names the file, the details keep the path.
        let path = if cfg!(windows) { r"C:\Users\me\Music\take 3.wav" } else { "/Users/me/Music/take 3.wav" };
        let e = missing_file(path);
        assert!(matches!(e.kind, ErrorKind::InvalidInput));
        assert_eq!(e.message, "“take 3.wav” is not there any more: it was moved, renamed or deleted.");
        assert_eq!(e.details.as_deref(), Some(format!("Path: {path}").as_str()));
    }

    #[test]
    fn stem_reads_are_confined_to_the_runs_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("runs");
        std::fs::create_dir_all(root.join("r1").join("stems")).unwrap();
        let stem = root.join("r1").join("stems").join("a.wav");
        std::fs::write(&stem, b"RIFF").unwrap();
        let outside = dir.path().join("secret.txt");
        std::fs::write(&outside, b"x").unwrap();

        assert!(checked_stem_path(&root, &stem).is_ok());
        let sneaky = root.join("r1").join("..").join("..").join("secret.txt");
        assert_eq!(checked_stem_path(&root, &sneaky).unwrap_err().kind, ErrorKind::InvalidInput);
        assert_eq!(checked_stem_path(&root, &outside).unwrap_err().kind, ErrorKind::InvalidInput);
        assert_eq!(checked_stem_path(&root, &root.join("r1")).unwrap_err().kind, ErrorKind::InvalidInput);
        assert!(checked_stem_path(&root, &root.join("missing.wav")).is_err());
    }
}
