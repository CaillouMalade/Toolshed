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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Notify;

use crate::config::EngineCommand;
use crate::contract::{
    load_result, parse_event_line, parse_model_list, EngineEvent, EngineResult, EventKind, ModelList, ParsedLine,
};
use crate::error::{AppError, ErrorKind};

/// Lines of stderr kept for the error details.
pub const STDERR_TAIL: usize = 40;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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
    notify: Notify,
}

impl CancelToken {
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        // notify_one stores a permit if nobody is waiting yet.
        self.notify.notify_one();
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

pub struct RunSpec<'a> {
    pub command: &'a EngineCommand,
    pub input: &'a Path,
    pub run_dir: &'a Path,
    /// Extra environment for the child (tests use it to drive the mock engine).
    pub extra_env: Vec<(String, String)>,
}

/// Arguments passed after the configured program/args:
/// `process <input> --out <dir> --json [--model <name>] [extra...]` (engine/CONTRACT.md).
/// The extra options come last, so a `--model` typed there overrides the chosen one.
pub fn engine_args(input: &Path, run_dir: &Path, model: Option<&str>, extra: &[String]) -> Vec<String> {
    let mut args = vec![
        "process".into(),
        input.to_string_lossy().into_owned(),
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

/// How long `models --json` may take (measured about 3 s: Python has to import PyTorch).
pub const MODELS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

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
    let mut cmd = Command::new(&spec.command.program);
    cmd.args(&spec.command.args)
        .args(engine_args(spec.input, spec.run_dir, spec.command.model.as_deref(), &spec.command.extra_args))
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
                .with_engine_error_type(ev.error_type),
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

fn cancelled() -> AppError {
    AppError::new(ErrorKind::Cancelled, "Cancelled")
}

fn spawn_error(program: &str, e: std::io::Error) -> AppError {
    if e.kind() == std::io::ErrorKind::NotFound {
        AppError::new(ErrorKind::EngineNotFound, format!("Engine program not found: {program}"))
    } else {
        AppError::new(ErrorKind::SpawnFailed, format!("Could not start {program}: {e}"))
    }
}

/// Kill the child and everything it started.
async fn kill_tree(child: &mut Child) {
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

/// Line reader that tolerates invalid UTF-8 and CRLF.
struct LineReader<R> {
    inner: BufReader<R>,
    buf: Vec<u8>,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    fn new(r: R) -> Self {
        Self { inner: BufReader::new(r), buf: Vec::with_capacity(256) }
    }

    async fn next(&mut self) -> Option<String> {
        self.buf.clear();
        match self.inner.read_until(b'\n', &mut self.buf).await {
            Ok(0) | Err(_) => None,
            Ok(_) => {
                while matches!(self.buf.last(), Some(b'\n' | b'\r')) {
                    self.buf.pop();
                }
                Some(String::from_utf8_lossy(&self.buf).into_owned())
            }
        }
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
        let args = engine_args(Path::new("in.mp4"), Path::new("out"), Some("htdemucs_6s"), &extra);
        assert_eq!(args, ["process", "in.mp4", "--out", "out", "--json", "--model", "htdemucs_6s", "--device", "cpu"]);
        let args = engine_args(Path::new("in.mp4"), Path::new("out"), None, &[]);
        assert_eq!(args, ["process", "in.mp4", "--out", "out", "--json"]);
    }

    #[tokio::test]
    async fn lists_the_mock_engines_models() {
        let Some(cmd) = mock_command() else { return };
        let list = list_models(&cmd, &[], MODELS_TIMEOUT).await.expect("mock lists models");
        assert_eq!(list.default.as_deref(), Some("bs_roformer_sw"));
        assert_eq!(list.note, None);
        let names: Vec<_> = list.models.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, ["bs_roformer_sw", "htdemucs_6s", "mock-duo", "mock-dev"]);
        assert!(list.models[0].default && !list.models[1].default);
        assert!(list.models[3].development_only);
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
        input: PathBuf,
        run_dir: PathBuf,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("input.mp4");
        std::fs::write(&input, b"not really a video").unwrap();
        let run_dir = dir.path().join("run");
        Fixture { input, run_dir, _dir: dir }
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
        let missing = fx.input.with_file_name("nope.mp4");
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
