//! Which engine command to run, and where runs are stored.
//!
//! Precedence: `MUSIC_ENCODER_ENGINE` env var > `engine_command` in
//! settings.json (app config dir, editable from the UI) > in development
//! builds, the engine's virtualenv in this source checkout (`engine/.venv`) >
//! the engine installed for the app (`<app local data>/engine`, put there by
//! `engine/scripts/install-for-app.ps1` or `.sh`) > the default
//! `music-encoder-engine` on PATH. Extra engine options that must
//! come after `process ...` (e.g. `--device cpu`) come from
//! `MUSIC_ENCODER_ENGINE_ARGS` > `engine_extra_args` in settings. The
//! separation model chosen in the UI is `engine_model` in settings.
//!
//! The command is a command line, so a script can be used directly, e.g.
//! `node C:\path\app\mock-engine\mock-engine.mjs` or
//! `C:\path\engine\.venv\Scripts\music-encoder-engine.exe`.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, ErrorKind};

pub const ENV_VAR: &str = "MUSIC_ENCODER_ENGINE";
pub const ENV_VAR_ARGS: &str = "MUSIC_ENCODER_ENGINE_ARGS";
pub const DEFAULT_PROGRAM: &str = "music-encoder-engine";
/// Puts all of the app's own folders (runs, settings, the installed engine) under one folder:
/// for a check that must not touch the user's library or engine.
pub const ENV_DATA_DIR: &str = "MUSIC_ENCODER_DATA_DIR";

/// Where the app keeps the library of runs, its settings and its installed engine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataDirs {
    pub runs: PathBuf,
    pub settings: PathBuf,
    /// The app's local data: the engine the setup installs (`engine`, `python`, `tools`...).
    pub local: PathBuf,
}

/// The app's folders. `override_dir` (`MUSIC_ENCODER_DATA_DIR`) puts everything under it. A
/// development build (`dev_checkout` = its source checkout) keeps its runs and settings apart
/// per checkout, so two checkouts running at once never list, open or delete each other's
/// runs, nor change each other's settings; it still uses the shared installed engine. A
/// release build uses the platform's folders as they are.
pub fn data_dirs(
    override_dir: Option<&str>,
    app_data: &Path,
    app_config: &Path,
    app_local: &Path,
    dev_checkout: Option<&Path>,
) -> DataDirs {
    if let Some(dir) = override_dir.map(str::trim).filter(|d| !d.is_empty()) {
        let dir = PathBuf::from(dir);
        return DataDirs { runs: dir.join("runs"), settings: dir.join("settings.json"), local: dir.join("local") };
    }
    match dev_checkout {
        Some(checkout) => {
            let id = checkout_id(checkout);
            DataDirs {
                runs: app_data.join("dev-runs").join(&id),
                settings: app_config.join("dev-settings").join(&id).join("settings.json"),
                local: app_local.to_path_buf(),
            }
        }
        None => DataDirs {
            runs: app_data.join("runs"),
            settings: app_config.join("settings.json"),
            local: app_local.to_path_buf(),
        },
    }
}

/// The source checkout of this development build (`app/src-tauri` is two folders down).
pub fn dev_checkout() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        Path::new(env!("CARGO_MANIFEST_DIR")).parent().and_then(Path::parent).map(Path::to_path_buf)
    } else {
        None
    }
}

