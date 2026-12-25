//! Play along: chords, a draft tab and lyrics for the track in the mixer
//! (engine/CONTRACT.md, "Play along").
//!
//! - `playalong_load`: what was already made for a run folder, read from
//!   `<run>/playalong/*.json`, so a track from the library opens with them at once.
//! - `playalong_run`: run one engine command (`chords`, `tab --part ...`, `lyrics`) on the run
//!   folder, stream its progress, resolve with the file it wrote.
//! - `playalong_cancel`: stop it.
//!
//! One job at a time, separate from the separation run (which has its own slot in lib.rs).
//! Everything stays in the run folder, so deleting a track from the library deletes these too.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::config::EngineCommand;
use crate::contract::{parse_event_line, EngineEvent, EventKind, ParsedLine};
use crate::error::{AppError, ErrorKind};
use crate::library;
use crate::runner::{cancelled, kill_tree, spawn_error, CancelToken, LineReader, RunMessage, STDERR_TAIL};

pub const FOLDER: &str = "playalong";
/// Largest result file read back (a long song's tab is a few hundred kB).
const MAX_RESULT_BYTES: u64 = 20 * 1024 * 1024;

/// Which result: the engine command and the file it writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Job {
    Chords,
    TabGuitar,
    TabBass,
    /// The drum sheet (engine 0.3.2 on).
    Drums,
    Lyrics,
    /// A pasted chord sheet lined up with the song (`chords --sheet`, chords v2.0 on).
    ChordSheet,
}

impl Job {
    pub fn file_name(self) -> &'static str {
        match self {
            Job::Chords => "chords.json",
            Job::TabGuitar => "tab-guitar.json",
            Job::TabBass => "tab-bass.json",
            Job::Drums => "drums.json",
            Job::Lyrics => "lyrics.json",
            Job::ChordSheet => "chord-sheet.json",
        }
    }

    fn kind(self) -> &'static str {
        match self {
            Job::Chords => "chords",
            Job::TabGuitar | Job::TabBass => "tab",
            Job::Drums => "drums",
            Job::Lyrics => "lyrics",
            Job::ChordSheet => "chord_sheet",
        }
    }

    pub const ALL: [Job; 6] = [Job::Chords, Job::TabGuitar, Job::TabBass, Job::Drums, Job::Lyrics, Job::ChordSheet];
}

/// A job's options: how to look the lyrics up (`lyrics` only), and the optional chord model
/// (`chords` only). The app sends it as `lyrics`, its name before the chord model.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LyricsQuery {
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    /// `auto` (default), `lrclib` or `transcribe`.
    #[serde(default)]
    pub source: Option<String>,
    /// `chordnet`: the user turned on the chord model (a download on first use, personal use
    /// only; engine/CONTRACT.md). Anything else: the engine's default.
    #[serde(default)]
    pub chord_model: Option<String>,
    #[serde(default)]
    pub tab_source: Option<String>,
}

/// Everything already made for a run, plus what the app knows to look the lyrics up.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Saved {
    pub chords: Option<serde_json::Value>,
    pub tab_guitar: Option<serde_json::Value>,
    pub tab_bass: Option<serde_json::Value>,
    pub drums: Option<serde_json::Value>,
    pub lyrics: Option<serde_json::Value>,
    /// Verse, chorus... (engine 0.3.0 on): written by the chords and the lyrics commands, never
    /// run on its own.
    pub sections: Option<serde_json::Value>,
    /// A pasted chord sheet lined up with the song (chords v2.0 on), or None.
    pub chord_sheet: Option<serde_json::Value>,
    /// The user's own changes to the chords (`chord-edits.json`, written by the app only, never
    /// by the engine, so they survive the chords being found again), or None.
    pub chord_edits: Option<serde_json::Value>,
    /// Artist and title for the lyrics lookup: from `track.json`, or "Artist - Title" in a
    /// file's name. The user can change them before asking.
    pub artist: Option<String>,
    pub title: Option<String>,
}

#[derive(Default)]
pub struct PlayAlongState {
    active: Mutex<Option<Arc<CancelToken>>>,
}

impl PlayAlongState {
    /// Stop the job in progress, if any, and wait for its process to die (app closing).
    pub fn kill_now(&self) {
        if let Some(token) = self.active.lock().unwrap().as_ref() {
            token.kill_now();
        }
    }

    /// Whether a job is running (the engine setup waits for it).
    pub fn is_busy(&self) -> bool {
        self.active.lock().unwrap().is_some()
    }
}

struct ActiveGuard<'a>(&'a PlayAlongState);

impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        *self.0.active.lock().unwrap() = None;
    }
}

/// `run_dir` if it is a run folder inside the runs folder, else an error: the webview may only
/// point the engine at the library's own folders.
pub fn checked_run_dir(root: &Path, run_dir: &Path) -> Result<PathBuf, AppError> {
    let denied = || AppError::new(ErrorKind::InvalidInput, format!("Not a track in the library: {}", run_dir.display()));
    let root = dunce::canonicalize(root).map_err(|_| denied())?;
    let dir = dunce::canonicalize(run_dir).map_err(|_| denied())?;
    if dir.parent() == Some(root.as_path()) && dir.join(library::RESULT_FILE).is_file() {
        Ok(dir)
    } else {
        Err(denied())
    }
}

/// A result file the engine wrote, when it has the shape the UI relies on (`valid`).
pub fn read_result(path: &Path, job: Job) -> Option<serde_json::Value> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_RESULT_BYTES {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    valid(&value, job).then_some(value)
}

/// The shape the UI relies on: schema 1, the right kind, the list it draws.
/// `sections.json`, as the engine writes it (CONTRACT.md, "Play along").
pub const SECTIONS_FILE: &str = "sections.json";

fn read_sections(path: &Path) -> Option<serde_json::Value> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_RESULT_BYTES {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let ok = v.get("schema_version").and_then(|x| x.as_u64()) == Some(1)
        && v.get("kind").and_then(|x| x.as_str()) == Some("sections")
        && v.get("sections").map(|x| x.is_array()).unwrap_or(false);
    ok.then_some(v)
}

fn valid_tab(v: &serde_json::Value, part: &str, strings: usize) -> bool {
    let inst = &v["instrument"];
    let Some(tuning) = inst["tuning"].as_array() else { return false };
    let Some(frets) = inst["frets"].as_u64() else { return false };
    let Some(notes) = v["notes"].as_array() else { return false };
    let Some(highest) = v["stats"].get("highest_fret") else { return false };
    frets <= 36 && v["part"] == part && v["stem"].as_str().is_some_and(|s| !s.is_empty())
        && v["stats"]["notes"].as_u64() == Some(notes.len() as u64)
        && (highest.is_null() || highest.as_u64().is_some_and(|n| n <= frets))
        && tuning.len() == strings && tuning.iter().all(|m| m.as_u64().is_some_and(|n| n <= 127))
        && inst["string_names"].as_array().is_some_and(|names| names.len() == strings && names.iter().all(|n| n.is_string()))
        && v["duration_s"].as_f64().is_some_and(|t| t > 0.) && v["beats"].as_array().is_some_and(|beats| beats.iter().all(|b| b.is_number()))
        && notes.iter().all(|n| {
            let Some(string) = n["string"].as_u64().filter(|s| *s < strings as u64) else { return false };
            let Some(fret) = n["fret"].as_u64().filter(|f| *f <= frets) else { return false };
            n["midi"].as_u64() == tuning[string as usize].as_u64().map(|open| open + fret)
                && n["velocity"].as_f64().is_some_and(|v| (0.0..=1.0).contains(&v))
                && n["start"].as_f64().is_some_and(|t| t >= 0. && n["end"].as_f64().is_some_and(|end| end > t))
        })
}

fn valid(v: &serde_json::Value, job: Job) -> bool {
    let list = match job {
        Job::Chords | Job::ChordSheet => "chords",
        Job::TabGuitar | Job::TabBass => "notes",
        Job::Drums => "hits",
        Job::Lyrics => "lines",
    };
    v.get("schema_version").and_then(|x| x.as_u64()) == Some(1)
        && v.get("kind").and_then(|x| x.as_str()) == Some(job.kind())
        && v.get(list).map(|x| x.is_array()).unwrap_or(false)
        && match job {
            Job::TabGuitar => valid_tab(v, "guitar", 6),
            Job::TabBass => valid_tab(v, "bass", 4),
            _ => true,
        }
}

