//! The desktop's Export dialog on the phone: the mix you hear as one WAV file, and the parts as
//! WAV files, saved where the user chooses through Android's save dialog (the storage access
//! framework) instead of a file path.
//!
//! The desktop renders the mix in the page from the parts it decoded for playback; the phone's
//! page has no decoded parts (the native player streams them), so the same render runs here
//! (toolshed_player::export, a port of exportMix.ts and wav.ts). Kotlin asks where to save and
//! hands back an open file descriptor; Rust writes the file into it.

use std::collections::HashMap;
use std::fs::File;
use std::io::BufWriter;
use std::os::fd::FromRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::ipc::Channel;
use tauri::AppHandle;
use toolshed_player::export::{read_part, render_mix, write_wav, ExportError, MixSettings, WavFormat};

use super::{android, lock, runs_root, PLAYER};
use crate::error::{AppError, ErrorKind};

const WAV_MIME: &str = "audio/wav";

/// Set by `export_mix_cancel`; the render stops at its next block.
static CANCEL: AtomicBool = AtomicBool::new(false);

/// A document the user chose (`saveCreate`, `saveCreateIn` in ToolshedPlugin.kt).
#[derive(Deserialize)]
struct Target {
    #[serde(default)]
    cancelled: bool,
    #[serde(default)]
    fd: i32,
    #[serde(default)]
    uri: String,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct Folder {
    #[serde(default)]
    cancelled: bool,
    #[serde(default)]
    tree: String,
    #[serde(default)]
    folder: String,
}

impl Target {
    /// The chosen document, open for writing (the descriptor is ours from here on).
    fn file(&self) -> File {
        // SAFETY: Kotlin detached this descriptor from its ParcelFileDescriptor for us alone.
        unsafe { File::from_raw_fd(self.fd) }
    }

    /// Remove a document that was not finished.
    fn discard(&self) {
        let _ = android::<serde_json::Value>("saveDelete", json!({"uri": self.uri}));
    }
}

/// What the export dialog says once the mix is saved (exportFlow.ts `MixExportOutcome`).
#[derive(Serialize)]
pub struct MixSaved {
    path: String,
    bytes: u64,
    seconds: f64,
    peak: f32,
    gain: f64,
}

#[derive(Serialize, Clone)]
pub struct ExportProgress {
    step: &'static str,
    fraction: f64,
}

/// The open track's parts and their scale.
fn open_parts() -> Result<(Vec<String>, Vec<PathBuf>, f32), AppError> {
    let g = lock(&PLAYER);
    let t = g.as_ref().ok_or_else(|| AppError::new(ErrorKind::InvalidInput, "No track is open."))?;
    Ok((t.names.clone(), t.paths.clone(), t.stem_gain))
}

/// The mix you hear as one WAV file (the desktop's "Save mix as WAV…"): asks where to save it,
/// renders it, writes it. `None` when the save dialog was closed or the export cancelled.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn export_mix_native(
    gains: HashMap<String, f64>,
    speed: f64,
    keep_pitch: bool,
    semitones: f64,
    format: String,
    suggested_name: String,
    on_progress: Channel<ExportProgress>,
) -> Result<Option<MixSaved>, AppError> {
    let format = WavFormat::parse(&format).ok_or_else(|| AppError::new(ErrorKind::InvalidInput, format!("Unknown format {format}")))?;
    let (names, paths, stem_gain) = open_parts()?;
    let settings = MixSettings { gains: names.iter().map(|n| gains.get(n).copied().unwrap_or(1.0)).collect(), speed, keep_pitch, semitones };
    if settings.gains.iter().all(|g| *g <= 0.0) {
        return Err(AppError::new(ErrorKind::InvalidInput, "Every part is muted or at minimum volume: the mix would be silent."));
    }
    CANCEL.store(false, Ordering::SeqCst);
    let name = crate::export::safe_wav_name(&suggested_name);
    let target: Target = android("saveCreate", json!({"name": name, "mime": WAV_MIME}))?;
    if target.cancelled {
        return Ok(None);
    }
    let file = target.file();
    let send = |step: &'static str, fraction: f64| {
        let _ = on_progress.send(ExportProgress { step, fraction });
    };
    let parts: Vec<&Path> = paths.iter().map(|p| p.as_path()).collect();
    let unscale = if stem_gain > 0.0 { 1.0 / stem_gain } else { 1.0 };
    let rate = toolshed_sep::decode::RATE;
    let mix = match render_mix(&parts, unscale, &settings, rate, &mut |f| send("rendering", f), &|| CANCEL.load(Ordering::SeqCst)) {
        Ok(mix) => mix,
        Err(e) => {
            drop(file);
            target.discard();
            return match e {
                ExportError::Cancelled => Ok(None),
                ExportError::Failed(m) => Err(AppError::new(ErrorKind::Io, m)),
            };
        }
    };
    send("writing", 0.0);
    let mut out = BufWriter::new(file);
    let written = write_wav(&mix, rate, format, &mut out);
    drop(out);
    match written {
        Ok(w) => Ok(Some(MixSaved { path: target.name.clone(), bytes: w.bytes, seconds: mix[0].len() as f64 / rate as f64, peak: w.peak, gain: w.gain })),
        Err(m) => {
            target.discard();
            Err(AppError::new(ErrorKind::Io, format!("writing {}: {m}", target.name)))
        }
    }
}

