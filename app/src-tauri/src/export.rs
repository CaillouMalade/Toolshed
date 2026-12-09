//! Writing exports to disk.
//!
//! The mix is rendered in the webview (src/mixer/exportMix.ts) and arrives here
//! as raw WAV bytes in chunks. They are appended to `<destination>.part`, which
//! is renamed to the destination only when the export finishes, so a failed or
//! cancelled export never leaves a truncated WAV behind and never damages a
//! file that was already there.
//!
//! Stems are exported by copying the engine's own files: no audio goes through
//! the webview, and the copies are bit-for-bit what the separator wrote.
//!
//! The webview never chooses where a file goes: the destination comes from the
//! native save/folder dialog opened by the Rust side (src/lib.rs), or from the
//! `MUSIC_ENCODER_EXPORT_DIR` environment variable used by automated checks.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use crate::error::{AppError, ErrorKind};

/// If set, exports go to this folder without a dialog (automation and tests).
pub const ENV_EXPORT_DIR: &str = "MUSIC_ENCODER_EXPORT_DIR";

/// One export in progress. Only one exists at a time.
#[derive(Debug)]
pub struct ActiveExport {
    writer: BufWriter<File>,
    part: PathBuf,
    dest: PathBuf,
    written: u64,
}

impl ActiveExport {
    /// Start writing towards `dest` (the temporary file is `dest` + `.part`).
    pub fn begin(dest: PathBuf) -> Result<Self, AppError> {
        let part = part_path(&dest);
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() && !parent.is_dir() {
                return Err(AppError::new(ErrorKind::Io, format!("The folder does not exist: {}", parent.display())));
            }
        }
        let file = File::create(&part).map_err(|e| AppError::io(&format!("creating {}", part.display()), e))?;
        Ok(Self { writer: BufWriter::with_capacity(1 << 20, file), part, dest, written: 0 })
    }

    pub fn dest(&self) -> &Path {
        &self.dest
    }

    /// Append bytes; returns the total written so far.
    pub fn write(&mut self, bytes: &[u8]) -> Result<u64, AppError> {
        self.writer.write_all(bytes).map_err(|e| AppError::io("writing the export", e))?;
        self.written += bytes.len() as u64;
        Ok(self.written)
    }

    /// Flush and move the finished file into place. Returns (path, bytes written).
    pub fn finish(self) -> Result<(PathBuf, u64), AppError> {
        let Self { writer, part, dest, written } = self;
        let result = (|| {
            let file = writer.into_inner().map_err(|e| AppError::io("writing the export", e.into_error()))?;
            file.sync_all().map_err(|e| AppError::io("writing the export", e))?;
            drop(file);
            if written == 0 {
                return Err(AppError::new(ErrorKind::InvalidInput, "Nothing was written: the export is empty."));
            }
            // Replaces an existing file: the save dialog already asked the user about that.
            std::fs::rename(&part, &dest).map_err(|e| AppError::io(&format!("saving {}", dest.display()), e))
        })();
        match result {
            Ok(()) => Ok((dest, written)),
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                Err(e)
            }
        }
    }

    /// Give up: delete the temporary file, leave the destination untouched.
    pub fn abort(self) {
        let Self { writer, part, .. } = self;
        drop(writer);
        let _ = std::fs::remove_file(part);
    }
}

fn part_path(dest: &Path) -> PathBuf {
    let mut name = dest.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".part");
    dest.with_file_name(name)
}

/// A file name that is safe on Windows, macOS and Linux and ends in `.wav`.
/// Folders in `name` are dropped: only the last path component is used.
pub fn safe_wav_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let stem = last.strip_suffix(".wav").or_else(|| last.strip_suffix(".WAV")).unwrap_or(last);
    let cleaned: String = stem
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { c })
        .take(120)
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3"];
    let base = if cleaned.is_empty() || reserved.iter().any(|r| r.eq_ignore_ascii_case(&cleaned)) {
        "export".to_string()
    } else {
        cleaned
    };
    format!("{base}.wav")
}

/// `dir/name.wav`, or `dir/name (2).wav`, `(3)`... if that exists: never overwrite silently.
pub fn unique_path(dir: &Path, file_name: &str) -> PathBuf {
    let first = dir.join(file_name);
    if !first.exists() && !part_path(&first).exists() {
        return first;
    }
    let (stem, ext) = match file_name.rsplit_once('.') {
        Some((s, e)) => (s, format!(".{e}")),
        None => (file_name, String::new()),
    };
    let mut n = 2;
    loop {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        if !candidate.exists() && !part_path(&candidate).exists() {
            return candidate;
        }
        n += 1;
    }
}

