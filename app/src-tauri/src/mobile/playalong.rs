//! Play along on the phone: the desktop's commands (playalong.rs), same names, arguments and
//! answers, over the desktop engine's own play-along code run in the app's Python
//! (toolshed_android.analysis "playalong") instead of an engine process.
//!
//! The engine reads the run's parts; the phone's are 16-bit FLAC, which the phone's Python
//! cannot decode. Before a job, each part is decoded here into raw float32 at the track's level
//! (`separator.stem_gain` undone, as the export does) in the app's cache, and the Python side
//! reads those in place of the FLAC files. They are deleted when the job ends.
//!
//! The optional chord model (ChordNet) runs here, through ONNX Runtime (toolshed_sep::chordnet),
//! between two Python steps: the engine's chordmodel works out its input, and turns its summed
//! outputs into the probabilities the chord finder adds to its scores, as on the desktop. Its
//! weights are the desktop's pinned download, fetched the first time the user turns it on.
//!
//! The tabs' note transcription (Basic Pitch) is split the same way: the engine's transcribe()
//! cuts the part into its windows, the network runs here (toolshed_sep::basicpitch) from the
//! desktop's own pinned model file, and the engine decodes the notes and makes the tab. The
//! drum sheet is signal processing only and runs in Python as it is. The lyrics are the engine's
//! lrclib.net lookup and word timing; transcribing the singing (faster-whisper) has no Android
//! build, which the phone says (toolshed_android NO_SPEECH_MODEL).

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::json;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use toolshed_player::export::write_raw_part;
use toolshed_sep::decode::RATE;

use toolshed_sep::basicpitch::{run_windows, BasicPitch};
use toolshed_sep::chordnet::{sum_windows, ChordNet, ChordNetManifest};
use toolshed_sep::weights::{verify_file, Download};

use super::{analysis_job, android, model_dir, runs_root, threads, DownloadStatus, POLL, RUNTIME};
use crate::contract::{parse_event_line, EngineEvent, EventKind, ParsedLine};
use crate::error::{AppError, ErrorKind};
use crate::playalong::{self, checked_run_dir, Job, LyricsQuery, Saved, FOLDER};
use crate::runner::RunMessage;

/// A job is running (one at a time, as on the desktop), and it was asked to stop.
static BUSY: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);

struct Slot;

impl Drop for Slot {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

fn begin() -> Result<Slot, AppError> {
    if BUSY.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err(AppError::new(ErrorKind::Busy, "Something else is being made for this track: wait for it, or stop it."));
    }
    CANCEL.store(false, Ordering::SeqCst);
    Ok(Slot)
}

/// The jobs the phone runs so far (docs/mobile/PARITY.md has the rest).
fn supported(job: Job) -> bool {
    matches!(job, Job::Chords | Job::ChordSheet | Job::TabGuitar | Job::TabBass | Job::Drums | Job::Lyrics)
}

/// The engine's arguments for `job`, as the desktop passes them (playalong::job_args) without
/// the trailing `--json`, which the Python side adds.
fn engine_argv(job: Job, dir: &Path, options: &LyricsQuery) -> Vec<String> {
    let mut argv = playalong::job_args(job, dir, options);
    if argv.last().map(String::as_str) == Some("--json") {
        argv.pop();
    }
    argv
}

/// The run's parts (result.json `stems`), and with `with_mix` its kept original (`mix`),
/// decoded into `into` as raw float32; the map from each file to its decoded copy.
pub(super) fn decode_parts(dir: &Path, into: &Path, cancel: &AtomicBool, with_mix: bool) -> Result<HashMap<String, String>, AppError> {
    let text = std::fs::read_to_string(dir.join(crate::library::RESULT_FILE)).map_err(|e| AppError::io("reading the track", e))?;
    let result: serde_json::Value = serde_json::from_str(&text).map_err(|e| AppError::new(ErrorKind::BadResult, e.to_string()))?;
    let gain = result["separator"]["stem_gain"].as_f64().unwrap_or(1.0) as f32;
    let unscale = if gain > 0.0 { 1.0 / gain } else { 1.0 };
    std::fs::create_dir_all(into).map_err(|e| AppError::io("making the play-along cache", e))?;
    let mut files: Vec<(String, String)> = result["stems"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| Some((s["name"].as_str()?.to_string(), s["path"].as_str()?.to_string())))
        .collect();
    if with_mix {
        if let Some(rel) = result["mix"]["path"].as_str().filter(|rel| dir.join(rel).is_file()) {
            files.push(("original".into(), rel.to_string()));
        }
    }
    let mut decoded = HashMap::new();
    for (k, (name, rel)) in files.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
        }
        let source = dir.join(rel);
        let dest = into.join(format!("part{k}.f32"));
        let file = File::create(&dest).map_err(|e| AppError::io("decoding the parts", e))?;
        let mut out = BufWriter::new(file);
        write_raw_part(&source, unscale, &mut out)
            .and_then(|_| out.flush().map_err(|e| e.to_string()))
            .map_err(|e| AppError::new(ErrorKind::Io, format!("decoding the {name} part: {e}")))?;
        decoded.insert(source.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned());
    }
    Ok(decoded)
}

