//! The activity log: what the app and the engine did recently, for a bug report (v0.3.2).
//!
//! v0.3 showed the engine's raw stderr under the progress bar ("Engine log"), where a harmless
//! warning with the user's home path in it alarmed people. The lines now go to a small file next
//! to the settings instead, never shown unless asked for: Settings, "Save an activity log…",
//! writes a plain-text copy where the user picks, with their home folder shown as `~` and their
//! user name as `<user>`. Nothing is ever sent anywhere.
//!
//! The file is bounded: past `MAX_BYTES` it becomes `activity.1.log` (the older one is dropped)
//! and a new one starts, so the log keeps roughly the last two files' worth of runs.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use crate::contract::{EngineEvent, EventKind};
use crate::error::{AppError, ErrorKind};
use crate::runner::RunMessage;

/// Size at which the current file is rotated.
pub const MAX_BYTES: u64 = 512 * 1024;
/// Longest line kept (a traceback line or a long path is cut, not dropped).
pub const MAX_LINE_CHARS: usize = 2000;
pub const FILE: &str = "activity.log";
pub const OLDER_FILE: &str = "activity.1.log";

pub struct ActivityLog {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl ActivityLog {
    /// A log in `dir` (created on the first line written).
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, lock: Mutex::new(()) }
    }

    pub fn path(&self) -> PathBuf {
        self.dir.join(FILE)
    }

    /// Add one entry: `kind` says where it comes from (`app`, `run`, `engine`, `playalong`...).
    /// A message of several lines becomes several log lines. Failing to write costs only the
    /// line: the log must never get in the way of the app.
    pub fn note(&self, kind: &str, message: &str) {
        self.note_at(SystemTime::now(), kind, message);
    }

    pub fn note_at(&self, when: SystemTime, kind: &str, message: &str) {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let stamp = iso_utc(when);
        let mut text = String::new();
        for line in message.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()) {
            text.push_str(&format!("{stamp} {kind:<9} {}\n", clean_line(line)));
        }
        if text.is_empty() {
            return;
        }
        let _ = std::fs::create_dir_all(&self.dir);
        let path = self.path();
        if std::fs::metadata(&path).map(|m| m.len() >= MAX_BYTES).unwrap_or(false) {
            let _ = std::fs::rename(&path, self.dir.join(OLDER_FILE));
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(text.as_bytes());
        }
    }

    /// Everything kept: the older file, then the current one.
    pub fn read_all(&self) -> String {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let read = |p: PathBuf| std::fs::read(p).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        let mut all = read(self.dir.join(OLDER_FILE));
        all.push_str(&read(self.path()));
        all
    }
}

fn without_urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split_inclusive(char::is_whitespace) {
        let lower = word.to_ascii_lowercase();
        if let Some(i) = lower.find("https://").into_iter().chain(lower.find("http://")).min() {
            out.push_str(&word[..i]);
            out.push_str("<url>");
            out.push_str(&word[word.trim_end().len()..]);
        } else {
            out.push_str(word);
        }
    }
    out
}

/// One line as kept: control characters out (an ANSI colour code from a library), cut when long.
fn clean_line(line: &str) -> String {
    let line = without_urls(line);
    let mut out: String = line.chars().map(|c| if c == '\t' { ' ' } else { c }).filter(|c| !c.is_control()).collect();
    // Escape sequences lose their ESC above; drop what is left of them ("[0m", "[31m").
    while let Some(start) = out.find('[') {
        let rest = &out[start + 1..];
        let end = rest.find(|c: char| !(c.is_ascii_digit() || c == ';'));
        match end {
            Some(e) if e > 0 && rest[e..].starts_with('m') => out.replace_range(start..start + 1 + e + 1, ""),
            _ => break,
        }
    }
    if out.chars().count() > MAX_LINE_CHARS {
        out = out.chars().take(MAX_LINE_CHARS).collect::<String>() + " [cut]";
    }
    out
}

/// The log of one engine run: its start, stage changes, every stderr line, and how it ended.
pub struct RunLog<'a> {
    log: Option<&'a ActivityLog>,
    what: String,
    last_stage: Mutex<Option<String>>,
}

impl<'a> RunLog<'a> {
    /// `what` names the run in the log ("separation of x.wav", "rework: redo vocals", "tab").
    pub fn new(log: Option<&'a ActivityLog>, what: impl Into<String>) -> Self {
        let what = what.into();
        if let Some(l) = log {
            l.note("run", &format!("{what}: started"));
        }
        Self { log, what, last_stage: Mutex::new(None) }
    }

