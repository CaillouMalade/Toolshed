//! Runs the engine as a child process and turns its output into messages.
//!
//! - stdout: newline-delimited JSON events (contract), forwarded as they arrive.
//! - stderr: never parsed; the last lines are kept for error details and
//!   forwarded for the UI's log.
//! - cancel: kills the whole process tree (a Python console-script launcher
//!   on Windows starts python.exe as a child; killing only the launcher could
//!   leave the separator running on the GPU).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Notify;

use crate::config::EngineCommand;
use crate::contract::{
    load_result, parse_event_line, parse_model_list, parse_resolve, EngineEvent, EngineResult, EventKind, ModelList,
    ParsedLine,
};
use crate::error::{AppError, ErrorKind};

/// Lines of stderr kept for the error details.
pub const STDERR_TAIL: usize = 40;

#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Messages streamed to the UI during a run (src/contract.ts `RunMessage`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RunMessage {
    Started { run_dir: String, command: String },
    Engine { event: EngineEvent },
    Stderr { line: String },
}

/// Shared cancel flag. `cancel()` may be called before or during the run.
#[derive(Debug, Default)]
pub struct CancelToken {
    flag: AtomicBool,
    pub(crate) notify: Notify,
    /// Process id of the running engine, 0 when there is none (for `kill_now`).
    pub(crate) pid: AtomicU32,
}

impl CancelToken {
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        // notify_one stores a permit if nobody is waiting yet.
        self.notify.notify_one();
    }

    /// Cancel, and kill the engine's process tree before returning. For when the app is
    /// closing: the async run does not get the time to do it, and the engine (a launcher
    /// plus python.exe) would keep separating with nobody left to read the result.
    pub fn kill_now(&self) {
        self.cancel();
        let pid = self.pid.swap(0, Ordering::SeqCst);
        if pid != 0 {
            kill_pid_tree_blocking(pid);
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

pub struct RunSpec<'a> {
    pub command: &'a EngineCommand,
    /// A file path or a link (already checked by `links::check_link`).
    pub input: &'a str,
    pub run_dir: &'a Path,
    /// Extra environment for the child (tests use it to drive the mock engine).
    pub extra_env: Vec<(String, String)>,
}

/// Arguments passed after the configured program/args:
/// `process <input> --out <dir> --json [--model <name>] [extra...]` (engine/CONTRACT.md).
/// `input` is a file path or a link. The extra options come last, so a `--model` typed there
/// overrides the chosen one.
pub fn engine_args(input: &str, run_dir: &Path, model: Option<&str>, extra: &[String]) -> Vec<String> {
    let mut args = vec![
        "process".into(),
        input.to_string(),
        "--out".into(),
        run_dir.to_string_lossy().into_owned(),
        "--json".into(),
    ];
    if let Some(model) = model {
        args.push("--model".into());
        args.push(model.to_string());
    }
    args.extend(extra.iter().cloned());
    args
}

/// What to change in a finished run (`<engine> rework`, engine/CONTRACT.md). Sent by the UI.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub struct ReworkAction {
    /// `redo`, `split`, `bleed`, `undo` or `reset`.
    pub action: String,
    #[serde(default)]
    pub part: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub amount: Option<f64>,
}

impl ReworkAction {
    /// "redo vocals with htdemucs_ft", "bleed guitar -0.25", "undo": for the activity log.
    pub fn summary(&self) -> String {
        let mut words = vec![self.action.clone()];
        words.extend(self.part.clone());
        if let Some(m) = &self.model {
            words.push(format!("with {m}"));
        }
        words.extend(self.amount.map(|a| format!("{a}")));
        words.join(" ")
    }
}

/// A part or model name becomes a command-line argument: keep it to one plain word.
fn plain_word(what: &str, v: &Option<String>) -> Result<String, AppError> {
    match v.as_deref().map(str::trim) {
        Some(w) if !w.is_empty() && !w.starts_with('-') && !w.chars().any(|c| c.is_whitespace() || c == '"') => Ok(w.to_string()),
        _ => Err(AppError::new(ErrorKind::InvalidInput, format!("Not a {what} name: {v:?}"))),
    }
}

/// Arguments after the configured program: `rework <run> --json <action> [--device D]`. Of the
/// extra options from Settings only `--device` is passed on: the others belong to `process`.
pub fn rework_args(run_dir: &Path, action: &ReworkAction, extra: &[String]) -> Result<Vec<String>, AppError> {
    let mut args = vec!["rework".to_string(), run_dir.to_string_lossy().into_owned(), "--json".into()];
    match action.action.as_str() {
        "redo" | "split" => {
            args.push(format!("--{}", action.action));
            args.push(plain_word("part", &action.part)?);
            args.push("--model".into());
            args.push(plain_word("model", &action.model)?);
        }
        "bleed" => {
            let amount = action.amount.filter(|a| a.is_finite() && (-1.0..=1.0).contains(a)).ok_or_else(|| {
                AppError::new(ErrorKind::InvalidInput, "The bleed setting goes from -1 to 1.")
            })?;
            args.push("--bleed".into());
            args.push(plain_word("part", &action.part)?);
            args.push("--amount".into());
            args.push(format!("{amount}"));
        }
        "undo" | "reset" => args.push(format!("--{}", action.action)),
        other => return Err(AppError::new(ErrorKind::InvalidInput, format!("Unknown change: {other:?}"))),
    }
    let mut i = 0;
    while i < extra.len() {
        if extra[i] == "--device" && i + 1 < extra.len() {
            args.push("--device".into());
            args.push(extra[i + 1].clone());
            i += 1;
        } else if let Some(v) = extra[i].strip_prefix("--device=") {
            args.push("--device".into());
            args.push(v.to_string());
        }
        i += 1;
    }
    Ok(args)
}

