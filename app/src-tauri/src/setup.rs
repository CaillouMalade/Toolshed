//! First-launch setup of the engine, so an installed app works without Python, uv or ffmpeg
//! on the machine (docs/justification/app.md, section 30).
//!
//! The installer carries only the engine's own code (a wheel of about 100 kB) and its lock
//! file (`engine-bundle/`, made by `engine/scripts/bundle_for_app.py`). On first launch the
//! app, with the user's go-ahead:
//!
//! 1. downloads a pinned uv release and checks its SHA-256;
//! 2. on Windows, downloads a pinned LGPL build of FFmpeg and checks its SHA-256 (the macOS
//!    app carries its own LGPL FFmpeg; a user's own Homebrew one is the fallback);
//! 3. runs `uv sync --frozen` on the bundled lock file: uv fetches a Python 3.12 of its own
//!    and every library at the locked version, checked against the locked hashes, with the
//!    PyTorch build for the machine (CUDA with an NVIDIA card, CPU otherwise; on a Mac the one
//!    PyTorch build, which uses the Apple GPU);
//! 4. installs the engine's wheel into that environment;
//! 5. starts the engine (`version`, then `models`, which imports PyTorch) to prove it works.
//!
//! Everything goes under the app's local data folder, next to where `install-for-app` puts
//! the engine, so `config::installed_engine_in` finds it with no other change. Model weights
//! are not part of this: the engine still downloads them at first use.
//!
//! Downloads use the system's own `curl` and `tar` (in Windows since 10 1803, in macOS
//! always), called by absolute path, so the app needs no HTTP or archive code of its own.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::Notify;

use crate::config;
use crate::error::{AppError, ErrorKind};

// ---------------------------------------------------------------- pins

/// The uv release the setup uses. Change the version, the URLs, sizes and SHA-256 together
/// (the `.sha256` files of the release, checked against the downloaded archives).
pub const UV_VERSION: &str = "0.13.9";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pinned {
    /// Shown to the user and recorded in setup.json.
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
    /// Path inside the archive: the program (uv) or the folder to keep (FFmpeg).
    pub inner: &'static str,
}

const UV_WINDOWS: Pinned = Pinned {
    name: "uv 0.13.9 (x86_64-pc-windows-msvc)",
    url: "https://github.com/astral-sh/uv/releases/download/0.13.9/uv-x86_64-pc-windows-msvc.zip",
    sha256: "edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb",
    size: 15_567_875,
    inner: "uv.exe",
};

const UV_MACOS_ARM: Pinned = Pinned {
    name: "uv 0.13.9 (aarch64-apple-darwin)",
    url: "https://github.com/astral-sh/uv/releases/download/0.13.9/uv-aarch64-apple-darwin.tar.gz",
    sha256: "5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca",
    size: 14_554_974,
    inner: "uv-aarch64-apple-darwin/uv",
};

/// BtbN's FFmpeg-Builds, "lgpl-shared" variant: LGPL-3.0 (built with --enable-version3, without
/// --enable-gpl: no x264 or x265). From a month-end autobuild, which BtbN keeps for two years.
const FFMPEG_WINDOWS: Pinned = Pinned {
    name: "FFmpeg n9.1-7-gb19b76de55 win64 LGPL (BtbN autobuild-2026-11-30-12-45)",
    url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n9.1-7-gb19b76de55-win64-lgpl-shared-9.1.zip",
    sha256: "6a8af335105d39a89a4314b03d913e5e2d37a54301ba3c88e9d4a02b04fdced7",
    size: 82_792_900,
    inner: "ffmpeg-n9.1-7-gb19b76de55-win64-lgpl-shared-9.1",
};

/// What uv downloads for its own Python 3.12 (python-build-standalone 3.12.16+20261110,
/// install_only_stripped), from the server's Content-Length; only used to show sizes up front.
const PYTHON_DOWNLOAD_WINDOWS: u64 = 22_365_213;
const PYTHON_DOWNLOAD_MACOS: u64 = 25_237_581;

/// Room taken by what does not depend on the PyTorch build, measured after the setup on
/// Windows on 2026-12-05 (app.md section 30): uv's three programs, FFmpeg's folder, Python.
/// FFmpeg's figure is its folder after [`trim_ffmpeg`]: 202,026,044 bytes unpacked, less the
/// 39,841,196 bytes of ffplay.exe, doc, include and lib (measured on 2026-12-08).
/// On macOS: uv's archive unpacked (28.6 MB, measured here) and Windows' figure for Python, not
/// measured on a Mac.
const UV_UNPACKED_WINDOWS: u64 = 33_259_408;
const FFMPEG_UNPACKED_WINDOWS: u64 = 162_184_848;
const PYTHON_UNPACKED: u64 = 65_781_086;
const UV_UNPACKED_MACOS: u64 = 28_643_568;

/// The oldest NVIDIA driver the CUDA 12.6 build of PyTorch runs on (CUDA 12 minor-version
/// compatibility: 528.33 on Windows, 525.60.13 on Linux).
const MIN_DRIVER_WINDOWS: (u32, u32) = (528, 33);
const MIN_DRIVER_LINUX: (u32, u32) = (525, 60);

// ---------------------------------------------------------------- platform

/// Which PyTorch build to install: a dependency group of engine/pyproject.toml.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TorchBuild {
    Cuda,
    Cpu,
}

