//! Toolshed's separation for phones (docs/mobile/MOBILE-PLAN.md, sections 3 and 8).
//!
//! HT Demucs 6 runs as an ONNX graph on the processor through ONNX Runtime, with the STFT and
//! inverse STFT done here in Rust, ONNX Runtime's memory pool off, the parts streamed to disk
//! window by window (with checkpoints) and kept as 16-bit FLAC. The run folder and its
//! `result.json` follow engine/CONTRACT.md, so the app reads them as it reads the desktop
//! engine's.
//!
//! - `stft`: demucs' `_spec` / `_ispec`.
//! - `weights`: the user's download checked and widened to fp32 for the weight-free graph.
//! - `chordnet`: the optional chord model (Play along), the same way.
//! - `basicpitch`: the tabs' note transcription network (Play along), the desktop's file.
//! - `model`: one window through the network (`OnnxDemucs`).
//! - `chunks`: overlap-add over windows, streamed and resumable.
//! - `decode`, `flac`, `activity`: reading the input, writing the parts, measuring them.
//! - `pipeline`: all of it, with the contract's progress events.

pub mod activity;
pub mod basicpitch;
pub mod chordnet;
pub mod chunks;
pub mod decode;
pub mod flac;
pub mod model;
pub mod pipeline;
pub mod stft;
pub mod weights;

use serde::Serialize;

/// A failure, with the contract's `error_type` (engine/CONTRACT.md) as `kind`.
#[derive(Debug, Clone, PartialEq)]
pub struct SepError {
    pub kind: &'static str,
    pub message: String,
}

impl SepError {
    fn new(kind: &'static str, message: impl Into<String>) -> SepError {
        SepError { kind, message: message.into() }
    }
    pub fn input(m: impl Into<String>) -> SepError {
        SepError::new("input", m)
    }
    pub fn decode(m: impl Into<String>) -> SepError {
        SepError::new("decode", m)
    }
    pub fn model(m: impl Into<String>) -> SepError {
        SepError::new("model", m)
    }
    pub fn separation(m: impl Into<String>) -> SepError {
        SepError::new("separation", m)
    }
    pub fn io(m: impl Into<String>) -> SepError {
        SepError::new("io", m)
    }
    pub fn internal(m: impl Into<String>) -> SepError {
        SepError::new("internal", m)
    }
    pub fn cancelled() -> SepError {
        SepError::new("cancelled", "Stopped")
    }
}

impl std::fmt::Display for SepError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SepError {}

/// A progress event in the contract's `--json` shape.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Event {
    pub event: &'static str,
    pub stage: &'static str,
    pub percent: f64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_s: Option<f64>,
}

impl Event {
    pub fn progress(stage: &'static str, percent: f64, message: &str) -> Event {
        Event { event: "progress", stage, percent, message: message.to_string(), result_path: None, duration_s: None }
    }
}