// ---------- The user's chords: a pasted sheet and edits ----------

/// The pasted chord sheet, as text, for `chords --sheet` (kept so it can be lined up again).
pub const SHEET_TEXT_FILE: &str = "chord-sheet.txt";
/// The user's changes to the chords: which line to show and single chords changed by hand.
pub const CHORD_EDITS_FILE: &str = "chord-edits.json";
/// The engine reads at most this much of a sheet (sheet.py MAX_SHEET_CHARS).
pub const MAX_SHEET_BYTES: usize = 200_000;
const MAX_EDITS_BYTES: usize = 1024 * 1024;

fn read_chord_edits(path: &Path) -> Option<serde_json::Value> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_EDITS_BYTES as u64 {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    valid_chord_edits(&v).then_some(v)
}

/// `{"schema_version": 1, "kind": "chord_edits", "use": "audio" | "sheet", "edits": [{start, end,
/// root, quality, label}...]}` with sane times and pitch classes.
pub fn valid_chord_edits(v: &serde_json::Value) -> bool {
    let header = v.get("schema_version").and_then(|x| x.as_u64()) == Some(1)
        && v.get("kind").and_then(|x| x.as_str()) == Some("chord_edits")
        && matches!(v.get("use").and_then(|x| x.as_str()), Some("audio") | Some("sheet"));
    let Some(edits) = v.get("edits").and_then(|x| x.as_array()) else {
        return false;
    };
    header
        && edits.len() <= 5000
        && edits.iter().all(|e| {
            let start = e.get("start").and_then(|x| x.as_f64());
            let end = e.get("end").and_then(|x| x.as_f64());
            let root_ok = match e.get("root") {
                Some(serde_json::Value::Null) => true,
                Some(r) => r.as_u64().is_some_and(|r| r < 12),
                None => false,
            };
            let label_ok = e.get("label").and_then(|x| x.as_str()).is_some_and(|l| !l.is_empty() && l.len() <= 24);
            matches!((start, end), (Some(s), Some(t)) if s.is_finite() && t.is_finite() && s >= 0.0 && t > s) && root_ok && label_ok
        })
}

/// Write `bytes` to `path` through a temporary file and a rename (a reader never sees half).
fn write_atomically(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let dir = path.parent().ok_or_else(|| AppError::new(ErrorKind::InvalidInput, "No folder to write in."))?;
    std::fs::create_dir_all(dir).map_err(|e| AppError::io("making the play-along folder", e))?;
    let tmp = dir.join(format!(".{}.part", path.file_name().and_then(|n| n.to_str()).unwrap_or("file")));
    std::fs::write(&tmp, bytes).map_err(|e| AppError::io("saving", e))?;
    std::fs::rename(&tmp, path).map_err(|e| AppError::io("saving", e))
}

pub fn save_sheet_text(run_dir: &Path, text: &str) -> Result<(), AppError> {
    if text.trim().is_empty() {
        return Err(AppError::new(ErrorKind::InvalidInput, "The chord sheet is empty."));
    }
    if text.len() > MAX_SHEET_BYTES {
        return Err(AppError::new(ErrorKind::InvalidInput, "The chord sheet is too long (200 kB at most)."));
    }
    write_atomically(&run_dir.join(FOLDER).join(SHEET_TEXT_FILE), text.as_bytes())
}

pub fn save_chord_edits(run_dir: &Path, edits: &serde_json::Value) -> Result<(), AppError> {
    if !valid_chord_edits(edits) {
        return Err(AppError::new(ErrorKind::InvalidInput, "These chord changes cannot be saved: they are not in the expected form."));
    }
    let bytes = serde_json::to_vec(edits).map_err(|e| AppError::new(ErrorKind::InvalidInput, e.to_string()))?;
    if bytes.len() > MAX_EDITS_BYTES {
        return Err(AppError::new(ErrorKind::InvalidInput, "Too many chord changes to save."));
    }
    write_atomically(&run_dir.join(FOLDER).join(CHORD_EDITS_FILE), &bytes)
}

// ---------- Practice memory (a prototype behind a flag in the app) ----------

/// How the track was left: mix, speed, transpose, loop, position and kept loops (app
/// `practiceMemory.ts`). In the run folder itself, so it goes with the track when the track is
/// deleted. Written by the app, never by the engine.
pub const PRACTICE_FILE: &str = "practice.json";
const MAX_PRACTICE_BYTES: usize = 64 * 1024;
const MAX_KEPT_LOOPS: usize = 12;
const MAX_PARTS: usize = 64;

/// What `practice_load` found: no file, a file the app can use, or one it cannot (never
/// written over, never deleted).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum PracticeLoad {
    None,
    Ok { file: serde_json::Value },
    Invalid,
}

fn finite(v: Option<&serde_json::Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64()).filter(|x| x.is_finite())
}

fn time(v: Option<&serde_json::Value>) -> bool {
    finite(v).is_some_and(|t| t >= 0.0)
}

/// The file as the app writes it: schema 1, kind "practice", values in the app's own ranges
/// (speed 0.5 to 1.5, transpose -12 to 12, volume -40 to +6 dB), at most twelve kept loops.
pub fn valid_practice(v: &serde_json::Value) -> bool {
    let speed_ok = |x: Option<&serde_json::Value>| finite(x).is_some_and(|s| (0.5..=1.5).contains(&s));
    let header = v.get("schema_version").and_then(|x| x.as_u64()) == Some(1)
        && v.get("kind").and_then(|x| x.as_str()) == Some("practice")
        && speed_ok(v.get("speed"))
        && v.get("keep_pitch").is_some_and(|x| x.is_boolean())
        && v.get("transpose").and_then(|x| x.as_i64()).is_some_and(|t| (-12..=12).contains(&t))
        && time(v.get("position_s"));
    let channels_ok = v.get("channels").and_then(|x| x.as_array()).is_some_and(|cs| {
        cs.len() <= MAX_PARTS
            && cs.iter().all(|c| {
                c.get("name").and_then(|x| x.as_str()).is_some_and(|n| !n.is_empty() && n.len() <= 64)
                    && finite(c.get("volume_db")).is_some_and(|db| (-40.0..=6.0).contains(&db))
                    && c.get("muted").is_some_and(|x| x.is_boolean())
                    && c.get("solo").is_some_and(|x| x.is_boolean())
            })
    });
    let point = |x: Option<&serde_json::Value>| x.is_some_and(|p| p.is_null() || time(Some(p)));
    let loop_ok = match v.get("loop") {
        Some(serde_json::Value::Null) => true,
        Some(l) => l.is_object() && point(l.get("a")) && point(l.get("b")),
        None => false,
    };
    let loops_ok = v.get("loops").and_then(|x| x.as_array()).is_some_and(|ls| {
        ls.len() <= MAX_KEPT_LOOPS
            && ls.iter().all(|l| {
                matches!((finite(l.get("start")), finite(l.get("end"))), (Some(a), Some(b)) if a >= 0.0 && b > a) && speed_ok(l.get("speed"))
            })
    });
    header && channels_ok && loop_ok && loops_ok
}

/// Read the track's practice file.
pub fn load_practice(run_dir: &Path) -> PracticeLoad {
    load_user_file(&run_dir.join(PRACTICE_FILE), MAX_PRACTICE_BYTES, valid_practice)
}

/// A small JSON file of the user's in the run folder: absent, usable, or not (then left alone).
fn load_user_file(path: &Path, max_bytes: usize, valid: fn(&serde_json::Value) -> bool) -> PracticeLoad {
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return PracticeLoad::None,
        Err(_) => return PracticeLoad::Invalid,
    };
    if !meta.is_file() || meta.len() > max_bytes as u64 {
        return PracticeLoad::Invalid;
    }
    let Ok(bytes) = std::fs::read(path) else {
        return PracticeLoad::Invalid;
    };
    match serde_json::from_slice::<serde_json::Value>(&bytes) {
        Ok(file) if valid(&file) => PracticeLoad::Ok { file },
        _ => PracticeLoad::Invalid,
    }
}