    pub fn message(&self, message: &RunMessage) {
        let Some(log) = self.log else { return };
        let mut stage = self.last_stage.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((kind, line)) = engine_line(message, &mut stage) {
            log.note(kind, &line);
        }
    }

    pub fn end<T>(&self, outcome: &Result<T, AppError>) {
        let Some(log) = self.log else { return };
        log.note("run", &end_line(&self.what, outcome));
    }
}

fn end_line<T>(what: &str, outcome: &Result<T, AppError>) -> String {
    match outcome {
        Ok(_) => format!("{what}: finished"),
        Err(e) if e.kind == ErrorKind::Cancelled => format!("{what}: cancelled"),
        Err(e) => {
            let mut line = format!("{what}: failed ({:?}{}): {}", e.kind, e.engine_error_type.as_deref().map(|t| format!(", {t}")).unwrap_or_default(), e.message);
            if let Some(d) = e.details.as_deref().filter(|d| !d.trim().is_empty()) {
                line.push('\n');
                line.push_str(d);
            }
            line
        }
    }
}

/// "2026-12-07 10:22:01Z".
pub fn iso_utc(t: SystemTime) -> String {
    let s = crate::config::utc_stamp(t); // YYYYMMDD-HHMMSS
    format!("{}-{}-{} {}:{}:{}Z", &s[0..4], &s[4..6], &s[6..8], &s[9..11], &s[11..13], &s[13..15])
}

/// What the log keeps of one message of an engine run: every stderr line, a line when the stage
/// changes, and the end. `last_stage` remembers the stage between calls (progress events come
/// many times a second, the stages a few times a run).
pub fn engine_line(message: &RunMessage, last_stage: &mut Option<String>) -> Option<(&'static str, String)> {
    match message {
        RunMessage::Started { command, .. } => Some(("run", format!("engine started: {command}"))),
        RunMessage::Stderr { line } => Some(("engine", line.clone())),
        RunMessage::Engine { event } => event_line(event, last_stage),
    }
}

fn event_line(event: &EngineEvent, last_stage: &mut Option<String>) -> Option<(&'static str, String)> {
    match event.event {
        EventKind::Progress => {
            if last_stage.as_deref() == Some(event.stage.as_str()) {
                return None;
            }
            *last_stage = Some(event.stage.clone());
            Some(("progress", format!("{} ({:.0}%): {}", event.stage, event.percent, event.message)))
        }
        EventKind::Done => Some(("progress", format!("done: {}", event.message))),
        EventKind::Error => Some((
            "error",
            format!(
                "{} error at {}: {}",
                event.error_type.as_deref().unwrap_or("engine"),
                event.stage,
                event.message
            ),
        )),
    }
}

/// `text` with the home folder shown as `~` and the user name as `<user>`. The home folder is
/// matched with either slash and, on Windows, in any case ("C:\Users\Me", "c:/users/me"); the
/// user name alone only where it is a path's part (after a slash), so a name that is also a word
/// ("Rose", "music") is not blanked out of ordinary sentences.
pub fn redact(text: &str, home: Option<&Path>, user: Option<&str>) -> String {
    let mut out = without_urls(text);
    if let Some(home) = home.map(|h| h.to_string_lossy().trim_end_matches(['/', '\\']).to_string()).filter(|h| h.len() > 3) {
        let forms = [home.clone(), home.replace('\\', "/"), home.replace('/', "\\")];
        for form in forms {
            out = replace_path_prefix(&out, &form, "~", cfg!(windows) || form.contains(':'));
        }
    }
    if let Some(user) = user.map(str::trim).filter(|u| u.chars().count() >= 2 && !u.contains(['/', '\\'])) {
        for sep in ['/', '\\'] {
            out = replace_after(&out, &format!("{sep}{user}"), &format!("{sep}<user>"));
        }
    }
    out
}