/// A folder name for a checkout: its own name, readable, then a hash of its whole path (two
/// checkouts can share a name). Case-insensitive on Windows, where the path's case can vary.
pub fn checkout_id(checkout: &Path) -> String {
    let full = checkout.to_string_lossy().replace('\\', "/");
    let full = if cfg!(windows) { full.to_lowercase() } else { full };
    let full = full.trim_end_matches('/');
    // FNV-1a, 32 bits: stable across builds and Rust versions, unlike DefaultHasher.
    let mut hash: u32 = 0x811c_9dc5;
    for b in full.bytes() {
        hash ^= u32::from(b);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    let name: String = full
        .rsplit('/')
        .next()
        .unwrap_or("")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(40)
        .collect();
    let name = if name.is_empty() { "checkout".to_string() } else { name };
    format!("{name}-{hash:08x}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandSource {
    Env,
    Settings,
    /// The engine virtualenv of this source checkout (development builds only).
    DevVenv,
    /// The engine installed for the app in its local data folder (`install-for-app`).
    Installed,
    Default,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineCommand {
    pub program: String,
    /// Arguments before `process` (e.g. the script for `node script.mjs`).
    pub args: Vec<String>,
    /// Arguments appended after `--json` (engine options such as `--device cpu`).
    pub extra_args: Vec<String>,
    /// Separation model chosen in Settings (`--model <name>`); `None` = the engine's default.
    pub model: Option<String>,
    pub source: CommandSource,
}

impl EngineCommand {
    pub fn argv(&self) -> Vec<String> {
        std::iter::once(self.program.clone()).chain(self.args.iter().cloned()).collect()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_extra_args: Option<String>,
    /// Name from `music-encoder-engine models`; absent = the engine's default model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_model: Option<String>,
    /// `light` or `dark` (Settings, Appearance); absent = as the system is set (since v0.3.2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<String>,
    /// The interface size (Settings, Interface size) as a zoom factor; absent = 100 % (since v0.4.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interface_zoom: Option<f64>,
}

pub fn load_settings(path: &Path) -> Settings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_settings(path: &Path, settings: &Settings) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::io("creating the settings folder", e))?;
    }
    let json = serde_json::to_string_pretty(settings).expect("settings serialise");
    std::fs::write(path, json).map_err(|e| AppError::io("writing settings.json", e))
}

/// Split a command line into words. Double quotes group words containing
/// spaces; backslashes are literal (Windows paths). No other shell syntax.
pub fn split_command_line(s: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut in_quotes = false;
    for ch in s.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                in_word = true;
            }
            c if c.is_whitespace() && !in_quotes => {
                if in_word {
                    words.push(std::mem::take(&mut cur));
                    in_word = false;
                }
            }
            c => {
                cur.push(c);
                in_word = true;
            }
        }
    }
    if in_quotes {
        return Err("unbalanced double quote".into());
    }
    if in_word {
        words.push(cur);
    }
    Ok(words)
}

/// Where the command comes from, highest priority first.
#[derive(Debug, Clone, Default)]
pub struct CommandInputs<'a> {
    /// `MUSIC_ENCODER_ENGINE`.
    pub env: Option<&'a str>,
    /// `engine_command` in settings.json.
    pub settings: Option<&'a str>,
    /// `MUSIC_ENCODER_ENGINE_ARGS`.
    pub extra_env: Option<&'a str>,
    /// `engine_extra_args` in settings.json.
    pub extra_settings: Option<&'a str>,
    /// `engine_model` in settings.json.
    pub model: Option<&'a str>,
    /// Engine program found in this checkout's `engine/.venv` (see `dev_engine_program`).
    pub dev_program: Option<&'a Path>,
    /// Engine program installed for the app (see `installed_engine_in`).
    pub installed_program: Option<&'a Path>,
}

/// Pick the command (and extra options) from env / settings / dev checkout / default.
pub fn resolve_command(inputs: CommandInputs<'_>) -> Result<EngineCommand, AppError> {
    let CommandInputs { env, settings, extra_env, extra_settings, model, dev_program, installed_program } = inputs;
    // A found program, used as a path (it may contain spaces and must not be split).
    let found = dev_program
        .map(|p| (p, CommandSource::DevVenv))
        .or(installed_program.map(|p| (p, CommandSource::Installed)));
    let (line, source) = match (env.map(str::trim), settings.map(str::trim), found) {
        (Some(e), _, _) if !e.is_empty() => (Some(e.to_string()), CommandSource::Env),
        (_, Some(s), _) if !s.is_empty() => (Some(s.to_string()), CommandSource::Settings),
        (_, _, Some((_, source))) => (None, source),
        _ => (Some(DEFAULT_PROGRAM.to_string()), CommandSource::Default),
    };
    let mut words = match (&line, found) {
        (Some(line), _) => split_command_line(line)
            .map_err(|e| AppError::new(ErrorKind::EngineNotFound, format!("engine command {line:?}: {e}")))?,
        (None, Some((program, _))) => vec![program.to_string_lossy().into_owned()],
        (None, None) => unreachable!("a missing command line implies a found program"),
    };
    if words.is_empty() {
        return Err(AppError::new(ErrorKind::EngineNotFound, "engine command is empty"));
    }
    let program = words.remove(0);
    let extra_line = [extra_env, extra_settings]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .unwrap_or("");
    let extra_args = split_command_line(extra_line)
        .map_err(|e| AppError::new(ErrorKind::InvalidInput, format!("extra engine arguments {extra_line:?}: {e}")))?;
    let model = model.map(str::trim).filter(|m| !m.is_empty()).map(str::to_string);
    Ok(EngineCommand { program, args: words, extra_args, model, source })
}