/// Make sure a path picked in a save dialog ends in `.wav`.
pub fn with_wav_extension(path: PathBuf) -> PathBuf {
    let is_wav = path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("wav")).unwrap_or(false);
    if is_wav {
        return path;
    }
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_else(|| "export".into());
    name.push(".wav");
    path.with_file_name(name)
}

/// Copy stem files into `folder` as `<base>-<stem name>.wav`. Existing files
/// are never overwritten (a numbered name is used instead). If one copy fails,
/// the copies already made by this call are removed and the error is returned.
/// A FLAC part (storage prototype) is decoded and written as 32-bit float WAV at the track's
/// level, so the export is the same WAV as before whatever the run keeps on disk.
pub fn copy_stems(sources: &[(String, PathBuf)], folder: &Path, base: &str) -> Result<Vec<PathBuf>, AppError> {
    if sources.is_empty() {
        return Err(AppError::new(ErrorKind::InvalidInput, "No part was selected for export."));
    }
    if !folder.is_dir() {
        return Err(AppError::new(ErrorKind::Io, format!("The folder does not exist: {}", folder.display())));
    }
    let mut written: Vec<PathBuf> = Vec::with_capacity(sources.len());
    for (name, source) in sources {
        let dest = unique_path(folder, &safe_wav_name(&format!("{base}-{name}")));
        if let Err(e) = copy_as_wav(source, &dest) {
            let _ = std::fs::remove_file(&dest);
            for done in &written {
                let _ = std::fs::remove_file(done);
            }
            return Err(AppError::io(&format!("copying the {name} part to {}", dest.display()), e));
        }
        written.push(dest);
    }
    Ok(written)
}