/// Replace `prefix` wherever it starts a path: followed by a separator, the end, or a non-name
/// character (so "C:\Users\Me" does not eat the start of "C:\Users\Megan").
fn replace_path_prefix(text: &str, prefix: &str, with: &str, ignore_case: bool) -> String {
    if prefix.is_empty() {
        return text.to_string();
    }
    let hay = if ignore_case { text.to_lowercase() } else { text.to_string() };
    let needle = if ignore_case { prefix.to_lowercase() } else { prefix.to_string() };
    // Lower-casing keeps byte offsets only for ASCII; otherwise compare exactly.
    let (hay, needle) = if hay.len() == text.len() && needle.len() == prefix.len() { (hay, needle) } else { (text.to_string(), prefix.to_string()) };
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while let Some(at) = hay[i..].find(&needle) {
        let start = i + at;
        let end = start + needle.len();
        let next = text[end..].chars().next();
        let boundary = next.map_or(true, |c| !(c.is_alphanumeric() || c == '_' || c == '-' || c == '.'));
        out.push_str(&text[i..start]);
        out.push_str(if boundary { with } else { &text[start..end] });
        i = end;
    }
    out.push_str(&text[i..]);
    out
}

/// Replace `needle` when what follows it ends the name (a separator, a quote, a space, the end).
fn replace_after(text: &str, needle: &str, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while let Some(at) = text[i..].find(needle) {
        let start = i + at;
        let end = start + needle.len();
        let next = text[end..].chars().next();
        let boundary = next.map_or(true, |c| !(c.is_alphanumeric() || c == '_' || c == '-' || c == '.'));
        out.push_str(&text[i..start]);
        out.push_str(if boundary { with } else { needle });
        i = end;
    }
    out.push_str(&text[i..]);
    out
}

/// The user's home folder and name, as the system gives them.
pub fn home_and_user() -> (Option<PathBuf>, Option<String>) {
    let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty());
    let home = var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let user = var(if cfg!(windows) { "USERNAME" } else { "USER" })
        .map(|v| v.to_string_lossy().into_owned())
        .or_else(|| home.as_ref().and_then(|h| h.file_name()).map(|n| n.to_string_lossy().into_owned()));
    (home, user)
}

/// The file the user saves: a short header, then every line kept, all of it redacted.
pub fn report(log: &str, header: &[String], home: Option<&Path>, user: Option<&str>) -> String {
    let mut text = String::from("Toolshed activity log\n");
    for line in header {
        text.push_str(line);
        text.push('\n');
    }
    text.push_str("Your home folder is shown as ~ and your user name as <user>. This file stays on your computer unless you send it.\n");
    text.push_str("----------------------------------------------------------------------\n");
    if log.trim().is_empty() {
        text.push_str("(nothing logged yet)\n");
    } else {
        text.push_str(log);
    }
    redact(&text, home, user)
}