impl TorchBuild {
    pub fn group(self) -> &'static str {
        match self {
            TorchBuild::Cuda => "cuda",
            TorchBuild::Cpu => "cpu",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Platform {
    /// Key of `targets` in the bundle's manifest.json.
    pub key: &'static str,
    pub uv: Pinned,
    /// FFmpeg to download; `None` where the app carries its own (macOS).
    pub ffmpeg: Option<Pinned>,
    /// The builds offered, best first when the hardware allows it.
    pub builds: &'static [TorchBuild],
    pub windows: bool,
    /// Bytes uv downloads for Python here.
    pub python_download: u64,
    /// Bytes on disk for uv, FFmpeg and Python once installed.
    pub fixed_disk: u64,
}

#[cfg(any(test, target_os = "macos"))]
pub fn check_macos(version: &str) -> Result<(), String> {
    if version.trim().split('.').next().and_then(|s| s.parse::<u32>().ok()).is_some_and(|major| major >= 14) {
        return Ok(());
    }
    Err("Toolshed needs macOS 14 or later on Apple Silicon.".into())
}

pub fn platform(os: &str, arch: &str) -> Result<Platform, String> {
    match (os, arch) {
        ("windows", "x86_64") => Ok(Platform {
            key: "windows-x86_64",
            uv: UV_WINDOWS,
            ffmpeg: Some(FFMPEG_WINDOWS),
            builds: &[TorchBuild::Cuda, TorchBuild::Cpu],
            windows: true,
            python_download: PYTHON_DOWNLOAD_WINDOWS,
            fixed_disk: UV_UNPACKED_WINDOWS + FFMPEG_UNPACKED_WINDOWS + PYTHON_UNPACKED,
        }),
        ("macos", "aarch64") => Ok(Platform {
            key: "macos-aarch64",
            uv: UV_MACOS_ARM,
            ffmpeg: None,
            // One PyTorch for Macs: processor and Apple GPU (the `cpu` group).
            builds: &[TorchBuild::Cpu],
            windows: false,
            python_download: PYTHON_DOWNLOAD_MACOS,
            fixed_disk: UV_UNPACKED_MACOS + PYTHON_UNPACKED,
        }),
        ("macos", _) => Err("This app needs a Mac with Apple Silicon (M1 or later): PyTorch no longer \
                             supports Intel Macs."
            .into()),
        ("windows", _) => Err("This app needs a 64-bit Intel or AMD processor on Windows.".into()),
        _ => Err("The app cannot set its engine up by itself on this system. Install it with \
                  engine/scripts/install-for-app.sh, then restart the app."
            .into()),
    }
}

// ---------------------------------------------------------------- the bundle

/// `engine-bundle/manifest.json`, written by engine/scripts/bundle_for_app.py.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Manifest {
    pub schema_version: u32,
    pub engine_version: String,
    pub wheel: String,
    /// Changes whenever what the setup installs changes.
    pub fingerprint: String,
    /// platform key -> dependency group -> sizes.
    pub targets: HashMap<String, HashMap<String, BuildSize>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
pub struct BuildSize {
    pub packages: u32,
    pub download_bytes: u64,
}

pub const BUNDLE_DIR: &str = "engine-bundle";

pub fn load_manifest(bundle: &Path) -> Result<Manifest, String> {
    let text = std::fs::read_to_string(bundle.join("manifest.json"))
        .map_err(|_| "This copy of the app was built without its engine files.".to_string())?;
    let manifest: Manifest =
        serde_json::from_str(&text).map_err(|e| format!("The app's engine manifest is unreadable: {e}"))?;
    if manifest.schema_version != 1 {
        return Err(format!("Unknown engine manifest version {}.", manifest.schema_version));
    }
    if !bundle.join(&manifest.wheel).is_file() || !bundle.join("project").join("uv.lock").is_file() {
        return Err("This copy of the app is missing part of its engine files.".into());
    }
    Ok(manifest)
}

// ---------------------------------------------------------------- where things go

/// Folders under the app's local data folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    pub root: PathBuf,
}

impl Layout {
    pub fn new(app_local_data: &Path) -> Self {
        Self { root: app_local_data.to_path_buf() }
    }
    /// The engine's environment: where `config::installed_engine_in` looks.
    pub fn engine(&self) -> PathBuf {
        self.root.join(config::INSTALLED_ENGINE_DIR)
    }
    pub fn python(&self) -> PathBuf {
        self.root.join("python")
    }
    pub fn uv(&self, platform: &Platform) -> PathBuf {
        let name = Path::new(platform.uv.inner).file_name().unwrap_or_default();
        self.root.join("tools").join(format!("uv-{UV_VERSION}")).join(name)
    }
    pub fn ffmpeg_dir(&self) -> PathBuf {
        self.root.join("ffmpeg")
    }
    pub fn project(&self) -> PathBuf {
        self.root.join("engine-project")
    }
    pub fn cache(&self) -> PathBuf {
        self.root.join("setup-cache")
    }
    pub fn downloads(&self) -> PathBuf {
        self.root.join("setup-downloads")
    }
    pub fn record(&self) -> PathBuf {
        self.root.join("setup.json")
    }
    pub fn engine_python(&self, windows: bool) -> PathBuf {
        if windows {
            self.engine().join("Scripts").join("python.exe")
        } else {
            self.engine().join("bin").join("python")
        }
    }
}

/// Parts of the FFmpeg archive the engine never uses: the player, the manual, and the headers and
/// import libraries for building against it. LICENSE.txt and the libraries ffmpeg.exe and
/// ffprobe.exe load stay. Safe to run on every launch; returns the bytes freed.
const FFMPEG_UNUSED: [&str; 4] = ["bin/ffplay.exe", "doc", "include", "lib"];

pub fn trim_ffmpeg(dir: &Path) -> u64 {
    let mut freed = 0;
    for rel in FFMPEG_UNUSED {
        let path = dir.join(rel);
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        let bytes = if meta.is_dir() { dir_bytes(&path) } else { meta.len() };
        let gone = if meta.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        if gone.is_ok() {
            freed += bytes;
        }
    }
    freed
}

fn dir_bytes(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| match e.metadata() {
                    Ok(m) if m.is_dir() => dir_bytes(&e.path()),
                    Ok(m) => m.len(),
                    Err(_) => 0,
                })
                .sum()
        })
        .unwrap_or(0)
}