/// The chord model's network without its weights (sep/export/export_chordnet.py), embedded as
/// HT Demucs's is, and where its weights are in the download.
const CHORD_GRAPH: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/model/chordnet.graph.onnx"));
const CHORD_MANIFEST: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/gen/model/chordnet.manifest.json"));
const CHORD_GRAPH_FILE: &str = "chordnet.graph.onnx";

/// A progress event of the play-along stages (engine playalong/common.py STAGES).
fn progress(stage: &str, fraction: f64, message: String) -> RunMessage {
    let (lo, hi) = match stage {
        "load_model" => (10.0, 25.0),
        "analyse" => (25.0, 95.0),
        _ => (0.0, 0.0),
    };
    let percent = ((lo + (hi - lo) * fraction.clamp(0.0, 1.0)) * 10.0f64).round() / 10.0;
    RunMessage::Engine {
        event: EngineEvent {
            event: EventKind::Progress,
            stage: stage.into(),
            percent,
            message,
            result_path: None,
            error_type: None,
            reason: None,
            duration_s: None,
        },
    }
}

fn model_error(message: String) -> AppError {
    AppError::new(ErrorKind::EngineFailed, message).with_engine_error_type(Some("model".into()))
}

/// A pinned model file in the model folder, downloaded first when it is not there (the
/// desktop's weights.fetch: the size says it is there, the SHA-256 is checked after a download).
fn model_file(app: &AppHandle, download: &Download, cancel: &AtomicBool, on_message: &dyn Fn(RunMessage)) -> Result<PathBuf, AppError> {
    let dir = model_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| AppError::io("creating the model folder", e))?;
    let path = dir.join(&download.file);
    if std::fs::metadata(&path).is_ok_and(|md| md.len() == download.size) {
        return Ok(path);
    }
    let part = dir.join(format!("{}.part", download.file));
    let mb = |b: u64| (b as f64 / 1e6).round();
    android::<serde_json::Value>("modelDownloadStart", json!({"url": download.url, "dest": part.to_string_lossy(), "size": download.size}))?;
    loop {
        std::thread::sleep(POLL);
        if cancel.load(Ordering::SeqCst) {
            let _ = android::<serde_json::Value>("modelDownloadCancel", json!({}));
            let _ = std::fs::remove_file(&part);
            return Err(AppError::new(ErrorKind::Cancelled, "Stopped"));
        }
        let s: DownloadStatus = android("modelDownloadStatus", json!({}))?;
        if s.finished {
            if let Some(e) = s.error {
                let _ = std::fs::remove_file(&part);
                return Err(model_error(format!("could not download {}: {e}", download.file)));
            }
            break;
        }
        let fraction = s.received as f64 / download.size.max(1) as f64;
        on_message(progress("load_model", fraction, format!("Downloading {}: {} of {} MB", download.file, mb(s.received), mb(download.size))));
    }
    if verify_file(&part, download).is_err() {
        let _ = std::fs::remove_file(&part);
        return Err(model_error(format!("{}: downloaded file does not match its pinned SHA-256; refusing to load it", download.file)));
    }
    std::fs::rename(&part, &path).map_err(|e| AppError::io("saving the model", e))?;
    Ok(path)
}