/// A float WAV part is copied bit for bit; a FLAC part is decoded, its gain undone, and written
/// as 32-bit float WAV.
fn copy_as_wav(source: &Path, dest: &Path) -> std::io::Result<()> {
    let flac = source.extension().is_some_and(|e| e.eq_ignore_ascii_case("flac"));
    if !flac {
        return std::fs::copy(source, dest).map(|_| ());
    }
    let bytes = std::fs::read(source)?;
    let mut pcm = toolshed_pcm::parse_audio(&bytes).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    toolshed_pcm::scale(&mut pcm, 1.0 / crate::contract::stored_gain(source));
    std::fs::write(dest, toolshed_pcm::float_wav(&pcm))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_to_a_part_file_and_renames_on_finish() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("mix.wav");
        let mut ex = ActiveExport::begin(dest.clone()).unwrap();
        assert!(dir.path().join("mix.wav.part").is_file());
        assert!(!dest.exists(), "nothing at the destination until the export finishes");
        assert_eq!(ex.write(b"RIFF").unwrap(), 4);
        assert_eq!(ex.write(b"WAVEdata").unwrap(), 12);
        let (path, bytes) = ex.finish().unwrap();
        assert_eq!((path.as_path(), bytes), (dest.as_path(), 12));
        assert_eq!(std::fs::read(&dest).unwrap(), b"RIFFWAVEdata");
        assert!(!dir.path().join("mix.wav.part").exists());
    }

    #[test]
    fn abort_and_empty_exports_leave_an_existing_file_alone() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("mix.wav");
        std::fs::write(&dest, b"old").unwrap();

        let mut ex = ActiveExport::begin(dest.clone()).unwrap();
        ex.write(b"half").unwrap();
        ex.abort();
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        assert!(!dir.path().join("mix.wav.part").exists());

        let err = ActiveExport::begin(dest.clone()).unwrap().finish().unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert_eq!(std::fs::read(&dest).unwrap(), b"old");
        assert!(!dir.path().join("mix.wav.part").exists());

        // A finished export does replace it (the save dialog asked first).
        let mut ex = ActiveExport::begin(dest.clone()).unwrap();
        ex.write(b"new").unwrap();
        ex.finish().unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"new");
    }

    #[test]
    fn begin_fails_cleanly_when_the_folder_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let err = ActiveExport::begin(dir.path().join("nope").join("mix.wav")).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Io);
    }

    #[test]
    fn makes_safe_wav_names() {
        assert_eq!(safe_wav_name("My Song (live)-mix.wav"), "My Song (live)-mix.wav");
        assert_eq!(safe_wav_name("song-mix-0.75x.wav"), "song-mix-0.75x.wav");
        assert_eq!(safe_wav_name(r"..\..\evil.wav"), "evil.wav");
        assert_eq!(safe_wav_name("/etc/passwd"), "passwd.wav");
        assert_eq!(safe_wav_name(r#"a<b>c:d"e|f?g*h"#), "a_b_c_d_e_f_g_h.wav");
        assert_eq!(safe_wav_name(""), "export.wav");
        assert_eq!(safe_wav_name("nul.wav"), "export.wav");
        assert_eq!(safe_wav_name("trailing dots..."), "trailing dots.wav");
    }

    #[test]
    fn unique_paths_never_reuse_an_existing_name() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(unique_path(dir.path(), "a.wav"), dir.path().join("a.wav"));
        std::fs::write(dir.path().join("a.wav"), b"x").unwrap();
        assert_eq!(unique_path(dir.path(), "a.wav"), dir.path().join("a (2).wav"));
        std::fs::write(dir.path().join("a (2).wav"), b"x").unwrap();
        std::fs::write(dir.path().join("a (3).wav.part"), b"x").unwrap(); // an export in progress holds its name
        assert_eq!(unique_path(dir.path(), "a.wav"), dir.path().join("a (4).wav"));
    }

    #[test]
    fn adds_the_wav_extension_only_when_missing() {
        assert_eq!(with_wav_extension(PathBuf::from("mix")), PathBuf::from("mix.wav"));
        assert_eq!(with_wav_extension(PathBuf::from("mix.WAV")), PathBuf::from("mix.WAV"));
        assert_eq!(with_wav_extension(PathBuf::from("mix.v2")), PathBuf::from("mix.v2.wav"));
    }

    #[test]
    fn copies_stems_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let run = dir.path().join("run");
        let out = dir.path().join("out");
        std::fs::create_dir_all(&run).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(run.join("drums.wav"), b"DRUMS").unwrap();
        std::fs::write(run.join("bass.wav"), b"BASS").unwrap();
        std::fs::write(out.join("song-drums.wav"), b"mine").unwrap();

        let sources = vec![("drums".to_string(), run.join("drums.wav")), ("bass".to_string(), run.join("bass.wav"))];
        let files = copy_stems(&sources, &out, "song").unwrap();
        assert_eq!(files, vec![out.join("song-drums (2).wav"), out.join("song-bass.wav")]);
        assert_eq!(std::fs::read(out.join("song-drums.wav")).unwrap(), b"mine", "existing file untouched");
        assert_eq!(std::fs::read(&files[0]).unwrap(), b"DRUMS");
        assert_eq!(std::fs::read(&files[1]).unwrap(), b"BASS");
    }

    #[test]
    fn a_flac_part_is_exported_as_float_wav_at_the_tracks_level() {
        use flacenc::bitsink::ByteSink;
        use flacenc::component::BitRepr;
        use flacenc::error::Verify;
        let dir = tempfile::tempdir().unwrap();
        let run = dir.path().join("run");
        let out = dir.path().join("out");
        std::fs::create_dir_all(run.join("stems")).unwrap();
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(run.join("result.json"), r#"{"separator": {"stem_gain": 0.5, "format": "flac"}}"#).unwrap();
        let samples: Vec<i32> = (0..2 * 5000).map(|i| ((i as f32 * 0.01).sin() * 16000.0) as i32).collect();
        let config = flacenc::config::Encoder::default().into_verified().unwrap();
        let source = flacenc::source::MemSource::from_samples(&samples, 2, 16, 44_100);
        let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size).unwrap();
        let mut sink = ByteSink::new();
        stream.write(&mut sink).unwrap();
        let mut bytes = sink.into_inner();
        let (min, max) = bytes[8..12].split_at_mut(2);
        min.copy_from_slice(max);
        std::fs::write(run.join("stems").join("bass.flac"), bytes).unwrap();
        let files = copy_stems(&[("bass".to_string(), run.join("stems").join("bass.flac"))], &out, "song").unwrap();
        assert_eq!(files, vec![out.join("song-bass.wav")]);
        let pcm = toolshed_pcm::parse_wav(&std::fs::read(&files[0]).unwrap()).unwrap();
        assert_eq!((pcm.sample_rate, pcm.channels.len(), pcm.frames()), (44_100, 2, 5000));
        for (i, v) in pcm.channels[0].iter().enumerate() {
            assert_eq!(*v, samples[2 * i] as f32 / 32768.0 / 0.5, "sample {i}");
        }
    }

    #[test]
    fn a_failed_stem_copy_removes_the_copies_it_made() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("out");
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(dir.path().join("drums.wav"), b"DRUMS").unwrap();
        let sources = vec![
            ("drums".to_string(), dir.path().join("drums.wav")),
            ("bass".to_string(), dir.path().join("missing.wav")),
        ];
        let err = copy_stems(&sources, &out, "song").unwrap_err();
        assert_eq!(err.kind, ErrorKind::Io);
        assert_eq!(std::fs::read_dir(&out).unwrap().count(), 0);
        assert_eq!(copy_stems(&[], &out, "song").unwrap_err().kind, ErrorKind::InvalidInput);
    }
}