/// How long `models --json` may take (measured about 3 s: Python has to import PyTorch).
pub const MODELS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// How long `resolve` may take: a Deezer lookup plus one or two YouTube searches and the
/// thumbnails (measured 2 to 4 s on a home connection); slow networks get much more room.
pub const RESOLVE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// Ask the engine what a link would fetch: `<engine> resolve <link> --json`. The answer is
/// passed on as JSON (src/contract.ts `Resolved`); a failure keeps the engine's reason.
pub async fn resolve_link(
    command: &EngineCommand,
    link: &str,
    extra_env: &[(String, String)],
    timeout: std::time::Duration,
) -> Result<serde_json::Value, AppError> {
    ask_about_links(
        command,
        &["resolve", link, "--json"],
        extra_env,
        timeout,
        "This engine cannot read links (it predates the `resolve` command): update the engine, or choose a file.",
    )
    .await
}

/// Find songs by artist or title: `<engine> search --json -- <words>` (Deezer; src/contract.ts
/// `SearchResults`). The words come after `--`, so an artist called "-M-" is not an option.
pub async fn search_tracks(
    command: &EngineCommand,
    query: &str,
    extra_env: &[(String, String)],
    timeout: std::time::Duration,
) -> Result<serde_json::Value, AppError> {
    ask_about_links(
        command,
        &["search", "--json", "--", query],
        extra_env,
        timeout,
        "This engine cannot search for songs (it predates the `search` command): update the engine, or paste a link.",
    )
    .await
}

/// Run one of the engine's link commands (`resolve`, `search`), which print one JSON object.
async fn ask_about_links(
    command: &EngineCommand,
    args: &[&str],
    extra_env: &[(String, String)],
    timeout: std::time::Duration,
    too_old: &str,
) -> Result<serde_json::Value, AppError> {
    let mut cmd = Command::new(&command.program);
    cmd.args(&command.args)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = cmd.spawn().map_err(|e| spawn_error(&command.program, e))?;
    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(out) => out.map_err(|e| AppError::io("waiting for the engine's answer", e))?,
        Err(_) => {
            return Err(AppError::new(
                ErrorKind::EngineFailed,
                format!("The engine did not answer within {} s. Check the internet connection.", timeout.as_secs()),
            )
            .with_reason(Some("network".into())))
        }
    };
    let stderr = String::from_utf8_lossy(&output.stderr);
    let tail: Vec<&str> = stderr.lines().rev().take(STDERR_TAIL).collect();
    let details = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
    if output.status.code() == Some(2) {
        return Err(AppError::new(ErrorKind::EngineFailed, too_old).with_details(details));
    }
    parse_resolve(&String::from_utf8_lossy(&output.stdout)).map_err(|e| e.with_details(details))
}