/// The graph on disk for ONNX Runtime, rewritten when the app brings a different one.
fn chord_graph(app: &AppHandle) -> Result<PathBuf, AppError> {
    let path = model_dir(app)?.join(CHORD_GRAPH_FILE);
    let same = std::fs::metadata(&path).is_ok_and(|md| md.len() == CHORD_GRAPH.len() as u64)
        && std::fs::read(&path).is_ok_and(|b| b == CHORD_GRAPH);
    if !same {
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, CHORD_GRAPH).map_err(|e| AppError::io("writing the chord model", e))?;
        std::fs::rename(&tmp, &path).map_err(|e| AppError::io("writing the chord model", e))?;
    }
    Ok(path)
}

fn read_f32(path: &Path) -> Result<Vec<f32>, AppError> {
    let bytes = std::fs::read(path).map_err(|e| AppError::io("reading the model's input", e))?;
    Ok(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
}

fn write_f32(path: &Path, values: &[f32]) -> Result<(), AppError> {
    let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    std::fs::write(path, bytes).map_err(|e| AppError::io("writing the chord model's output", e))
}

/// ChordNet over the whole track: its input from Python, the windows through ONNX Runtime here.
/// Returns what the Python side needs to finish (`chord_model` in toolshed_android._playalong).
fn chord_model(
    app: &AppHandle,
    dir: &Path,
    cache: &Path,
    decoded: &HashMap<String, String>,
    cancel: &AtomicBool,
    on_message: &dyn Fn(RunMessage),
) -> Result<serde_json::Value, AppError> {
    let m = ChordNetManifest::parse(CHORD_MANIFEST).map_err(|e| AppError::new(ErrorKind::EngineFailed, e.message))?;
    on_message(progress("load_model", 0.0, "Loading the chord model".into()));
    let checkpoint = model_file(app, &m.download, cancel, on_message)?;
    let graph = chord_graph(app)?;
    let mut net = ChordNet::load(Path::new(RUNTIME), &graph, &m, &checkpoint, threads()).map_err(|e| model_error(e.message))?;
    let input = cache.join("chord-model-input.f32");
    let args = json!({"run_dir": dir.to_string_lossy(), "decoded": decoded, "sr": RATE, "mean": net.mean, "std": net.std,
                      "out": input.to_string_lossy()});
    let answer = analysis_job("chord_model_input", args, cancel, true, &mut |_| {})?;
    if answer["ok"] != true {
        return Err(model_error(answer["message"].as_str().unwrap_or("the chord model's input could not be made").to_string()));
    }
    let x = read_f32(&input)?;
    let (n_bins, seq_len, classes) = (net.n_bins, net.seq_len, net.classes);
    let (acc, count) = sum_windows(&x, n_bins, seq_len, classes, &mut |w| net.window(w), &mut |f| {
        on_message(progress("load_model", 0.5 + 0.5 * f, "Listening with the chord model".into()));
        !cancel.load(Ordering::SeqCst)
    })
    .map_err(|e| if e.kind == "cancelled" { AppError::new(ErrorKind::Cancelled, "Stopped") } else { model_error(e.message) })?;
    let (acc_path, count_path) = (cache.join("chord-model-sums.f32"), cache.join("chord-model-counts.f32"));
    write_f32(&acc_path, &acc)?;
    write_f32(&count_path, &count)?;
    Ok(json!({"acc": acc_path.to_string_lossy(), "count": count_path.to_string_lossy(), "classes": classes, "mean": net.mean, "std": net.std}))
}

/// Basic Pitch over the part a tab is made from: its windows from Python, the network here.
/// Returns what the Python side needs to make the tab (`tab_model` in toolshed_android._playalong),
/// or None when the engine will refuse the job itself (the track has no such part).
fn tab_model(
    app: &AppHandle,
    dir: &Path,
    cache: &Path,
    decoded: &HashMap<String, String>,
    part: &str,
    source: Option<&str>,
    cancel: &AtomicBool,
    on_message: &dyn Fn(RunMessage),
) -> Result<Option<serde_json::Value>, AppError> {
    on_message(progress("load_model", 0.0, "Loading the note transcription model".into()));
    let input = cache.join("tab-windows.f32");
    let args = json!({"run_dir": dir.to_string_lossy(), "decoded": decoded, "sr": RATE, "part": part, "source": source, "out": input.to_string_lossy()});
    let answer = analysis_job("tab_input", args, cancel, true, &mut |_| {})?;
    if answer["ok"] != true {
        return Err(model_error(answer["message"].as_str().unwrap_or("the part could not be read").to_string()));
    }
    if answer["skip"] == true {
        return Ok(None);
    }
    let download: Download = serde_json::from_value(answer["weights"].clone()).map_err(|e| AppError::new(ErrorKind::BadResult, e.to_string()))?;
    let model = model_file(app, &download, cancel, on_message)?;
    on_message(progress("load_model", 1.0, "Note transcription model ready".into()));
    let windows = answer["windows"].as_u64().unwrap_or(0) as usize;
    let samples = answer["samples"].as_u64().unwrap_or(0) as usize;
    let names = ["note", "onset", "contour"];
    let paths: Vec<PathBuf> = names.iter().map(|n| cache.join(format!("tab-{n}.f32"))).collect();
    let mut sinks = Vec::new();
    for path in &paths {
        sinks.push(BufWriter::new(File::create(path).map_err(|e| AppError::io("writing the notes", e))?));
    }
    if windows > 0 {
        let mut net = BasicPitch::load(Path::new(RUNTIME), &model, threads()).map_err(|e| model_error(e.message))?;
        let x = read_f32(&input)?;
        let _ = std::fs::remove_file(&input);
        run_windows(
            &x,
            samples,
            &mut |w, n| net.run(w, n, samples),
            &mut |k, values| {
                let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
                sinks[k].write_all(&bytes).map_err(|e| toolshed_sep::SepError::io(format!("writing the notes: {e}")))
            },
            &mut |f| {
                on_message(progress("analyse", 0.05 + 0.75 * f, "Listening for notes".into()));
                !cancel.load(Ordering::SeqCst)
            },
        )
        .map_err(|e| if e.kind == "cancelled" { AppError::new(ErrorKind::Cancelled, "Stopped") } else { model_error(e.message) })?;
    }
    for sink in &mut sinks {
        sink.flush().map_err(|e| AppError::io("writing the notes", e))?;
    }
    let mut out = json!({"windows": windows});
    for (name, path) in names.iter().zip(&paths) {
        out[*name] = json!(path.to_string_lossy());
    }
    Ok(Some(out))
}

/// One job, start to end: decode, run the engine's command in Python, read its result back.
fn run(app: &AppHandle, dir: &Path, job: Job, options: &LyricsQuery, cancel: &AtomicBool, on_message: &dyn Fn(RunMessage)) -> Result<serde_json::Value, AppError> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| AppError::new(ErrorKind::Io, format!("no app cache folder: {e}")))?
        .join("playalong");
    // Whatever an earlier job left (the app was closed during it).
    let _ = std::fs::remove_dir_all(&cache);
    struct Cleanup<'a>(&'a Path);
    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.0);
        }
    }
    let _cleanup = Cleanup(&cache);
    // The bar never goes back: the engine's own events start again from 0 after the model.
    let shown = std::cell::Cell::new(0.0f64);
    let on_message = |m: RunMessage| match m {
        RunMessage::Engine { mut event } => {
            event.percent = event.percent.max(shown.get());
            shown.set(event.percent);
            on_message(RunMessage::Engine { event })
        }
        other => on_message(other),
    };
    let decoded = decode_parts(dir, &cache, cancel, false)?;
    let mut args = json!({"argv": engine_argv(job, dir, options), "decoded": decoded, "sr": RATE});
    if job == Job::Chords && options.chord_model.as_deref() == Some("chordnet") {
        args["chord_model"] = chord_model(app, dir, &cache, &decoded, cancel, &on_message)?;
    }
    let part = match job {
        Job::TabGuitar => Some("guitar"),
        Job::TabBass => Some("bass"),
        _ => None,
    };
    if let Some(part) = part {
        if let Some(model) = tab_model(app, dir, &cache, &decoded, part, options.tab_source.as_deref(), cancel, &on_message)? {
            args["tab_model"] = model;
        }
    }
    let answer = analysis_job("playalong", args, cancel, true, &mut |line| {
        if let ParsedLine::Event(event) = parse_event_line(line) {
            if event.event == EventKind::Progress {
                on_message(RunMessage::Engine { event });
            }
        }
    })?;
    let event = |key: &str| serde_json::from_value::<crate::contract::EngineEvent>(answer[key].clone()).ok();
    if answer["ok"] != true {
        if let Some(ev) = event("error") {
            on_message(RunMessage::Engine { event: ev.clone() });
            return Err(AppError::new(ErrorKind::EngineFailed, ev.message).with_engine_error_type(ev.error_type).with_reason(ev.reason));
        }
        let why = answer["message"].as_str().unwrap_or("the engine's code stopped without saying why");
        return Err(AppError::new(ErrorKind::EngineFailed, why.to_string()));
    }
    let Some(done) = event("done") else {
        return Err(AppError::new(ErrorKind::BadResult, "The engine finished without reporting completion (no `done` event)."));
    };
    on_message(RunMessage::Engine { event: done.clone() });
    let path = done.result_path.map(PathBuf::from).unwrap_or_else(|| dir.join(FOLDER).join(job.file_name()));
    playalong::read_current(dir, &path, job)
        .ok_or_else(|| AppError::new(ErrorKind::BadResult, format!("The engine's result could not be read: {}", path.display())))
}