fn exe(name: &str, windows: bool) -> String {
    if windows {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// The ffmpeg and ffprobe the engine should use, or `None` to let it search PATH:
/// the one the setup downloaded (Windows), the one inside the app (macOS), else a Homebrew
/// one (an app started from the Finder does not see Homebrew's PATH).
pub fn ffmpeg_for_engine(layout: &Layout, resource_dir: Option<&Path>, windows: bool) -> Option<(PathBuf, PathBuf)> {
    let mut dirs = vec![layout.ffmpeg_dir().join("bin")];
    if let Some(res) = resource_dir {
        dirs.push(res.join("ffmpeg"));
    }
    if !windows {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    dirs.into_iter().find_map(|dir| {
        let (ffmpeg, ffprobe) = (dir.join(exe("ffmpeg", windows)), dir.join(exe("ffprobe", windows)));
        (ffmpeg.is_file() && ffprobe.is_file()).then_some((ffmpeg, ffprobe))
    })
}

/// Environment for every engine process: the ffmpeg above, unless the user set their own.
pub fn engine_env(layout: &Layout, resource_dir: Option<&Path>, windows: bool, user_set: bool) -> Vec<(String, String)> {
    if user_set {
        return vec![];
    }
    match ffmpeg_for_engine(layout, resource_dir, windows) {
        Some((ffmpeg, ffprobe)) => vec![
            ("MUSIC_ENCODER_FFMPEG".into(), ffmpeg.to_string_lossy().into_owned()),
            ("MUSIC_ENCODER_FFPROBE".into(), ffprobe.to_string_lossy().into_owned()),
        ],
        None => vec![],
    }
}

// ---------------------------------------------------------------- what was installed

/// `setup.json`: written once the engine has started, read to offer an update after the app
/// itself was updated.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetupRecord {
    pub fingerprint: String,
    pub engine_version: String,
    pub torch: TorchBuild,
    pub uv: String,
    pub ffmpeg: Option<String>,
    pub python: Option<String>,
    /// What the engine reported: "cuda", "mps" or null (processor only).
    pub accelerator: Option<String>,
    pub finished_utc: String,
}

pub fn load_record(layout: &Layout) -> Option<SetupRecord> {
    std::fs::read_to_string(layout.record()).ok().and_then(|s| serde_json::from_str(&s).ok())
}

// ---------------------------------------------------------------- the graphics card

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NvidiaGpu {
    pub name: String,
    pub driver: String,
    pub memory_mb: Option<u32>,
}

/// First line of `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader`,
/// e.g. `NVIDIA GeForce RTX 4050 Laptop GPU, 555.97, 6141 MiB`.
pub fn parse_nvidia_smi(out: &str) -> Option<NvidiaGpu> {
    let line = out.lines().map(str::trim).find(|l| !l.is_empty())?;
    let fields: Vec<&str> = line.split(',').map(str::trim).collect();
    if fields.len() < 2 || fields[0].is_empty() || !fields[1].chars().next()?.is_ascii_digit() {
        return None;
    }
    let memory_mb = fields.get(2).and_then(|m| m.split_whitespace().next()).and_then(|m| m.parse().ok());
    Some(NvidiaGpu { name: fields[0].to_string(), driver: fields[1].to_string(), memory_mb })
}

/// True when the driver can run the CUDA 12.6 build of PyTorch.
pub fn driver_supports_cuda(driver: &str, windows: bool) -> bool {
    let mut parts = driver.split('.').map(|p| p.parse::<u32>().ok());
    let (Some(Some(major)), minor) = (parts.next(), parts.next()) else { return false };
    let minor = minor.flatten().unwrap_or(0);
    (major, minor) >= if windows { MIN_DRIVER_WINDOWS } else { MIN_DRIVER_LINUX }
}

/// The NVIDIA card, if its driver answers. `nvidia-smi` comes with the driver.
pub async fn detect_nvidia(windows: bool) -> Option<NvidiaGpu> {
    let program = if windows {
        system32().join("nvidia-smi.exe")
    } else {
        PathBuf::from("nvidia-smi")
    };
    let mut cmd = Command::new(program);
    cmd.args(["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    no_window(&mut cmd);
    let out = tokio::time::timeout(Duration::from_secs(15), cmd.output()).await.ok()?.ok()?;
    if !out.status.success() {
        return None;
    }
    parse_nvidia_smi(&String::from_utf8_lossy(&out.stdout))
}

/// The build to offer first, and why when it is not the best one.
pub fn recommend(platform: &Platform, gpu: Option<&NvidiaGpu>) -> (TorchBuild, Option<String>) {
    if !platform.builds.contains(&TorchBuild::Cuda) {
        return (platform.builds[0], None);
    }
    match gpu {
        Some(g) if driver_supports_cuda(&g.driver, platform.windows) => (TorchBuild::Cuda, None),
        Some(g) => (
            TorchBuild::Cpu,
            Some(format!(
                "Your NVIDIA driver ({}) is too old for the graphics-card version. Update it from nvidia.com, then run the setup again to use the card.",
                g.driver
            )),
        ),
        None => (TorchBuild::Cpu, None),
    }
}

// ---------------------------------------------------------------- what the UI is told

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SetupChoice {
    pub torch: TorchBuild,
    /// Everything the setup downloads for this choice (uv, FFmpeg, Python, libraries).
    pub download_bytes: u64,
    /// Room the install takes once done (see `libraries_unpacked`).
    pub disk_bytes: u64,
    pub packages: u32,
    /// What each step downloads, so the UI can weigh the steps in one progress bar.
    pub parts: Vec<StepBytes>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct StepBytes {
    pub step: Step,
    pub bytes: u64,
}

/// Bytes the libraries take once installed, from the bytes their wheels download. Measured on
/// Windows by fresh installs of the installer on 2026-12-05, with the play-along libraries: the
/// CUDA environment took 4,847 MB for 2,818 MB of wheels (1.72), the CPU one 1,131 MB for 339 MB
/// (3.33: PyTorch's CPU wheel is compressed harder). Before play along (2,774 and 295 MB of
/// wheels) the ratios were 1.70 and 3.41. The CPU ratio stands in for macOS, not measured there.
pub fn libraries_unpacked(torch: TorchBuild, download_bytes: u64) -> u64 {
    let ratio = match torch {
        TorchBuild::Cuda => 1.72,
        TorchBuild::Cpu => 3.33,
    };
    (download_bytes as f64 * ratio) as u64
}

/// Free space asked for before starting: the measured size plus 10 %.
const SPACE_MARGIN: f64 = 1.10;

pub fn choices(platform: &Platform, manifest: &Manifest) -> Vec<SetupChoice> {
    let Some(target) = manifest.targets.get(platform.key) else { return vec![] };
    platform
        .builds
        .iter()
        .filter_map(|&torch| {
            let size = target.get(torch.group())?;
            let download_bytes =
                size.download_bytes + platform.uv.size + platform.ffmpeg.map_or(0, |f| f.size) + platform.python_download;
            let mut parts = vec![StepBytes { step: Step::Tools, bytes: platform.uv.size }];
            if let Some(f) = platform.ffmpeg {
                parts.push(StepBytes { step: Step::Ffmpeg, bytes: f.size });
            }
            parts.push(StepBytes { step: Step::Libraries, bytes: size.download_bytes + platform.python_download });
            Some(SetupChoice {
                torch,
                download_bytes,
                disk_bytes: platform.fixed_disk + libraries_unpacked(torch, size.download_bytes),
                packages: size.packages,
                parts,
            })
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SetupStatus {
    /// The app can set its engine up here (supported platform and engine files present).
    pub available: bool,
    /// Why not, in a sentence for the user.
    pub unavailable_reason: Option<String>,
    pub installed: Option<SetupRecord>,
    /// The app was updated since the setup ran: its engine should be updated too.
    pub update_available: bool,
    pub gpu: Option<NvidiaGpu>,
    pub recommended: Option<TorchBuild>,
    /// Why the recommendation is not the graphics card although there is one.
    pub recommendation_note: Option<String>,
    pub choices: Vec<SetupChoice>,
    pub install_dir: String,
    pub free_bytes: Option<u64>,
    pub running: bool,
    pub platform: String,
}

// ---------------------------------------------------------------- progress

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Tools,
    Ffmpeg,
    Libraries,
    Engine,
    Check,
}

/// Streamed to the UI during the setup (src/contract.ts `SetupEvent`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SetupEvent {
    /// The steps this setup will go through, in order.
    Plan { steps: Vec<Step> },
    /// A step starts. `total_bytes` is what it downloads, when known.
    StepStarted { step: Step, total_bytes: Option<u64> },
    /// `fraction` of the step (0..1) when it can be measured; `message` says what happens.
    Progress { step: Step, fraction: Option<f64>, done_bytes: Option<u64>, message: String },
    StepDone { step: Step },
    /// A line of uv's or the engine's output, for the details disclosure.
    Log { line: String },
}

/// Shared cancel flag, plus the running child's id so the app can kill it while closing.
#[derive(Debug, Default)]
pub struct SetupCancel {
    flag: AtomicBool,
    notify: Notify,
    pid: AtomicU32,
}

impl SetupCancel {
    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
        self.notify.notify_one();
    }
    pub fn kill_now(&self) {
        self.cancel();
        let pid = self.pid.swap(0, Ordering::SeqCst);
        if pid != 0 {
            crate::runner::kill_pid_tree_blocking(pid);
        }
    }
    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

// ---------------------------------------------------------------- errors

/// Why a setup failed, as a sentence that says what to do next. `reason` (AppError.reason)
/// tells the UI which: network, disk, permission, damaged, cancelled, failed.
pub fn failure(reason: &str, message: impl Into<String>, details: impl Into<String>) -> AppError {
    let kind = if reason == "cancelled" { ErrorKind::Cancelled } else { ErrorKind::SetupFailed };
    AppError::new(kind, message).with_reason(Some(reason.into())).with_details(details)
}

/// Turn the output of a failed curl, tar or uv into the reason and the next step.
pub fn explain(step: Step, output: &str) -> AppError {
    let low = output.to_lowercase();
    let what = match step {
        Step::Tools => "the installer (uv)",
        Step::Ffmpeg => "FFmpeg",
        Step::Libraries => "Python and the libraries",
        Step::Engine => "the engine",
        Step::Check => "the engine check",
    };
    let has = |needles: &[&str]| needles.iter().any(|n| low.contains(n));
    let tail: String = output.lines().rev().take(30).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    if has(&["no space left", "os error 112", "not enough space", "disk full", "os error 28", "failed writing body"]) {
        return failure("disk", "The disk is full. Free some space, then press Try again: what was already downloaded is kept.", tail);
    }
    if has(&[
        "could not resolve",
        "dns error",
        "failed to connect",
        "connection refused",
        "connection reset",
        "timed out",
        "timeout",
        "error sending request",
        "network",
        "failed to fetch",
        "failed to download",
        "unexpected eof",
        "tls",
        "ssl",
        "curl: (6)",
        "curl: (7)",
        "curl: (28)",
        "curl: (35)",
        "curl: (52)",
        "curl: (56)",
        "operation too slow",
    ]) {
        return failure(
            "network",
            format!("The download of {what} stopped: the connection dropped or the server did not answer. Check the internet connection, then press Try again: what was already downloaded is kept."),
            tail,
        );
    }
    if has(&["access is denied", "os error 5", "permission denied", "os error 13", "being used by another process", "os error 32"]) {
        return failure(
            "permission",
            "The system refused to write an engine file. Check folder permissions and free space. Close other copies of the app, then press Try again.",
            tail,
        );
    }
    if has(&["hash mismatch", "checksum", "sha256", "hash"]) && step != Step::Check {
        return failure("damaged", format!("The download of {what} arrived damaged. Press Try again to download it again."), tail);
    }
    failure(
        "failed",
        format!("Setting up {what} failed. Press Try again; if it fails the same way, copy the details below into a bug report."),
        tail,
    )
}

// ---------------------------------------------------------------- the run

pub struct SetupPlan {
    pub platform: Platform,
    pub layout: Layout,
    /// `<resources>/engine-bundle`.
    pub bundle: PathBuf,
    pub manifest: Manifest,
    pub torch: TorchBuild,
    /// `<resources>` (the macOS app's own FFmpeg lives in `<resources>/ffmpeg`).
    pub resource_dir: Option<PathBuf>,
}

type Emit<'a> = &'a (dyn Fn(SetupEvent) + Send + Sync);

pub async fn run_setup(plan: &SetupPlan, cancel: &SetupCancel, emit: Emit<'_>) -> Result<SetupRecord, AppError> {
    let SetupPlan { platform, layout, .. } = plan;
    let mut steps = vec![Step::Tools];
    if platform.ffmpeg.is_some() {
        steps.push(Step::Ffmpeg);
    }
    steps.extend([Step::Libraries, Step::Engine, Step::Check]);
    emit(SetupEvent::Plan { steps });
    std::fs::create_dir_all(&layout.root).map_err(|e| explain(Step::Tools, &e.to_string()))?;

    if let Some(size) = choices(platform, &plan.manifest).iter().find(|c| c.torch == plan.torch) {
        if let Some(free) = free_space(&layout.root) {
            let needed = (size.disk_bytes as f64 * SPACE_MARGIN) as u64;
            if free < needed {
                return Err(failure(
                    "disk",
                    format!(
                        "There is not enough free space: the engine needs about {} and the disk has {} free. Free some space, then press Try again.",
                        human_bytes(needed),
                        human_bytes(free)
                    ),
                    format!("Folder: {}", layout.root.display()),
                ));
            }
        }
    }

    // 1. uv
    let uv = layout.uv(platform);
    emit(SetupEvent::StepStarted { step: Step::Tools, total_bytes: Some(platform.uv.size) });
    if !uv.is_file() {
        let dest = uv.parent().expect("uv has a folder").to_path_buf();
        fetch_and_unpack(&platform.uv, Step::Tools, layout, &dest, cancel, emit).await?;
        let unpacked = dest.join(platform.uv.inner);
        if unpacked != uv {
            std::fs::rename(&unpacked, &uv).map_err(|e| explain(Step::Tools, &e.to_string()))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&uv, std::fs::Permissions::from_mode(0o755));
        }
    }
    emit(SetupEvent::StepDone { step: Step::Tools });

    // 2. FFmpeg (Windows)
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    if let Some(ffmpeg) = &platform.ffmpeg {
        emit(SetupEvent::StepStarted { step: Step::Ffmpeg, total_bytes: Some(ffmpeg.size) });
        let stamp = layout.ffmpeg_dir().join("PINNED.txt");
        let have = std::fs::read_to_string(&stamp).map(|s| s.trim() == ffmpeg.name).unwrap_or(false)
            && layout.ffmpeg_dir().join("bin").join(exe("ffmpeg", platform.windows)).is_file();
        if !have {
            let staging = layout.root.join("ffmpeg.partial");
            let _ = std::fs::remove_dir_all(&staging);
            fetch_and_unpack(ffmpeg, Step::Ffmpeg, layout, &staging, cancel, emit).await?;
            let _ = std::fs::remove_dir_all(layout.ffmpeg_dir());
            std::fs::rename(staging.join(ffmpeg.inner), layout.ffmpeg_dir()).map_err(|e| explain(Step::Ffmpeg, &e.to_string()))?;
            let _ = std::fs::remove_dir_all(&staging);
            std::fs::write(&stamp, ffmpeg.name).map_err(|e| explain(Step::Ffmpeg, &e.to_string()))?;
        }
        // Also trims a folder an earlier version unpacked whole.
        trim_ffmpeg(&layout.ffmpeg_dir());
        emit(SetupEvent::StepDone { step: Step::Ffmpeg });
    }

    // 3. Python and the libraries
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    let size = plan
        .manifest
        .targets
        .get(platform.key)
        .and_then(|t| t.get(plan.torch.group()))
        .copied()
        .unwrap_or(BuildSize { packages: 0, download_bytes: 0 });
    emit(SetupEvent::StepStarted { step: Step::Libraries, total_bytes: Some(size.download_bytes + platform.python_download) });
    copy_project(&plan.bundle, &layout.project()).map_err(|e| explain(Step::Libraries, &e.to_string()))?;
    let mut sync = uv_command(&uv, layout);
    sync.current_dir(layout.project()).args([
        "sync",
        "--frozen",
        "--no-install-project",
        "--no-default-groups",
        "--group",
        plan.torch.group(),
        "--python",
        "3.12",
    ]);
    // uv unpacks each wheel into its cache as it arrives: what the cache and Python's folder
    // hold, against what they will hold, is how far the step has come.
    let expected = (libraries_unpacked(plan.torch, size.download_bytes) + PYTHON_UNPACKED) as f64;
    let watched = [layout.cache(), layout.python()];
    run_logged(sync, Step::Libraries, cancel, emit, Some((&watched, expected))).await?;
    emit(SetupEvent::StepDone { step: Step::Libraries });

    // 4. the engine's own code
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    emit(SetupEvent::StepStarted { step: Step::Engine, total_bytes: None });
    let mut install = uv_command(&uv, layout);
    install
        .arg("pip")
        .arg("install")
        .args(["--no-deps", "--reinstall", "--python"])
        .arg(layout.engine_python(platform.windows))
        .arg(plan.bundle.join(&plan.manifest.wheel));
    run_logged(install, Step::Engine, cancel, emit, None).await?;
    emit(SetupEvent::StepDone { step: Step::Engine });

    // 5. does it start?
    emit(SetupEvent::StepStarted { step: Step::Check, total_bytes: None });
    let engine = config::installed_engine_path(&layout.root);
    let env = engine_env(layout, plan.resource_dir.as_deref(), platform.windows, false);
    emit(SetupEvent::Progress { step: Step::Check, fraction: Some(0.1), done_bytes: None, message: "Starting the engine".into() });
    let version = check_engine(&engine, &["version", "--json"], &env, Duration::from_secs(120), cancel).await?;
    emit(SetupEvent::Progress {
        step: Step::Check,
        fraction: Some(0.4),
        done_bytes: None,
        message: "Loading PyTorch (the first time takes up to a minute)".into(),
    });
    let models = check_engine(&engine, &["models", "--json"], &env, Duration::from_secs(300), cancel).await?;
    let accelerator = models.get("accelerator").and_then(|a| a.as_str()).map(str::to_string);
    if plan.torch == TorchBuild::Cuda && accelerator.as_deref() != Some("cuda") {
        emit(SetupEvent::Log {
            line: "The engine did not find the graphics card: it will run on the processor. Updating the NVIDIA driver may fix this.".into(),
        });
    }
    emit(SetupEvent::StepDone { step: Step::Check });

    let record = SetupRecord {
        fingerprint: plan.manifest.fingerprint.clone(),
        engine_version: plan.manifest.engine_version.clone(),
        torch: plan.torch,
        uv: UV_VERSION.into(),
        ffmpeg: platform.ffmpeg.map(|f| f.name.to_string()),
        python: version.get("python").and_then(|p| p.as_str()).map(str::to_string),
        accelerator,
        finished_utc: config::utc_stamp(SystemTime::now()),
    };
    let json = serde_json::to_string_pretty(&record).expect("record serialises");
    std::fs::write(layout.record(), json).map_err(|e| explain(Step::Check, &e.to_string()))?;
    // The downloaded archives and uv's cache are no longer needed: the environment holds its
    // own copy of everything. Best effort.
    let _ = std::fs::remove_dir_all(layout.cache());
    let _ = std::fs::remove_dir_all(layout.downloads());
    Ok(record)
}


fn uv_command(uv: &Path, layout: &Layout) -> Command {
    let mut cmd = Command::new(uv);
    // Nothing from the user's own uv or Python set-up may leak in.
    for (key, _) in std::env::vars_os() {
        let key = key.to_string_lossy().to_string();
        if key.starts_with("UV_") || matches!(key.as_str(), "VIRTUAL_ENV" | "CONDA_PREFIX" | "PYTHONHOME" | "PYTHONPATH") {
            cmd.env_remove(&key);
        }
    }
    cmd.env("UV_PROJECT_ENVIRONMENT", layout.engine())
        .env("UV_PYTHON_INSTALL_DIR", layout.python())
        .env("UV_CACHE_DIR", layout.cache())
        .env("UV_PYTHON_PREFERENCE", "only-managed")
        .env("UV_PYTHON_DOWNLOADS", "automatic")
        .env("UV_NO_CONFIG", "1")
        .env("UV_NO_PROGRESS", "1")
        .env("NO_COLOR", "1");
    cmd
}

/// Copy `<bundle>/project` (pyproject.toml, uv.lock) where uv may write next to it.
fn copy_project(bundle: &Path, dest: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dest)?;
    for name in ["pyproject.toml", "uv.lock"] {
        std::fs::copy(bundle.join("project").join(name), dest.join(name))?;
    }
    Ok(())
}

fn system32() -> PathBuf {
    let root = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    root.join("System32")
}

/// The system's own curl and tar, by absolute path.
fn system_tool(name: &str) -> PathBuf {
    if cfg!(windows) {
        system32().join(format!("{name}.exe"))
    } else {
        PathBuf::from("/usr/bin").join(name)
    }
}

fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    cmd.creation_flags(crate::runner::CREATE_NO_WINDOW);
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(not(any(windows, unix)))]
    let _ = cmd;
}

/// Download `pin` with curl (progress from the file's size), check its SHA-256, unpack it into
/// `dest` with tar.
async fn fetch_and_unpack(pin: &Pinned, step: Step, layout: &Layout, dest: &Path, cancel: &SetupCancel, emit: Emit<'_>) -> Result<(), AppError> {
    let downloads = layout.downloads();
    std::fs::create_dir_all(&downloads).map_err(|e| explain(step, &e.to_string()))?;
    let file_name = pin.url.rsplit('/').next().unwrap_or("download");
    let file = downloads.join(file_name);
    let verified = file.is_file() && sha256_file(&file).await.ok().as_deref() == Some(pin.sha256);
    if !verified {
        let part = downloads.join(format!("{file_name}.part"));
        let _ = std::fs::remove_file(&part);
        let mut cmd = Command::new(system_tool("curl"));
        cmd.args([
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--retry",
            "3",
            "--retry-delay",
            "2",
            "--connect-timeout",
            "30",
            "--speed-limit",
            "1024",
            "--speed-time",
            "60",
            "--output",
        ])
        .arg(&part)
        .arg(pin.url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
        no_window(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| explain(step, &format!("could not start curl: {e}")))?;
        cancel.pid.store(child.id().unwrap_or(0), Ordering::SeqCst);
        let mut stderr = child.stderr.take();
        let status = loop {
            tokio::select! {
                status = child.wait() => break status,
                _ = tokio::time::sleep(Duration::from_millis(300)) => {
                    let done = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                    emit(SetupEvent::Progress {
                        step,
                        fraction: Some((done as f64 / pin.size as f64).min(1.0)),
                        done_bytes: Some(done),
                        message: format!("Downloading {}", pin.name),
                    });
                }
                _ = cancel.notify.notified() => {
                    crate::runner::kill_tree(&mut child).await;
                    cancel.pid.store(0, Ordering::SeqCst);
                    let _ = std::fs::remove_file(&part);
                    return Err(cancelled());
                }
            }
        };
        cancel.pid.store(0, Ordering::SeqCst);
        let mut err = String::new();
        if let Some(mut s) = stderr.take() {
            use tokio::io::AsyncReadExt;
            let _ = s.read_to_string(&mut err).await;
        }
        let status = status.map_err(|e| explain(step, &e.to_string()))?;
        if cancel.is_cancelled() {
            return Err(cancelled());
        }
        if !status.success() {
            let _ = std::fs::remove_file(&part);
            let code = status.code().unwrap_or(-1);
            return Err(explain(step, &format!("curl: ({code}) {err}")));
        }
        let got = sha256_file(&part).await.map_err(|e| explain(step, &e.to_string()))?;
        if got != pin.sha256 {
            let _ = std::fs::remove_file(&part);
            return Err(failure(
                "damaged",
                format!("The download of {} did not match its pinned checksum, so it was not used. Press Try again to download it again.", pin.name),
                format!("expected sha256 {}\ngot      sha256 {got}\nfrom {}", pin.sha256, pin.url),
            ));
        }
        std::fs::rename(&part, &file).map_err(|e| explain(step, &e.to_string()))?;
    }
    emit(SetupEvent::Progress { step, fraction: Some(1.0), done_bytes: Some(pin.size), message: format!("Unpacking {}", pin.name) });
    std::fs::create_dir_all(dest).map_err(|e| explain(step, &e.to_string()))?;
    let mut tar = Command::new(system_tool("tar"));
    tar.arg("-xf").arg(&file).arg("-C").arg(dest).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    no_window(&mut tar);
    let out = tar.output().await.map_err(|e| explain(step, &format!("could not start tar: {e}")))?;
    if !out.status.success() {
        return Err(explain(step, &format!("tar: {}", String::from_utf8_lossy(&out.stderr))));
    }
    Ok(())
}

fn cancelled() -> AppError {
    failure("cancelled", "Setup cancelled. Nothing was changed outside the app's own folder; press Set up to start again.", "")
}

pub async fn sha256_file(path: &Path) -> std::io::Result<String> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        use sha2::{Digest, Sha256};
        use std::io::Read;
        let mut file = std::fs::File::open(path)?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
    })
    .await
    .map_err(std::io::Error::other)?
}