/// Ask the engine which separators it offers: `<engine> models --json`.
pub async fn list_models(
    command: &EngineCommand,
    extra_env: &[(String, String)],
    timeout: std::time::Duration,
) -> Result<ModelList, AppError> {
    let mut cmd = Command::new(&command.program);
    cmd.args(&command.args)
        .args(["models", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = cmd.spawn().map_err(|e| spawn_error(&command.program, e))?;
    // Dropping the future on timeout drops the child, and kill_on_drop stops it.
    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(out) => out.map_err(|e| AppError::io("waiting for the engine's model list", e))?,
        Err(_) => {
            return Err(AppError::new(
                ErrorKind::EngineFailed,
                format!("The engine did not list its models within {} s.", timeout.as_secs()),
            ))
        }
    };
    let stderr = String::from_utf8_lossy(&output.stderr);
    let tail: Vec<&str> = stderr.lines().rev().take(STDERR_TAIL).collect();
    let details = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
    if !output.status.success() {
        let message = if output.status.code() == Some(2) {
            "This engine cannot list its models (it predates the `models` command). The default model will be used.".to_string()
        } else {
            let code = output.status.code().map(|c| c.to_string()).unwrap_or_else(|| "killed".into());
            format!("The engine could not list its models (exit code {code}).")
        };
        return Err(AppError::new(ErrorKind::EngineFailed, message).with_details(details));
    }
    parse_model_list(&String::from_utf8_lossy(&output.stdout)).map_err(|e| e.with_details(details))
}

pub async fn run_engine(
    spec: RunSpec<'_>,
    cancel: Arc<CancelToken>,
    on_message: impl Fn(RunMessage),
) -> Result<EngineResult, AppError> {
    let args = engine_args(spec.input, spec.run_dir, spec.command.model.as_deref(), &spec.command.extra_args);
    run_engine_args(spec.command, &args, spec.run_dir, &spec.extra_env, cancel, on_message).await
}

/// Run the engine with `args` (after the configured program and its own arguments) and read the
/// result.json it reports: `process` (through `run_engine`) or `rework`.
pub async fn run_engine_args(
    command: &EngineCommand,
    args: &[String],
    run_dir: &Path,
    extra_env: &[(String, String)],
    cancel: Arc<CancelToken>,
    on_message: impl Fn(RunMessage),
) -> Result<EngineResult, AppError> {
    let spec = RunSpec { command, input: "", run_dir, extra_env: extra_env.to_vec() };
    let mut cmd = Command::new(&spec.command.program);
    cmd.args(&spec.command.args)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        // Real engine is Python: unbuffered UTF-8 so events arrive line by line.
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONIOENCODING", "utf-8");
    for (k, v) in &spec.extra_env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd.spawn().map_err(|e| spawn_error(&spec.command.program, e))?;
    cancel.pid.store(child.id().unwrap_or(0), Ordering::SeqCst);
    // However this function returns, the process has ended or been killed: forget its id.
    struct ForgetPid<'a>(&'a CancelToken);
    impl Drop for ForgetPid<'_> {
        fn drop(&mut self) {
            self.0.pid.store(0, Ordering::SeqCst);
        }
    }
    let _forget_pid = ForgetPid(&cancel);
    let stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");
    let mut out_lines = LineReader::new(stdout);
    let mut err_lines = LineReader::new(stderr);

    let mut stderr_tail: VecDeque<String> = VecDeque::with_capacity(STDERR_TAIL);
    let mut done_event: Option<EngineEvent> = None;
    let mut error_event: Option<EngineEvent> = None;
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
                            EventKind::Done => done_event = Some(ev.clone()),
                            EventKind::Error => error_event = Some(ev.clone()),
                            EventKind::Progress => {}
                        }
                        on_message(RunMessage::Engine { event: ev });
                    }
                    ParsedLine::Blank => {}
                    ParsedLine::Invalid { line, .. } => {
                        // Contract violation, but not fatal: show it like stderr.
                        on_message(RunMessage::Stderr { line: format!("[stdout, not JSON] {line}") });
                    }
                },
                None => out_open = false,
            },
            line = err_lines.next(), if err_open => match line {
                Some(line) => {
                    if stderr_tail.len() == STDERR_TAIL {
                        stderr_tail.pop_front();
                    }
                    stderr_tail.push_back(line.clone());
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
    let details = stderr_tail.iter().cloned().collect::<Vec<_>>().join("\n");

    if !status.success() {
        let code = status.code().map(|c| c.to_string()).unwrap_or_else(|| "killed by a signal".into());
        return Err(match error_event {
            Some(ev) => AppError::new(ErrorKind::EngineFailed, format!("{} (stage: {})", ev.message, ev.stage))
                .with_engine_error_type(ev.error_type)
                .with_reason(ev.reason),
            None if status.code() == Some(2) => AppError::new(
                ErrorKind::EngineFailed,
                match &spec.command.model {
                    Some(model) => format!(
                        "The engine rejected its arguments (exit code 2). It may not know the model \"{model}\": choose another model in Settings."
                    ),
                    None => "The engine rejected its arguments (exit code 2): the app and engine versions may not match, or an extra engine option is wrong.".to_string(),
                },
            ),
            None => AppError::new(ErrorKind::EngineFailed, format!("The engine stopped unexpectedly (exit code {code}).")),
        }
        .with_details(details));
    }

    let Some(done) = done_event else {
        return Err(AppError::new(ErrorKind::BadResult, "The engine exited without reporting completion (no `done` event).")
            .with_details(details));
    };
    let result_path = done
        .result_path
        .map(PathBuf::from)
        .unwrap_or_else(|| spec.run_dir.join("result.json"));
    let json = tokio::fs::read_to_string(&result_path)
        .await
        .map_err(|e| AppError::new(ErrorKind::BadResult, format!("Could not read {}: {e}", result_path.display())))?;
    load_result(&json, spec.run_dir).map_err(|e| e.with_details(details))
}

pub(crate) fn cancelled() -> AppError {
    AppError::new(ErrorKind::Cancelled, "Cancelled")
}

pub(crate) fn spawn_error(program: &str, e: std::io::Error) -> AppError {
    if e.kind() == std::io::ErrorKind::NotFound {
        AppError::new(ErrorKind::EngineNotFound, format!("Engine program not found: {program}"))
    } else {
        AppError::new(ErrorKind::SpawnFailed, format!("Could not start {program}: {e}"))
    }
}

/// Blocking `kill_tree` for a process id (used while the app is closing).
pub(crate) fn kill_pid_tree_blocking(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(unix)]
    {
        // The child leads its own process group (process_group(0) in run_engine).
        // SAFETY: plain syscall on a pid we spawned.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
}

/// Kill the child and everything it started.
pub(crate) async fn kill_tree(child: &mut Child) {
    if let Some(pid) = child.id() {
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .await;
        }
        #[cfg(unix)]
        {
            // The child leads its own process group (process_group(0) above).
            // SAFETY: plain syscall on a pid we spawned.
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
    }
    let _ = child.kill().await;
}

/// Line reader that tolerates invalid UTF-8 and CRLF, and is safe to use in `select!`.
pub(crate) struct LineReader<R> {
    inner: BufReader<R>,
    /// The line being read. It outlives a `next()` future that `select!` drops part-way.
    buf: Vec<u8>,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    pub(crate) fn new(r: R) -> Self {
        Self { inner: BufReader::new(r), buf: Vec::with_capacity(256) }
    }

    /// The next line, or `None` at the end of the stream.
    ///
    /// `read_until` appends what it has read to `buf` even when its future is dropped before
    /// the newline arrives, which `select!` does whenever the other stream has a line first.
    /// So the buffer is emptied only when a whole line is handed out. Clearing it on entry,
    /// as this did before, threw away the start of such a line, and with it an event.
    pub(crate) async fn next(&mut self) -> Option<String> {
        let read = self.inner.read_until(b'\n', &mut self.buf).await;
        if read.is_err() || self.buf.is_empty() {
            self.buf.clear();
            return None;
        }
        let mut line = std::mem::take(&mut self.buf);
        while matches!(line.last(), Some(b'\n' | b'\r')) {
            line.pop();
        }
        // A progress bar redraws itself with carriage returns: keep what a terminal would show.
        if let Some(cr) = line.iter().rposition(|&b| b == b'\r') {
            line.drain(..=cr);
        }
        Some(String::from_utf8_lossy(&line).into_owned())
    }
}

#[cfg(test)]
mod tests {
    //! These tests run the real mock engine (app/mock-engine/mock-engine.mjs)
    //! through `node`, so they exercise spawning, streaming, exit codes,
    //! result loading and cancellation end to end. Skipped if node is absent.
    use super::*;
    use crate::config::{find_program, CommandSource};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    fn mock_command() -> Option<EngineCommand> {
        find_program("node")?;
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("mock-engine").join("mock-engine.mjs");
        Some(EngineCommand {
            program: "node".into(),
            args: vec![script.to_string_lossy().into_owned()],
            extra_args: vec!["--device".into(), "cpu".into()],
            model: None,
            source: CommandSource::Env,
        })
    }

    #[test]
    fn builds_engine_arguments_with_the_chosen_model_before_the_extras() {
        let extra = vec!["--device".to_string(), "cpu".to_string()];
        let args = engine_args("in.mp4", Path::new("out"), Some("htdemucs_6s"), &extra);
        assert_eq!(args, ["process", "in.mp4", "--out", "out", "--json", "--model", "htdemucs_6s", "--device", "cpu"]);
        let args = engine_args("in.mp4", Path::new("out"), None, &[]);
        assert_eq!(args, ["process", "in.mp4", "--out", "out", "--json"]);
        let link = "https://www.youtube.com/watch?v=abc&t=3";
        assert_eq!(engine_args(link, Path::new("out"), None, &[])[1], link, "a link is passed on as one argument");
    }

    fn change(action: &str, part: Option<&str>, model: Option<&str>, amount: Option<f64>) -> ReworkAction {
        ReworkAction { action: action.into(), part: part.map(Into::into), model: model.map(Into::into), amount }
    }

    #[test]
    fn builds_rework_arguments_and_passes_on_only_the_device() {
        let run = Path::new("runs/one");
        let extra: Vec<String> = ["--device", "cpu", "--model", "x"].iter().map(|s| s.to_string()).collect();
        assert_eq!(
            rework_args(run, &change("redo", Some("bass"), Some("htdemucs_ft"), None), &extra).unwrap(),
            ["rework", "runs/one", "--json", "--redo", "bass", "--model", "htdemucs_ft", "--device", "cpu"]
        );
        assert_eq!(
            rework_args(run, &change("bleed", Some("guitar"), None, Some(-0.5)), &[]).unwrap(),
            ["rework", "runs/one", "--json", "--bleed", "guitar", "--amount", "-0.5"]
        );
        assert_eq!(change("redo", Some("bass"), Some("htdemucs_ft"), None).summary(), "redo bass with htdemucs_ft");
        assert_eq!(change("bleed", Some("guitar"), None, Some(-0.25)).summary(), "bleed guitar -0.25");
        assert_eq!(rework_args(run, &change("undo", None, None, None), &["--device=cuda".into()]).unwrap(), ["rework", "runs/one", "--json", "--undo", "--device", "cuda"]);
        // Nothing that could become another option or a second argument gets through.
        for bad in [
            change("redo", Some("--reset"), Some("m"), None),
            change("split", Some("other"), Some("two words"), None),
            change("split", Some("other"), None, None),
            change("bleed", Some("bass"), None, Some(1.5)),
            change("bleed", Some("bass"), None, Some(f64::NAN)),
            change("delete", None, None, None),
        ] {
            assert_eq!(rework_args(run, &bad, &[]).unwrap_err().kind, ErrorKind::InvalidInput, "{bad:?}");
        }
    }

    #[tokio::test]
    async fn reworks_a_mock_run_and_reads_the_changed_result() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let quick = env(&[("MOCK_ENGINE_DURATION", "3"), ("MOCK_ENGINE_STEP_MS", "1")]);
        let first = run_engine(
            RunSpec { command: &cmd, input: &fx.input, run_dir: &fx.run_dir, extra_env: quick.clone() },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .expect("mock run succeeds");
        let mix = first.mix.as_ref().expect("the original is kept");
        assert!(Path::new(&mix.path).is_absolute() && Path::new(&mix.path).is_file(), "{}", mix.path);
        assert!(first.edits.is_empty());

        let rework = |c: ReworkAction| {
            let (cmd, dir, quick) = (cmd.clone(), fx.run_dir.clone(), quick.clone());
            async move {
                let args = rework_args(&dir, &c, &cmd.extra_args).unwrap();
                run_engine_args(&cmd, &args, &dir, &quick, Arc::new(CancelToken::default()), |_| {}).await
            }
        };
        let split = rework(change("split", Some("other"), Some("melband_guitar"), None)).await.expect("split succeeds");
        assert_eq!(split.edits.len(), 1);
        assert_eq!((split.edits[0].action.as_str(), split.edits[0].part.as_str()), ("split", "other"));
        let other = split.stems.iter().find(|s| s.name == "other").unwrap();
        assert!(other.path.ends_with("other.e1.wav") && Path::new(&other.path).is_absolute(), "{}", other.path);

        let undone = rework(change("undo", None, None, None)).await.expect("undo succeeds");
        assert!(undone.edits.is_empty());
        assert!(undone.stems.iter().all(|s| !s.path.contains(".e")), "back to the first files");

        let err = rework(change("undo", None, None, None)).await.unwrap_err();
        assert_eq!(err.engine_error_type.as_deref(), Some("input"));
        assert!(err.message.contains("nothing to undo"), "{}", err.message);
    }

    #[tokio::test]
    async fn lists_the_mock_engines_models() {
        let Some(cmd) = mock_command() else { return };
        let list = list_models(&cmd, &[], MODELS_TIMEOUT).await.expect("mock lists models");
        assert_eq!(list.default.as_deref(), Some("bs_roformer_sw"));
        assert_eq!(list.note, None);
        let names: Vec<_> = list.models.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, ["bs_roformer_sw", "htdemucs_6s", "mock-duo", "htdemucs_ft", "melband_guitar", "mock-dev"]);
        assert!(list.models[0].default && !list.models[1].default);
        assert!(list.models[5].development_only);
        assert_eq!(list.models[2].sources.as_deref(), Some(&["vocals".to_string(), "other".to_string()][..]));
    }

    #[tokio::test]
    async fn without_cuda_the_engine_default_is_the_fast_model_and_the_list_says_why() {
        let Some(mut cmd) = mock_command() else { return };
        let no_cuda = env(&[("MOCK_ENGINE_NO_CUDA", "1")]);
        let list = list_models(&cmd, &no_cuda, MODELS_TIMEOUT).await.expect("mock lists models");
        assert_eq!(list.default.as_deref(), Some("htdemucs_6s"));
        assert_eq!(list.models[0].name, "htdemucs_6s");
        assert_eq!(list.models.iter().filter(|m| m.default).count(), 1);
        assert!(list.note.as_deref().unwrap_or("").contains("No CUDA"), "{:?}", list.note);

        // No model chosen in the app: no --model is passed and the engine picks for the machine.
        cmd.extra_args.clear();
        let run = |model: Option<&str>, extra: Vec<(String, String)>| {
            let mut cmd = cmd.clone();
            cmd.model = model.map(str::to_string);
            async move {
                let fx = fixture();
                let messages = Mutex::new(Vec::new());
                let result = run_engine(
                    RunSpec { command: &cmd, input: &fx.input, run_dir: &fx.run_dir, extra_env: extra },
                    Arc::new(CancelToken::default()),
                    |m| messages.lock().unwrap().push(m),
                )
                .await
                .expect("mock run succeeds");
                let said_so = messages.into_inner().unwrap().iter().any(
                    |m| matches!(m, RunMessage::Engine { event } if event.message.contains("using htdemucs_6s")),
                );
                (result.separator.name, said_so)
            }
        };
        let quick = |extra: &[(&str, &str)]| [env(&[("MOCK_ENGINE_DURATION", "3"), ("MOCK_ENGINE_STEP_MS", "1")]), env(extra)].concat();
        assert_eq!(run(None, quick(&[("MOCK_ENGINE_NO_CUDA", "1")])).await, ("htdemucs_6s".to_string(), true));
        assert_eq!(run(None, quick(&[])).await, ("bs_roformer_sw".to_string(), false));
        // A model chosen in Settings is passed on and never replaced.
        assert_eq!(run(Some("bs_roformer_sw"), quick(&[("MOCK_ENGINE_NO_CUDA", "1")])).await, ("bs_roformer_sw".to_string(), false));
    }

    #[tokio::test]
    async fn an_engine_without_the_models_command_is_reported_clearly() {
        let Some(cmd) = mock_command() else { return };
        let err = list_models(&cmd, &env(&[("MOCK_ENGINE_NO_MODELS", "1")]), MODELS_TIMEOUT).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert!(err.message.contains("cannot list its models"), "{}", err.message);

        let missing = EngineCommand { program: "definitely-not-an-engine-4821".into(), ..cmd };
        assert_eq!(list_models(&missing, &[], MODELS_TIMEOUT).await.unwrap_err().kind, ErrorKind::EngineNotFound);
    }

    #[tokio::test]
    async fn the_chosen_model_reaches_the_engine() {
        let Some(mut cmd) = mock_command() else { return };
        cmd.model = Some("mock-duo".into());
        let fx = fixture();
        let result = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                extra_env: env(&[("MOCK_ENGINE_DURATION", "3"), ("MOCK_ENGINE_STEP_MS", "1")]),
            },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .expect("mock run with a chosen model succeeds");
        assert_eq!(result.separator.name, "mock-duo");
        let names: Vec<_> = result.stems.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["vocals", "other"]);

        cmd.model = Some("no-such-model".into());
        let err = run_engine(
            RunSpec { command: &cmd, input: &fx.input, run_dir: &fx.run_dir, extra_env: vec![] },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert!(err.message.contains("no-such-model"), "{}", err.message);
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        input: String,
        run_dir: PathBuf,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("input.mp4");
        std::fs::write(&input, b"not really a video").unwrap();
        let run_dir = dir.path().join("run");
        Fixture { input: input.to_string_lossy().into_owned(), run_dir, _dir: dir }
    }

    fn env(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[tokio::test]
    async fn runs_mock_engine_to_completion() {
        let Some(cmd) = mock_command() else { return eprintln!("node not found; skipped") };
        let fx = fixture();
        let messages = Mutex::new(Vec::new());
        let result = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                extra_env: env(&[("MOCK_ENGINE_DURATION", "3"), ("MOCK_ENGINE_STEP_MS", "1")]),
            },
            Arc::new(CancelToken::default()),
            |m| messages.lock().unwrap().push(m),
        )
        .await
        .expect("mock run succeeds");

        assert_eq!(result.schema_version, 1);
        let names: Vec<_> = result.stems.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["drums", "bass", "other", "vocals", "guitar", "piano"]);
        for s in &result.stems {
            assert!(Path::new(&s.path).is_absolute() && Path::new(&s.path).is_file(), "{}", s.path);
        }
        assert!(!result.stems[5].present, "piano is silent in the mock");

        let events: Vec<EngineEvent> = messages
            .into_inner()
            .unwrap()
            .into_iter()
            .filter_map(|m| if let RunMessage::Engine { event } = m { Some(event) } else { None })
            .collect();
        assert!(events.len() > 10);
        assert!(events.windows(2).all(|w| w[0].percent <= w[1].percent), "percent never decreases");
        assert_eq!(events.last().unwrap().event, EventKind::Done);
    }

    #[tokio::test]
    async fn a_first_run_download_and_model_specific_settings_come_through() {
        let Some(mut cmd) = mock_command() else { return };
        cmd.extra_args.clear(); // --device auto: the mock then runs "on the graphics card"
        let fx = fixture();
        let messages = Mutex::new(Vec::new());
        let result = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                extra_env: env(&[("MOCK_ENGINE_DURATION", "3"), ("MOCK_ENGINE_STEP_MS", "1"), ("MOCK_ENGINE_DOWNLOAD_MB", "699")]),
            },
            Arc::new(CancelToken::default()),
            |m| messages.lock().unwrap().push(m),
        )
        .await
        .expect("mock run succeeds");
        assert_eq!((result.separator.name.as_str(), result.separator.device.as_str()), ("bs_roformer_sw", "cuda"));
        // Settings only some models report (and a null) reach the UI untouched.
        assert_eq!(result.separator.settings["precision"], "fp16");
        assert!(result.separator.settings["shifts"].is_null());
        let downloads: Vec<String> = messages
            .into_inner()
            .unwrap()
            .into_iter()
            .filter_map(|m| match m {
                RunMessage::Engine { event } if event.message.starts_with("Downloading") => Some(event.message),
                _ => None,
            })
            .collect();
        assert_eq!(downloads.len(), 4, "{downloads:?}");
        assert!(downloads[3].ends_with("699 of 699 MB"), "{downloads:?}");
    }

    #[tokio::test]
    async fn asking_for_a_graphics_card_the_machine_lacks_is_a_device_error() {
        let Some(mut cmd) = mock_command() else { return };
        cmd.extra_args = vec!["--device".into(), "cuda".into()];
        let fx = fixture();
        let err = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                extra_env: env(&[("MOCK_ENGINE_STEP_MS", "1"), ("MOCK_ENGINE_NO_CUDA", "1")]),
            },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert_eq!(err.engine_error_type.as_deref(), Some("device"));
        assert!(err.message.contains("CUDA is not available"), "{}", err.message);
    }

    #[tokio::test]
    async fn reports_engine_errors_with_type_and_stderr() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let err = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                extra_env: env(&[("MOCK_ENGINE_STEP_MS", "1"), ("MOCK_ENGINE_FAIL", "decode")]),
            },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert_eq!(err.engine_error_type.as_deref(), Some("decode"));
        assert!(err.message.contains("stage: decode"), "{}", err.message);
        assert!(err.details.unwrap().contains("simulated failure"));
    }

    #[tokio::test]
    async fn treats_a_crash_without_error_event_as_failure() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let err = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                extra_env: env(&[("MOCK_ENGINE_STEP_MS", "1"), ("MOCK_ENGINE_CRASH", "load_model")]),
            },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert!(err.message.contains("exit code 3"), "{}", err.message);
    }

    #[tokio::test]
    async fn reports_missing_input_from_the_engine() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let missing = Path::new(&fx.input).with_file_name("nope.mp4").to_string_lossy().into_owned();
        let err = run_engine(
            RunSpec { command: &cmd, input: &missing, run_dir: &fx.run_dir, extra_env: vec![] },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.engine_error_type.as_deref(), Some("input"));
    }

    #[tokio::test]
    async fn a_line_survives_a_reader_future_dropped_half_way() {
        use tokio::io::AsyncWriteExt;
        let (mut tx, rx) = tokio::io::duplex(64);
        let mut lines = LineReader::new(rx);
        tx.write_all(b"{\"event\": \"do").await.unwrap();
        // What select! does when the other stream wins: poll, then drop the future.
        let half = tokio::time::timeout(Duration::from_millis(50), lines.next()).await;
        assert!(half.is_err(), "no newline yet, so no line: {half:?}");
        tx.write_all(b"ne\"}\r\nloading  10%\rloading 100%\nlast").await.unwrap();
        assert_eq!(lines.next().await.as_deref(), Some("{\"event\": \"done\"}"));
        assert_eq!(lines.next().await.as_deref(), Some("loading 100%"));
        drop(tx);
        assert_eq!(lines.next().await.as_deref(), Some("last"), "text before the end of the stream is a line");
        assert_eq!(lines.next().await, None);
        assert_eq!(lines.next().await, None);
    }

    #[tokio::test]
    async fn kill_now_stops_the_engine_before_it_returns() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let token = Arc::new(CancelToken::default());
        let t2 = token.clone();
        let killer = tokio::spawn(async move {
            // Wait for the engine to be running, as the app's window-close hook would find it.
            while t2.pid.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let pid = t2.pid.load(Ordering::SeqCst);
            tokio::task::spawn_blocking(move || t2.kill_now()).await.unwrap();
            pid
        });
        let start = Instant::now();
        let err = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                // Would take about 8 s if nothing killed it.
                extra_env: env(&[("MOCK_ENGINE_STEP_MS", "600")]),
            },
            token.clone(),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Cancelled);
        assert!(start.elapsed() < Duration::from_secs(4), "took {:?}", start.elapsed());
        assert_ne!(killer.await.unwrap(), 0);
        assert_eq!(token.pid.load(Ordering::SeqCst), 0, "the process id is forgotten once the run is over");
        // With nothing running it only cancels.
        token.kill_now();
    }

    #[tokio::test]
    async fn cancels_quickly() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let token = Arc::new(CancelToken::default());
        let t2 = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(600)).await;
            t2.cancel();
        });
        let start = Instant::now();
        let err = run_engine(
            RunSpec {
                command: &cmd,
                input: &fx.input,
                run_dir: &fx.run_dir,
                // Would take about 8 s without the cancel.
                extra_env: env(&[("MOCK_ENGINE_STEP_MS", "600")]),
            },
            token,
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Cancelled);
        assert!(start.elapsed() < Duration::from_secs(4), "took {:?}", start.elapsed());
    }

    #[tokio::test]
    async fn missing_program_is_engine_not_found() {
        let fx = fixture();
        let cmd = EngineCommand {
            program: "definitely-not-an-engine-4821".into(),
            args: vec![],
            extra_args: vec![],
            model: None,
            source: CommandSource::Default,
        };
        let err = run_engine(
            RunSpec { command: &cmd, input: &fx.input, run_dir: &fx.run_dir, extra_env: vec![] },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineNotFound);
    }

    #[tokio::test]
    async fn resolves_links_through_the_engine() {
        let Some(cmd) = mock_command() else { return };
        let quick = env(&[("MOCK_ENGINE_RESOLVE_MS", "0")]);
        let found = resolve_link(&cmd, "https://www.deezer.com/track/1", &quick, RESOLVE_TIMEOUT).await.expect("mock resolves");
        assert_eq!(found["kind"], "track");
        assert_eq!(found["match"]["best"]["url"], found["page_url"]);
        assert_eq!(found["match"]["alternatives"].as_array().map(|a| a.len()), Some(4));
        assert!(found["thumbnail_data"].as_str().unwrap_or("").starts_with("data:image/"));

        let err = resolve_link(&cmd, "https://www.youtube.com/watch?v=x&mock-error=age_restricted", &quick, RESOLVE_TIMEOUT)
            .await
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert_eq!((err.engine_error_type.as_deref(), err.reason.as_deref()), (Some("source"), Some("age_restricted")));
        assert!(err.message.contains("age-restricted"), "{}", err.message);

        let old = env(&[("MOCK_ENGINE_NO_RESOLVE", "1")]);
        let err = resolve_link(&cmd, "https://youtu.be/x", &old, RESOLVE_TIMEOUT).await.unwrap_err();
        assert!(err.message.contains("cannot read links"), "{}", err.message);

        let slow = env(&[("MOCK_ENGINE_RESOLVE_MS", "5000")]);
        let err = resolve_link(&cmd, "https://youtu.be/x", &slow, Duration::from_millis(500)).await.unwrap_err();
        assert_eq!(err.reason.as_deref(), Some("network"));
    }

    #[tokio::test]
    async fn searches_through_the_engine_with_the_words_after_a_double_dash() {
        let Some(cmd) = mock_command() else { return };
        let quick = env(&[("MOCK_ENGINE_RESOLVE_MS", "0")]);
        let found = search_tracks(&cmd, "-M- sea glass", &quick, RESOLVE_TIMEOUT).await.expect("mock searches");
        assert_eq!((found["kind"].as_str(), found["query"].as_str()), (Some("search"), Some("-M- sea glass")));
        assert!(found["results"].as_array().is_some_and(|r| !r.is_empty()));
        assert!(found["results"][0]["url"].as_str().unwrap_or("").starts_with("https://www.deezer.com/track/"));

        let none = search_tracks(&cmd, "nothing at all", &quick, RESOLVE_TIMEOUT).await.unwrap();
        assert_eq!(none["results"].as_array().map(|r| r.len()), Some(0));

        let err = search_tracks(&cmd, "x mock-error=network", &quick, RESOLVE_TIMEOUT).await.unwrap_err();
        assert_eq!(err.reason.as_deref(), Some("network"));

        let old = env(&[("MOCK_ENGINE_NO_SEARCH", "1")]);
        let err = search_tracks(&cmd, "sea glass", &old, RESOLVE_TIMEOUT).await.unwrap_err();
        assert!(err.message.contains("cannot search"), "{}", err.message);
    }

    #[tokio::test]
    async fn a_link_run_streams_the_fetch_stage_and_a_failed_fetch_keeps_its_reason() {
        let Some(cmd) = mock_command() else { return };
        let fx = fixture();
        let messages = Mutex::new(Vec::new());
        let quick = env(&[("MOCK_ENGINE_DURATION", "3"), ("MOCK_ENGINE_STEP_MS", "1")]);
        let result = run_engine(
            RunSpec { command: &cmd, input: "https://www.deezer.com/track/1", run_dir: &fx.run_dir, extra_env: quick.clone() },
            Arc::new(CancelToken::default()),
            |m| messages.lock().unwrap().push(m),
        )
        .await
        .expect("mock link run succeeds");
        assert_eq!(result.stems.len(), 6);
        let stages: Vec<String> = messages
            .into_inner()
            .unwrap()
            .into_iter()
            .filter_map(|m| if let RunMessage::Engine { event } = m { Some(event.stage) } else { None })
            .collect();
        let first = |s: &str| stages.iter().position(|x| x == s).unwrap();
        assert!(first("fetch") < first("decode"), "{stages:?}");

        let err = run_engine(
            RunSpec { command: &cmd, input: "https://youtu.be/x?mock-error=private", run_dir: &fx.run_dir, extra_env: quick },
            Arc::new(CancelToken::default()),
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, ErrorKind::EngineFailed);
        assert_eq!((err.engine_error_type.as_deref(), err.reason.as_deref()), (Some("source"), Some("private")));
        assert!(err.message.contains("stage: fetch"), "{}", err.message);
    }

    #[test]
    fn run_message_json_matches_the_ts_type() {
        let m = RunMessage::Started { run_dir: "d".into(), command: "c".into() };
        assert_eq!(serde_json::to_string(&m).unwrap(), r#"{"kind":"started","run_dir":"d","command":"c"}"#);
        let m = RunMessage::Stderr { line: "x".into() };
        assert_eq!(serde_json::to_string(&m).unwrap(), r#"{"kind":"stderr","line":"x"}"#);
        let err = AppError::new(ErrorKind::EngineNotFound, "m");
        assert_eq!(
            serde_json::to_string(&err).unwrap(),
            r#"{"kind":"engine_not_found","message":"m","engine_error_type":null,"details":null}"#
        );
    }
}
