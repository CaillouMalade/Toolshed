//! Engine contract types (engine/CONTRACT.md, schema version 1) and the
//! parsing/validation the app applies to what the engine writes.
//!
//! Rules taken from the contract:
//! - stdout carries only newline-delimited JSON; stderr is never parsed.
//! - unknown fields must be ignored (serde does this by default).
//! - stem paths in result.json are relative to the output folder, with `/`.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, ErrorKind};

pub const SUPPORTED_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EventKind {
    Progress,
    Done,
    Error,
}

/// One line of the `--json` progress stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineEvent {
    pub event: EventKind,
    pub stage: String,
    pub percent: f64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_type: Option<String>,
    /// Link failures only: a finer cause than `error_type` (engine/CONTRACT.md, "Links").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The track's length, on the event that ends the decode stage (since 2026-12-05): the app
    /// estimates the time left from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_s: Option<f64>,
}

/// Result of parsing one stdout line.
#[derive(Debug, Clone, PartialEq)]
pub enum ParsedLine {
    Event(EngineEvent),
    /// Empty or whitespace-only line: skipped silently.
    Blank,
    /// Not a valid event. Kept (with the reason) so it can be logged, but it
    /// never aborts a run: a stray print from a library must not kill the UI.
    Invalid { line: String, reason: String },
}

pub fn parse_event_line(line: &str) -> ParsedLine {
    let trimmed = line.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return ParsedLine::Blank;
    }
    match serde_json::from_str::<EngineEvent>(trimmed) {
        Ok(mut ev) => {
            ev.percent = if ev.percent.is_finite() { ev.percent.clamp(0.0, 100.0) } else { 0.0 };
            ParsedLine::Event(ev)
        }
        Err(e) => ParsedLine::Invalid { line: trimmed.to_string(), reason: e.to_string() },
    }
}