/// Where `uv sync` puts the engine's console script inside `engine/`.
#[cfg(windows)]
const VENV_ENGINE: &[&str] = &[".venv", "Scripts", "music-encoder-engine.exe"];
#[cfg(not(windows))]
const VENV_ENGINE: &[&str] = &[".venv", "bin", "music-encoder-engine"];

/// Folder, inside the app's local data folder, where `install-for-app` puts the engine's
/// environment (`%LOCALAPPDATA%\dev.musicencoder.app\engine` on Windows).
pub const INSTALLED_ENGINE_DIR: &str = "engine";

/// Where the installed engine's program would be, whether or not it exists.
pub fn installed_engine_path(app_local_data_dir: &Path) -> PathBuf {
    let mut path = app_local_data_dir.join(INSTALLED_ENGINE_DIR);
    path.extend(&VENV_ENGINE[1..]);
    path
}

/// The engine installed for the app, if `install-for-app` has been run. Release builds
/// rely on this: an installed app finds its engine with nothing to configure.
pub fn installed_engine_in(app_local_data_dir: &Path) -> Option<PathBuf> {
    let path = installed_engine_path(app_local_data_dir);
    path.is_file().then(|| dunce::canonicalize(&path).unwrap_or(path))
}

/// The engine console script in `<repo>/engine/.venv`, if it has been created.
/// `app_manifest_dir` is `<repo>/app/src-tauri`.
pub fn venv_engine_in(app_manifest_dir: &Path) -> Option<PathBuf> {
    let repo = app_manifest_dir.parent()?.parent()?;
    let mut path = repo.join("engine");
    path.extend(VENV_ENGINE);
    path.is_file().then(|| dunce::canonicalize(&path).unwrap_or(path))
}

/// Development builds (`tauri dev`, `cargo test`) use the engine of the source
/// checkout they were built from, so the app works right after `uv sync` with
/// nothing to configure. Release builds return `None`: an installed app must
/// not depend on, or reveal, the path of the machine that built it.
pub fn dev_engine_program() -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        venv_engine_in(Path::new(env!("CARGO_MANIFEST_DIR")))
    } else {
        None
    }
}

/// Absolute path of `program` if it exists: a path is checked directly, a
/// bare name is searched on PATH (with PATHEXT on Windows).
pub fn find_program(program: &str) -> Option<PathBuf> {
    let p = Path::new(program);
    if p.components().count() > 1 || p.is_absolute() {
        return if p.is_file() { Some(dunce::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())) } else { None };
    }
    which::which(program).ok()
}

/// `<runs_root>/<YYYYMMDD-HHMMSS>-<input name>`; adds a suffix if it exists.
pub fn new_run_dir(runs_root: &Path, input: &Path, now: SystemTime) -> PathBuf {
    new_run_dir_named(runs_root, input.file_stem().and_then(|s| s.to_str()).unwrap_or("track"), now)
}

/// `<runs_root>/<YYYYMMDD-HHMMSS>-<name>` for a run without a file name (a link: its title).
pub fn new_run_dir_named(runs_root: &Path, name: &str, now: SystemTime) -> PathBuf {
    let stamp = utc_stamp(now);
    let name = sanitize(name);
    let base = format!("{stamp}-{name}");
    let mut dir = runs_root.join(&base);
    let mut n = 2;
    while dir.exists() {
        dir = runs_root.join(format!("{base}-{n}"));
        n += 1;
    }
    dir
}

