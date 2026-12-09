//! One track from a file to a finished run folder, in the desktop engine's layout
//! (engine/CONTRACT.md): `result.json` and `stems/<part>.flac`, so the app's library and
//! contract code read it unchanged.
//!
//! Stages and their share of the progress bar follow the contract: decode 0 to 5, load_model
//! 5 to 10, separate 10 to 85, write 85 to 90, describe 90 to 99, done at 100.
//!
//! The track's description (tempo, beats, meter, key, loudness, each part's activity) is the
//! desktop engine's own `describe`, which the phone runs in Python (`Describe`); without it the
//! run keeps the levels measured here and says nothing of tempo or key.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde_json::{json, Value};

use crate::activity::{stem_activity, HopEnergy};
use crate::chunks::{self, Hooks};
use crate::decode::{decode_file, RATE};
use crate::flac::{to_i16, write_flac_blocks};
use crate::model::WindowModel;
use crate::{Event, SepError};

pub const ENGINE_NAME: &str = "toolshed-sep";
pub const RESULT_FILE: &str = "result.json";
pub const WORK_DIR: &str = "work";
/// The decoded original, next to the parts (the desktop's `mix.wav`): A/B, and what the
/// analyses that need the whole track read.
pub const MIX_FILE: &str = "mix.flac";
/// The raw mix in the work folder, beside the raw parts, for `Describe`.
pub const RAW_MIX: &str = "mix";
/// Peak the 16-bit parts are scaled to when a part would clip; the result says by how much.
const HEADROOM: f32 = 0.999;

/// The desktop's `describe(mix, sr, stems)` on the work folder's raw files (interleaved
/// little-endian f32 stereo at 44.1 kHz: `RAW_MIX` and each part), answering
/// `{"description": {...}, "stems": [...]}` as the engine's result.json holds them, or None
/// when it could not run (the caller says why in the activity log).
pub type Describe<'a> = &'a dyn Fn(&Path, &[String]) -> Option<Value>;

/// What the run reports about the model that ran (`separator` in result.json).
pub struct ModelReport {
    pub name: String,
    pub runtime: String,
    pub threads: usize,
    pub first_download: bool,
}

fn clock(seconds: f64) -> String {
    let s = seconds.round() as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

fn summary(duration: f64, names: &[String], acts: &[crate::activity::Activity]) -> String {
    let mut text = format!("{} long.", clock(duration));
    let mut present: Vec<usize> = (0..names.len()).filter(|&i| acts[i].present).collect();
    present.sort_by(|&a, &b| acts[b].energy_share.total_cmp(&acts[a].energy_share));
    let where_ = |i: usize| {
        let a = &acts[i];
        if a.active_seconds >= 0.9 * duration {
            "throughout".to_string()
        } else if a.active_ranges.len() == 1 {
            format!("{} to {}", clock(a.active_ranges[0][0]), clock(a.active_ranges[0][1]))
        } else {
            format!("in {} sections from {}", a.active_ranges.len(), clock(a.active_ranges[0][0]))
        }
    };
    if present.is_empty() {
        text.push_str(" No separated part is clearly audible.");
    } else {
        let items: Vec<String> = present
            .iter()
            .map(|&i| format!("{} ({}% of the energy, {})", names[i], (100.0 * acts[i].energy_share).round(), where_(i)))
            .collect();
        text.push_str(&format!(" Parts detected: {}.", items.join("; ")));
    }
    let absent: Vec<&str> = (0..names.len()).filter(|&i| !acts[i].present).map(|i| names[i].as_str()).collect();
    if !absent.is_empty() {
        text.push_str(&format!(" Not detected: {}.", absent.join(", ")));
    }
    text
}

/// Bytes free to this app where `dir` is, when the system says (statvfs; not on Windows, where
/// the laptop's tests run).
#[cfg(unix)]
pub fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: statvfs fills the zeroed struct it is given; the path is a valid C string.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut st) } != 0 {
        return None;
    }
    Some((st.f_bavail as u64).saturating_mul(st.f_frsize as u64))
}

#[cfg(not(unix))]
pub fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

/// What a run of `frames` stereo frames and `parts` parts writes at its fullest, just before the
/// work folder goes: each part and the mix as raw float (8 bytes a frame), and the 16-bit FLAC
/// parts and mix (4 bytes a frame before compression, which takes a part to a third or less:
/// counted as half).
pub fn space_needed(frames: u64, parts: u64) -> u64 {
    let raw = 8 * frames * (parts + 1);
    let flac = 4 * frames * (parts + 1) / 2;
    raw + flac
}

