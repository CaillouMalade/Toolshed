//! Tauri core: commands the UI calls (see src/api.ts).
//!
//! - `engine_status` / `set_engine_command`: which engine will run, and whether it exists.
//! - `start_run`: run the engine on one file, streaming progress over a Channel;
//!   resolves with the parsed result.json once the engine exits.
//! - `cancel_run`: kill the running engine.
//! - `read_stem`: hand a stem WAV's bytes to the webview (only from the runs folder).

pub mod config;
pub mod contract;
pub mod error;
pub mod runner;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::Serialize;
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};

use config::{CommandSource, Settings};
use contract::EngineResult;
use error::{AppError, ErrorKind};
use runner::{CancelToken, RunMessage, RunSpec};

#[derive(Default)]
struct RunState {
    active: Mutex<Option<Arc<CancelToken>>>,
}

/// Clears the "run in progress" slot however `start_run` exits.
struct ActiveGuard<'a>(&'a RunState);

impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        *self.0.active.lock().unwrap() = None;
    }
}

#[derive(Debug, Serialize)]
struct EngineStatus {
    command: Vec<String>,
    extra_args: Vec<String>,
    source: CommandSource,
    resolved_program: Option<String>,
    found: bool,
    runs_dir: String,
}

#[derive(Debug, Serialize)]
struct RunOutcome {
    run_dir: String,
    result: EngineResult,
}

fn runs_root(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::new(ErrorKind::Io, format!("no app data folder: {e}")))?;
    Ok(dir.join("runs"))
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| AppError::new(ErrorKind::Io, format!("no app config folder: {e}")))?;
    Ok(dir.join("settings.json"))
}

fn current_command(app: &AppHandle) -> Result<config::EngineCommand, AppError> {
    let settings = config::load_settings(&settings_path(app)?);
    let env = std::env::var(config::ENV_VAR).ok();
    let env_args = std::env::var(config::ENV_VAR_ARGS).ok();
    config::resolve_command(
        env.as_deref(),
        settings.engine_command.as_deref(),
        env_args.as_deref(),
        settings.engine_extra_args.as_deref(),
    )
}

fn status(app: &AppHandle) -> Result<EngineStatus, AppError> {
    let cmd = current_command(app)?;
    let resolved = config::find_program(&cmd.program);
    Ok(EngineStatus {
        command: cmd.argv(),
        extra_args: cmd.extra_args.clone(),
        source: cmd.source,
        found: resolved.is_some(),
        resolved_program: resolved.map(|p| p.to_string_lossy().into_owned()),
        runs_dir: runs_root(app)?.to_string_lossy().into_owned(),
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
    config::save_settings(&settings_path(&app)?, &Settings { engine_command: command, engine_extra_args: extra_args })?;
    status(&app)
}

#[tauri::command]
async fn start_run(
    app: AppHandle,
    state: State<'_, RunState>,
    input: String,
    on_event: Channel<RunMessage>,
) -> Result<RunOutcome, AppError> {
    let input = PathBuf::from(&input);
    if !input.is_file() {
        return Err(AppError::new(ErrorKind::InvalidInput, format!("Not a file: {}", input.display())));
    }

    let cmd = current_command(&app)?;
    if config::find_program(&cmd.program).is_none() {
        return Err(AppError::new(
            ErrorKind::EngineNotFound,
            format!(
                "Engine not found: '{}'. Install the engine, or set the engine command in Settings or the {} environment variable.",
                cmd.program,
                config::ENV_VAR
            ),
        ));
    }

    let token = Arc::new(CancelToken::default());
    {
        let mut active = state.active.lock().unwrap();
        if active.is_some() {
            return Err(AppError::new(ErrorKind::Busy, "A track is already being processed."));
        }
        *active = Some(token.clone());
    }
    let _guard = ActiveGuard(state.inner());

    let root = runs_root(&app)?;
    std::fs::create_dir_all(&root).map_err(|e| AppError::io("creating the runs folder", e))?;
    config::prune_runs(&root, config::KEEP_RUNS.saturating_sub(1));
    let run_dir = config::new_run_dir(&root, &input, SystemTime::now());
    std::fs::create_dir_all(&run_dir).map_err(|e| AppError::io("creating the run folder", e))?;

    let mut argv = cmd.argv();
    argv.extend(runner::engine_args(&input, &run_dir, &cmd.extra_args));
    let _ = on_event.send(RunMessage::Started {
        run_dir: run_dir.to_string_lossy().into_owned(),
        command: argv.join(" "),
    });

    let outcome = runner::run_engine(
        RunSpec { command: &cmd, input: &input, run_dir: &run_dir, extra_env: vec![] },
        token,
        |m| {
            let _ = on_event.send(m);
        },
    )
    .await;

    match outcome {
        Ok(result) => Ok(RunOutcome { run_dir: run_dir.to_string_lossy().into_owned(), result }),
        Err(e) if e.kind == ErrorKind::Cancelled => {
            // Partial output of a cancelled run is useless; remove our own folder.
            let _ = std::fs::remove_dir_all(&run_dir);
            Err(e)
        }
        Err(mut e) => {
            let folder = format!("Output folder: {}", run_dir.display());
            e.details = Some(match e.details.take() {
                Some(d) => format!("{folder}\n\n{d}"),
                None => folder,
            });
            Err(e)
        }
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

/// Raw bytes of a stem file. Only files inside the runs folder are served,
/// so the webview cannot use this to read arbitrary files.
#[tauri::command]
async fn read_stem(app: AppHandle, path: String) -> Result<Response, AppError> {
    let root = runs_root(&app)?;
    let file = checked_stem_path(&root, Path::new(&path))?;
    let bytes = tokio::fs::read(&file).await.map_err(|e| AppError::io("reading a stem", e))?;
    Ok(Response::new(bytes))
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(RunState::default())
        .invoke_handler(tauri::generate_handler![engine_status, set_engine_command, start_run, cancel_run, read_stem])
        .run(tauri::generate_context!())
        .expect("error while running the Music Encoder app");
}

#[cfg(test)]
mod tests {
    use super::*;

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