/// Keep file names short and portable: ASCII letters, digits, `-` and `_`.
pub fn sanitize(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(40)
        .collect();
    let s = s.trim_matches('_').to_string();
    if s.is_empty() {
        "track".into()
    } else {
        s
    }
}

/// `YYYYMMDD-HHMMSS` in UTC (no timezone crate needed; sorting is what matters).
pub fn utc_stamp(t: SystemTime) -> String {
    let secs = t.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}", rem / 3600, (rem % 3600) / 60, rem % 60)
}

/// Howard Hinnant's days-to-civil algorithm (proleptic Gregorian).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

/// `YYYYMMDD-HHMMSS-<name>`: a run folder made by this app (library.rs lists only these).
pub fn is_run_dir_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() > 16
        && b[..8].iter().all(u8::is_ascii_digit)
        && b[8] == b'-'
        && b[9..15].iter().all(u8::is_ascii_digit)
        && b[15] == b'-'
}

#[cfg(test)]
mod tests {
    #[test]
    fn data_dirs_override_dev_and_release() {
        let (data, conf, local) = (Path::new("/d/app"), Path::new("/c/app"), Path::new("/l/app"));
        let release = data_dirs(None, data, conf, local, None);
        assert_eq!(release.runs, data.join("runs"));
        assert_eq!(release.settings, conf.join("settings.json"));
        assert_eq!(release.local, local);

        let a = data_dirs(None, data, conf, local, Some(Path::new("/src/loop-4")));
        let b = data_dirs(None, data, conf, local, Some(Path::new("/other/loop-4")));
        assert!(a.runs.starts_with(data.join("dev-runs")));
        assert!(a.settings.starts_with(conf.join("dev-settings")));
        assert_ne!(a.runs, release.runs);
        assert_ne!(a.runs, b.runs, "two checkouts with the same name get different folders");
        assert_ne!(a.settings, b.settings);
        assert_eq!(a.local, local, "the installed engine stays shared");
        assert_eq!(a, data_dirs(None, data, conf, local, Some(Path::new("/src/loop-4/"))), "stable");

        let o = data_dirs(Some(" /tmp/check "), data, conf, local, Some(Path::new("/src/loop-4")));
        assert_eq!(o.runs, Path::new("/tmp/check").join("runs"));
        assert_eq!(o.settings, Path::new("/tmp/check").join("settings.json"));
        assert_eq!(o.local, Path::new("/tmp/check").join("local"));
        assert_eq!(data_dirs(Some(""), data, conf, local, None), release, "an empty override is no override");
    }