/// Run uv, forwarding its output lines; with `watch`, report progress from how much the
/// watched folders have grown against `expected` bytes.
async fn run_logged(
    mut cmd: Command,
    step: Step,
    cancel: &SetupCancel,
    emit: Emit<'_>,
    watch: Option<(&[PathBuf], f64)>,
) -> Result<(), AppError> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| explain(step, &format!("could not start uv: {e}")))?;
    cancel.pid.store(child.id().unwrap_or(0), Ordering::SeqCst);
    let mut out = BufReader::new(child.stdout.take().expect("piped")).lines();
    let mut err = BufReader::new(child.stderr.take().expect("piped")).lines();
    let start = match watch {
        Some((dirs, _)) => dirs_size(dirs.to_vec()).await,
        None => 0,
    };
    let mut tail: VecDeque<String> = VecDeque::new();
    let mut last = "Starting".to_string();
    let mut tick = tokio::time::interval(Duration::from_millis(1000));
    let (mut out_open, mut err_open) = (true, true);
    let status = loop {
        tokio::select! {
            line = out.next_line(), if out_open => match line {
                Ok(Some(l)) => note_line(l, &mut tail, &mut last, step, emit),
                _ => out_open = false,
            },
            line = err.next_line(), if err_open => match line {
                Ok(Some(l)) => note_line(l, &mut tail, &mut last, step, emit),
                _ => err_open = false,
            },
            status = child.wait(), if !out_open && !err_open => break status,
            _ = tick.tick() => {
                let fraction = match watch {
                    Some((dirs, expected)) if expected > 0.0 => {
                        let grown = dirs_size(dirs.to_vec()).await.saturating_sub(start);
                        Some((grown as f64 / expected).min(0.97))
                    }
                    _ => None,
                };
                emit(SetupEvent::Progress { step, fraction, done_bytes: None, message: last.clone() });
            }
            _ = cancel.notify.notified() => {
                crate::runner::kill_tree(&mut child).await;
                cancel.pid.store(0, Ordering::SeqCst);
                return Err(cancelled());
            }
        }
    };
    cancel.pid.store(0, Ordering::SeqCst);
    let status = status.map_err(|e| explain(step, &e.to_string()))?;
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    if !status.success() {
        return Err(explain(step, &Vec::from(tail).join("\n")));
    }
    Ok(())
}

