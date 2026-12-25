//! The library: every finished run stays in the runs folder until the user deletes it.
//!
//! A run folder is `<runs>/<YYYYMMDD-HHMMSS>-<name>` (config.rs). It is a library entry when its
//! `result.json` reads under the contract and every stem it lists is there. Next to it the app
//! writes `track.json` (`TrackInfo`) when the run starts: where the track came from (the file's
//! name, size and date; the link, its title, artist and picture), so that the same track can be
//! recognised later and opened without separating it again. Runs made before `track.json`
//! existed are still listed, from `result.json` alone.
//!
//! Nothing here deletes anything on its own: `delete` is only called when the user asks.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::config::is_run_dir_name;
use crate::contract::{load_result, EngineResult};
use crate::error::{AppError, ErrorKind};

pub const TRACK_FILE: &str = "track.json";
pub const RESULT_FILE: &str = "result.json";
/// A picture larger than this is not kept in `track.json` (the listing carries every picture).
pub const MAX_THUMBNAIL_CHARS: usize = 160_000;

/// Include a bounded content sample to distinguish equally sized files with identical dates. Survives
/// the file being moved to another folder; a file that was edited is a different track.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileIdentity {
    pub name: String,
    pub size: u64,
    pub modified_s: i64,
    #[serde(default)]
    pub sample: Option<String>,
}

/// `track.json`: what the app knew about the track when the run started.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrackInfo {
    /// The file path or the link the engine was given.
    pub input: String,
    pub is_link: bool,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    /// The link the user looked up when it differs from `input` (a Deezer track matched on YouTube).
    #[serde(default)]
    pub source_url: Option<String>,
    /// Where it came from, safe to display ("Deezer", "YouTube").
    #[serde(default)]
    pub site: Option<String>,
    #[serde(default)]
    pub thumbnail_data: Option<String>,
    #[serde(default)]
    pub file: Option<FileIdentity>,
}

/// What the UI sends with `start_run` about a link (every field optional).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct RunMeta {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub site: Option<String>,
    #[serde(default)]
    pub thumbnail_data: Option<String>,
}

/// One finished track, as the library lists it (src/contract.ts `LibraryEntry`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LibraryEntry {
    /// The run folder's name: what `library_open` and `library_delete` take.
    pub id: String,
    pub run_dir: String,
    /// When the run started, `YYYY-MM-DDTHH:MM:SSZ` (from the folder name).
    pub created_utc: String,
    pub title: String,
    pub artist: Option<String>,
    pub input: String,
    pub is_link: bool,
    /// The link the user looked up, when it differs from `input` (a Deezer track).
    pub source_url: Option<String>,
    pub site: Option<String>,
    pub thumbnail_data: Option<String>,
    pub duration_s: f64,
    pub tempo_bpm: Option<f64>,
    pub key: Option<String>,
    /// The separator that made the parts (`separator.name`).
    pub model: String,
    /// Where it ran (`cuda` or `cpu`), and how long each stage took: what the app estimates
    /// the next run's time from.
    pub device: String,
    pub timings: std::collections::BTreeMap<String, f64>,
    /// The engine downloaded the model's weights during this run (`separator.first_download`):
    /// its load time is mostly the download, which estimates must not learn from.
    pub first_download: bool,
    /// How many changes were made to the parts after the separation (`rework`).
    pub edits: usize,
    pub parts: Vec<String>,
    /// Size of the run folder on disk.
    pub bytes: u64,
    #[serde(skip)]
    keys: Vec<String>,
}

/// A run folder without a result.json: stopped, failed, or still being written.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Unfinished {
    pub id: String,
    pub bytes: u64,
}

/// A finished run that cannot be opened: result.json is there, but it does not read or a part is
/// missing. It may hold the user's work, so it is never removed with the unfinished ones.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Damaged {
    pub id: String,
    pub title: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Library {
    /// Newest first.
    pub entries: Vec<LibraryEntry>,
    pub unfinished: Vec<Unfinished>,
    pub damaged: Vec<Damaged>,
    pub total_bytes: u64,
    pub dir: String,
}