/// Fail at the start, not minutes in, when the phone has too little room for this run. A run
/// carried on from its checkpoint counts what its work folder already holds.
fn check_space(run_dir: &Path, work: &Path, frames: u64, parts: u64) -> Result<(), SepError> {
    let Some(free) = free_bytes(run_dir) else { return Ok(()) };
    let held: u64 = fs::read_dir(work)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum();
    let margin = 64 << 20;
    let needed = space_needed(frames, parts).saturating_sub(held) + margin;
    if free < needed {
        let mb = |b: u64| (b as f64 / 1e6).round();
        return Err(SepError::io(format!(
            "there is not enough free space: this song needs about {} MB while it is separated, and the phone has {} MB free",
            mb(needed),
            mb(free)
        )));
    }
    Ok(())
}

fn snr_db(signal: f64, noise: f64) -> f64 {
    if noise <= 0.0 {
        return 200.0;
    }
    10.0 * (signal.max(1e-30) / noise).log10()
}

/// Separate `input` into `run_dir`. A `work` folder there with a checkpoint is carried on
/// from. `load` builds the model once the track is decoded (its time is the load stage).
pub fn process(
    input: &Path,
    display_input: &str,
    run_dir: &Path,
    load: &mut dyn FnMut() -> Result<(Box<dyn WindowModel>, ModelReport), SepError>,
    hooks: &Hooks<'_>,
    describe: Option<Describe<'_>>,
    emit: &dyn Fn(Event),
) -> Result<PathBuf, SepError> {
    let t0 = Instant::now();
    emit(Event::progress("start", 0.0, &format!("Processing {display_input}")));
    emit(Event::progress("decode", 0.0, "Reading the file"));
    let mut decoded = decode_file(input)?;
    let length = decoded.left.len();
    let duration = length as f64 / RATE as f64;
    if duration < 1.0 {
        return Err(SepError::input("the track is shorter than a second"));
    }
    let decode_s = t0.elapsed().as_secs_f64();
    let mut ev = Event::progress("decode", 5.0, &format!("Decoded {duration:.1} s of audio"));
    ev.duration_s = Some(duration);
    emit(ev);

    let t1 = Instant::now();
    emit(Event::progress("load_model", 5.0, "Loading the model"));
    let (mut model, report) = load()?;
    let names: Vec<String> = model.sources().to_vec();
    let load_s = t1.elapsed().as_secs_f64();
    emit(Event::progress("load_model", 10.0, &format!("{} ready", report.name)));

    let t2 = Instant::now();
    let work = run_dir.join(WORK_DIR);
    check_space(run_dir, &work, length as u64, names.len() as u64)?;
    let progress = |done: usize, all: usize| {
        (hooks.progress)(done, all);
        emit(Event::progress("separate", 10.0 + 75.0 * done as f64 / all as f64, &format!("Separating (cpu): chunk {done}/{all}")));
    };
    let inner = Hooks { progress: &progress, cancel: hooks.cancel, pace: hooks.pace };
    chunks::separate_to_raw(model.as_mut(), &decoded.left, &decoded.right, &work, &inner)?;
    drop(model); // the network's memory goes before the parts are written
    let separate_s = t2.elapsed().as_secs_f64();

    // Write: the gain that keeps every part under full scale, then each part to 16-bit FLAC,
    // measured on the way, and the sum of the written parts against the mix.
    let t3 = Instant::now();
    emit(Event::progress("separate", 85.0, "Separation finished"));
    let io = |what: &str, e: std::io::Error| SepError::io(format!("{what}: {e}"));
    let mut peak = 0.0f32;
    for name in &names {
        let mut f = fs::File::open(chunks::raw_path(&work, name)).map_err(|e| io("reading a part", e))?;
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf).map_err(|e| io("reading a part", e))?;
            if n == 0 {
                break;
            }
            for b in buf[..n].chunks_exact(4) {
                peak = peak.max(f32::from_le_bytes([b[0], b[1], b[2], b[3]]).abs());
            }
        }
    }
    // The mix shares the parts' gain, so A/B between them stays level.
    let peak_mix = decoded.left.iter().chain(&decoded.right).fold(0.0f32, |m, v| m.max(v.abs()));
    let peak = peak.max(peak_mix);
    let gain = if peak > HEADROOM { HEADROOM / peak } else { 1.0 };
    let stems_dir = run_dir.join("stems");
    fs::create_dir_all(&stems_dir).map_err(|e| io("creating the parts folder", e))?;
    // Each part is read from its raw file as it is encoded, a block at a time: only the sum of
    // the parts (for the check against the mix) and the mix itself are whole in memory.
    let mut sum = vec![0.0f32; 2 * length];
    let mut energies = Vec::new();
    for (k, name) in names.iter().enumerate() {
        let file = fs::File::open(chunks::raw_path(&work, name)).map_err(|e| io("reading a part", e))?;
        let mut reader = std::io::BufReader::with_capacity(1 << 20, file);
        let mut e = HopEnergy::new(RATE);
        let (mut bytes, mut pl, mut pr) = (Vec::new(), Vec::new(), Vec::new());
        let mut at = 0usize; // interleaved samples so far
        write_flac_blocks(&stems_dir.join(format!("{name}.flac")), RATE, &mut |frames: usize, out: &mut Vec<i32>| {
            bytes.resize(8 * frames.min(length - at / 2), 0);
            reader.read_exact(&mut bytes).map_err(|e| io("reading a part", e))?;
            pl.clear();
            pr.clear();
            for (j, b) in bytes.chunks_exact(4).enumerate() {
                let q = to_i16(f32::from_le_bytes([b[0], b[1], b[2], b[3]]) * gain);
                out.push(q);
                let v = q as f32 / 32768.0 / gain; // what playback hears, at the track's level
                sum[at + j] += v;
                if j % 2 == 0 { pl.push(v) } else { pr.push(v) }
            }
            at += bytes.len() / 4;
            e.push(&pl, &pr);
            Ok(())
        })?;
        energies.push(e);
        emit(Event::progress("write", 85.0 + 5.0 * (k + 1) as f64 / (names.len() + 1) as f64, &format!("Wrote stems/{name}.flac")));
    }
    let mut at = 0usize; // frames so far
    write_flac_blocks(&run_dir.join(MIX_FILE), RATE, &mut |frames: usize, out: &mut Vec<i32>| {
        let end = (at + frames).min(length);
        for (l, r) in decoded.left[at..end].iter().zip(&decoded.right[at..end]) {
            out.push(to_i16(l * gain));
            out.push(to_i16(r * gain));
        }
        at = end;
        Ok(())
    })?;
    emit(Event::progress("write", 90.0, &format!("Wrote {MIX_FILE}")));
    let (mut sig, mut noise) = (0.0f64, 0.0f64);
    for i in 0..length {
        for (c, m) in [decoded.left[i], decoded.right[i]].into_iter().enumerate() {
            sig += (m as f64).powi(2);
            noise += (m as f64 - sum[2 * i + c] as f64).powi(2);
        }
    }
    drop(sum);
    let sum_vs_mix_db = snr_db(sig, noise);
    let mut mix_energy = HopEnergy::new(RATE);
    mix_energy.push(&decoded.left, &decoded.right);
    let acts = stem_activity(&mix_energy, &energies, 2 * length, duration);
    let write_s = t3.elapsed().as_secs_f64();

    // Describe: the desktop's analysis on the unquantised parts and mix, as the desktop has them.
    let t4 = Instant::now();
    let described = match describe {
        Some(describe) => {
            emit(Event::progress("describe", 90.0, "Measuring tempo, key, loudness and parts"));
            let what = "writing the mix for the description";
            let file = fs::File::create(chunks::raw_path(&work, RAW_MIX)).map_err(|e| io(what, e))?;
            let mut raw = std::io::BufWriter::with_capacity(1 << 20, file);
            for (l, r) in decoded.left.iter().zip(&decoded.right) {
                raw.write_all(&l.to_le_bytes()).and_then(|_| raw.write_all(&r.to_le_bytes())).map_err(|e| io(what, e))?;
            }
            raw.flush().map_err(|e| io(what, e))?;
            drop(raw);
            // The description reads the mix from that file: its copy here goes first.
            decoded.left = Vec::new();
            decoded.right = Vec::new();
            describe(&work, &names).filter(|v| v["description"].is_object() && v["stems"].as_array().is_some_and(|s| s.len() == names.len()))
        }
        None => None,
    };
    let describe_s = t4.elapsed().as_secs_f64();
    // Cancel pressed while the track was described: stopped, as on the desktop, not a track
    // without tempo and key.
    if hooks.cancel.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(SepError::cancelled());
    }
    let total_s = t0.elapsed().as_secs_f64();

    let r2 = |v: f64| (v * 100.0).round() / 100.0;
    let (stems, description): (Vec<Value>, Value) = match &described {
        Some(v) => {
            let stems = v["stems"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| {
                    let n = s["name"].as_str().unwrap_or_default();
                    json!({"name": n, "path": format!("stems/{n}.flac"), "present": s["present"], "energy_share": s["energy_share"],
                           "rms_dbfs": s["rms_dbfs"], "active_seconds": s["active_seconds"], "active_ranges": s["active_ranges"]})
                })
                .collect();
            (stems, v["description"].clone())
        }
        None => {
            let stems = names
                .iter()
                .zip(&acts)
                .map(|(n, a)| {
                    json!({"name": n, "path": format!("stems/{n}.flac"), "present": a.present, "energy_share": a.energy_share,
                           "rms_dbfs": a.rms_dbfs, "active_seconds": a.active_seconds, "active_ranges": a.active_ranges})
                })
                .collect();
            let description = json!({"duration_s": r2(duration), "sample_rate": RATE, "tempo_bpm": null, "beat_count": 0, "key": null,
                                     "loudness_lufs": null, "peak_dbfs": (20.0 * (peak_mix.max(1e-6) as f64).log10() * 10.0).round() / 10.0,
                                     "summary": summary(duration, &names, &acts)});
            (stems, description)
        }
    };
    let result = json!({
        "schema_version": 1,
        "engine": {"name": ENGINE_NAME, "version": env!("CARGO_PKG_VERSION")},
        "input": {"path": display_input, "container": decoded.container, "audio_codec": decoded.codec,
                  "original_sample_rate": decoded.original_rate, "original_channels": decoded.original_channels},
        "audio": {"sample_rate": RATE, "channels": 2, "sample_format": "int16", "duration_s": r2(duration), "num_samples": length},
        "mix": {"path": MIX_FILE},
        "separator": {"name": report.name, "device": "cpu", "sources": names, "segment_s": 7.8, "overlap": chunks::OVERLAP,
                      "batch_size": 1, "shifts": 0, "precision": "fp32", "runtime": report.runtime, "threads": report.threads,
                      "first_download": report.first_download, "stem_gain": gain, "format": "flac"},
        "stems": stems,
        "description": description,
        "timings": {"decode_s": r2(decode_s), "load_model_s": r2(load_s), "separate_s": r2(separate_s),
                    "write_s": r2(write_s), "describe_s": r2(describe_s), "total_s": r2(total_s)},
        "resources": {"peak_vram_mb": null},
        "checks": {"sum_vs_mix_db": (sum_vs_mix_db * 10.0).round() / 10.0},
    });
    let result_path = run_dir.join(RESULT_FILE);
    let tmp = run_dir.join("result.json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(&result).unwrap()).map_err(|e| io("writing result.json", e))?;
    fs::rename(&tmp, &result_path).map_err(|e| io("writing result.json", e))?;
    let _ = fs::remove_dir_all(&work);
    if described.is_some() {
        emit(Event::progress("describe", 99.0, "Description ready"));
    }
    let mut done = Event::progress("done", 100.0, &format!("Finished in {:.1} s", total_s));
    done.event = "done";
    done.result_path = Some(result_path.to_string_lossy().into_owned());
    emit(done);
    Ok(result_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chunks::tests::Shares;
    use crate::decode::write_wav_f32;
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    #[test]
    fn cancel_during_the_description_stops_the_run() {
        let dir = tempfile::tempdir().unwrap();
        let n = 44_100 * 3;
        let l: Vec<f32> = (0..n).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
        let input = dir.path().join("in.wav");
        write_wav_f32(&input, &l, &l).unwrap();
        let run = dir.path().join("run");
        let cancel = AtomicBool::new(false);
        let hooks = Hooks { progress: &|_, _| {}, cancel: &cancel, pace: &|| {} };
        let names: Vec<String> = ["drums", "bass"].iter().map(|s| s.to_string()).collect();
        let mut load = || {
            let model: Box<dyn WindowModel> = Box::new(Shares { names: names.clone(), segment: 44_100 * 2, calls: 0 });
            Ok((model, ModelReport { name: "test".into(), runtime: "none".into(), threads: 1, first_download: false }))
        };
        // The description sees the cancel (as the phone's does) and answers nothing.
        let describe = |_: &Path, _: &[String]| {
            cancel.store(true, std::sync::atomic::Ordering::SeqCst);
            None
        };
        let err = process(&input, "in.wav", &run, &mut load, &hooks, Some(&describe), &|_| {}).unwrap_err();
        assert_eq!(err.kind, "cancelled");
        assert!(!run.join(RESULT_FILE).exists());
    }

    #[test]
    fn the_space_a_run_needs_grows_with_the_song() {
        // A 4-minute song in six parts: about 770 MB at its fullest (the hint on the phone says 800).
        let four_minutes = space_needed(44_100 * 240, 6);
        assert!((700_000_000..850_000_000).contains(&four_minutes), "{four_minutes}");
        assert_eq!(space_needed(44_100 * 480, 6), 2 * four_minutes);
    }

    #[test]
    fn a_generated_track_becomes_a_run_folder_the_contract_accepts() {
        let dir = tempfile::tempdir().unwrap();
        let n = 44_100 * 6;
        let l: Vec<f32> = (0..n).map(|i| (i as f32 * 0.0627).sin() * 0.6).collect();
        let r: Vec<f32> = (0..n).map(|i| (i as f32 * 0.031).sin() * 0.5).collect();
        let input = dir.path().join("in.wav");
        write_wav_f32(&input, &l, &r).unwrap();
        let run = dir.path().join("run");
        let events = Mutex::new(Vec::new());
        let cancel = AtomicBool::new(false);
        let hooks = Hooks { progress: &|_, _| {}, cancel: &cancel, pace: &|| {} };
        let names: Vec<String> = ["drums", "bass", "other"].iter().map(|s| s.to_string()).collect();
        let mut load = || {
            let model: Box<dyn WindowModel> = Box::new(Shares { names: names.clone(), segment: 44_100 * 2, calls: 0 });
            Ok((model, ModelReport { name: "test".into(), runtime: "none".into(), threads: 1, first_download: false }))
        };
        let seen = Mutex::new(Vec::new());
        let describe = |work: &Path, names: &[String]| {
            // What the phone's Python is handed: the raw mix and parts, still there.
            let mix = fs::read(chunks::raw_path(work, RAW_MIX)).unwrap();
            assert_eq!(mix.len(), 8 * n);
            assert!(names.iter().all(|p| chunks::raw_path(work, p).is_file()));
            seen.lock().unwrap().push(f32::from_le_bytes([mix[4], mix[5], mix[6], mix[7]]));
            let stems: Vec<Value> = names.iter().map(|p| json!({"name": p, "present": true, "energy_share": 0.3, "rms_dbfs": -20.0,
                                                                "active_seconds": 6.0, "active_ranges": [[0.0, 6.0]]})).collect();
            Some(json!({"description": {"duration_s": 6.0, "sample_rate": 44100, "tempo_bpm": 120.0, "beat_count": 12,
                                        "beats": [0.5, 1.0], "key": {"tonic": "A", "mode": "minor"}, "summary": "s"},
                        "stems": stems}))
        };
        let path = process(&input, "in.wav", &run, &mut load, &hooks, Some(&describe), &|e| events.lock().unwrap().push(e)).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["stems"].as_array().unwrap().len(), 3);
        assert!(run.join("stems/drums.flac").is_file());
        assert!(run.join(MIX_FILE).is_file());
        assert_eq!(v["mix"]["path"], MIX_FILE);
        assert_eq!(seen.lock().unwrap()[0], r[0]);
        assert_eq!(v["description"]["tempo_bpm"], 120.0);
        assert_eq!(v["stems"][1]["path"], "stems/bass.flac");
        assert!(!run.join(WORK_DIR).exists());
        // 16-bit parts of a 0.6-peak mix: the sum is within quantisation noise of the mix.
        let db = v["checks"]["sum_vs_mix_db"].as_f64().unwrap();
        assert!(db > 70.0, "sum vs mix {db} dB");
        let ev = events.lock().unwrap();
        assert_eq!(ev.last().unwrap().event, "done");
        assert!(ev.windows(2).all(|w| w[1].percent >= w[0].percent), "progress never goes back");
    }
}
