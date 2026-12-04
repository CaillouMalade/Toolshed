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
    #[serde(default)]
    pub segment_s: Option<f64>,
    #[serde(default)]
    pub overlap: Option<f64>,
    pub sources: Vec<String>,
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Description {
    pub duration_s: f64,
    pub sample_rate: u32,
    pub tempo_bpm: Option<f64>,
    pub beat_count: u32,
    pub key: Option<KeyEstimate>,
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
    pub description: Description,
    #[serde(default)]
    pub timings: BTreeMap<String, f64>,
    #[serde(default)]
    pub resources: Option<Resources>,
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
    Ok(result)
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
    fn rejects_missing_stem_files_and_malformed_results() {
        let dir = tempfile::tempdir().unwrap();
        let err = load_result(CONTRACT_EXAMPLE, dir.path()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::BadResult);
        assert!(err.message.contains("missing"), "{}", err.message);

        let err = load_result(r#"{"schema_version": 1}"#, dir.path()).unwrap_err();
        assert_eq!(err.kind, ErrorKind::BadResult);
    }
}