// ---------- recognising a track ----------

/// The identity of a file on disk, or `None` if it cannot be read.
pub fn file_identity(path: &Path) -> Option<FileIdentity> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let modified_s = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64;
    let name = path.file_name()?.to_string_lossy().into_owned();
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let mut hash = Sha256::new();
    let mut buf = [0u8; 16384];
    let last = meta.len().saturating_sub(buf.len() as u64);
    for offset in [0, last / 2, last] {
        file.seek(SeekFrom::Start(offset)).ok()?;
        let len = meta.len().min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..len]).ok()?;
        hash.update(&buf[..len]);
    }
    let sample = Some(hash.finalize().iter().map(|b| format!("{b:02x}")).collect());
    Some(FileIdentity { name, size: meta.len(), modified_s, sample })
}

fn file_key(id: &FileIdentity) -> String {
    format!("file:{}:{}:{}:{}", id.name.to_lowercase(), id.size, id.modified_s, id.sample.as_deref().unwrap_or(""))
}

/// One key per link, so that two spellings of the same page match: `youtu.be/ID`,
/// `music.youtube.com/watch?v=ID&si=...` and `www.youtube.com/watch?v=ID` are all
/// `youtube:ID`; `deezer.com/en/track/1` is `deezer:track:1`; anything else is its host and path
/// without `www.`, the query, the fragment or a trailing slash.
pub fn link_key(url: &str) -> Option<String> {
    let t = url.trim();
    let rest = t.strip_prefix("https://").or_else(|| t.strip_prefix("http://")).unwrap_or(t);
    let (host_path, query) = match rest.split_once('?') {
        Some((a, b)) => (a, b),
        None => (rest, ""),
    };
    let host_path = host_path.split('#').next().unwrap_or("");
    let (host, path) = host_path.split_once('/').unwrap_or((host_path, ""));
    let host = host.to_ascii_lowercase();
    let host = host.strip_prefix("www.").or_else(|| host.strip_prefix("m.")).unwrap_or(&host).to_string();
    if host.is_empty() || !host.contains('.') {
        return None;
    }
    let path = path.trim_end_matches('/');
    let query_value = |name: &str| {
        query
            .split('&')
            .filter_map(|kv| kv.split_once('='))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.split('#').next().unwrap_or(v).to_string())
    };
    let is_id = |s: &str| !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if host == "youtu.be" {
        let id = path.split('/').next().unwrap_or("");
        return is_id(id).then(|| format!("youtube:{id}"));
    }
    if host == "youtube.com" || host == "music.youtube.com" {
        if let Some(id) = query_value("v").filter(|v| is_id(v)) {
            return Some(format!("youtube:{id}"));
        }
        for prefix in ["shorts/", "live/", "embed/"] {
            if let Some(id) = path.strip_prefix(prefix) {
                let id = id.split('/').next().unwrap_or("");
                if is_id(id) {
                    return Some(format!("youtube:{id}"));
                }
            }
        }
    }
    if host == "deezer.com" {
        let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
        if let Some(i) = parts.iter().position(|p| *p == "track") {
            if let Some(id) = parts.get(i + 1).filter(|id| id.chars().all(|c| c.is_ascii_digit())) {
                return Some(format!("deezer:track:{id}"));
            }
        }
    }
    Some(format!("url:{host}/{path}"))
}

/// The key of something the UI may start a run on: a link, or a file path (read from disk).
pub fn input_key(input: &str) -> Option<String> {
    if crate::links::is_link(input) {
        link_key(input)
    } else {
        file_identity(Path::new(input)).map(|id| file_key(&id))
    }
}

