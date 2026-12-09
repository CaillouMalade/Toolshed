//! The Fix menu on the phone: the desktop's `rework_track` (less bleed, undo, reset), over the
//! desktop engine's own rework.py run in the app's Python (toolshed_android.analysis "rework").
//! Redoing a part or finding one in Other runs another separation model, which the phone does
//! not have (HT Demucs is its only model).
//!
//! The engine reads the parts and the kept original decoded to raw float32 (playalong.rs
//! `decode_parts`), and hands back, instead of WAV files, the samples of each part it changed
//! and the result.json it would write. Here each changed part becomes 16-bit FLAC at the run's
//! `separator.stem_gain`, like the separation's parts; then result.json is put in place, and
//! the edit files nothing points to any more are removed, as the engine removes its WAV files.
//! A change stopped half way leaves result.json as it was; its files go at the next change.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::json;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use toolshed_sep::decode::RATE;
use toolshed_sep::flac::{to_i16, write_flac_blocks};

use super::playalong::decode_parts;
use super::{analysis_job, dir_id, lock, runs_root, ActiveRun, APP, RUN};
use crate::contract::{parse_event_line, EngineEvent, EventKind, ParsedLine};
use crate::error::{AppError, ErrorKind};
use crate::library::{self, RESULT_FILE};
use crate::runner::{ReworkAction, RunMessage};
use crate::{activity, RunOutcome};

/// An edit's part file, as the phone writes it (rework.py EDIT_FILE, `.flac` for `.wav`).
fn is_edit_file(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".flac") else { return false };
    match stem.rsplit_once(".e") {
        Some((part, id)) => !part.is_empty() && !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()),
        None => false,
    }
}

/// The files result.json points to: the parts, and the parts before each edit (rework.py
/// `_referenced`).
fn referenced(result: &serde_json::Value) -> Vec<String> {
    let mut paths: Vec<String> = result["stems"].as_array().into_iter().flatten().filter_map(|s| s["path"].as_str().map(String::from)).collect();
    for edit in result["edits"].as_array().into_iter().flatten() {
        paths.extend(edit["previous_stems"].as_array().into_iter().flatten().filter_map(|s| s["path"].as_str().map(String::from)));
    }
    paths
}

/// Delete the edit files nothing points to (rework.py `remove_orphans`), and what a stopped
/// FLAC write left. Never the first separation's parts.
pub(super) fn remove_orphans(dir: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(dir.join(RESULT_FILE)) else { return vec![] };
    let Ok(result) = serde_json::from_str::<serde_json::Value>(&text) else { return vec![] };
    let keep = referenced(&result);
    let mut removed = vec![];
    for entry in std::fs::read_dir(dir.join("stems")).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = format!("stems/{name}");
        let orphan = (is_edit_file(&name) && !keep.contains(&rel)) || name.ends_with(".flac.tmp");
        if orphan && std::fs::remove_file(entry.path()).is_ok() {
            removed.push(rel);
        }
    }
    removed
}

/// The engine's arguments, checked as the desktop checks them (runner::rework_args), less the
/// changes that need another model.
fn checked(change: &ReworkAction) -> Result<serde_json::Value, AppError> {
    match change.action.as_str() {
        "bleed" => {
            let amount = change.amount.filter(|a| a.is_finite() && (-1.0..=1.0).contains(a)).ok_or_else(|| {
                AppError::new(ErrorKind::InvalidInput, "The bleed setting goes from -1 to 1.")
            })?;
            let part = change.part.as_deref().map(str::trim).unwrap_or_default();
            if part.is_empty() || part.starts_with('-') || part.chars().any(|c| c.is_whitespace() || matches!(c, '"' | '/' | '\\')) {
                return Err(AppError::new(ErrorKind::InvalidInput, format!("Not a part name: {:?}", change.part)));
            }
            Ok(json!({"action": "bleed", "part": part, "amount": amount}))
        }
        "undo" | "reset" => Ok(json!({"action": change.action})),
        "redo" | "split" => Err(AppError::new(ErrorKind::InvalidInput, "The phone separates with HT Demucs only.")),
        other => Err(AppError::new(ErrorKind::InvalidInput, format!("Unknown change: {other:?}"))),
    }
}