/// Write the track's practice file (a temporary file, then a rename). Refused when the file is
/// not in the expected form, or when the one there cannot be read (a newer version's, say):
/// that one is left as it is.
pub fn save_practice(run_dir: &Path, file: &serde_json::Value) -> Result<(), AppError> {
    if !valid_practice(file) {
        return Err(AppError::new(ErrorKind::InvalidInput, "This practice file cannot be saved: it is not in the expected form."));
    }
    if load_practice(run_dir) == PracticeLoad::Invalid {
        return Err(AppError::new(ErrorKind::InvalidInput, "The track's practice file is not one this version can read; it was left as it is."));
    }
    let bytes = serde_json::to_vec(file).map_err(|e| AppError::new(ErrorKind::InvalidInput, e.to_string()))?;
    if bytes.len() > MAX_PRACTICE_BYTES {
        return Err(AppError::new(ErrorKind::InvalidInput, "The practice file is too large to save."));
    }
    write_atomically(&run_dir.join(PRACTICE_FILE), &bytes)
}

// ---------- Practice drills ("Build up speed") ----------

/// The track's speed ladders (app `drills.ts`), beside `practice.json` rather than in it: apps
/// before the drills rebuild that file from what they know, and would drop them. Written by the
/// app, never by the engine.
pub const DRILLS_FILE: &str = "drills.json";
const MAX_DRILLS_BYTES: usize = 64 * 1024;
const MAX_DRILLS: usize = 12;
/// Decimal speeds and times are compared with this much slack.
const DRILL_SLACK: f64 = 1e-9;

fn valid_drill(d: &serde_json::Value) -> bool {
    let within = |key: &str, min: f64, max: f64| finite(d.get(key)).filter(|x| (min - DRILL_SLACK..=max + DRILL_SLACK).contains(x));
    let (Some(from), Some(to), Some(now)) = (within("from_speed", 0.5, 1.5), within("to_speed", 0.5, 1.5), within("current_speed", 0.5, 1.5)) else {
        return false;
    };
    let passes = d.get("passes_per_step").and_then(|x| x.as_u64()).filter(|n| (1..=16).contains(n));
    let done = d.get("passes_at_speed").and_then(|x| x.as_u64());
    d.get("id").and_then(|x| x.as_str()).is_some_and(|id| !id.is_empty() && id.len() <= 64)
        && matches!((finite(d.get("start")), finite(d.get("end"))), (Some(a), Some(b)) if a >= 0.0 && b - a >= 0.25 - DRILL_SLACK)
        && from <= now + DRILL_SLACK
        && now <= to + DRILL_SLACK
        && within("step", 0.01, 0.25).is_some()
        && matches!((passes, done), (Some(all), Some(done)) if done < all)
        && matches!(d.get("count_in").and_then(|x| x.as_str()), Some("every_pass" | "on_step"))
        && d.get("best_speed").is_some_and(|b| b.is_null() || within("best_speed", 0.5, 1.5).is_some())
        && d.get("updated_utc").and_then(|x| x.as_str()).is_some_and(|t| t.len() <= 64)
}

/// The file as the app writes it: schema 1, kind "drills", at most twelve, each with its own id.
pub fn valid_drills(v: &serde_json::Value) -> bool {
    let mut ids = std::collections::HashSet::new();
    v.get("schema_version").and_then(|x| x.as_u64()) == Some(1)
        && v.get("kind").and_then(|x| x.as_str()) == Some("drills")
        && v.get("drills")
            .and_then(|x| x.as_array())
            .is_some_and(|ds| ds.len() <= MAX_DRILLS && ds.iter().all(|d| valid_drill(d) && ids.insert(d["id"].as_str())))
}

/// Read the track's drills.
pub fn load_drills(run_dir: &Path) -> PracticeLoad {
    load_user_file(&run_dir.join(DRILLS_FILE), MAX_DRILLS_BYTES, valid_drills)
}

/// Write the track's drills, under `save_practice`'s rules: a file this version cannot read is
/// left as it is.
pub fn save_drills(run_dir: &Path, file: &serde_json::Value) -> Result<(), AppError> {
    if !valid_drills(file) {
        return Err(AppError::new(ErrorKind::InvalidInput, "These drills cannot be saved: they are not in the expected form."));
    }
    if load_drills(run_dir) == PracticeLoad::Invalid {
        return Err(AppError::new(ErrorKind::InvalidInput, "The track's drills file is not one this version can read; it was left as it is."));
    }
    let bytes = serde_json::to_vec(file).map_err(|e| AppError::new(ErrorKind::InvalidInput, e.to_string()))?;
    if bytes.len() > MAX_DRILLS_BYTES {
        return Err(AppError::new(ErrorKind::InvalidInput, "The drills file is too large to save."));
    }
    write_atomically(&run_dir.join(DRILLS_FILE), &bytes)
}

/// The page's last write before the window closes. The page writes asynchronously (a command), so
/// once the window is gone it is too late: with practice memory on, the page asks to be told
/// first (`practice_watch_close`), the close waits for its `practice_flushed`, at most
/// FLUSH_WAIT before asking whether to discard unsaved changes. Without practice memory
/// there is no close interception.
pub const FLUSH_WAIT: std::time::Duration = std::time::Duration::from_secs(2);
/// The event the page writes on.
pub const FLUSH_EVENT: &str = "practice-flush";

/// What was held: closing a window (its label) or the app exiting (its code).
#[derive(Debug, Clone, PartialEq)]
pub enum HeldClose {
    Window(String),
    Exit(i32),
}

#[derive(Debug, Default)]
struct Gate {
    watched: bool,
    held: Option<HeldClose>,
    attempt: u32,
    asking: bool,
    done: bool,
}

/// Whether a close may go now (pure, so it is tested without a window).
#[derive(Debug, Default)]
pub struct CloseGate(Mutex<Gate>);

impl CloseGate {
    pub fn watch(&self) {
        self.0.lock().unwrap().watched = true;
    }

    // None lets the window close, zero keeps waiting for the existing request.
    fn hold(&self, what: HeldClose) -> Option<u32> {
        let mut g = self.0.lock().unwrap();
        if !g.watched || g.done {
            return None;
        }
        if g.held.is_some() {
            return Some(0);
        }
        g.held = Some(what);
        g.attempt += 1;
        Some(g.attempt)
    }

    fn ask(&self, attempt: u32) -> bool {
        let mut g = self.0.lock().unwrap();
        if g.attempt != attempt || g.held.is_none() || g.asking {
            return false;
        }
        g.asking = true;
        true
    }

    fn resolve(&self, attempt: u32, close: bool) -> Option<HeldClose> {
        let mut g = self.0.lock().unwrap();
        if g.attempt != attempt || g.held.is_none() {
            return None;
        }
        g.asking = false;
        g.done = close;
        g.held.take().filter(|_| close)
    }
}

pub fn hold_close(app: &tauri::AppHandle, what: HeldClose) -> bool {
    use tauri::{Emitter, Manager};
    let Some(gate) = app.try_state::<CloseGate>() else { return false };
    let Some(attempt) = gate.hold(what) else { return false };
    if attempt == 0 {
        return true;
    }
    if app.emit(FLUSH_EVENT, attempt).is_err() {
        ask_discard(app, attempt);
        return true;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FLUSH_WAIT);
        ask_discard(&app, attempt);
    });
    true
}

fn ask_discard(app: &tauri::AppHandle, attempt: u32) {
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    if app.state::<CloseGate>().ask(attempt) {
        let handle = app.clone();
        app.dialog()
            .message("Practice changes may be unsaved. Close anyway?")
            .buttons(MessageDialogButtons::OkCancel)
            .show(move |ok| finish_close(&handle, attempt, ok));
    }
}

fn finish_close(app: &tauri::AppHandle, attempt: u32, close: bool) {
    use tauri::Manager;
    let Some(held) = app.state::<CloseGate>().resolve(attempt, close) else {
        return;
    };
    match held {
        HeldClose::Window(label) => {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.close();
            }
        }
        HeldClose::Exit(code) => app.exit(code),
    }
}

/// "Artist - Title" (or en dash) in a file name, the way many files are named.
pub fn split_artist_title(name: &str) -> Option<(String, String)> {
    for sep in [" - ", " – ", " — "] {
        if let Some((a, t)) = name.split_once(sep) {
            let (a, t) = (a.trim(), t.trim());
            if !a.is_empty() && !t.is_empty() {
                return Some((a.to_string(), t.to_string()));
            }
        }
    }
    None
}