// ---------- result.json ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineInfo {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InputInfo {
    pub path: String,
    #[serde(default)]
    pub container: Option<String>,
    #[serde(default)]
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub original_sample_rate: Option<u32>,
    #[serde(default)]
    pub original_channels: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioInfo {
    pub sample_rate: u32,
    pub channels: u32,
    pub sample_format: String,
    pub duration_s: f64,
    pub num_samples: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SeparatorInfo {
    pub name: String,
    pub device: String,
    pub sources: Vec<String>,
    /// Model-specific settings (`segment_s`, `overlap`, `batch_size`, `shifts`, `precision`,
    /// `members`...). The contract lets each model add its own, so they are passed to the UI
    /// as they come: a setting of an unexpected type must not make a good result unreadable.
    #[serde(flatten)]
    pub settings: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StemInfo {
    pub name: String,
    pub path: String,
    pub present: bool,
    pub energy_share: f64,
    pub rms_dbfs: f64,
    pub active_seconds: f64,
    pub active_ranges: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunnerUp {
    pub label: String,
    pub correlation: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeyEstimate {
    pub tonic: String,
    pub mode: String,
    pub label: String,
    pub correlation: f64,
    pub confidence: f64,
    #[serde(default)]
    pub runner_up: Option<RunnerUp>,
}

/// `description.meter` (engine/CONTRACT.md).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Meter {
    pub beats_per_bar: u32,
    pub label: String,
    pub confidence: f64,
    pub first_downbeat_s: f64,
}

/// A key that is there, even as `null`, is `Some`: absent stays `None` (serde `default`).
fn present_or_null<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> {
    Ok(Some(Option::deserialize(d)?))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Description {
    pub duration_s: f64,
    pub sample_rate: u32,
    pub tempo_bpm: Option<f64>,
    pub beat_count: u32,
    /// The beat times in seconds (engine 0.3.0 on), for the metronome. Older results have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beats: Option<Vec<f64>>,
    /// The time signature (engine 0.3.2 on). Absent in older results (`None`), `null` when the
    /// engine could not tell (`Some(None)`): the app says "Time unclear" only for the second.
    #[serde(default, deserialize_with = "present_or_null", skip_serializing_if = "Option::is_none")]
    pub meter: Option<Option<Meter>>,
    pub key: Option<KeyEstimate>,
    /// What the key was read from (engine 0.3.0 on): "pitched_parts" or "mix".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_source: Option<String>,
    pub loudness_lufs: Option<f64>,
    pub peak_dbfs: f64,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Resources {
    #[serde(default)]
    pub peak_vram_mb: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineResult {
    pub schema_version: u32,
    pub engine: EngineInfo,
    pub input: InputInfo,
    pub audio: AudioInfo,
    pub separator: SeparatorInfo,
    pub stems: Vec<StemInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stem_revision: Option<String>,
    pub description: Description,
    #[serde(default)]
    pub timings: BTreeMap<String, f64>,
    #[serde(default)]
    pub resources: Option<Resources>,
    /// The decoded original (`mix.wav`, since 2026-12-05). `None` for older runs, or when the
    /// file is gone; its path is made absolute like the stems'.
    #[serde(default)]
    pub mix: Option<MixInfo>,
    /// Changes made to the parts after the separation (`rework`), oldest first.
    #[serde(default)]
    pub edits: Vec<EditInfo>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MixInfo {
    pub path: String,
}

/// One change made by `rework` (engine/CONTRACT.md, "rework"). The stem lists it keeps for undo
/// stay on disk: the UI only needs what to show.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EditInfo {
    pub id: u32,
    pub action: String,
    pub part: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub amount: Option<f64>,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub changed: Vec<String>,
    #[serde(default)]
    pub seconds: Option<f64>,
    /// False once the files from before this change were removed (storage prototype: only the
    /// last change can be undone on its own; going back to the first separation always works).
    #[serde(default = "yes")]
    pub undoable: bool,
}

fn yes() -> bool {
    true
}

// ---------- `models --json` ----------

/// One separator the engine can run (engine/CONTRACT.md, "Listing the separators").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelInfo {
    pub name: String,
    #[serde(default)]
    pub default: bool,
    /// Stems the model outputs, or `None` if the engine could not inspect it.
    #[serde(default)]
    pub sources: Option<Vec<String>>,
    #[serde(default)]
    pub uses_accelerator: Option<bool>,
    /// Test helpers that must not be offered to users.
    #[serde(default)]
    pub development_only: bool,
    #[serde(default)]
    pub description: String,
    /// Why the engine could not inspect the model, if it could not.
    #[serde(default)]
    pub problem: Option<String>,
    /// Optional display fields: a readable name, the approximate download on first use and
    /// a short licence note. Engines that do not know them leave them out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_mb: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub licence: Option<String>,
    /// Whether the model's weights are already on this machine (`None`: the engine does not
    /// say). The app words the first download from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub downloaded: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelList {
    /// The model the engine uses on this machine when none is chosen. It depends on the
    /// machine: without CUDA the engine defaults to a faster model.
    #[serde(default)]
    pub default: Option<String>,
    /// Optional: the model the engine uses when none is chosen and the run is forced onto
    /// the processor (`--device cpu`). Absent on engines that have one default everywhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_cpu: Option<String>,
    /// Optional: why the default is what it is (e.g. no CUDA graphics card). Shown as is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub models: Vec<ModelInfo>,
}

/// Parse the stdout of `<engine> models --json`: one JSON object on one line.
/// Other lines (a stray print from a library) are skipped rather than fatal.
pub fn parse_model_list(stdout: &str) -> Result<ModelList, AppError> {
    let mut last_error = None;
    for line in stdout.lines().rev() {
        let line = line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        match serde_json::from_str::<ModelList>(line) {
            Ok(mut list) => {
                list.models.retain(|m| !m.name.trim().is_empty());
                if list.models.is_empty() {
                    return Err(AppError::new(ErrorKind::BadResult, "The engine listed no models."));
                }
                if list.default.is_none() {
                    list.default = list.models.iter().find(|m| m.default).map(|m| m.name.clone());
                }
                return Ok(list);
            }
            Err(e) => last_error = last_error.or(Some(e.to_string())),
        }
    }
    Err(AppError::new(
        ErrorKind::BadResult,
        match last_error {
            Some(e) => format!("The engine's model list does not match the contract: {e}"),
            None => "The engine printed no model list.".to_string(),
        },
    ))
}

/// Parse what `<engine> resolve <link> --json` printed: one JSON object (the last JSON line
/// wins, as for the model list). `ok: false` becomes an error carrying the engine's message,
/// error type and reason; `ok: true` is handed to the UI as is (src/contract.ts `Resolved`).
pub fn parse_resolve(stdout: &str) -> Result<serde_json::Value, AppError> {
    for line in stdout.lines().rev() {
        let line = line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        if !value.is_object() {
            continue;
        }
        return match value.get("ok").and_then(|v| v.as_bool()) {
            Some(true) => Ok(value),
            Some(false) => {
                let text = |k: &str| value.get(k).and_then(|v| v.as_str()).map(str::to_string);
                Err(AppError::new(ErrorKind::EngineFailed, text("message").unwrap_or_else(|| "The link could not be read.".into()))
                    .with_engine_error_type(text("error_type"))
                    .with_reason(text("reason")))
            }
            None => Err(AppError::new(
                ErrorKind::BadResult,
                "The engine's answer about this link does not match the contract (no `ok` field).",
            )),
        };
    }
    Err(AppError::new(ErrorKind::BadResult, "The engine printed nothing about this link."))
}

/// Parse result.json text and rewrite every stem path to an absolute path
/// inside `run_dir`, checking that each file exists.
pub fn load_result(json: &str, run_dir: &Path) -> Result<EngineResult, AppError> {
    let mut result: EngineResult = serde_json::from_str(json)
        .map_err(|e| AppError::new(ErrorKind::BadResult, format!("result.json does not match the contract: {e}")))?;

    if result.schema_version > SUPPORTED_SCHEMA_VERSION {
        // A newer engine may still be readable (new fields are optional by
        // contract); the UI shows a warning instead of refusing.
        eprintln!(
            "warning: result.json schema_version {} is newer than supported {}",
            result.schema_version, SUPPORTED_SCHEMA_VERSION
        );
    }
    if result.stems.is_empty() {
        return Err(AppError::new(ErrorKind::BadResult, "result.json lists no stems"));
    }
    for stem in &mut result.stems {
        let abs = resolve_stem_path(run_dir, &stem.path)?;
        if !abs.is_file() {
            return Err(AppError::new(
                ErrorKind::BadResult,
                format!("stem file for '{}' is missing: {}", stem.name, abs.display()),
            ));
        }
        stem.path = abs.to_string_lossy().into_owned();
    }
    // The original is optional: a bad or missing one only means there is nothing to compare with.
    result.mix = result.mix.take().and_then(|m| {
        let abs = resolve_stem_path(run_dir, &m.path).ok()?;
        abs.is_file().then(|| MixInfo { path: abs.to_string_lossy().into_owned() })
    });
    Ok(result)
}

/// The gain a file of a finished run is stored at (storage prototype, engine/storage.py): 16-bit
/// FLAC parts are scaled by `separator.stem_gain`, the kept original by `mix.gain` when it has its
/// own (shared with an earlier version of the song) or else the same. Reading divides it back out.
/// 1 for float WAV runs, runs made before, and anything that cannot be read: the run folder is
/// the file's folder (the original) or the one above it (the parts).
pub fn stored_gain(file: &Path) -> f32 {
    let positive = |v: &serde_json::Value| v.as_f64().filter(|g| *g > 0.0 && g.is_finite());
    for run_dir in file.ancestors().skip(1).take(2) {
        let Ok(text) = std::fs::read_to_string(run_dir.join("result.json")) else { continue };
        let Ok(raw) = serde_json::from_str::<serde_json::Value>(&text) else { return 1.0 };
        let stems = positive(&raw["separator"]["stem_gain"]).unwrap_or(1.0);
        let is_mix = file.parent() == Some(run_dir)
            && raw["mix"]["path"].as_str().and_then(|p| Path::new(p).file_name()) == file.file_name();
        let gain = if is_mix { positive(&raw["mix"]["gain"]).unwrap_or(stems) } else { stems };
        return gain as f32;
    }
    1.0
}

/// Join a contract-relative path (forward slashes) onto `run_dir`, refusing
/// absolute paths and `..` so a bad result.json cannot point outside the run.
pub fn resolve_stem_path(run_dir: &Path, relative: &str) -> Result<PathBuf, AppError> {
    let rel = Path::new(relative);
    let safe = !relative.is_empty()
        && !relative.contains('\\')
        && rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if !safe {
        return Err(AppError::new(
            ErrorKind::BadResult,
            format!("stem path must be relative to the output folder: {relative:?}"),
        ));
    }
    let mut out = run_dir.to_path_buf();
    for part in relative.split('/') {
        if !part.is_empty() && part != "." {
            out.push(part);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gain_of_a_runs_file_comes_from_its_result() {
        let dir = tempfile::tempdir().unwrap();
        let run = dir.path();
        std::fs::create_dir_all(run.join("stems")).unwrap();
        let write = |json: &str| std::fs::write(run.join("result.json"), json).unwrap();
        write(r#"{"separator": {"stem_gain": 0.8, "format": "flac"}, "mix": {"path": "mix.flac"}}"#);
        assert_eq!(stored_gain(&run.join("stems").join("drums.flac")), 0.8);
        assert_eq!(stored_gain(&run.join("mix.flac")), 0.8, "the original shares the parts' gain");
        write(r#"{"separator": {"stem_gain": 0.8}, "mix": {"path": "mix.flac", "gain": 0.5}}"#);
        assert_eq!(stored_gain(&run.join("mix.flac")), 0.5, "unless it has its own");
        assert_eq!(stored_gain(&run.join("stems").join("mix.flac")), 0.8, "a part is never the original");
        write(r#"{"separator": {}, "mix": {"path": "mix.wav"}}"#);
        assert_eq!(stored_gain(&run.join("stems").join("drums.wav")), 1.0, "float WAV runs");
        write(r#"{"separator": {"stem_gain": -2}}"#);
        assert_eq!(stored_gain(&run.join("stems").join("drums.flac")), 1.0);
        assert_eq!(stored_gain(&dir.path().join("elsewhere").join("x").join("y.flac")), 1.0);
    }

    #[test]
    fn an_edit_is_undoable_unless_it_says_otherwise() {
        let e: EditInfo = serde_json::from_str(r#"{"id": 1, "action": "bleed", "part": "drums"}"#).unwrap();
        assert!(e.undoable);
        let e: EditInfo = serde_json::from_str(r#"{"id": 2, "action": "bleed", "part": "bass", "undoable": false}"#).unwrap();
        assert!(!e.undoable);
    }

    #[test]
    fn parses_progress_event() {
        let line = r#"{"event": "progress", "stage": "separate", "percent": 42.5, "message": "chunk 3/7"}"#;
        assert_eq!(
            parse_event_line(line),
            ParsedLine::Event(EngineEvent {
                event: EventKind::Progress,
                stage: "separate".into(),
                percent: 42.5,
                message: "chunk 3/7".into(),
                result_path: None,
                error_type: None,
                reason: None,
                duration_s: None,
            })
        );
    }

    #[test]
    fn parses_done_and_error_events_from_the_contract() {
        let done = r#"{"event": "done", "stage": "done", "percent": 100, "message": "Finished in 41.2 s", "result_path": "C:\\Users\\me\\out\\result.json"}"#;
        match parse_event_line(done) {
            ParsedLine::Event(ev) => {
                assert_eq!(ev.event, EventKind::Done);
                assert_eq!(ev.result_path.as_deref(), Some(r"C:\Users\me\out\result.json"));
            }
            other => panic!("unexpected {other:?}"),
        }
        let err = r#"{"event": "error", "stage": "decode", "percent": 0, "message": "ffmpeg found no audio stream in input", "error_type": "decode"}"#;
        match parse_event_line(err) {
            ParsedLine::Event(ev) => {
                assert_eq!(ev.event, EventKind::Error);
                assert_eq!(ev.error_type.as_deref(), Some("decode"));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn ignores_unknown_fields_and_clamps_percent() {
        let line = r#"{"event":"progress","stage":"write","percent":140,"message":"m","eta_s":3,"extra":{"a":1}}"#;
        match parse_event_line(line) {
            ParsedLine::Event(ev) => assert_eq!(ev.percent, 100.0),
            other => panic!("unexpected {other:?}"),
        }
        let neg = r#"{"event":"progress","stage":"write","percent":-3,"message":"m"}"#;
        assert!(matches!(parse_event_line(neg), ParsedLine::Event(EngineEvent { percent, .. }) if percent == 0.0));
    }

    #[test]
    fn handles_blank_bom_crlf_and_garbage_lines() {
        assert_eq!(parse_event_line(""), ParsedLine::Blank);
        assert_eq!(parse_event_line("  \r"), ParsedLine::Blank);
        let bom = "\u{feff}{\"event\":\"progress\",\"stage\":\"start\",\"percent\":0,\"message\":\"\"}\r";
        assert!(matches!(parse_event_line(bom), ParsedLine::Event(_)));
        assert!(matches!(parse_event_line("Downloading weights..."), ParsedLine::Invalid { .. }));
        // Valid JSON but not an event (missing fields / unknown kind).
        assert!(matches!(parse_event_line(r#"{"event":"progress"}"#), ParsedLine::Invalid { .. }));
        assert!(matches!(
            parse_event_line(r#"{"event":"heartbeat","stage":"x","percent":1,"message":""}"#),
            ParsedLine::Invalid { .. }
        ));
    }

    #[test]
    fn resolves_relative_stem_paths_and_rejects_escapes() {
        let run = Path::new("runs").join("r1");
        assert_eq!(resolve_stem_path(&run, "stems/drums.wav").unwrap(), run.join("stems").join("drums.wav"));
        assert_eq!(resolve_stem_path(&run, "./stems/a.wav").unwrap(), run.join("stems").join("a.wav"));
        for bad in ["../x.wav", "stems/../../x.wav", "/etc/passwd", r"C:\x.wav", r"stems\a.wav", ""] {
            let err = resolve_stem_path(&run, bad).unwrap_err();
            assert_eq!(err.kind, ErrorKind::BadResult, "{bad}");
        }
    }

    const CONTRACT_EXAMPLE: &str = r#"{
      "schema_version": 1,
      "engine": {"name": "music-encoder-engine", "version": "0.1.0"},
      "input": {"path": "C:\\Users\\me\\Videos\\song.mp4", "container": "mov,mp4,m4a,3gp,3g2,mj2", "audio_codec": "aac", "original_sample_rate": 48000, "original_channels": 2},
      "audio": {"sample_rate": 44100, "channels": 2, "sample_format": "float32", "duration_s": 183.42, "num_samples": 8088822},
      "separator": {"name": "htdemucs_6s", "device": "cuda", "segment_s": 7.8, "overlap": 0.25, "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"]},
      "stems": [{"name": "drums", "path": "stems/drums.wav", "present": true, "energy_share": 0.412, "rms_dbfs": -18.3, "active_seconds": 170.5, "active_ranges": [[0.0, 95.2], [101.0, 183.42]]}],
      "description": {"duration_s": 183.42, "sample_rate": 44100, "tempo_bpm": 120.1, "beat_count": 365,
        "key": {"tonic": "A", "mode": "minor", "label": "A minor", "correlation": 0.81, "confidence": 0.07, "runner_up": {"label": "C major", "correlation": 0.74}},
        "loudness_lufs": -11.8, "peak_dbfs": -0.3, "summary": "3:03 long."},
      "timings": {"decode_s": 1.2, "total_s": 41.2},
      "resources": {"peak_vram_mb": 1830.0},
      "future_field": [1, 2, 3]
    }"#;

    #[test]
    fn loads_the_contract_example_and_makes_paths_absolute() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("stems")).unwrap();
        std::fs::write(dir.path().join("stems").join("drums.wav"), b"RIFF").unwrap();
        let r = load_result(CONTRACT_EXAMPLE, dir.path()).unwrap();
        assert_eq!(r.stems[0].path, dir.path().join("stems").join("drums.wav").to_string_lossy());
        assert_eq!(r.description.key.as_ref().unwrap().label, "A minor");
        assert_eq!(r.stems[0].active_ranges[1], [101.0, 183.42]);
        assert_eq!(r.timings["total_s"], 41.2);
    }

    #[test]
    fn passes_the_beats_and_the_keys_source_on_to_the_app() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("stems")).unwrap();
        std::fs::write(dir.path().join("stems").join("drums.wav"), b"RIFF").unwrap();
        // Engine 0.3.0 writes both; the metronome needs the beats.
        let json = CONTRACT_EXAMPLE.replace(
            r#""beat_count": 365,"#,
            r#""beat_count": 3, "beats": [0.5, 1.0, 1.5], "key_source": "pitched_parts","#,
        );
        let r = load_result(&json, dir.path()).unwrap();
        assert_eq!(r.description.beats.as_deref(), Some(&[0.5, 1.0, 1.5][..]));
        assert_eq!(r.description.key_source.as_deref(), Some("pitched_parts"));
        let sent = serde_json::to_value(&r).unwrap();
        assert_eq!(sent["description"]["beats"], serde_json::json!([0.5, 1.0, 1.5]));
        assert_eq!(sent["description"]["key_source"], "pitched_parts");
        // An older result has neither, and the app is sent neither (not nulls).
        let old = load_result(CONTRACT_EXAMPLE, dir.path()).unwrap();
        assert!(old.description.beats.is_none() && old.description.key_source.is_none());
        let sent = serde_json::to_value(&old).unwrap();
        assert!(sent["description"].get("beats").is_none() && sent["description"].get("key_source").is_none());
    }

    #[test]
    fn passes_the_meter_on_and_keeps_unclear_apart_from_not_analysed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("stems")).unwrap();
        std::fs::write(dir.path().join("stems").join("drums.wav"), b"RIFF").unwrap();
        let with = |meter: &str| CONTRACT_EXAMPLE.replace(r#""beat_count": 365,"#, &format!(r#""beat_count": 365, "meter": {meter},"#));
        let found = load_result(&with(r#"{"beats_per_bar": 3, "label": "3/4", "confidence": 0.8, "first_downbeat_s": 0.51}"#), dir.path()).unwrap();
        assert_eq!(found.description.meter.as_ref().unwrap().as_ref().unwrap().label, "3/4");
        let sent = serde_json::to_value(&found).unwrap();
        assert_eq!(sent["description"]["meter"]["beats_per_bar"], 3);
        // Engine 0.3.2 could not tell: null is passed on as null ("Time unclear").
        let unclear = load_result(&with("null"), dir.path()).unwrap();
        assert_eq!(unclear.description.meter, Some(None));
        let sent = serde_json::to_value(&unclear).unwrap();
        assert!(sent["description"].get("meter").is_some_and(|m| m.is_null()));
        // An older result was never analysed: nothing is sent.
        let old = load_result(CONTRACT_EXAMPLE, dir.path()).unwrap();
        assert_eq!(old.description.meter, None);
        assert!(serde_json::to_value(&old).unwrap()["description"].get("meter").is_none());
    }

    #[test]
    fn accepts_nulls_for_optional_measurements() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("stems")).unwrap();
        std::fs::write(dir.path().join("stems").join("drums.wav"), b"RIFF").unwrap();
        let json = CONTRACT_EXAMPLE
            .replace(r#""tempo_bpm": 120.1"#, r#""tempo_bpm": null"#)
            .replace(r#""loudness_lufs": -11.8"#, r#""loudness_lufs": null"#)
            .replace(r#""peak_vram_mb": 1830.0"#, r#""peak_vram_mb": null"#);
        let json = json.replace(
            r#""key": {"tonic": "A", "mode": "minor", "label": "A minor", "correlation": 0.81, "confidence": 0.07, "runner_up": {"label": "C major", "correlation": 0.74}}"#,
            r#""key": null"#,
        );
        let r = load_result(&json, dir.path()).unwrap();
        assert!(r.description.tempo_bpm.is_none());
        assert!(r.description.key.is_none());
        assert!(r.description.loudness_lufs.is_none());
    }

    #[test]
    fn parses_the_contract_model_list() {
        let stdout = concat!(
            "some library banner\n",
            r#"{"schema_version": 1, "engine": {"name": "music-encoder-engine", "version": "0.1.0"}, "default": "htdemucs_6s", "models": ["#,
            r#"{"name": "htdemucs_6s", "default": true, "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"], "uses_accelerator": true, "development_only": false, "description": "", "label": "HT Demucs 6-stem", "download_mb": 53, "licence": "Non-commercial.", "downloaded": false},"#,
            r#"{"name": "hpss-baseline", "default": false, "sources": ["drums", "bass", "other"], "uses_accelerator": false, "development_only": true, "description": "Fast split.", "future": 1},"#,
            r#"{"name": "broken", "sources": null, "uses_accelerator": null, "problem": "weights missing"}]}"#,
            "\r\n\r\n"
        );
        let list = parse_model_list(stdout).unwrap();
        assert_eq!(list.default.as_deref(), Some("htdemucs_6s"));
        assert_eq!(list.models.len(), 3);
        assert!(list.models[0].default && !list.models[0].development_only);
        assert_eq!(list.models[0].sources.as_ref().unwrap().len(), 6);
        assert_eq!(list.models[0].label.as_deref(), Some("HT Demucs 6-stem"));
        assert_eq!(list.models[0].download_mb, Some(53.0));
        assert_eq!(list.models[0].licence.as_deref(), Some("Non-commercial."));
        // Passed on to the app (it was dropped here at first, so the app never saw it).
        assert_eq!(list.models[0].downloaded, Some(false));
        assert!(serde_json::to_string(&list.models[0]).unwrap().contains(r#""downloaded":false"#));
        assert_eq!(list.models[1].downloaded, None);
        assert!(list.models[1].development_only && list.models[1].label.is_none());
        assert!(!serde_json::to_string(&list.models[1]).unwrap().contains("label"));
        assert_eq!(list.models[2].sources, None);
        assert_eq!(list.models[2].problem.as_deref(), Some("weights missing"));
        assert!(!list.models[2].default && list.models[2].description.is_empty());
        assert_eq!(list.note, None);
        assert!(!serde_json::to_string(&list).unwrap().contains("note"));
    }

    #[test]
    fn keeps_the_note_of_an_engine_on_a_machine_without_cuda() {
        let stdout = concat!(
            r#"{"schema_version": 1, "default": "htdemucs_6s", "accelerator": null, "#,
            r#""note": "No CUDA graphics card was found, so the default is HT Demucs.", "models": ["#,
            r#"{"name": "htdemucs_6s", "default": true, "sources": ["drums"]}, {"name": "bs_roformer_sw", "default": false, "sources": ["drums"]}]}"#
        );
        let list = parse_model_list(stdout).unwrap();
        assert_eq!(list.default.as_deref(), Some("htdemucs_6s"));
        assert!(list.note.as_deref().unwrap().starts_with("No CUDA"));
        assert!(serde_json::to_string(&list).unwrap().contains(r#""note":"No CUDA"#));
        assert_eq!(list.default_cpu, None);
        let with_cpu = parse_model_list(r#"{"default": "a", "default_cpu": "b", "models": [{"name": "a"}, {"name": "b"}]}"#).unwrap();
        assert_eq!(with_cpu.default_cpu.as_deref(), Some("b"));
    }

    #[test]
    fn model_specific_separator_settings_reach_the_ui_whatever_their_type() {
        let json = CONTRACT_EXAMPLE.replace(
            r#""segment_s": 7.8, "overlap": 0.25,"#,
            r#""segment_s": null, "overlap": "auto", "batch_size": 1, "shifts": null, "precision": "fp16", "members": ["a", "b"],"#,
        );
        assert_ne!(json, CONTRACT_EXAMPLE, "the example still has the settings this test replaces");
        let result: EngineResult = serde_json::from_str(&json).expect("unknown or oddly typed settings are not an error");
        assert_eq!(result.separator.name, "htdemucs_6s");
        assert_eq!(result.separator.settings["precision"], "fp16");
        assert_eq!(result.separator.settings["overlap"], "auto");
        let back = serde_json::to_value(&result.separator).unwrap();
        assert_eq!(back["members"], serde_json::json!(["a", "b"]));
        assert_eq!(back["segment_s"], serde_json::Value::Null);
        assert_eq!(back["device"], "cuda");
    }

    #[test]
    fn model_list_default_falls_back_to_the_flagged_entry_and_bad_output_is_rejected() {
        let list = parse_model_list(r#"{"models": [{"name": "a"}, {"name": "b", "default": true}, {"name": " "}]}"#).unwrap();
        assert_eq!(list.default.as_deref(), Some("b"));
        assert_eq!(list.models.len(), 2);
        for bad in ["", "usage: engine process ...", r#"{"models": []}"#, r#"{"default": "x"}"#] {
            assert_eq!(parse_model_list(bad).unwrap_err().kind, ErrorKind::BadResult, "{bad}");
        }
    }

    #[test]
    fn rejects_missing_stem_files_and_malformed_results() {
        let dir = tempfile::tempdir().unwrap();
        let err = load_result(CONTRACT_EXAMPLE, dir.path()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::BadResult);
        assert!(err.message.contains("missing"), "{}", err.message);

        let err = load_result(r#"{"schema_version": 1}"#, dir.path()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::BadResult);
    }

    #[test]
    fn a_link_error_event_keeps_its_reason() {
        let line = r#"{"event": "error", "stage": "fetch", "percent": 1.2, "message": "This video is private.", "error_type": "source", "reason": "private"}"#;
        match parse_event_line(line) {
            ParsedLine::Event(ev) => {
                assert_eq!((ev.stage.as_str(), ev.error_type.as_deref(), ev.reason.as_deref()), ("fetch", Some("source"), Some("private")));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn parses_resolve_answers() {
        let ok = "noise\n{\"schema_version\": 1, \"ok\": true, \"kind\": \"track\", \"title\": \"T\", \"page_url\": \"https://www.youtube.com/watch?v=x\"}\n";
        let value = parse_resolve(ok).unwrap();
        assert_eq!(value["page_url"], "https://www.youtube.com/watch?v=x");

        let failed = r#"{"schema_version": 1, "ok": false, "error_type": "source", "reason": "age_restricted", "message": "This video is age-restricted."}"#;
        let err = parse_resolve(failed).unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert_eq!((err.engine_error_type.as_deref(), err.reason.as_deref()), (Some("source"), Some("age_restricted")));
        assert_eq!(err.message, "This video is age-restricted.");

        assert_eq!(parse_resolve("").unwrap_err().kind, ErrorKind::BadResult);
        assert_eq!(parse_resolve("{\"schema_version\": 1}").unwrap_err().kind, ErrorKind::BadResult);
        assert_eq!(parse_resolve("[1, 2]").unwrap_err().kind, ErrorKind::BadResult);
    }
}