fn note_line(line: String, tail: &mut VecDeque<String>, last: &mut String, step: Step, emit: Emit<'_>) {
    let line = line.trim_end().to_string();
    if line.is_empty() {
        return;
    }
    if let Some(m) = progress_message(&line) {
        *last = m;
        emit(SetupEvent::Progress { step, fraction: None, done_bytes: None, message: last.clone() });
    }
    if tail.len() == 60 {
        tail.pop_front();
    }
    tail.push_back(line.clone());
    emit(SetupEvent::Log { line });
}

/// What to show for a line of uv's output: its downloads and its summary lines.
pub fn progress_message(line: &str) -> Option<String> {
    let l = line.trim();
    if let Some(rest) = l.strip_prefix("Downloading ") {
        // "Downloading torch (2.4GiB)", "Downloading cpython-3.12.14-windows-x86_64-none (download) (21.4MiB)"
        let name = rest.split_whitespace().next().unwrap_or(rest);
        let size = rest.rsplit_once('(').map(|(_, s)| s.trim_end_matches(')')).filter(|s| s.ends_with('B'));
        let name = if name.starts_with("cpython-") { "Python" } else { name };
        return Some(match size {
            Some(size) => format!("Downloading {name} ({size})"),
            None => format!("Downloading {name}"),
        });
    }
    for prefix in ["Downloaded ", "Prepared ", "Installed ", "Using CPython", "Creating virtual environment"] {
        if l.starts_with(prefix) {
            return Some(l.to_string());
        }
    }
    None
}