/// Artist and title to look the lyrics up with, from what the library knows of the track.
fn known_song(run_dir: &Path, result: Option<&serde_json::Value>) -> (Option<String>, Option<String>) {
    let info = library::read_track_info(run_dir).unwrap_or_default();
    let tag = |key: &str| result?["input"]["tags"][key].as_str().map(str::to_owned);
    let clean = |s: Option<String>| s.map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
    let artist = clean(info.artist).or_else(|| clean(tag("artist")));
    let title = clean(info.title).or_else(|| clean(tag("title")));
    match (&artist, &title) {
        (None, Some(t)) => match split_artist_title(t) {
            Some((a, t)) => (Some(a), Some(t)),
            None => (None, title),
        },
        _ => (artist, title),
    }
}

fn manifest(run_dir: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&std::fs::read(run_dir.join("result.json")).ok()?).ok()
}

fn current(result: Option<&serde_json::Value>, doc: &serde_json::Value) -> bool {
    let Some(r) = result else { return false };
    // An already edited beta.5 track has no revision. Only trust a fresh analysis.
    let legacy_edit = r["edits"].as_array().is_some_and(|e| !e.is_empty());
    let expected = r["stem_revision"].as_str().or(legacy_edit.then_some("legacy-edited"));
    expected == doc["stem_revision"].as_str()
}

pub fn read_current(run_dir: &Path, path: &Path, job: Job) -> Option<serde_json::Value> {
    read_result(path, job).filter(|doc| current(manifest(run_dir).as_ref(), doc))
}

pub fn load(run_dir: &Path) -> Saved {
    let result = manifest(run_dir);
    let fresh = |doc: &serde_json::Value| current(result.as_ref(), doc);
    let dir = run_dir.join(FOLDER);
    let get = |job: Job| read_result(&dir.join(job.file_name()), job).filter(fresh);
    let (artist, title) = known_song(run_dir, result.as_ref());
    Saved {
        chords: get(Job::Chords),
        tab_guitar: get(Job::TabGuitar),
        tab_bass: get(Job::TabBass),
        drums: get(Job::Drums),
        lyrics: get(Job::Lyrics),
        sections: read_sections(&dir.join(SECTIONS_FILE)).filter(fresh),
        chord_sheet: get(Job::ChordSheet),
        chord_edits: read_chord_edits(&dir.join(CHORD_EDITS_FILE)),
        artist,
        title,
    }
}

/// The engine arguments after the configured program and its own arguments. The extra options
/// from Settings are for `process` (a `--model`...) and are not passed here.
pub fn job_args(job: Job, run_dir: &Path, lyrics: &LyricsQuery) -> Vec<String> {
    let dir = run_dir.to_string_lossy().into_owned();
    let mut args = match job {
        Job::Chords => vec!["chords".into(), dir],
        Job::TabGuitar => vec!["tab".into(), dir, "--part".into(), "guitar".into()],
        Job::TabBass => vec!["tab".into(), dir, "--part".into(), "bass".into()],
        Job::Drums => vec!["drums".into(), dir],
        Job::Lyrics => vec!["lyrics".into(), dir],
        Job::ChordSheet => vec![
            "chords".into(),
            dir,
            "--sheet".into(),
            run_dir.join(FOLDER).join(SHEET_TEXT_FILE).to_string_lossy().into_owned(),
        ],
    };
    if job == Job::TabGuitar {
        if let Some(source @ ("guitar" | "other" | "mix")) = lyrics.tab_source.as_deref() {
            args.extend(["--source".into(), source.into()]);
        }
    }
    if job == Job::Chords && lyrics.chord_model.as_deref() == Some("chordnet") {
        args.extend(["--model".into(), "chordnet".into()]);
    }
    if job == Job::Lyrics {
        let word = |s: &Option<String>| s.as_ref().map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
        if let Some(a) = word(&lyrics.artist) {
            args.extend(["--artist".into(), a]);
        }
        if let Some(t) = word(&lyrics.title) {
            args.extend(["--title".into(), t]);
        }
        if let Some(s) = lyrics.source.as_deref().filter(|s| matches!(*s, "auto" | "lrclib" | "transcribe")) {
            args.extend(["--source".into(), s.to_string()]);
        }
    }
    args.push("--json".into());
    args
}

/// Take the job slot; `Busy` when another play-along job is running.
pub fn begin(state: &PlayAlongState) -> Result<(Arc<CancelToken>, impl Drop + '_), AppError> {
    let token = Arc::new(CancelToken::default());
    let mut active = state.active.lock().unwrap();
    if active.is_some() {
        return Err(AppError::new(ErrorKind::Busy, "Something else is being made for this track: wait for it, or stop it."));
    }
    *active = Some(token.clone());
    drop(active);
    Ok((token, ActiveGuard(state)))
}

pub fn cancel(state: &PlayAlongState) -> bool {
    match state.active.lock().unwrap().as_ref() {
        Some(token) => {
            token.cancel();
            true
        }
        None => false,
    }
}

/// Run one play-along command and return the JSON file it wrote.
pub async fn run(
    command: &EngineCommand,
    job: Job,
    run_dir: &Path,
    lyrics: &LyricsQuery,
    extra_env: &[(String, String)],
    cancel: Arc<CancelToken>,
    on_message: impl Fn(RunMessage),
) -> Result<serde_json::Value, AppError> {
    let mut cmd = Command::new(&command.program);
    cmd.args(&command.args)
        .args(job_args(job, run_dir, lyrics))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("TOOLSHED_ACOUSTIC", std::env::var("TOOLSHED_ACOUSTIC").unwrap_or_else(|_| "1".into()))
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    cmd.creation_flags(crate::runner::CREATE_NO_WINDOW);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|e| spawn_error(&command.program, e))?;
    cancel.pid.store(child.id().unwrap_or(0), Ordering::SeqCst);
    struct ForgetPid<'a>(&'a CancelToken);
    impl Drop for ForgetPid<'_> {
        fn drop(&mut self) {
            self.0.pid.store(0, Ordering::SeqCst);
        }
    }
    let _forget = ForgetPid(&cancel);
    let mut out_lines = LineReader::new(child.stdout.take().expect("stdout piped"));
    let mut err_lines = LineReader::new(child.stderr.take().expect("stderr piped"));
    let mut tail: std::collections::VecDeque<String> = Default::default();
    let (mut done, mut failed): (Option<EngineEvent>, Option<EngineEvent>) = (None, None);
    let (mut out_open, mut err_open) = (true, true);
    if cancel.is_cancelled() {
        kill_tree(&mut child).await;
        return Err(cancelled());
    }
    while out_open || err_open {
        tokio::select! {
            _ = cancel.notify.notified() => {
                kill_tree(&mut child).await;
                return Err(cancelled());
            }
            line = out_lines.next(), if out_open => match line {
                Some(line) => match parse_event_line(&line) {
                    ParsedLine::Event(ev) => {
                        match ev.event {
                            EventKind::Done => done = Some(ev.clone()),
                            EventKind::Error => failed = Some(ev.clone()),
                            EventKind::Progress => {}
                        }
                        on_message(RunMessage::Engine { event: ev });
                    }
                    ParsedLine::Blank => {}
                    ParsedLine::Invalid { line, .. } => on_message(RunMessage::Stderr { line: format!("[stdout, not JSON] {line}") }),
                },
                None => out_open = false,
            },
            line = err_lines.next(), if err_open => match line {
                Some(line) => {
                    if tail.len() == STDERR_TAIL {
                        tail.pop_front();
                    }
                    tail.push_back(line.clone());
                    on_message(RunMessage::Stderr { line });
                }
                None => err_open = false,
            },
        }
    }
    let status = tokio::select! {
        _ = cancel.notify.notified() => {
            kill_tree(&mut child).await;
            return Err(cancelled());
        }
        s = child.wait() => s.map_err(|e| AppError::io("waiting for the engine", e))?,
    };
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    let details = tail.iter().cloned().collect::<Vec<_>>().join("\n");
    if !status.success() {
        return Err(match failed {
            Some(ev) => AppError::new(ErrorKind::EngineFailed, ev.message)
                .with_engine_error_type(ev.error_type)
                .with_reason(ev.reason),
            None if status.code() == Some(2) => AppError::new(
                ErrorKind::EngineFailed,
                "This engine does not know this command yet: install the engine that came with this version of the app.",
            ),
            None => AppError::new(
                ErrorKind::EngineFailed,
                format!("The engine stopped unexpectedly (exit code {}).", status.code().map(|c| c.to_string()).unwrap_or_else(|| "none".into())),
            ),
        }
        .with_details(details));
    }
    let Some(done) = done else {
        return Err(AppError::new(ErrorKind::BadResult, "The engine exited without reporting completion (no `done` event).").with_details(details));
    };
    let path = done.result_path.map(PathBuf::from).unwrap_or_else(|| run_dir.join(FOLDER).join(job.file_name()));
    read_current(run_dir, &path, job).ok_or_else(|| {
        AppError::new(ErrorKind::BadResult, format!("The engine's result could not be read: {}", path.display())).with_details(details)
    })
}

