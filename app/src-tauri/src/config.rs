//! Which engine command to run, and where runs are stored.
//!
//! Precedence: `MUSIC_ENCODER_ENGINE` env var > `engine_command` in
//! settings.json (app config dir, editable from the UI) > the default
//! `music-encoder-engine` on PATH. Extra engine options that must come after
//! `process ...` (e.g. `--device cpu`, `--model hpss-baseline` for testing)
//! come from `MUSIC_ENCODER_ENGINE_ARGS` > `engine_extra_args` in settings.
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
/// Older runs are deleted when a new run starts (V1 has no saved sessions).
pub const KEEP_RUNS: usize = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandSource {
    Env,
    Settings,
    Default,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineCommand {
    pub program: String,
    /// Arguments before `process` (e.g. the script for `node script.mjs`).
    pub args: Vec<String>,
    /// Arguments appended after `--json` (engine options such as `--device cpu`).
    pub extra_args: Vec<String>,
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

/// Pick the command (and extra options) from env / settings / default.
pub fn resolve_command(
    env: Option<&str>,
    settings: Option<&str>,
    extra_env: Option<&str>,
    extra_settings: Option<&str>,
) -> Result<EngineCommand, AppError> {
    let (line, source) = match (env.map(str::trim), settings.map(str::trim)) {
        (Some(e), _) if !e.is_empty() => (e.to_string(), CommandSource::Env),
        (_, Some(s)) if !s.is_empty() => (s.to_string(), CommandSource::Settings),
        _ => (DEFAULT_PROGRAM.to_string(), CommandSource::Default),
    };
    let mut words = split_command_line(&line)
        .map_err(|e| AppError::new(ErrorKind::EngineNotFound, format!("engine command {line:?}: {e}")))?;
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
    Ok(EngineCommand { program, args: words, extra_args, source })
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
    let stamp = utc_stamp(now);
    let name = sanitize(input.file_stem().and_then(|s| s.to_str()).unwrap_or("track"));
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

/// Delete all but the newest `keep` run folders created by this app
/// (names starting with a `YYYYMMDD-HHMMSS-` stamp). Returns what was removed.
pub fn prune_runs(runs_root: &Path, keep: usize) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(runs_root) else { return vec![] };
    let mut runs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter(|e| e.file_name().to_str().map(is_run_dir_name).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    runs.sort();
    let excess = runs.len().saturating_sub(keep);
    let mut removed = Vec::new();
    for dir in runs.into_iter().take(excess) {
        if std::fs::remove_dir_all(&dir).is_ok() {
            removed.push(dir);
        }
    }
    removed
}

fn is_run_dir_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() > 16
        && b[..8].iter().all(u8::is_ascii_digit)
        && b[8] == b'-'
        && b[9..15].iter().all(u8::is_ascii_digit)
        && b[15] == b'-'
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn env_beats_settings_beats_default() {
        let c = resolve_command(Some("node mock.mjs"), Some("engine.exe"), None, None).unwrap();
        assert_eq!((c.program.as_str(), c.args.clone(), c.source), ("node", vec!["mock.mjs".to_string()], CommandSource::Env));
        assert!(c.extra_args.is_empty());
        let c = resolve_command(Some("  "), Some("engine.exe"), None, Some("--device cpu")).unwrap();
        assert_eq!((c.program.as_str(), c.source), ("engine.exe", CommandSource::Settings));
        assert_eq!(c.extra_args, vec!["--device", "cpu"]);
        let c = resolve_command(None, None, Some("--model hpss-baseline"), Some("--device cpu")).unwrap();
        assert_eq!((c.program.as_str(), c.source), (DEFAULT_PROGRAM, CommandSource::Default));
        assert_eq!(c.extra_args, vec!["--model", "hpss-baseline"]);
        assert_eq!(resolve_command(Some("\"x"), None, None, None).unwrap_err().kind, ErrorKind::EngineNotFound);
        assert_eq!(resolve_command(None, None, Some("\"x"), None).unwrap_err().kind, ErrorKind::InvalidInput);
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
        let a = new_run_dir(root.path(), Path::new(r"C:\Videos\My Song (live).mp4"), t);
        assert_eq!(a.file_name().unwrap(), "20261204-155930-My_Song__live");
        std::fs::create_dir_all(&a).unwrap();
        let b = new_run_dir(root.path(), Path::new("My Song (live).mp4"), t);
        assert_eq!(b.file_name().unwrap(), "20261204-155930-My_Song__live-2");
        assert_eq!(sanitize("???"), "track");
    }

    #[test]
    fn prunes_only_old_run_folders() {
        let root = tempfile::tempdir().unwrap();
        for name in ["20260101-000000-a", "20260102-000000-b", "20260103-000000-c", "keep-me", "20260104-000000-d"] {
            std::fs::create_dir_all(root.path().join(name)).unwrap();
        }
        std::fs::write(root.path().join("20250101-000000-file"), b"x").unwrap();
        let removed = prune_runs(root.path(), 2);
        assert_eq!(removed.len(), 2);
        let mut left: Vec<String> = std::fs::read_dir(root.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, vec!["20250101-000000-file", "20260103-000000-c", "20260104-000000-d", "keep-me"]);
    }

    #[test]
    fn settings_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sub").join("settings.json");
        assert_eq!(load_settings(&path), Settings::default());
        let s = Settings { engine_command: Some("node x.mjs".into()), engine_extra_args: Some("--device cpu".into()) };
        save_settings(&path, &s).unwrap();
        assert_eq!(load_settings(&path), s);
    }
}