// ---------- Tauri commands, as the desktop's (playalong.rs) ----------

/// Transcribing the singing does not run on the phone (no Android build of faster-whisper).
#[tauri::command]
pub fn speech_model_ready() -> bool {
    false
}

#[tauri::command(async)]
pub fn playalong_load(app: AppHandle, run_dir: String) -> Result<Saved, AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    Ok(playalong::load(&dir))
}

#[tauri::command(async)]
pub fn playalong_run(
    app: AppHandle,
    run_dir: String,
    job: Job,
    lyrics: Option<LyricsQuery>,
    on_event: Channel<RunMessage>,
) -> Result<serde_json::Value, AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    if !supported(job) {
        return Err(AppError::new(ErrorKind::InvalidInput, "This is not on the phone yet."));
    }
    let _slot = begin()?;
    let options = lyrics.unwrap_or_default();
    let log = crate::activity_log(&app);
    let logged = crate::activity::RunLog::new(log.as_deref(), format!("play-along {}", job.file_name()));
    let outcome = run(&app, &dir, job, &options, &CANCEL, &|m| {
        logged.message(&m);
        let _ = on_event.send(m);
    });
    logged.end(&outcome);
    outcome
}

#[tauri::command(async)]
pub fn chord_sheet_save(app: AppHandle, run_dir: String, text: String) -> Result<(), AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    playalong::save_sheet_text(&dir, &text)
}