// ---------- The speech model (lyrics by transcription) ----------

/// The Whisper model the engine downloads the first time it transcribes singing, and where the
/// Hugging Face cache keeps it (engine/src/music_encoder_engine/playalong/lyrics.py: WHISPER_REPO,
/// WHISPER_REVISION; a test below keeps them in step).
const WHISPER_REPO_DIR: &str = "models--Systran--faster-whisper-small";
const WHISPER_REVISION: &str = "536b0662742c02347bc0e980a01041f333bce120";

/// The Hugging Face hub cache the engine uses, by the same rules as huggingface_hub: HF_HUB_CACHE,
/// then HF_HOME/hub, then XDG_CACHE_HOME/huggingface/hub, then ~/.cache/huggingface/hub.
pub fn hf_hub_cache(env: impl Fn(&str) -> Option<std::ffi::OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    let set = |name: &str| env(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    if let Some(dir) = set("HF_HUB_CACHE").or_else(|| set("HUGGINGFACE_HUB_CACHE")) {
        return Some(dir);
    }
    if let Some(dir) = set("HF_HOME") {
        return Some(dir.join("hub"));
    }
    if let Some(dir) = set("XDG_CACHE_HOME") {
        return Some(dir.join("huggingface").join("hub"));
    }
    home.map(|h| h.join(".cache").join("huggingface").join("hub"))
}

/// Whether the speech model is already downloaded in `cache` (transcribing then costs no download).
pub fn speech_model_in(cache: &Path) -> bool {
    cache.join(WHISPER_REPO_DIR).join("snapshots").join(WHISPER_REVISION).join("model.bin").is_file()
}

#[cfg(not(target_os = "android"))]
fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from)
}

// ---------- Tauri commands (registered in lib.rs) ----------

/// Whether transcribing the singing can start without the speech model's first download (486 MB).
// The phone's are in mobile/playalong.rs (same names).
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn speech_model_ready() -> bool {
    hf_hub_cache(|k| std::env::var_os(k), home_dir()).is_some_and(|c| speech_model_in(&c))
}

/// What was already made for the track in `run_dir` (a run folder of the library).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn playalong_load(app: tauri::AppHandle, run_dir: String) -> Result<Saved, AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    Ok(load(&dir))
}

/// Make one result for the track in `run_dir`, streaming the engine's progress.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn playalong_run(
    app: tauri::AppHandle,
    state: tauri::State<'_, PlayAlongState>,
    run_dir: String,
    job: Job,
    lyrics: Option<LyricsQuery>,
    on_event: tauri::ipc::Channel<RunMessage>,
) -> Result<serde_json::Value, AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    let cmd = crate::current_command(&app)?;
    if crate::config::find_program(&cmd.program).is_none() {
        return Err(AppError::new(ErrorKind::EngineNotFound, format!("Engine not found: '{}'.", cmd.program)));
    }
    crate::refuse_during_setup(&app)?;
    let (token, _guard) = begin(state.inner())?;
    let lyrics = lyrics.unwrap_or_default();
    let log = crate::activity_log(&app);
    let logged = crate::activity::RunLog::new(log.as_deref(), format!("play-along {}", job.file_name()));
    let outcome = run(&cmd, job, &dir, &lyrics, &crate::engine_env(&app), token, |m| {
        logged.message(&m);
        let _ = on_event.send(m);
    })
    .await;
    logged.end(&outcome);
    outcome
}

/// Keep a pasted chord sheet next to the track, for `playalong_run` with the `chord_sheet` job.
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn chord_sheet_save(app: tauri::AppHandle, run_dir: String, text: String) -> Result<(), AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    save_sheet_text(&dir, &text)
}

/// Save the user's own chord changes for the track (`chord-edits.json`).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn chord_edits_save(app: tauri::AppHandle, run_dir: String, edits: serde_json::Value) -> Result<(), AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    save_chord_edits(&dir, &edits)
}

/// How the track in `run_dir` was left (`practice.json`).
/// The phone has its own, over its library (mobile/playalong.rs).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn practice_load(app: tauri::AppHandle, run_dir: String) -> Result<PracticeLoad, AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    Ok(load_practice(&dir))
}

/// Keep how the track in `run_dir` is left (`practice.json`).
/// The phone has its own, over its library (mobile/playalong.rs).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn practice_save(app: tauri::AppHandle, run_dir: String, file: serde_json::Value) -> Result<(), AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    save_practice(&dir, &file)
}

/// The drills of the track in `run_dir` (`drills.json`).
/// The phone has its own, over its library (mobile/playalong.rs).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn drills_load(app: tauri::AppHandle, run_dir: String) -> Result<PracticeLoad, AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    Ok(load_drills(&dir))
}

/// Keep the drills of the track in `run_dir` (`drills.json`).
/// The phone has its own, over its library (mobile/playalong.rs).
#[cfg(not(target_os = "android"))]
#[tauri::command(async)]
pub fn drills_save(app: tauri::AppHandle, run_dir: String, file: serde_json::Value) -> Result<(), AppError> {
    let dir = checked_run_dir(&crate::runs_root(&app)?, Path::new(&run_dir))?;
    save_drills(&dir, &file)
}

/// Practice memory is on: tell the page before the window closes (see CloseGate).
#[tauri::command]
pub fn practice_watch_close(gate: tauri::State<'_, CloseGate>) {
    gate.watch();
}

/// The page has written how the track was left: the held close goes on.
#[tauri::command]
pub fn practice_flushed(app: tauri::AppHandle, attempt: u32, failed: bool) {
    if failed {
        ask_discard(&app, attempt);
    } else {
        finish_close(&app, attempt, true);
    }
}