/// Write `path` in one step (a stopped change never leaves it half written).
fn replace_file(path: &Path, text: &str) -> Result<(), AppError> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| AppError::io("writing result.json", e))?;
    std::fs::rename(&tmp, path).map_err(|e| AppError::io("writing result.json", e))
}

/// What less bleed writes at its fullest, per stereo frame: every part and the original decoded
/// to raw float for the engine's code (8 bytes a frame each), the changed parts as raw float, and
/// their FLAC files (16-bit, counted as half once compressed).
fn bleed_space(frames: u64, parts: u64) -> u64 {
    frames * (8 * (parts + 1) + 8 * parts + 2 * parts)
}

/// Fail before decoding anything when the phone has too little room for the change: about
/// 1.3 GB for a 4-minute song in six parts.
fn check_room(dir: &Path, result: &serde_json::Value) -> Result<(), AppError> {
    let frames = result["audio"]["num_samples"].as_u64().unwrap_or(0);
    let parts = result["stems"].as_array().map_or(0, |s| s.len() as u64);
    let needed = bleed_space(frames, parts) + (64 << 20);
    match toolshed_sep::pipeline::free_bytes(dir) {
        Some(free) if free < needed => {
            let mb = |b: u64| (b as f64 / 1e6).round();
            let message = format!(
                "there is not enough free space: this change needs about {} MB while it is made, and the phone has {} MB free",
                mb(needed),
                mb(free)
            );
            Err(AppError::new(ErrorKind::EngineFailed, message).with_engine_error_type(Some("io".into())))
        }
        _ => Ok(()),
    }
}