#[tauri::command(async)]
pub fn chord_edits_save(app: AppHandle, run_dir: String, edits: serde_json::Value) -> Result<(), AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    playalong::save_chord_edits(&dir, &edits)
}

/// Practice memory on the phone: how the track in `run_dir` was left (`practice.json`), as the
/// desktop's `practice_load`, in the phone's library. The page also saves half a second after
/// each change, so the phone needs no hold on closing (the desktop's practice_watch_close).
#[tauri::command(async)]
pub fn practice_load(app: AppHandle, run_dir: String) -> Result<playalong::PracticeLoad, AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    Ok(playalong::load_practice(&dir))
}

/// Keep how the track in `run_dir` is left (`practice.json`), as the desktop's `practice_save`.
#[tauri::command(async)]
pub fn practice_save(app: AppHandle, run_dir: String, file: serde_json::Value) -> Result<(), AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    playalong::save_practice(&dir, &file)
}

/// The drills of the track in `run_dir` (`drills.json`), as the desktop's `drills_load`. The phone's
/// page does not ask yet: its player has no passes.
#[tauri::command(async)]
pub fn drills_load(app: AppHandle, run_dir: String) -> Result<playalong::PracticeLoad, AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    Ok(playalong::load_drills(&dir))
}

/// Keep the drills of the track in `run_dir` (`drills.json`), as the desktop's `drills_save`.
#[tauri::command(async)]
pub fn drills_save(app: AppHandle, run_dir: String, file: serde_json::Value) -> Result<(), AppError> {
    let dir = checked_run_dir(&runs_root(&app)?, Path::new(&run_dir))?;
    playalong::save_drills(&dir, &file)
}

#[tauri::command]
pub fn playalong_cancel() -> bool {
    let busy = BUSY.load(Ordering::SeqCst);
    if busy {
        CANCEL.store(true, Ordering::SeqCst);
    }
    busy
}