/// The dialog's "Cancel export".
#[tauri::command]
pub fn export_mix_cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

#[derive(Deserialize)]
pub struct StemRef {
    name: String,
    path: String,
}

#[derive(Serialize)]
pub struct StemsExported {
    folder: String,
    files: Vec<String>,
}

/// The desktop's `export_stems`, same name and arguments: the chosen parts as 32-bit float WAV
/// files (the desktop's are the engine's own float WAVs; the phone's FLAC parts are written out
/// at the track's level), named `<track>-<part>.wav`, in a folder the user picks.
#[tauri::command(async)]
pub fn export_stems(app: AppHandle, stems: Vec<StemRef>, base_name: String) -> Result<Option<StemsExported>, AppError> {
    if stems.is_empty() {
        return Err(AppError::new(ErrorKind::InvalidInput, "No part was selected for export."));
    }
    let root = runs_root(&app)?;
    let (_, _, stem_gain) = open_parts()?;
    let mut sources = Vec::with_capacity(stems.len());
    for s in &stems {
        sources.push((s.name.clone(), crate::checked_stem_path(&root, Path::new(&s.path))?));
    }
    let folder: Folder = android("saveFolder", json!({}))?;
    if folder.cancelled {
        return Ok(None);
    }
    let base = crate::export::safe_wav_name(&base_name);
    let base = base.trim_end_matches(".wav");
    let unscale = if stem_gain > 0.0 { 1.0 / stem_gain } else { 1.0 };
    let mut done: Vec<Target> = Vec::new();
    let fail = |done: &[Target], e: String| {
        for t in done {
            t.discard();
        }
        AppError::new(ErrorKind::Io, e)
    };
    for (name, source) in &sources {
        let file_name = crate::export::safe_wav_name(&format!("{base}-{name}"));
        let target: Target = match android("saveCreateIn", json!({"tree": folder.tree, "name": file_name, "mime": WAV_MIME})) {
            Ok(t) => t,
            Err(e) => return Err(fail(&done, e.message)),
        };
        let part = read_part(source, unscale);
        let mut out = BufWriter::new(target.file());
        let written = part.and_then(|p| write_wav(&p, toolshed_sep::decode::RATE, WavFormat::Float32, &mut out));
        drop(out);
        done.push(target);
        if let Err(e) = written {
            return Err(fail(&done, format!("writing the {name} part: {e}")));
        }
    }
    Ok(Some(StemsExported { folder: folder.folder, files: done.into_iter().map(|t| t.name).collect() }))
}