/// "toolshed-activity-2026-12-07.txt".
pub fn suggested_name(t: SystemTime) -> String {
    let s = crate::config::utc_stamp(t);
    format!("toolshed-activity-{}-{}-{}.txt", &s[0..4], &s[4..6], &s[6..8])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn ev(kind: EventKind, stage: &str, percent: f64) -> EngineEvent {
        serde_json::from_value(serde_json::json!({
            "event": match kind { EventKind::Progress => "progress", EventKind::Done => "done", EventKind::Error => "error" },
            "stage": stage, "percent": percent, "message": "m", "error_type": "model"
        }))
        .unwrap()
    }

    #[test]
    fn writes_dated_lines_and_rotates_past_the_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let log = ActivityLog::new(tmp.path().join("logs"));
        let t = UNIX_EPOCH + Duration::from_secs(1_796_638_921); // 2026-12-07 10:22:01 UTC
        log.note_at(t, "run", "first line\n\nsecond line  ");
        let text = log.read_all();
        assert_eq!(text, "2026-12-07 10:22:01Z run       first line\n2026-12-07 10:22:01Z run       second line\n");
        // Past the limit, the file becomes the older one and a new one starts; both are read.
        std::fs::write(log.path(), vec![b'x'; MAX_BYTES as usize]).unwrap();
        log.note_at(t, "app", "after");
        assert!(tmp.path().join("logs").join(OLDER_FILE).is_file());
        assert!(std::fs::read_to_string(log.path()).unwrap().ends_with("app       after\n"));
        assert!(log.read_all().ends_with("after\n") && log.read_all().len() > MAX_BYTES as usize);
    }

    #[test]
    fn keeps_stage_changes_and_errors_not_every_progress_event() {
        let mut stage = None;
        let p = |s: &str, pct, st: &mut Option<String>| engine_line(&RunMessage::Engine { event: ev(EventKind::Progress, s, pct) }, st);
        assert!(p("separate", 10.0, &mut stage).is_some());
        assert!(p("separate", 20.0, &mut stage).is_none());
        assert!(p("describe", 90.0, &mut stage).is_some());
        let err = engine_line(&RunMessage::Engine { event: ev(EventKind::Error, "separate", 50.0) }, &mut stage).unwrap();
        assert_eq!(err, ("error", "model error at separate: m".to_string()));
        assert_eq!(engine_line(&RunMessage::Stderr { line: "warn".into() }, &mut stage), Some(("engine", "warn".to_string())));
    }

    #[test]
    fn hides_the_home_folder_and_the_user_name() {
        let mac = "/Users/sam/Library/Application Support/dev.musicencoder.app/python/lib/contextlib.py:105: FutureWarning";
        assert_eq!(
            redact(mac, Some(Path::new("/Users/sam")), Some("sam")),
            "~/Library/Application Support/dev.musicencoder.app/python/lib/contextlib.py:105: FutureWarning"
        );
        // Another volume or a symlinked path still loses the name, but a word that is the name is kept.
        assert_eq!(redact("/Volumes/x/sam/a.wav and sam's", None, Some("sam")), "/Volumes/x/<user>/a.wav and sam's");
        // Windows: either slash, any case; a longer name that starts the same is not cut.
        let win = r"C:\Users\Rose\AppData\Local\x.log c:/users/rose/Music C:\Users\Roseanne\y";
        let out = redact(win, Some(Path::new(r"C:\Users\Rose")), Some("Rose"));
        if cfg!(windows) {
            assert_eq!(out, r"~\AppData\Local\x.log ~/Music C:\Users\Roseanne\y");
        }
        assert!(!out.contains(r"\Rose\") && !out.contains("/rose/"), "{out}");
        // "Rose" as a word stays: only a path part is the user name.
        assert_eq!(redact("Rose window", None, Some("Rose")), "Rose window");
    }

    #[test]
    fn links_are_removed_before_storage_and_when_exporting_old_logs() {
        let line = "input=https://example.invalid/watch?track=demo ok";
        assert_eq!(clean_line(line), "input=<url> ok");
        assert_eq!(redact(line, None, None), "input=<url> ok");
        assert_eq!(clean_line("http://example.invalid/?to=https://example.invalid/"), "<url>");
    }

    #[test]
    fn the_report_has_a_header_and_is_redacted() {
        let r = report("2026-12-07 10:00:00Z engine    /home/ana/x\n", &["Saved by Toolshed 0.3.2".into()], Some(Path::new("/home/ana")), Some("ana"));
        assert!(r.starts_with("Toolshed activity log\nSaved by Toolshed 0.3.2\n"));
        assert!(r.contains("engine    ~/x"));
        assert!(!r.contains("/home/ana"));
        assert!(report("", &[], None, None).contains("(nothing logged yet)"));
    }

    #[test]
    fn a_run_is_logged_from_start_to_end() {
        let tmp = tempfile::tempdir().unwrap();
        let log = ActivityLog::new(tmp.path().to_path_buf());
        let run = RunLog::new(Some(&log), "separation of a.wav");
        run.message(&RunMessage::Stderr { line: "loading model".into() });
        run.message(&RunMessage::Engine { event: ev(EventKind::Progress, "separate", 5.0) });
        run.message(&RunMessage::Engine { event: ev(EventKind::Progress, "separate", 6.0) });
        let mut err = AppError::new(ErrorKind::EngineFailed, "The engine stopped.");
        err.details = Some("Traceback: boom".into());
        run.end::<()>(&Err(err));
        let text = log.read_all();
        let kinds: Vec<&str> = text.lines().map(|l| l.split_whitespace().nth(2).unwrap()).collect();
        assert_eq!(kinds, ["run", "engine", "progress", "run", "run"], "{text}");
        assert!(text.contains("separation of a.wav: failed (EngineFailed): The engine stopped."));
        assert!(text.contains("Traceback: boom"));
        assert_eq!(end_line::<()>("x", &Err(AppError::new(ErrorKind::Cancelled, "c"))), "x: cancelled");
        assert_eq!(end_line("x", &Ok(())), "x: finished");
        // Without a log (the browser preview, a failed setup), nothing happens.
        RunLog::new(None, "y").end(&Ok(()));
    }

    #[test]
    fn cleans_control_characters_and_cuts_long_lines() {
        assert_eq!(clean_line("\u{1b}[31mred\u{1b}[0m\tdone"), "red done");
        let long = "a".repeat(MAX_LINE_CHARS + 10);
        assert!(clean_line(&long).ends_with(" [cut]"));
        assert_eq!(suggested_name(UNIX_EPOCH + Duration::from_secs(1_796_638_921)), "toolshed-activity-2026-12-07.txt");
    }
}