/// One change, start to end, on this (blocking) thread.
fn run(app: &AppHandle, dir: &Path, args: serde_json::Value, cancel: &AtomicBool, send: &dyn Fn(EngineEvent)) -> Result<RunOutcome, AppError> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| AppError::new(ErrorKind::Io, format!("no app cache folder: {e}")))?
        .join("rework");
    let _ = std::fs::remove_dir_all(&cache);
    struct Cleanup<'a>(&'a Path);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.0);
        }
    }
    let _cleanup = Cleanup(&cache);
    std::fs::create_dir_all(&cache).map_err(|e| AppError::io("making the cache folder", e))?;
    remove_orphans(dir);
    let raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(RESULT_FILE)).map_err(|e| AppError::io("reading result.json", e))?)
        .map_err(|e| AppError::new(ErrorKind::BadResult, e.to_string()))?;
    let gain = raw["separator"]["stem_gain"].as_f64().unwrap_or(1.0) as f32;
    // Undo and reset only point result.json elsewhere: nothing to decode.
    let decoded = if args["action"] == "bleed" {
        check_room(dir, &raw)?;
        decode_parts(dir, &cache, cancel, true)?
    } else {
        Default::default()
    };
    let pending = cache.join(RESULT_FILE);
    let mut args = args;
    args["run_dir"] = json!(dir.to_string_lossy());
    args["decoded"] = json!(decoded);
    args["sr"] = json!(RATE);
    args["out"] = json!(cache.to_string_lossy());
    args["pending"] = json!(pending.to_string_lossy());
    let answer = analysis_job("rework", args, cancel, true, &mut |line| {
        if let ParsedLine::Event(event) = parse_event_line(line) {
            if event.event == EventKind::Progress {
                send(event);
            }
        }
    })?;
    let event = |key: &str| serde_json::from_value::<EngineEvent>(answer[key].clone()).ok();
    if answer["ok"] != true {
        if let Some(ev) = event("error") {
            send(ev.clone());
            return Err(AppError::new(ErrorKind::EngineFailed, ev.message).with_engine_error_type(ev.error_type).with_reason(ev.reason));
        }
        let why = answer["message"].as_str().unwrap_or("the engine's code stopped without saying why");
        return Err(AppError::new(ErrorKind::EngineFailed, why.to_string()));
    }
    // The changed parts, as the separation writes its parts.
    let mut clipped = 0usize;
    for w in answer["written"].as_array().into_iter().flatten() {
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
        }
        let (Some(rel), Some(raw_path)) = (w["file"].as_str(), w["raw"].as_str()) else { continue };
        let name = rel.strip_prefix("stems/").filter(|n| is_edit_file(n) && !n.contains(['/', '\\']));
        let Some(name) = name else {
            return Err(AppError::new(ErrorKind::BadResult, format!("Not a part's file: {rel}")));
        };
        // Read block by block as the FLAC is encoded: no whole part in memory.
        let file = std::fs::File::open(raw_path).map_err(|e| AppError::io("reading a changed part", e))?;
        let mut reader = std::io::BufReader::with_capacity(1 << 20, file);
        let mut bytes = Vec::new();
        write_flac_blocks(&dir.join("stems").join(name), RATE, &mut |frames: usize, out: &mut Vec<i32>| {
            bytes.resize(8 * frames, 0);
            let mut n = 0;
            while n < bytes.len() {
                match reader.read(&mut bytes[n..]) {
                    Ok(0) => break,
                    Ok(k) => n += k,
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(e) => return Err(toolshed_sep::SepError::io(format!("reading a changed part: {e}"))),
                }
            }
            for b in bytes[..n - n % 8].chunks_exact(4) {
                let x = f32::from_le_bytes([b[0], b[1], b[2], b[3]]) * gain;
                if !(-1.0..32767.0 / 32768.0).contains(&x) {
                    clipped += 1;
                }
                out.push(to_i16(x));
            }
            Ok(())
        })
        .map_err(|e| AppError::new(ErrorKind::Io, e.to_string()))?;
    }
    if clipped > 0 {
        crate::activity_note(app.clone(), "engine".into(), format!("The change went past full scale in {clipped} samples, which were clipped"));
    }
    let text = std::fs::read_to_string(&pending).map_err(|e| AppError::io("reading the changed result.json", e))?;
    if cancel.load(Ordering::SeqCst) {
        return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
    }
    replace_file(&dir.join(RESULT_FILE), &text)?;
    remove_orphans(dir);
    if let Some(done) = event("done") {
        send(done);
    }
    let (dir, result) = library::open(&runs_root(app)?, &dir_id(dir))?;
    Ok(RunOutcome { run_dir: dir.to_string_lossy().into_owned(), result })
}

/// The desktop's `rework_track` (mod.rs registers it): same arguments, same answer.
pub(super) async fn rework_track(app: AppHandle, id: String, change: ReworkAction, on_event: Channel<RunMessage>) -> Result<RunOutcome, AppError> {
    let dir: PathBuf = library::run_dir_of(&runs_root(&app)?, &id)?;
    let args = checked(&change)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut run = lock(&RUN);
        if run.is_some() {
            return Err(AppError::new(ErrorKind::Busy, "A track is already being processed."));
        }
        *run = Some(ActiveRun { cancel: cancel.clone(), dir: dir.clone() });
    }
    let what = format!("change of parts ({})", change.summary());
    let started = RunMessage::Started { run_dir: dir.to_string_lossy().into_owned(), command: format!("rework {}", change.summary()) };
    let _ = on_event.send(started.clone());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let log = APP.get().and_then(crate::activity_log);
        let run_log = activity::RunLog::new(log.as_deref(), what);
        run_log.message(&started);
        let send = |event: EngineEvent| {
            let m = RunMessage::Engine { event };
            run_log.message(&m);
            let _ = on_event.send(m);
        };
        let outcome = run(&app, &dir, args, &cancel, &send);
        run_log.end(&outcome);
        outcome
    })
    .await
    .unwrap_or_else(|e| Err(AppError::new(ErrorKind::EngineFailed, format!("The change stopped unexpectedly: {e}"))));
    *lock(&RUN) = None;
    outcome
}