/// Stop the play-along job in progress; false when there is none.
#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn playalong_cancel(state: tauri::State<'_, PlayAlongState>) -> bool {
    cancel(state.inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_hugging_face_cache_as_huggingface_hub_does() {
        use std::ffi::OsString;
        let env = |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| OsString::from(v));
        let home = Some(PathBuf::from("home"));
        assert_eq!(hf_hub_cache(env(&[]), home.clone()), Some(Path::new("home").join(".cache").join("huggingface").join("hub")));
        assert_eq!(hf_hub_cache(env(&[("HF_HOME", "hf")]), home.clone()), Some(Path::new("hf").join("hub")));
        assert_eq!(hf_hub_cache(env(&[("HF_HOME", "hf"), ("HF_HUB_CACHE", "hub")]), home.clone()), Some(PathBuf::from("hub")));
        assert_eq!(hf_hub_cache(env(&[("XDG_CACHE_HOME", "xdg")]), home.clone()), Some(Path::new("xdg").join("huggingface").join("hub")));
        assert_eq!(hf_hub_cache(env(&[("HF_HOME", "")]), None), None);
    }

    #[test]
    fn sees_the_speech_model_once_it_is_in_the_cache() {
        let cache = std::env::temp_dir().join(format!("toolshed-hf-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&cache);
        assert!(!speech_model_in(&cache));
        let dir = cache.join(WHISPER_REPO_DIR).join("snapshots").join(WHISPER_REVISION);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!speech_model_in(&cache));
        std::fs::write(dir.join("model.bin"), b"x").unwrap();
        assert!(speech_model_in(&cache));
        std::fs::remove_dir_all(&cache).unwrap();
    }

    #[test]
    fn chord_edits_are_checked_saved_and_read_back() {
        let run = std::env::temp_dir().join(format!("toolshed-edits-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&run);
        finished_run(&run);
        let good = serde_json::json!({"schema_version": 1, "kind": "chord_edits", "use": "sheet",
            "edits": [{"start": 1.0, "end": 2.5, "root": 9, "quality": "min7", "label": "Am7"},
                      {"start": 3.0, "end": 4.0, "root": null, "quality": null, "label": "N"}]});
        save_chord_edits(&run, &good).unwrap();
        assert_eq!(load(&run).chord_edits, Some(good.clone()));
        for bad in [
            serde_json::json!({"schema_version": 1, "kind": "chord_edits", "use": "other", "edits": []}),
            serde_json::json!({"schema_version": 1, "kind": "chord_edits", "use": "audio", "edits": [{"start": 2.0, "end": 1.0, "root": 0, "label": "C"}]}),
            serde_json::json!({"schema_version": 1, "kind": "chord_edits", "use": "audio", "edits": [{"start": 0.0, "end": 1.0, "root": 12, "label": "C"}]}),
            serde_json::json!({"schema_version": 1, "kind": "chord_edits", "use": "audio", "edits": [{"start": 0.0, "end": 1.0, "root": 0, "label": ""}]}),
        ] {
            assert!(save_chord_edits(&run, &bad).is_err(), "{bad}");
        }
        // A file the engine never writes: an unreadable one is simply ignored.
        std::fs::write(run.join(FOLDER).join(CHORD_EDITS_FILE), "{oops").unwrap();
        assert_eq!(load(&run).chord_edits, None);
        // The sheet text is kept for the engine; an empty or huge one is refused.
        save_sheet_text(&run, "Am F C G").unwrap();
        assert_eq!(std::fs::read_to_string(run.join(FOLDER).join(SHEET_TEXT_FILE)).unwrap(), "Am F C G");
        assert!(save_sheet_text(&run, "  ").is_err());
        assert!(save_sheet_text(&run, &"C ".repeat(MAX_SHEET_BYTES)).is_err());
        let args = job_args(Job::ChordSheet, &run, &LyricsQuery::default());
        assert_eq!(args[0], "chords");
        assert_eq!(args[2], "--sheet");
        assert!(args[3].ends_with(SHEET_TEXT_FILE) && args.last().unwrap() == "--json");
        std::fs::remove_dir_all(&run).unwrap();
    }

    fn practice(over: serde_json::Value) -> serde_json::Value {
        let mut v = serde_json::json!({"schema_version": 1, "kind": "practice", "speed": 0.7, "keep_pitch": true, "transpose": -2,
            "channels": [{"name": "guitar", "volume_db": 0.0, "muted": true, "solo": false}],
            "loop": {"a": 72.4, "b": 84.1}, "position_s": 72.4, "loops": [{"start": 72.4, "end": 84.1, "speed": 0.7}]});
        for (k, x) in over.as_object().unwrap() {
            v[k] = x.clone();
        }
        v
    }

    #[test]
    fn practice_files_are_checked_saved_and_read_back() {
        let tmp = tempfile::tempdir().unwrap();
        let run = tmp.path().join("run");
        finished_run(&run);
        assert_eq!(load_practice(&run), PracticeLoad::None);
        let good = practice(serde_json::json!({}));
        save_practice(&run, &good).unwrap();
        assert_eq!(load_practice(&run), PracticeLoad::Ok { file: good.clone() });
        assert!(run.join(PRACTICE_FILE).is_file());
        assert!(!run.join(format!(".{PRACTICE_FILE}.part")).exists(), "the temporary file is renamed");
        // A, B or both unset, no loop at all, no kept loops: all fine.
        for ok in [
            serde_json::json!({"loop": null, "loops": []}),
            serde_json::json!({"loop": {"a": 3.0, "b": null}}),
            serde_json::json!({"speed": 1.5, "transpose": 12, "position_s": 0}),
        ] {
            let v = practice(ok);
            save_practice(&run, &v).unwrap();
            assert_eq!(load_practice(&run), PracticeLoad::Ok { file: v });
        }
        // What the app never writes is refused, and the file there stays as it was.
        let twelve: Vec<_> = (0..13).map(|i| serde_json::json!({"start": i as f64, "end": i as f64 + 0.5, "speed": 1.0})).collect();
        save_practice(&run, &good).unwrap();
        for bad in [
            serde_json::json!({"schema_version": 2}),
            serde_json::json!({"kind": "chord_edits"}),
            serde_json::json!({"speed": 9}),
            serde_json::json!({"transpose": 2.5}),
            serde_json::json!({"position_s": -1}),
            serde_json::json!({"channels": [{"name": "guitar", "volume_db": 99, "muted": true, "solo": false}]}),
            serde_json::json!({"channels": [{"name": "", "volume_db": 0, "muted": true, "solo": false}]}),
            serde_json::json!({"loop": {"a": -3}}),
            serde_json::json!({"loops": [{"start": 9.0, "end": 2.0, "speed": 1.0}]}),
            serde_json::json!({"loops": twelve}),
        ] {
            let v = practice(bad);
            assert!(save_practice(&run, &v).is_err(), "{v}");
            assert_eq!(load_practice(&run), PracticeLoad::Ok { file: good.clone() });
        }
        assert!(save_practice(&run, &serde_json::json!(null)).is_err());
    }

    #[test]
    fn a_practice_file_it_cannot_read_is_ignored_and_never_written_over() {
        let tmp = tempfile::tempdir().unwrap();
        let run = tmp.path().join("run");
        finished_run(&run);
        let good = practice(serde_json::json!({}));
        let newer = serde_json::to_string(&practice(serde_json::json!({"schema_version": 2}))).unwrap();
        let cut = serde_json::to_string(&good).unwrap();
        let cut = &cut[..cut.len() / 2];
        for text in ["", cut, newer.as_str(), "{\"kind\": \"practice\"}", "[]"] {
            std::fs::write(run.join(PRACTICE_FILE), text).unwrap();
            assert_eq!(load_practice(&run), PracticeLoad::Invalid, "{text}");
            assert!(save_practice(&run, &good).is_err());
            assert_eq!(std::fs::read_to_string(run.join(PRACTICE_FILE)).unwrap(), text, "left as it was");
        }
        std::fs::write(run.join(PRACTICE_FILE), vec![b' '; MAX_PRACTICE_BYTES + 1]).unwrap();
        assert_eq!(load_practice(&run), PracticeLoad::Invalid);
        // A folder where the file should be.
        std::fs::remove_file(run.join(PRACTICE_FILE)).unwrap();
        std::fs::create_dir(run.join(PRACTICE_FILE)).unwrap();
        assert_eq!(load_practice(&run), PracticeLoad::Invalid);
        assert!(save_practice(&run, &good).is_err());
    }

    #[test]
    fn practice_files_only_inside_the_library() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("runs");
        let run = root.join("20261209-000000-generated");
        finished_run(&run);
        let outside = tmp.path().join("elsewhere");
        finished_run(&outside);
        let saved = |dir: &Path| checked_run_dir(&root, dir).and_then(|d| save_practice(&d, &practice(serde_json::json!({}))));
        assert!(saved(&run).is_ok());
        assert!(saved(&outside).is_err());
        assert!(saved(&run.join("stems")).is_err());
        assert!(saved(&root.join("20261209-000000-generated").join("..").join("..").join("elsewhere")).is_err());
        assert!(!outside.join(PRACTICE_FILE).exists());
        assert!(!run.join("stems").join(PRACTICE_FILE).exists());
    }

    fn drills(over: serde_json::Value) -> serde_json::Value {
        let mut d = serde_json::json!({"id": "d1", "start": 72.41, "end": 84.02, "from_speed": 0.70, "to_speed": 1.00, "step": 0.05,
            "passes_per_step": 4, "count_in": "every_pass", "current_speed": 0.75, "passes_at_speed": 1, "best_speed": 0.70,
            "updated_utc": "2026-12-25T06:40:00Z"});
        for (k, x) in over.as_object().unwrap() {
            d[k] = x.clone();
        }
        serde_json::json!({"schema_version": 1, "kind": "drills", "drills": [d]})
    }

    #[test]
    fn drills_are_checked_saved_and_read_back() {
        let tmp = tempfile::tempdir().unwrap();
        let run = tmp.path().join("run");
        finished_run(&run);
        assert_eq!(load_drills(&run), PracticeLoad::None);
        let good = drills(serde_json::json!({}));
        save_drills(&run, &good).unwrap();
        assert_eq!(load_drills(&run), PracticeLoad::Ok { file: good.clone() });
        assert!(!run.join(format!(".{DRILLS_FILE}.part")).exists(), "the temporary file is renamed");
        assert_eq!(load_practice(&run), PracticeLoad::None, "a file of its own");
        for ok in [
            serde_json::json!({"best_speed": null, "count_in": "on_step"}),
            serde_json::json!({"start": 0, "end": 0.25}),
            serde_json::json!({"start": 1.1, "end": 1.35}),
            serde_json::json!({"from_speed": 0.5, "to_speed": 1.5, "current_speed": 1.5, "step": 0.25, "passes_per_step": 16, "passes_at_speed": 15}),
            serde_json::json!({"from_speed": 0.75, "to_speed": 0.75, "step": 0.01, "passes_per_step": 1, "passes_at_speed": 0}),
            serde_json::json!({"a_later_field": true}),
        ] {
            let v = drills(ok);
            save_drills(&run, &v).unwrap();
            assert_eq!(load_drills(&run), PracticeLoad::Ok { file: v });
        }
        save_drills(&run, &serde_json::json!({"schema_version": 1, "kind": "drills", "drills": []})).unwrap();
        save_drills(&run, &good).unwrap();
        let many = |n: usize| {
            let one = good["drills"][0].clone();
            let all: Vec<_> = (0..n)
                .map(|i| {
                    let mut d = one.clone();
                    d["id"] = format!("d{i}").into();
                    d
                })
                .collect();
            serde_json::json!({"schema_version": 1, "kind": "drills", "drills": all})
        };
        assert!(valid_drills(&many(12)));
        let mut twins = many(2);
        twins["drills"][1]["id"] = "d0".into();
        let mut bad = vec![
            many(13),
            twins,
            serde_json::json!(null),
            serde_json::json!({"schema_version": 2, "kind": "drills", "drills": []}),
            serde_json::json!({"schema_version": 1, "kind": "practice", "drills": []}),
        ];
        bad.extend(
            [
                serde_json::json!({"id": ""}),
                serde_json::json!({"start": -1.0}),
                serde_json::json!({"start": 84.0}),
                serde_json::json!({"end": null}),
                serde_json::json!({"from_speed": 0.4}),
                serde_json::json!({"from_speed": 0.8}),
                serde_json::json!({"to_speed": 0.72}),
                serde_json::json!({"to_speed": 1.6}),
                serde_json::json!({"step": 0.0}),
                serde_json::json!({"step": 0.3}),
                serde_json::json!({"passes_per_step": 0}),
                serde_json::json!({"passes_per_step": 17}),
                serde_json::json!({"passes_per_step": 2.5}),
                serde_json::json!({"passes_at_speed": 4}),
                serde_json::json!({"passes_at_speed": -1}),
                serde_json::json!({"count_in": "never"}),
                serde_json::json!({"best_speed": "0.7"}),
                serde_json::json!({"best_speed": 2}),
                serde_json::json!({"updated_utc": 5}),
            ]
            .map(drills),
        );
        for v in bad {
            assert!(save_drills(&run, &v).is_err(), "{v}");
            assert_eq!(load_drills(&run), PracticeLoad::Ok { file: good.clone() });
        }
        let huge = drills(serde_json::json!({"note": "x".repeat(MAX_DRILLS_BYTES)}));
        assert!(save_drills(&run, &huge).is_err());
        assert_eq!(load_drills(&run), PracticeLoad::Ok { file: good });
    }

    #[test]
    fn drills_it_cannot_read_are_never_written_over() {
        let tmp = tempfile::tempdir().unwrap();
        let run = tmp.path().join("run");
        finished_run(&run);
        let good = drills(serde_json::json!({}));
        let newer = r#"{ "schema_version": 2, "kind": "drills", "ladders": [] }"#;
        for text in ["", "{\"schema_version\": 1, \"ki", newer, "[]"] {
            std::fs::write(run.join(DRILLS_FILE), text).unwrap();
            assert_eq!(load_drills(&run), PracticeLoad::Invalid, "{text}");
            assert!(save_drills(&run, &good).is_err());
            assert_eq!(std::fs::read_to_string(run.join(DRILLS_FILE)).unwrap(), text, "left as it was");
        }
        std::fs::write(run.join(DRILLS_FILE), vec![b' '; MAX_DRILLS_BYTES + 1]).unwrap();
        assert_eq!(load_drills(&run), PracticeLoad::Invalid);
        assert!(save_drills(&run, &good).is_err());
        std::fs::remove_file(run.join(DRILLS_FILE)).unwrap();
        std::fs::create_dir(run.join(DRILLS_FILE)).unwrap();
        assert_eq!(load_drills(&run), PracticeLoad::Invalid);
        assert!(save_drills(&run, &good).is_err());
        // The same rule keeps them inside the library.
        let root = tmp.path().join("runs");
        std::fs::create_dir_all(&root).unwrap();
        assert!(checked_run_dir(&root, &run).is_err());
    }

    #[test]
    fn a_close_waits_for_the_page_only_when_it_asked_and_only_once() {
        let gate = CloseGate::default();
        let window = HeldClose::Window("main".into());
        assert_eq!(gate.hold(window.clone()), None);
        gate.watch();
        let first = gate.hold(window.clone()).unwrap();
        assert_eq!(gate.hold(HeldClose::Exit(0)), Some(0));
        assert!(gate.ask(first));
        assert!(!gate.ask(first));
        assert_eq!(gate.resolve(first, false), None); // keep open, retry
        let second = gate.hold(window.clone()).unwrap();
        assert!(!gate.ask(first)); // stale timer
        assert_eq!(gate.resolve(first, true), None);
        assert_eq!(gate.resolve(second, true), Some(window));
        assert_eq!(gate.hold(HeldClose::Exit(0)), None);
    }

    #[test]
    fn the_load_answer_is_what_the_app_reads() {
        assert_eq!(serde_json::to_value(PracticeLoad::None).unwrap(), serde_json::json!({"status": "none"}));
        assert_eq!(serde_json::to_value(PracticeLoad::Invalid).unwrap(), serde_json::json!({"status": "invalid"}));
        assert_eq!(serde_json::to_value(PracticeLoad::Ok { file: serde_json::json!({"k": 1}) }).unwrap(), serde_json::json!({"status": "ok", "file": {"k": 1}}));
    }

    #[test]
    fn looks_for_the_model_the_engine_downloads() {
        let lyrics = include_str!("../../../engine/src/music_encoder_engine/playalong/lyrics.py");
        assert!(lyrics.contains(&format!("WHISPER_REVISION = \"{WHISPER_REVISION}\"")));
        assert!(lyrics.contains("WHISPER_REPO = \"Systran/faster-whisper-small\""));
        assert_eq!(WHISPER_REPO_DIR, "models--Systran--faster-whisper-small");
    }
    use crate::config::{find_program, CommandSource};

    fn mock_command() -> Option<EngineCommand> {
        let node = find_program("node")?;
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../mock-engine/mock-engine.mjs");
        Some(EngineCommand {
            program: node.to_string_lossy().into_owned(),
            args: vec![script.to_string_lossy().into_owned()],
            extra_args: vec![],
            model: None,
            source: CommandSource::Default,
        })
    }

    fn finished_run(dir: &Path) {
        std::fs::create_dir_all(dir.join("stems")).unwrap();
        std::fs::write(dir.join("result.json"), "{}").unwrap();
    }

    #[test]
    fn arguments_per_job_and_only_known_lyrics_sources() {
        let dir = Path::new("runs/x");
        let none = LyricsQuery::default();
        assert_eq!(job_args(Job::Chords, dir, &none), ["chords", "runs/x", "--json"]);
        assert_eq!(job_args(Job::TabBass, dir, &none), ["tab", "runs/x", "--part", "bass", "--json"]);
        let q = LyricsQuery { artist: Some(" Band ".into()), title: Some("".into()), source: Some("rm -rf".into()), ..Default::default() };
        assert_eq!(job_args(Job::Lyrics, dir, &q), ["lyrics", "runs/x", "--artist", "Band", "--json"]);
        assert_eq!(job_args(Job::Drums, dir, &q), ["drums", "runs/x", "--json"], "the lyrics query is for lyrics only");
        let model = LyricsQuery { chord_model: Some("chordnet".into()), ..Default::default() };
        assert_eq!(job_args(Job::Chords, dir, &model), ["chords", "runs/x", "--model", "chordnet", "--json"]);
        assert_eq!(job_args(Job::Lyrics, dir, &model), ["lyrics", "runs/x", "--json"], "the model is for chords only");
        let odd = LyricsQuery { chord_model: Some("--sheet".into()), ..Default::default() };
        assert_eq!(job_args(Job::Chords, dir, &odd), ["chords", "runs/x", "--json"]);
        let q = LyricsQuery { artist: None, title: Some("Song".into()), source: Some("transcribe".into()), ..Default::default() };
        assert_eq!(job_args(Job::Lyrics, dir, &q), ["lyrics", "runs/x", "--title", "Song", "--source", "transcribe", "--json"]);
    }

    #[test]
    fn artist_and_title_from_a_file_name() {
        assert_eq!(split_artist_title("The Band - A Song"), Some(("The Band".into(), "A Song".into())));
        assert_eq!(split_artist_title("The Band – A Song"), Some(("The Band".into(), "A Song".into())));
        assert_eq!(split_artist_title("recording-2024"), None);
        assert_eq!(split_artist_title(" - Song"), None);
    }

    #[test]
    fn only_run_folders_inside_the_runs_folder_are_accepted() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("runs");
        let run = root.join("20260101-000000-song");
        finished_run(&run);
        assert!(checked_run_dir(&root, &run).is_ok());
        assert!(checked_run_dir(&root, &run.join("stems")).is_err());
        let outside = tmp.path().join("elsewhere");
        finished_run(&outside);
        assert!(checked_run_dir(&root, &outside).is_err());
        let unfinished = root.join("20260101-000001-x");
        std::fs::create_dir_all(&unfinished).unwrap();
        assert!(checked_run_dir(&root, &unfinished).is_err());
    }

    #[test]
    fn malformed_tabs_stale_results_and_untrusted_options_are_rejected() {
        let bad = serde_json::json!({"schema_version":1,"kind":"tab","notes":[]});
        assert!(!valid(&bad, Job::TabGuitar));
        let revision = serde_json::json!({"stem_revision":"new"});
        assert!(!current(Some(&revision), &bad));
        assert!(current(Some(&revision), &revision));
        let old = serde_json::json!({"edits":[{"id":1}]});
        assert!(!current(Some(&old), &bad));
        assert!(current(Some(&old), &serde_json::json!({"stem_revision":"legacy-edited"})));
        let dir = Path::new("run");
        let mut q = LyricsQuery { tab_source: Some("other".into()), ..Default::default() };
        assert_eq!(job_args(Job::TabGuitar, dir, &q), ["tab", "run", "--part", "guitar", "--source", "other", "--json"]);
        q.tab_source = Some("--model".into());
        assert_eq!(job_args(Job::TabGuitar, dir, &q), ["tab", "run", "--part", "guitar", "--json"]);
    }

    #[test]
    fn saved_results_are_read_when_they_have_the_right_shape() {
        let tmp = tempfile::tempdir().unwrap();
        let run = tmp.path().join("run");
        finished_run(&run);
        let dir = run.join(FOLDER);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("chords.json"), r#"{"schema_version":1,"kind":"chords","chords":[]}"#).unwrap();
        std::fs::write(dir.join("tab-bass.json"), r#"{"schema_version":1,"kind":"chords","notes":[]}"#).unwrap();
        std::fs::write(dir.join("lyrics.json"), "not json").unwrap();
        std::fs::write(dir.join("sections.json"), r#"{"schema_version":1,"kind":"sections","confident":true,"sections":[{"start":0,"end":5,"label":"Intro"}]}"#).unwrap();
        library::write_track_info(&run, &library::TrackInfo { input: "C:/x/The Band - A Song.mp3".into(), title: Some("The Band - A Song".into()), ..Default::default() }).unwrap();
        let saved = load(&run);
        assert!(saved.chords.is_some());
        assert!(saved.tab_bass.is_none(), "a file of the wrong kind is ignored");
        assert!(saved.lyrics.is_none() && saved.tab_guitar.is_none());
        assert_eq!(saved.sections.as_ref().and_then(|v| v["sections"][0]["label"].as_str()), Some("Intro"));
        std::fs::write(dir.join("sections.json"), r#"{"schema_version":1,"kind":"chords","sections":[]}"#).unwrap();
        assert!(load(&run).sections.is_none(), "a sections file of the wrong kind is ignored");
        assert_eq!((saved.artist.as_deref(), saved.title.as_deref()), (Some("The Band"), Some("A Song")));
    }

    #[tokio::test]
    async fn runs_each_job_on_the_mock_engine() {
        let Some(cmd) = mock_command() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let run_dir = tmp.path().join("run");
        finished_run(&run_dir);
        // The sheet job lines up the sheet the user pasted (kept first by chord_sheet_save).
        save_sheet_text(&run_dir, "[Verse]
Am7  F  C/E  G7
").unwrap();
        for job in Job::ALL {
            let seen = std::sync::Mutex::new(Vec::new());
            let value = run(&cmd, job, &run_dir, &LyricsQuery::default(), &[("MOCK_PLAYALONG_STEP_MS".into(), "1".into())],
                            Arc::new(CancelToken::default()), |m| seen.lock().unwrap().push(m))
                .await
                .unwrap_or_else(|e| panic!("{job:?}: {e:?}"));
            assert!(valid(&value, job), "{job:?}");
            if job == Job::TabGuitar {
                let mut damaged = value.clone();
                damaged["stats"] = serde_json::Value::Null;
                assert!(!valid(&damaged, job));
            }
            assert!(run_dir.join(FOLDER).join(job.file_name()).is_file());
            assert!(seen.lock().unwrap().iter().any(|m| matches!(m, RunMessage::Engine { .. })));
        }
        let saved = load(&run_dir);
        assert!(saved.chords.is_some() && saved.tab_guitar.is_some() && saved.tab_bass.is_some() && saved.lyrics.is_some());
        assert!(saved.drums.is_some());
        let sheet = saved.chord_sheet.expect("the lined-up sheet is read back");
        assert_eq!(sheet["chords"][0]["label"], "Am7");
        assert!(saved.chord_edits.is_none());
        // The chord model reaches the engine (the mock hears a seventh with it).
        let model = LyricsQuery { chord_model: Some("chordnet".into()), ..Default::default() };
        let value = run(&cmd, Job::Chords, &run_dir, &model, &[("MOCK_PLAYALONG_STEP_MS".into(), "1".into())],
                        Arc::new(CancelToken::default()), |_| {})
            .await
            .unwrap();
        assert_eq!(value["method"], "mock+chordnet");
    }

    #[tokio::test]
    async fn an_engine_error_keeps_its_message_and_type() {
        let Some(cmd) = mock_command() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let run_dir = tmp.path().join("run");
        finished_run(&run_dir);
        let err = run(&cmd, Job::Lyrics, &run_dir, &LyricsQuery::default(),
                      &[("MOCK_PLAYALONG_FAIL".into(), "1".into())], Arc::new(CancelToken::default()), |_| {})
            .await
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert_eq!(err.engine_error_type.as_deref(), Some("input"));
        assert!(err.message.contains("no vocal part"), "{}", err.message);
    }

    #[tokio::test]
    async fn cancel_stops_the_job() {
        let Some(cmd) = mock_command() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let run_dir = tmp.path().join("run");
        finished_run(&run_dir);
        let token = Arc::new(CancelToken::default());
        let t2 = token.clone();
        let started = std::time::Instant::now();
        let handle = tokio::spawn(async move {
            run(&cmd, Job::TabGuitar, &run_dir, &LyricsQuery::default(), &[("MOCK_PLAYALONG_STEP_MS".into(), "2000".into())], t2, |_| {}).await
        });
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        token.cancel();
        let err = handle.await.unwrap().unwrap_err();
        assert_eq!(err.kind, ErrorKind::Cancelled);
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }
}
