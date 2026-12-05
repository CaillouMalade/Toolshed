//! One error type for every command, serialised to the UI as
//! `{ kind, message, engine_error_type, details }`, plus `reason` for link failures
//! (see src/contract.ts).
//! `kind` tells the UI what to offer (configure the engine, retry, pick
//! another file); `message` is shown as is; `details` holds the engine's
//! stderr tail for a "details" disclosure.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorKind {
    /// The configured engine program does not exist / is not on PATH.
    EngineNotFound,
    /// The program exists but could not be started.
    SpawnFailed,
    /// The engine ran and reported failure (exit code != 0 or an `error` event).
    EngineFailed,
    /// The user cancelled the run.
    Cancelled,
    /// The engine claimed success but its output does not match the contract.
    BadResult,
    /// A run is already in progress.
    Busy,
    /// The input path is missing or not a file.
    InvalidInput,
    /// Local file-system problem.
    Io,
    /// The first-launch engine setup failed; `reason` says why (setup.rs `explain`).
    SetupFailed,
}

#[derive(Debug, Clone, PartialEq, Serialize, thiserror::Error)]
#[error("{kind:?}: {message}")]
pub struct AppError {
    pub kind: ErrorKind,
    pub message: String,
    pub engine_error_type: Option<String>,
    pub details: Option<String>,
    /// Finer cause of a link failure (`private`, `age_restricted`, `network`...: engine/CONTRACT.md).
    /// Left out of the JSON when absent, so every other error keeps its exact shape.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl AppError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), engine_error_type: None, details: None, reason: None }
    }

    pub fn with_reason(mut self, reason: Option<String>) -> Self {
        self.reason = reason;
        self
    }

    pub fn with_details(mut self, details: impl Into<String>) -> Self {
        let d = details.into();
        self.details = if d.trim().is_empty() { None } else { Some(d) };
        self
    }

    pub fn with_engine_error_type(mut self, t: Option<String>) -> Self {
        self.engine_error_type = t;
        self
    }

    pub fn io(context: &str, err: std::io::Error) -> Self {
        Self::new(ErrorKind::Io, format!("{context}: {err}"))
    }
}