async fn dirs_size(dirs: Vec<PathBuf>) -> u64 {
    tokio::task::spawn_blocking(move || dirs.iter().map(|d| dir_size(d)).sum()).await.unwrap_or(0)
}

/// Bytes of the files under `dir` (links are not followed).
pub fn dir_size(dir: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                stack.push(entry.path());
            } else if meta.is_file() {
                total += meta.len();
            }
        }
    }
    total
}

/// Run the installed engine once; its stdout must be one JSON object.
async fn check_engine(
    engine: &Path,
    args: &[&str],
    env: &[(String, String)],
    limit: Duration,
    cancel: &SetupCancel,
) -> Result<serde_json::Value, AppError> {
    let mut cmd = Command::new(engine);
    cmd.args(args).envs(env.iter().cloned()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    no_window(&mut cmd);
    let run = async {
        tokio::select! {
            out = cmd.output() => Some(out),
            _ = cancel.notify.notified() => None,
        }
    };
    let out = match tokio::time::timeout(limit, run).await {
        Err(_) => return Err(failure("failed", "The engine was installed but did not answer in time. Press Try again.", "")),
        Ok(None) => return Err(cancelled()),
        Ok(Some(out)) => out.map_err(|e| explain(Step::Check, &format!("could not start {}: {e}", engine.display())))?,
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    let parsed = stdout.lines().find_map(|l| serde_json::from_str::<serde_json::Value>(l.trim()).ok());
    match parsed {
        Some(v) if out.status.success() => Ok(v),
        _ => Err(failure(
            "failed",
            "The engine was installed but does not start. Press Try again; if it fails the same way, copy the details below into a bug report.",
            format!("{} {}\n{stderr}", engine.display(), args.join(" ")),
        )),
    }
}

/// Free bytes on the disk holding `path` (or its nearest existing parent).
pub fn free_space(path: &Path) -> Option<u64> {
    let mut p = path;
    while !p.exists() {
        p = p.parent()?;
    }
    free_space_at(p)
}

#[cfg(windows)]
fn free_space_at(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free = 0u64;
    // SAFETY: a NUL-terminated path and a valid out pointer; the other outputs may be null.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

#[cfg(unix)]
fn free_space_at(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: a NUL-terminated path and a zeroed statvfs to fill.
    let ok = unsafe { libc::statvfs(c.as_ptr(), &mut stat) } == 0;
    #[allow(clippy::unnecessary_cast)]
    ok.then(|| stat.f_bavail as u64 * stat.f_frsize as u64)
}

#[cfg(not(any(windows, unix)))]
fn free_space_at(_: &Path) -> Option<u64> {
    None
}

/// "2.8 GB", "295 MB": decimal units, as download sizes are usually shown.
pub fn human_bytes(bytes: u64) -> String {
    let b = bytes as f64;
    if b >= 1e9 {
        format!("{:.1} GB", b / 1e9)
    } else if b >= 1e6 {
        format!("{:.0} MB", b / 1e6)
    } else {
        format!("{:.0} kB", b / 1e3)
    }
}

/// The setup's state as the UI sees it.
#[allow(clippy::too_many_arguments)]
pub fn status(
    platform: Result<Platform, String>,
    manifest: Result<Manifest, String>,
    layout: &Layout,
    gpu: Option<NvidiaGpu>,
    running: bool,
    engine_found: bool,
    platform_name: String,
) -> SetupStatus {
    let installed = load_record(layout);
    let base = SetupStatus {
        available: false,
        unavailable_reason: None,
        installed: installed.clone(),
        update_available: false,
        gpu: gpu.clone(),
        recommended: None,
        recommendation_note: None,
        choices: vec![],
        install_dir: layout.root.to_string_lossy().into_owned(),
        free_bytes: free_space(&layout.root),
        running,
        platform: platform_name,
    };
    let platform = match platform {
        Ok(p) => p,
        Err(reason) => return SetupStatus { unavailable_reason: Some(reason), ..base },
    };
    let manifest = match manifest {
        Ok(m) => m,
        Err(reason) => return SetupStatus { unavailable_reason: Some(reason), ..base },
    };
    let (recommended, note) = recommend(&platform, gpu.as_ref());
    let choices = choices(&platform, &manifest);
    let update_available = engine_found && installed.as_ref().is_some_and(|r| r.fingerprint != manifest.fingerprint);
    SetupStatus {
        available: !choices.is_empty(),
        unavailable_reason: choices.is_empty().then(|| "This copy of the app has no engine files for this system.".to_string()),
        update_available,
        recommended: Some(recommended),
        recommendation_note: note,
        choices,
        ..base
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> Manifest {
        serde_json::from_str(
            r#"{"schema_version": 1, "engine_version": "0.1.0", "requires_python": ">=3.12,<3.13",
                "wheel": "music_encoder_engine-0.1.0-py3-none-any.whl", "fingerprint": "abc",
                "targets": {"windows-x86_64": {"cuda": {"packages": 58, "download_bytes": 2774000000},
                                               "cpu": {"packages": 58, "download_bytes": 295000000}},
                            "macos-aarch64": {"cpu": {"packages": 57, "download_bytes": 284000000}}}}"#,
        )
        .unwrap()
    }

    #[test]
    fn platforms_windows_and_apple_silicon_only() {
        assert!(check_macos("13.6.9").is_err());
        assert!(check_macos("14.0").is_ok());
        assert!(check_macos("26.2").is_ok());
        let w = platform("windows", "x86_64").unwrap();
        assert_eq!((w.key, w.builds, w.windows), ("windows-x86_64", &[TorchBuild::Cuda, TorchBuild::Cpu][..], true));
        assert!(w.ffmpeg.is_some() && w.uv.url.ends_with("uv-x86_64-pc-windows-msvc.zip"));
        let m = platform("macos", "aarch64").unwrap();
        assert_eq!((m.key, m.builds, m.windows), ("macos-aarch64", &[TorchBuild::Cpu][..], false));
        assert!(m.ffmpeg.is_none(), "the Mac app carries its own FFmpeg");
        assert!(m.uv.url.ends_with("uv-aarch64-apple-darwin.tar.gz") && m.uv.inner.ends_with("/uv"));
        assert!(platform("macos", "x86_64").unwrap_err().contains("Apple Silicon"));
        assert!(platform("windows", "aarch64").is_err());
        assert!(platform("linux", "x86_64").unwrap_err().contains("install-for-app.sh"));
    }

    #[test]
    fn pins_are_well_formed() {
        for pin in [UV_WINDOWS, UV_MACOS_ARM, FFMPEG_WINDOWS] {
            assert!(pin.url.starts_with("https://github.com/"), "{}", pin.url);
            assert_eq!(pin.sha256.len(), 64);
            assert!(pin.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
            assert!(pin.size > 1_000_000);
        }
        assert!(UV_WINDOWS.url.contains(UV_VERSION) && UV_MACOS_ARM.url.contains(UV_VERSION));
        assert!(FFMPEG_WINDOWS.url.contains("-lgpl-"), "an LGPL build, never a GPL one");
        assert!(FFMPEG_WINDOWS.url.contains(FFMPEG_WINDOWS.inner));
    }

    #[test]
    fn reads_nvidia_smi() {
        let g = parse_nvidia_smi("NVIDIA GeForce RTX 4050 Laptop GPU, 555.97, 6141 MiB\r\n").unwrap();
        assert_eq!(g, NvidiaGpu { name: "NVIDIA GeForce RTX 4050 Laptop GPU".into(), driver: "555.97".into(), memory_mb: Some(6141) });
        assert_eq!(parse_nvidia_smi("\nQuadro P1000, 512.15, [N/A]\nsecond, 1.0, 1 MiB").unwrap().memory_mb, None);
        assert_eq!(parse_nvidia_smi(""), None);
        assert_eq!(parse_nvidia_smi("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver."), None);
    }

    #[test]
    fn driver_versions_for_cuda_12() {
        assert!(driver_supports_cuda("555.97", true));
        assert!(driver_supports_cuda("528.33", true));
        assert!(!driver_supports_cuda("528.24", true));
        assert!(!driver_supports_cuda("472.12", true));
        assert!(driver_supports_cuda("525.60.13", false));
        assert!(!driver_supports_cuda("nonsense", true));
    }

    #[test]
    fn recommends_the_graphics_card_only_when_it_can_be_used() {
        let w = platform("windows", "x86_64").unwrap();
        let card = |driver: &str| NvidiaGpu { name: "RTX".into(), driver: driver.into(), memory_mb: Some(6000) };
        assert_eq!(recommend(&w, Some(&card("555.97"))), (TorchBuild::Cuda, None));
        assert_eq!(recommend(&w, None), (TorchBuild::Cpu, None));
        let (build, note) = recommend(&w, Some(&card("472.12")));
        assert_eq!(build, TorchBuild::Cpu);
        assert!(note.unwrap().contains("472.12"));
        // A Mac never gets the CUDA build, whatever it reports.
        let m = platform("macos", "aarch64").unwrap();
        assert_eq!(recommend(&m, Some(&card("555.97"))), (TorchBuild::Cpu, None));
    }

    #[test]
    fn sizes_add_up_what_the_setup_downloads() {
        let w = platform("windows", "x86_64").unwrap();
        let c = choices(&w, &manifest());
        assert_eq!(c.iter().map(|c| c.torch).collect::<Vec<_>>(), [TorchBuild::Cuda, TorchBuild::Cpu]);
        assert_eq!(c[1].download_bytes, 295_000_000 + UV_WINDOWS.size + FFMPEG_WINDOWS.size + PYTHON_DOWNLOAD_WINDOWS);
        // This test manifest has the wheel sizes from before play along (2,774 and 295 MB); the
        // ratios are the ones measured with it (1.72 and 3.33): about 5.1 GB and 1.3 GB.
        assert_eq!(c[1].disk_bytes, 33_259_408 + 162_184_848 + 65_781_086 + 982_350_000);
        assert_eq!(c[0].disk_bytes / 1_000_000, 5_032);
        assert_eq!(c[1].parts.iter().map(|p| p.bytes).sum::<u64>(), c[1].download_bytes);
        assert_eq!(c[1].parts.iter().map(|p| p.step).collect::<Vec<_>>(), [Step::Tools, Step::Ffmpeg, Step::Libraries]);
        let m = platform("macos", "aarch64").unwrap();
        let c = choices(&m, &manifest());
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].download_bytes, 284_000_000 + UV_MACOS_ARM.size + PYTHON_DOWNLOAD_MACOS, "no FFmpeg download on a Mac");
    }

    #[test]
    fn status_offers_the_setup_and_later_an_update() {
        let dir = tempfile::tempdir().unwrap();
        let layout = Layout::new(dir.path());
        let s = status(platform("windows", "x86_64"), Ok(manifest()), &layout, None, false, false, "windows".into());
        assert!(s.available && !s.update_available && s.installed.is_none());
        assert_eq!(s.recommended, Some(TorchBuild::Cpu));
        assert!(s.free_bytes.is_some());
        let record = SetupRecord {
            fingerprint: "old".into(),
            engine_version: "0.1.0".into(),
            torch: TorchBuild::Cpu,
            uv: UV_VERSION.into(),
            ffmpeg: None,
            python: Some("3.12.14".into()),
            accelerator: None,
            finished_utc: "20261205-120000".into(),
        };
        std::fs::write(layout.record(), serde_json::to_string(&record).unwrap()).unwrap();
        let s = status(platform("windows", "x86_64"), Ok(manifest()), &layout, None, false, true, "windows".into());
        assert!(s.update_available, "the app's engine files changed since the setup");
        let s = status(platform("windows", "x86_64"), Ok(manifest()), &layout, None, false, false, "windows".into());
        assert!(!s.update_available, "a missing engine is a setup, not an update");
        let s = status(platform("macos", "x86_64"), Ok(manifest()), &layout, None, false, false, "macos".into());
        assert!(!s.available && s.unavailable_reason.unwrap().contains("Apple Silicon"));
        let s = status(platform("windows", "x86_64"), Err("no files".into()), &layout, None, false, false, "windows".into());
        assert_eq!((s.available, s.unavailable_reason.as_deref()), (false, Some("no files")));
    }

    #[test]
    fn layout_puts_the_engine_where_the_app_looks() {
        let dir = tempfile::tempdir().unwrap();
        let layout = Layout::new(dir.path());
        assert_eq!(layout.engine(), dir.path().join("engine"));
        assert!(config::installed_engine_path(dir.path()).starts_with(layout.engine()));
        let w = platform("windows", "x86_64").unwrap();
        assert!(layout.uv(&w).ends_with(Path::new(&format!("uv-{UV_VERSION}")).join("uv.exe")));
        let m = platform("macos", "aarch64").unwrap();
        assert!(layout.uv(&m).ends_with(Path::new(&format!("uv-{UV_VERSION}")).join("uv")));
        assert!(layout.engine_python(false).ends_with(Path::new("bin").join("python")));
    }

    #[test]
    fn the_engine_gets_the_app_ffmpeg_unless_the_user_chose_one() {
        let dir = tempfile::tempdir().unwrap();
        let layout = Layout::new(&dir.path().join("data"));
        assert_eq!(ffmpeg_for_engine(&layout, None, true), None);
        // Windows: the one the setup downloaded.
        let bin = layout.ffmpeg_dir().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("ffmpeg.exe"), b"").unwrap();
        assert_eq!(ffmpeg_for_engine(&layout, None, true), None, "ffprobe is needed too");
        std::fs::write(bin.join("ffprobe.exe"), b"").unwrap();
        assert_eq!(ffmpeg_for_engine(&layout, None, true), Some((bin.join("ffmpeg.exe"), bin.join("ffprobe.exe"))));
        let env = engine_env(&layout, None, true, false);
        assert_eq!(env[0].0, "MUSIC_ENCODER_FFMPEG");
        assert!(engine_env(&layout, None, true, true).is_empty(), "the user's own choice wins");
        // macOS: the one inside the app.
        let res = dir.path().join("Resources");
        std::fs::create_dir_all(res.join("ffmpeg")).unwrap();
        for f in ["ffmpeg", "ffprobe"] {
            std::fs::write(res.join("ffmpeg").join(f), b"").unwrap();
        }
        let mac_layout = Layout::new(&dir.path().join("mac-data"));
        assert_eq!(ffmpeg_for_engine(&mac_layout, Some(&res), false), Some((res.join("ffmpeg/ffmpeg"), res.join("ffmpeg/ffprobe"))));
    }

    #[test]
    fn the_ffmpeg_folder_keeps_only_what_the_engine_runs() {
        let dir = tempfile::tempdir().unwrap();
        let ff = dir.path();
        for d in ["bin", "doc/sub", "include/libavcodec", "lib", "presets"] {
            std::fs::create_dir_all(ff.join(d)).unwrap();
        }
        for (f, n) in [
            ("bin/ffmpeg.exe", 10),
            ("bin/ffprobe.exe", 10),
            ("bin/avcodec-63.dll", 10),
            ("bin/ffplay.exe", 100),
            ("doc/ffmpeg.html", 20),
            ("doc/sub/x.css", 5),
            ("include/libavcodec/avcodec.h", 7),
            ("lib/avcodec.lib", 3),
            ("LICENSE.txt", 1),
            ("presets/x.ffpreset", 1),
        ] {
            std::fs::write(ff.join(f), vec![0u8; n]).unwrap();
        }
        assert_eq!(trim_ffmpeg(ff), 135);
        for kept in ["bin/ffmpeg.exe", "bin/ffprobe.exe", "bin/avcodec-63.dll", "LICENSE.txt", "presets/x.ffpreset"] {
            assert!(ff.join(kept).is_file(), "{kept} must stay");
        }
        for gone in ["bin/ffplay.exe", "doc", "include", "lib"] {
            assert!(!ff.join(gone).exists(), "{gone} must go");
        }
        assert_eq!(trim_ffmpeg(ff), 0, "a second run has nothing left to do");
        assert_eq!(trim_ffmpeg(&ff.join("missing")), 0);
    }

    #[test]
    fn failures_say_what_to_do_next() {
        let e = explain(Step::Libraries, "error: Failed to fetch: `https://download.pytorch.org/...`\n  Caused by: dns error: No such host is known. (os error 11001)");
        assert_eq!((e.kind, e.reason.as_deref()), (ErrorKind::SetupFailed, Some("network")));
        assert!(e.message.contains("Check the internet connection") && e.message.contains("Try again"));
        let e = explain(Step::Libraries, "error: Failed to install: torch\n  Caused by: There is not enough space on the disk. (os error 112)");
        assert_eq!(e.reason.as_deref(), Some("disk"), "{}", e.message);
        let e = explain(Step::Ffmpeg, "curl: (28) Operation timed out after 30000 milliseconds");
        assert_eq!(e.reason.as_deref(), Some("network"));
        let e = explain(Step::Engine, "error: failed to remove file: Access is denied. (os error 5)");
        assert_eq!(e.reason.as_deref(), Some("permission"));
        let e = explain(Step::Libraries, "error: Hash mismatch for `numpy==2.3.5`");
        assert_eq!(e.reason.as_deref(), Some("damaged"));
        let e = explain(Step::Check, "Traceback (most recent call last):\nImportError: DLL load failed");
        assert_eq!(e.reason.as_deref(), Some("failed"));
        assert!(e.details.unwrap().contains("ImportError"));
        assert_eq!(cancelled().kind, ErrorKind::Cancelled);
        for e in [explain(Step::Tools, "x"), cancelled()] {
            assert!(!e.message.contains("Oops") && !e.message.contains('!'));
        }
    }

    #[test]
    fn shows_uv_progress_lines_plainly() {
        assert_eq!(progress_message("Downloading torch (2.4GiB)").as_deref(), Some("Downloading torch (2.4GiB)"));
        assert_eq!(
            progress_message("Downloading cpython-3.12.14-windows-x86_64-none (download) (21.4MiB)").as_deref(),
            Some("Downloading Python (21.4MiB)")
        );
        assert_eq!(progress_message(" Downloaded torch").as_deref(), Some("Downloaded torch"));
        assert_eq!(progress_message("Installed 58 packages in 41.2s").as_deref(), Some("Installed 58 packages in 41.2s"));
        assert_eq!(progress_message(" + numpy==2.3.5"), None);
    }

    #[test]
    fn sizes_and_hashes() {
        assert_eq!(human_bytes(2_774_000_000), "2.8 GB");
        assert_eq!(human_bytes(295_000_000), "295 MB");
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("a/b")).unwrap();
        std::fs::write(dir.path().join("a/b/f"), b"12345").unwrap();
        std::fs::write(dir.path().join("g"), b"123").unwrap();
        assert_eq!(dir_size(dir.path()), 8);
        assert!(free_space(&dir.path().join("not/yet/there")).unwrap() > 0);
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        let sum = rt.block_on(sha256_file(&dir.path().join("g"))).unwrap();
        assert_eq!(sum, "a665a45920422f9d417e4867efdc4fb8a04a1f3fff1fa07e998e86f7f7a27ae3");
    }

    #[test]
    fn manifests_are_checked() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load_manifest(dir.path()).unwrap_err().contains("without its engine files"));
        std::fs::write(dir.path().join("manifest.json"), serde_json::to_string(&serde_json::json!({
            "schema_version": 1, "engine_version": "0.1.0", "wheel": "e.whl", "fingerprint": "f", "targets": {}
        })).unwrap()).unwrap();
        assert!(load_manifest(dir.path()).unwrap_err().contains("missing part"));
        std::fs::write(dir.path().join("e.whl"), b"").unwrap();
        std::fs::create_dir_all(dir.path().join("project")).unwrap();
        std::fs::write(dir.path().join("project/uv.lock"), b"").unwrap();
        assert_eq!(load_manifest(dir.path()).unwrap().wheel, "e.whl");
    }
}