fn entry_keys(info: &TrackInfo) -> Vec<String> {
    let mut keys = Vec::new();
    if info.is_link {
        keys.extend(link_key(&info.input));
        keys.extend(info.source_url.as_deref().and_then(link_key));
    } else if let Some(id) = &info.file {
        keys.push(file_key(id));
    }
    keys.dedup();
    keys
}

// ---------- the listing ----------

/// `YYYYMMDD-HHMMSS-...` to `YYYY-MM-DDTHH:MM:SSZ`.
fn created_from_name(name: &str) -> String {
    let b = name.as_bytes();
    if !is_run_dir_name(name) {
        return String::new();
    }
    let s = |r: std::ops::Range<usize>| std::str::from_utf8(&b[r]).unwrap_or("00");
    format!("{}-{}-{}T{}:{}:{}Z", s(0..4), s(4..6), s(6..8), s(9..11), s(11..13), s(13..15))
}

/// Bytes used by a folder and everything in it (symbolic links are not followed).
pub fn folder_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .filter_map(|e| e.ok())
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => folder_size(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

pub fn read_track_info(run_dir: &Path) -> Option<TrackInfo> {
    let text = std::fs::read_to_string(run_dir.join(TRACK_FILE)).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn write_track_info(run_dir: &Path, info: &TrackInfo) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(info).map_err(|e| AppError::new(ErrorKind::Io, format!("track.json: {e}")))?;
    std::fs::write(run_dir.join(TRACK_FILE), text).map_err(|e| AppError::io("writing track.json", e))
}

/// What `track.json` says for a new run (`input` is checked by `start_run` already).
pub fn track_info_for(input: &str, is_link: bool, meta: Option<RunMeta>) -> TrackInfo {
    let meta = meta.unwrap_or_default();
    let clean = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let thumbnail_data = clean(meta.thumbnail_data).filter(|d| d.starts_with("data:image/") && d.len() <= MAX_THUMBNAIL_CHARS);
    TrackInfo {
        input: input.to_string(),
        is_link,
        title: clean(meta.title),
        artist: clean(meta.artist),
        source_url: clean(meta.source_url).filter(|u| u != input),
        site: clean(meta.site),
        thumbnail_data,
        file: if is_link { None } else { file_identity(Path::new(input)) },
    }
}

/// For a run without `track.json` (made before the library existed): what `result.json` says.
fn track_info_from_result(result: &EngineResult, raw: &serde_json::Value) -> TrackInfo {
    let input = result.input.path.clone();
    let is_link = crate::links::is_link(&input);
    let link = raw.pointer("/input/link");
    let text = |key: &str| link.and_then(|l| l.get(key)).and_then(|v| v.as_str()).map(str::to_string);
    TrackInfo {
        title: text("title"),
        artist: text("artist"),
        source_url: if is_link { text("url").filter(|u| *u != input) } else { None },
        // Legacy metadata cannot establish which content existed at separation time.
        // Never fingerprint a possibly replaced external path while listing the library.
        file: None,
        input,
        is_link,
        ..TrackInfo::default()
    }
}

fn file_stem_of(input: &str) -> String {
    // The path was written on this machine, but split on both separators so a run copied from
    // another system still gets a name.
    let name = input.rsplit(['/', '\\']).next().unwrap_or(input);
    match name.rsplit_once('.') {
        Some((stem, _)) if !stem.is_empty() => stem.to_string(),
        _ => name.to_string(),
    }
}

/// The entry for one run folder, or `None` when it has no readable result.
pub fn read_entry(run_dir: &Path) -> Option<LibraryEntry> {
    let id = run_dir.file_name()?.to_str()?.to_string();
    let text = std::fs::read_to_string(run_dir.join(RESULT_FILE)).ok()?;
    let result = load_result(&text, run_dir).ok()?;
    let raw: serde_json::Value = serde_json::from_str(&text).ok()?;
    let mut info = read_track_info(run_dir).unwrap_or_else(|| track_info_from_result(&result, &raw));
    let tags = &raw["input"]["tags"];
    info.title = info.title.or_else(|| tags["title"].as_str().map(str::to_owned));
    info.artist = info.artist.or_else(|| tags["artist"].as_str().map(str::to_owned));
    let title = info.title.clone().unwrap_or_else(|| {
        if info.is_link {
            info.input.clone()
        } else {
            file_stem_of(&info.input)
        }
    });
    Some(LibraryEntry {
        created_utc: created_from_name(&id),
        run_dir: run_dir.to_string_lossy().into_owned(),
        title,
        artist: info.artist.clone(),
        input: info.input.clone(),
        is_link: info.is_link,
        source_url: info.source_url.clone(),
        site: info.site.clone(),
        thumbnail_data: info.thumbnail_data.clone(),
        duration_s: result.description.duration_s,
        tempo_bpm: result.description.tempo_bpm,
        key: result.description.key.as_ref().map(|k| k.label.clone()),
        model: result.separator.name.clone(),
        device: result.separator.device.clone(),
        timings: result.timings.clone(),
        first_download: result.separator.settings.get("first_download").and_then(|v| v.as_bool()).unwrap_or(false),
        edits: result.edits.len(),
        parts: result.stems.iter().map(|s| s.name.clone()).collect(),
        bytes: folder_size(run_dir),
        keys: entry_keys(&info),
        id,
    })
}

/// Whether a run folder holds a result.json, readable or not. The engine writes it in one step
/// once every part is saved, so from then on the folder is a finished track that no clean-up may
/// remove. Doubt (the disk does not answer) counts as yes.
pub fn holds_result(run_dir: &Path) -> bool {
    match std::fs::symlink_metadata(run_dir.join(RESULT_FILE)) {
        Ok(_) => true,
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}

/// The result saved in a run folder, if it is complete: it reads under the contract and every
/// part is there.
pub fn saved_result(run_dir: &Path) -> Option<EngineResult> {
    let text = std::fs::read_to_string(run_dir.join(RESULT_FILE)).ok()?;
    load_result(&text, run_dir).ok()
}

fn run_folders(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else { return vec![] };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter(|e| e.file_name().to_str().map(is_run_dir_name).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    // Names start with the UTC time: reverse order is newest first.
    dirs.sort();
    dirs.reverse();
    dirs
}

/// Every run folder: finished ones as entries, finished ones that cannot be opened as damaged,
/// the others as unfinished. `active` is the folder of the run in progress, which is none of them.
pub fn scan(root: &Path, active: Option<&Path>) -> Library {
    let mut entries = Vec::new();
    let mut unfinished = Vec::new();
    let mut damaged = Vec::new();
    for dir in run_folders(root) {
        if active.is_some_and(|a| a == dir) {
            continue;
        }
        match read_entry(&dir) {
            Some(entry) => entries.push(entry),
            None => {
                let id = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
                let bytes = folder_size(&dir);
                if holds_result(&dir) {
                    let info = read_track_info(&dir).unwrap_or_default();
                    let title = info.title.or(info.file.map(|f| f.name)).unwrap_or_else(|| id.clone());
                    damaged.push(Damaged { id, title, bytes });
                } else {
                    unfinished.push(Unfinished { id, bytes });
                }
            }
        }
    }
    let total_bytes = entries.iter().map(|e| e.bytes).sum::<u64>()
        + unfinished.iter().map(|u| u.bytes).sum::<u64>()
        + damaged.iter().map(|d| d.bytes).sum::<u64>();
    Library { entries, unfinished, damaged, total_bytes, dir: root.to_string_lossy().into_owned() }
}

/// The newest finished run of any of `inputs` (file paths or links), if there is one.
pub fn find(root: &Path, inputs: &[String]) -> Option<LibraryEntry> {
    let wanted: Vec<String> = inputs.iter().filter_map(|i| input_key(i)).collect();
    if wanted.is_empty() {
        return None;
    }
    run_folders(root)
        .into_iter()
        .filter_map(|dir| read_entry(&dir))
        .find(|e| e.keys.iter().any(|k| wanted.contains(k)))
}

/// The run folder `id` names, if it is one: a run folder name, directly inside `root`.
pub fn run_dir_of(root: &Path, id: &str) -> Result<PathBuf, AppError> {
    let bad = || AppError::new(ErrorKind::InvalidInput, format!("Not a track in the library: {id}"));
    if !is_run_dir_name(id) || id.contains(['/', '\\']) || id.contains("..") {
        return Err(bad());
    }
    let dir = root.join(id);
    if !dir.is_dir() {
        return Err(AppError::new(
            ErrorKind::InvalidInput,
            "its folder was moved or deleted outside the app.",
        ));
    }
    Ok(dir)
}

/// The result of a finished run, as `start_run` returns it.
pub fn open(root: &Path, id: &str) -> Result<(PathBuf, EngineResult), AppError> {
    let dir = run_dir_of(root, id)?;
    let text = std::fs::read_to_string(dir.join(RESULT_FILE)).map_err(|e| AppError::io("reading result.json", e))?;
    let result = load_result(&text, &dir)?;
    Ok((dir, result))
}

/// Delete one run folder, only ever because the user asked. The run in progress cannot be.
pub fn delete(root: &Path, id: &str, active: Option<&Path>) -> Result<(), AppError> {
    let dir = run_dir_of(root, id)?;
    if active.is_some_and(|a| a == dir) {
        return Err(AppError::new(ErrorKind::Busy, "This track is being separated right now; stop it first."));
    }
    std::fs::remove_dir_all(&dir).map_err(|e| AppError::io("deleting the track's folder", e))
}

/// Delete one unfinished run (the library's bulk clean-up). A folder that has a result by now,
/// because the list on screen was older than the run, is a finished track and stays.
pub fn delete_unfinished(root: &Path, id: &str, active: Option<&Path>) -> Result<(), AppError> {
    if holds_result(&run_dir_of(root, id)?) {
        return Ok(());
    }
    delete(root, id, active)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESULT: &str = r#"{
      "schema_version": 1,
      "engine": {"name": "music-encoder-engine", "version": "0.4.0"},
      "input": {"path": "PATH"},
      "audio": {"sample_rate": 44100, "channels": 2, "sample_format": "float32", "duration_s": 183.5, "num_samples": 8092350},
      "separator": {"name": "bs_roformer_sw", "device": "cuda", "sources": ["vocals", "drums"]},
      "stems": [
        {"name": "vocals", "path": "stems/vocals.wav", "present": true, "energy_share": 0.6, "rms_dbfs": -20.0, "active_seconds": 100.0, "active_ranges": [[0.0, 100.0]]},
        {"name": "drums", "path": "stems/drums.wav", "present": true, "energy_share": 0.4, "rms_dbfs": -22.0, "active_seconds": 180.0, "active_ranges": [[0.0, 180.0]]}
      ],
      "description": {"duration_s": 183.5, "sample_rate": 44100, "tempo_bpm": 120.2, "beat_count": 360,
        "key": {"tonic": "A", "mode": "minor", "label": "A minor", "correlation": 0.7, "confidence": 0.3},
        "loudness_lufs": -11.8, "peak_dbfs": -0.3, "summary": "s"}
    }"#;

    fn finished_run(root: &Path, name: &str, input: &str, info: Option<&TrackInfo>) -> PathBuf {
        let dir = root.join(name);
        std::fs::create_dir_all(dir.join("stems")).unwrap();
        std::fs::write(dir.join("stems").join("vocals.wav"), vec![0u8; 1000]).unwrap();
        std::fs::write(dir.join("stems").join("drums.wav"), vec![0u8; 500]).unwrap();
        let json = RESULT.replace("PATH", &input.replace('\\', "\\\\"));
        std::fs::write(dir.join(RESULT_FILE), json).unwrap();
        if let Some(info) = info {
            write_track_info(&dir, info).unwrap();
        }
        dir
    }

    #[test]
    fn link_keys_ignore_spelling_and_tracking() {
        let yt = Some("youtube:dQw4w9WgXcQ".to_string());
        for url in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?v=dQw4w9WgXcQ&list=RD&t=12s",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=abc",
            "https://youtu.be/dQw4w9WgXcQ?si=xyz",
            "https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "youtu.be/dQw4w9WgXcQ",
        ] {
            assert_eq!(link_key(url), yt, "{url}");
        }
        assert_eq!(link_key("https://www.deezer.com/en/track/3135556"), Some("deezer:track:3135556".into()));
        assert_eq!(link_key("https://deezer.com/track/3135556?utm_source=x"), Some("deezer:track:3135556".into()));
        assert_eq!(
            link_key("https://soundcloud.com/naan-moons/rainy-day/?si=1&utm_medium=text"),
            Some("url:soundcloud.com/naan-moons/rainy-day".into())
        );
        assert_ne!(link_key("https://soundcloud.com/a/one"), link_key("https://soundcloud.com/a/two"));
        assert_eq!(link_key("not a link"), None);
    }

    #[test]
    fn lists_finished_runs_newest_first_and_unfinished_ones_apart() {
        let root = tempfile::tempdir().unwrap();
        let song = root.path().join("My Song.mp3");
        std::fs::write(&song, b"audio").unwrap();
        let file_info = track_info_for(song.to_str().unwrap(), false, None);
        finished_run(root.path(), "20261201-100000-My_Song", song.to_str().unwrap(), Some(&file_info));
        let link_info = TrackInfo {
            input: "https://www.youtube.com/watch?v=abcdefghijk".into(),
            is_link: true,
            title: Some("Sea Glass".into()),
            artist: Some("Paper Lanterns".into()),
            source_url: Some("https://www.deezer.com/track/1001".into()),
            site: Some("Deezer".into()),
            thumbnail_data: Some("data:image/jpeg;base64,AAAA".into()),
            file: None,
        };
        finished_run(root.path(), "20261203-100000-Sea_Glass", &link_info.input, Some(&link_info));
        // Stopped half way: no result.json.
        std::fs::create_dir_all(root.path().join("20261204-100000-half").join("stems")).unwrap();
        std::fs::write(root.path().join("20261204-100000-half").join("stems").join("x.wav"), vec![0u8; 300]).unwrap();
        // Not ours: never listed, never counted.
        std::fs::create_dir_all(root.path().join("notes")).unwrap();

        let lib = scan(root.path(), None);
        let ids: Vec<&str> = lib.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, ["20261203-100000-Sea_Glass", "20261201-100000-My_Song"]);
        let link = &lib.entries[0];
        assert_eq!((link.title.as_str(), link.artist.as_deref(), link.site.as_deref()), ("Sea Glass", Some("Paper Lanterns"), Some("Deezer")));
        assert_eq!(link.created_utc, "2026-12-03T10:00:00Z");
        assert_eq!((link.duration_s, link.tempo_bpm, link.key.as_deref()), (183.5, Some(120.2), Some("A minor")));
        assert_eq!((link.model.as_str(), link.parts.clone()), ("bs_roformer_sw", vec!["vocals".to_string(), "drums".to_string()]));
        assert!(link.bytes >= 1500, "{}", link.bytes);
        assert_eq!(lib.entries[1].title, "My Song");
        assert_eq!(lib.unfinished, vec![Unfinished { id: "20261204-100000-half".into(), bytes: 300 }]);
        assert_eq!(lib.total_bytes, lib.entries.iter().map(|e| e.bytes).sum::<u64>() + 300);

        // The run in progress is neither finished nor unfinished.
        let lib = scan(root.path(), Some(&root.path().join("20261204-100000-half")));
        assert!(lib.unfinished.is_empty());
    }

    #[test]
    fn a_finished_run_that_cannot_be_opened_is_damaged_not_unfinished() {
        let root = tempfile::tempdir().unwrap();
        let dir = finished_run(root.path(), "20261201-100000-x", r"C:\a\x.wav", None);
        std::fs::remove_file(dir.join("stems").join("drums.wav")).unwrap();
        let lib = scan(root.path(), None);
        assert!(lib.entries.is_empty());
        assert!(lib.unfinished.is_empty(), "a bulk clean-up must not reach it");
        assert_eq!(lib.damaged.len(), 1);
        assert_eq!((lib.damaged[0].id.as_str(), lib.total_bytes), ("20261201-100000-x", lib.damaged[0].bytes));

        std::fs::write(dir.join(RESULT_FILE), "{oops").unwrap();
        let lib = scan(root.path(), None);
        assert_eq!((lib.unfinished.len(), lib.damaged.len()), (0, 1));
    }

    #[test]
    fn the_bulk_clean_up_removes_only_runs_without_a_result() {
        let root = tempfile::tempdir().unwrap();
        let half = root.path().join("20261204-100000-half");
        std::fs::create_dir_all(half.join("stems")).unwrap();
        // Listed as unfinished, then finished (or damaged) before the clean-up reached it.
        let done = finished_run(root.path(), "20261201-100000-x", r"C:\a\x.wav", None);
        let broken = finished_run(root.path(), "20261202-100000-y", r"C:\a\y.wav", None);
        std::fs::write(broken.join(RESULT_FILE), "{oops").unwrap();
        for dir in [&half, &done, &broken] {
            delete_unfinished(root.path(), dir.file_name().unwrap().to_str().unwrap(), None).unwrap();
        }
        assert!(!half.exists() && done.exists() && broken.exists());
        // Asked for by name, a damaged track can still be deleted.
        delete(root.path(), "20261202-100000-y", None).unwrap();
        assert!(!broken.exists());
    }

    #[test]
    fn runs_from_before_the_library_are_listed_from_result_json() {
        let root = tempfile::tempdir().unwrap();
        finished_run(root.path(), "20261130-090000-old", r"C:\Music\Old Tune.flac", None);
        let dir = finished_run(root.path(), "20261130-100000-link", "https://soundcloud.com/a/b", None);
        let with_link = std::fs::read_to_string(dir.join(RESULT_FILE)).unwrap().replace(
            r#""input": {"path": "https://soundcloud.com/a/b"}"#,
            r#""input": {"path": "https://soundcloud.com/a/b", "link": {"url": "https://on.soundcloud.com/xyz", "title": "Rainy Day", "artist": "Naan Moons"}}"#,
        );
        std::fs::write(dir.join(RESULT_FILE), with_link).unwrap();
        let lib = scan(root.path(), None);
        assert_eq!(lib.entries[0].title, "Rainy Day");
        assert_eq!(lib.entries[0].artist.as_deref(), Some("Naan Moons"));
        assert!(lib.entries[0].is_link);
        assert_eq!(lib.entries[1].title, "Old Tune");
        assert!(!lib.entries[1].is_link);
        assert_eq!(find(root.path(), &["https://soundcloud.com/a/b/".into()]).unwrap().id, "20261130-100000-link");
    }

    #[test]
    fn finds_a_file_by_name_size_and_date_even_after_it_moved() {
        let root = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let song = elsewhere.path().join("Take Five.wav");
        std::fs::write(&song, b"some audio").unwrap();
        let info = track_info_for(song.to_str().unwrap(), false, None);
        finished_run(root.path(), "20261201-100000-Take_Five", song.to_str().unwrap(), Some(&info));
        assert_eq!(find(root.path(), &[song.to_string_lossy().into_owned()]).unwrap().id, "20261201-100000-Take_Five");

        let moved_dir = elsewhere.path().join("moved");
        std::fs::create_dir_all(&moved_dir).unwrap();
        let moved = moved_dir.join("Take Five.wav");
        std::fs::rename(&song, &moved).unwrap();
        assert!(find(root.path(), &[moved.to_string_lossy().into_owned()]).is_some());

        // Same length, name and modification time must still distinguish a replacement.
        let mut replacement = info.file.clone().unwrap();
        std::fs::write(&moved, b"more audio").unwrap();
        let current = file_identity(&moved).unwrap();
        replacement.modified_s = current.modified_s;
        assert_ne!(file_key(&replacement), file_key(&current));
        std::fs::write(&moved, b"other audio, longer").unwrap();
        assert!(find(root.path(), &[moved.to_string_lossy().into_owned()]).is_none());
        assert!(find(root.path(), &["C:/nowhere/missing.wav".into()]).is_none());
    }

    #[test]
    fn finds_a_link_by_what_was_fetched_or_what_was_looked_up_newest_first() {
        let root = tempfile::tempdir().unwrap();
        let info = TrackInfo {
            input: "https://www.youtube.com/watch?v=abcdefghijk".into(),
            is_link: true,
            source_url: Some("https://www.deezer.com/track/1001".into()),
            ..TrackInfo::default()
        };
        finished_run(root.path(), "20261201-100000-a", &info.input, Some(&info));
        finished_run(root.path(), "20261202-100000-b", &info.input, Some(&info));
        assert_eq!(find(root.path(), &["https://youtu.be/abcdefghijk".into()]).unwrap().id, "20261202-100000-b");
        assert_eq!(find(root.path(), &["https://www.deezer.com/fr/track/1001".into()]).unwrap().id, "20261202-100000-b");
        assert!(find(root.path(), &["https://www.deezer.com/track/1002".into()]).is_none());
    }

    #[test]
    fn track_info_keeps_only_safe_pictures_and_a_different_source() {
        let meta = RunMeta {
            title: Some("  Sea Glass ".into()),
            artist: Some("".into()),
            source_url: Some("https://x.com/a".into()),
            site: Some("YouTube".into()),
            thumbnail_data: Some("https://evil.example/pixel.png".into()),
        };
        let info = track_info_for("https://x.com/a", true, Some(meta));
        assert_eq!(info.title.as_deref(), Some("Sea Glass"));
        assert_eq!(info.artist, None);
        assert_eq!(info.source_url, None, "the same as the input");
        assert_eq!(info.thumbnail_data, None, "only data:image/ pictures are kept");
        let big = format!("data:image/jpeg;base64,{}", "A".repeat(MAX_THUMBNAIL_CHARS));
        let info = track_info_for("https://x.com/a", true, Some(RunMeta { thumbnail_data: Some(big), ..RunMeta::default() }));
        assert_eq!(info.thumbnail_data, None);
    }

    #[test]
    fn opens_and_deletes_only_run_folders_inside_the_library() {
        let root = tempfile::tempdir().unwrap();
        let dir = finished_run(root.path(), "20261201-100000-a", r"C:\a.wav", None);
        let (opened, result) = open(root.path(), "20261201-100000-a").unwrap();
        assert_eq!(opened, dir);
        assert!(Path::new(&result.stems[0].path).is_absolute());

        for bad in ["..", "notes", "20261201-100000-a/../..", r"..\20261201-100000-a", "20261201-100000-missing"] {
            assert_eq!(delete(root.path(), bad, None).unwrap_err().kind, ErrorKind::InvalidInput, "{bad}");
        }
        assert_eq!(delete(root.path(), "20261201-100000-a", Some(&dir)).unwrap_err().kind, ErrorKind::Busy);
        assert!(dir.exists());
        delete(root.path(), "20261201-100000-a", None).unwrap();
        assert!(!dir.exists());
        assert!(scan(root.path(), None).entries.is_empty());
    }
}