    #[test]
    fn checkout_ids_are_readable_and_safe() {
        let id = checkout_id(Path::new("/w/track-to-tabs/loop-4-78ab5de04c393cab"));
        assert!(id.starts_with("loop-4-78ab5de04c393cab-"), "{id}");
        assert_eq!(id.len(), "loop-4-78ab5de04c393cab-".len() + 8);
        let odd = checkout_id(Path::new("/w/my checkout (2)"));
        assert!(odd.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'), "{odd}");
    }

    use super::*;
    use std::time::Duration;

    #[test]
    fn splits_command_lines_with_quotes_and_windows_paths() {
        assert_eq!(split_command_line("music-encoder-engine").unwrap(), vec!["music-encoder-engine"]);
        assert_eq!(
            split_command_line(r#"node "C:\My Music\mock-engine.mjs"  --x"#).unwrap(),
            vec!["node", r"C:\My Music\mock-engine.mjs", "--x"]
        );
        assert_eq!(split_command_line(r"C:\a\b.exe").unwrap(), vec![r"C:\a\b.exe"]);
        assert_eq!(split_command_line(r#""""#).unwrap(), vec![""]);
        assert!(split_command_line(r#"node "unterminated"#).is_err());
        assert!(split_command_line("   ").unwrap().is_empty());
    }

    fn inputs<'a>(env: Option<&'a str>, settings: Option<&'a str>, extra_env: Option<&'a str>, extra_settings: Option<&'a str>) -> CommandInputs<'a> {
        CommandInputs { env, settings, extra_env, extra_settings, ..Default::default() }
    }

    #[test]
    fn env_beats_settings_beats_default() {
        let c = resolve_command(inputs(Some("node mock.mjs"), Some("engine.exe"), None, None)).unwrap();
        assert_eq!((c.program.as_str(), c.args.clone(), c.source), ("node", vec!["mock.mjs".to_string()], CommandSource::Env));
        assert!(c.extra_args.is_empty() && c.model.is_none());
        let c = resolve_command(inputs(Some("  "), Some("engine.exe"), None, Some("--device cpu"))).unwrap();
        assert_eq!((c.program.as_str(), c.source), ("engine.exe", CommandSource::Settings));
        assert_eq!(c.extra_args, vec!["--device", "cpu"]);
        let c = resolve_command(inputs(None, None, Some("--model hpss-baseline"), Some("--device cpu"))).unwrap();
        assert_eq!((c.program.as_str(), c.source), (DEFAULT_PROGRAM, CommandSource::Default));
        assert_eq!(c.extra_args, vec!["--model", "hpss-baseline"]);
        assert_eq!(resolve_command(inputs(Some("\"x"), None, None, None)).unwrap_err().kind, ErrorKind::EngineNotFound);
        assert_eq!(resolve_command(inputs(None, None, Some("\"x"), None)).unwrap_err().kind, ErrorKind::InvalidInput);
    }

    #[test]
    fn dev_checkout_engine_sits_between_settings_and_path() {
        let venv = Path::new(r"C:\My Repo\engine\.venv\Scripts\music-encoder-engine.exe");
        fn dev<'a>(venv: &'a Path, env: Option<&'a str>, settings: Option<&'a str>) -> CommandInputs<'a> {
            CommandInputs { env, settings, dev_program: Some(venv), ..Default::default() }
        }
        let c = resolve_command(dev(venv, None, None)).unwrap();
        // The path contains a space and must stay one word.
        assert_eq!((c.program.as_str(), c.args.len(), c.source), (venv.to_str().unwrap(), 0, CommandSource::DevVenv));
        assert_eq!(resolve_command(dev(venv, None, Some("engine.exe"))).unwrap().source, CommandSource::Settings);
        assert_eq!(resolve_command(dev(venv, Some("node m.mjs"), Some("engine.exe"))).unwrap().source, CommandSource::Env);
    }

    #[test]
    fn the_installed_engine_comes_after_the_checkout_and_before_path() {
        let venv = Path::new(r"C:\repo\engine\.venv\Scripts\music-encoder-engine.exe");
        let installed = Path::new(r"C:\Users\Me\AppData\Local\dev.musicencoder.app\engine\Scripts\music-encoder-engine.exe");
        let with = |env: Option<&'static str>, settings: Option<&'static str>, dev: Option<&Path>| {
            resolve_command(CommandInputs { env, settings, dev_program: dev, installed_program: Some(installed), ..Default::default() }).unwrap()
        };
        // A release build (no checkout): the installed engine, used as one word despite spaces.
        let c = with(None, None, None);
        assert_eq!((c.program.as_str(), c.args.len(), c.source), (installed.to_str().unwrap(), 0, CommandSource::Installed));
        // A development build: its own checkout first.
        assert_eq!(with(None, None, Some(venv)).source, CommandSource::DevVenv);
        // What the user set always wins.
        assert_eq!(with(None, Some("engine.exe"), None).source, CommandSource::Settings);
        assert_eq!(with(Some("node m.mjs"), None, None).source, CommandSource::Env);
        // Nothing installed: PATH, as before.
        let c = resolve_command(CommandInputs::default()).unwrap();
        assert_eq!((c.program.as_str(), c.source), (DEFAULT_PROGRAM, CommandSource::Default));
    }

    #[test]
    fn finds_the_engine_installed_for_the_app() {
        let data = tempfile::tempdir().unwrap();
        assert_eq!(installed_engine_in(data.path()), None);
        let program = installed_engine_path(data.path());
        assert!(program.starts_with(data.path().join("engine")));
        assert!(program.ends_with(Path::new(VENV_ENGINE[1]).join(VENV_ENGINE[2])));
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, b"").unwrap();
        assert_eq!(installed_engine_in(data.path()), Some(dunce::canonicalize(&program).unwrap()));
    }

    #[test]
    fn model_setting_is_trimmed_and_optional() {
        let with = |model: Option<&str>| resolve_command(CommandInputs { model, ..Default::default() }).unwrap().model;
        assert_eq!(with(Some(" htdemucs_6s ")), Some("htdemucs_6s".to_string()));
        assert_eq!(with(Some("  ")), None);
        assert_eq!(with(None), None);
    }

    #[test]
    fn finds_the_engine_virtualenv_of_a_checkout() {
        let repo = tempfile::tempdir().unwrap();
        let manifest_dir = repo.path().join("app").join("src-tauri");
        std::fs::create_dir_all(&manifest_dir).unwrap();
        assert_eq!(venv_engine_in(&manifest_dir), None);
        let mut script = repo.path().join("engine");
        script.extend(VENV_ENGINE);
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, b"").unwrap();
        assert_eq!(venv_engine_in(&manifest_dir), Some(dunce::canonicalize(&script).unwrap()));
    }

    #[test]
    fn finds_programs_by_path_or_name() {
        assert!(find_program("definitely-not-a-real-program-4821").is_none());
        assert!(find_program(r"C:\nope\missing.exe").is_none());
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("engine.cmd");
        std::fs::write(&f, "@echo off").unwrap();
        assert!(find_program(f.to_str().unwrap()).is_some());
    }

    #[test]
    fn formats_utc_stamps() {
        assert_eq!(utc_stamp(UNIX_EPOCH), "19700101-000000");
        // 2026-12-04T15:59:30Z
        assert_eq!(utc_stamp(UNIX_EPOCH + Duration::from_secs(1_796_399_970)), "20261204-155930");
        // Leap day 2024-02-29T23:59:59Z
        assert_eq!(utc_stamp(UNIX_EPOCH + Duration::from_secs(1_709_251_199)), "20240229-235959");
    }

    #[test]
    fn makes_unique_sanitised_run_dirs() {
        let root = tempfile::tempdir().unwrap();
        let t = UNIX_EPOCH + Duration::from_secs(1_796_399_970);
        // A full path in the platform's own form: only the file name may end up in the folder name.
        let full: std::path::PathBuf = if cfg!(windows) {
            r"C:\Videos\My Song (live).mp4".into()
        } else {
            "/Users/me/Videos/My Song (live).mp4".into()
        };
        let a = new_run_dir(root.path(), &full, t);
        assert_eq!(a.file_name().unwrap(), "20261204-155930-My_Song__live");
        std::fs::create_dir_all(&a).unwrap();
        let b = new_run_dir(root.path(), Path::new("My Song (live).mp4"), t);
        assert_eq!(b.file_name().unwrap(), "20261204-155930-My_Song__live-2");
        assert_eq!(sanitize("???"), "track");
    }

    #[test]
    fn recognises_run_folder_names() {
        assert!(is_run_dir_name("20261204-155930-My_Song"));
        for name in ["keep-me", "20261204-155930-", "2026120-155930-x", "20261204_155930-x", "notes"] {
            assert!(!is_run_dir_name(name), "{name}");
        }
    }

    #[test]
    fn settings_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("settings.json");
        assert_eq!(load_settings(&path), Settings::default());
        let s = Settings {
            engine_command: Some("node x.mjs".into()),
            engine_extra_args: Some("--device cpu".into()),
            engine_model: Some("htdemucs_6s".into()),
            appearance: Some("dark".into()),
            interface_zoom: Some(1.25),
        };
        save_settings(&path, &s).unwrap();
        assert_eq!(load_settings(&path), s);
        // A settings file written by V1 (no model) still loads.
        std::fs::write(&path, r#"{"engine_command": "node x.mjs"}"#).unwrap();
        assert_eq!(load_settings(&path).engine_model, None);
        // ...and one from before the appearance setting follows the system.
        assert_eq!(load_settings(&path).appearance, None);
        // ...and one from before the interface size is at 100 %.
        assert_eq!(load_settings(&path).interface_zoom, None);
    }
}
