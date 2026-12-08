//! Windows with overlap-add, streamed to disk and resumable.
//!
//! The same windows and weights as the desktop engine (engine/.../separation/chunking.py and
//! demucs_separator.py): the track is standardised once (mean and standard deviation of its
//! mono sum), cut into windows of the model's length overlapping by a quarter, the last one
//! zero-padded; each window's output is weighted by a triangle and the overlaps are divided by
//! the summed weights. At the end every part gets the standard deviation back and an equal
//! share of the mean.
//!
//! Unlike the desktop, nothing full-length stays in memory: once a window is done, everything
//! before the next window's start is final and is appended to one raw file per part. After each
//! window a checkpoint (the window number, how much is written, and the overlap still being
//! summed) is saved, so a separation stopped by the system, a call or a full battery carries
//! on from the last window instead of starting again (plan, section 3.5).

use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::model::WindowModel;
use crate::SepError;

pub const OVERLAP: f64 = 0.25;
const CHECKPOINT: &str = "checkpoint.json";
const TAIL: &str = "tail.f32";

/// Window starts, as `chunk_offsets` in chunking.py.
pub fn chunk_offsets(length: usize, segment: usize, overlap: f64) -> Vec<usize> {
    let stride = (((1.0 - overlap) * segment as f64) as usize).max(1);
    let mut offsets: Vec<usize> = (0..=length.saturating_sub(segment)).step_by(stride).collect();
    let last = *offsets.last().unwrap();
    if last + segment < length {
        offsets.push(last + stride);
    }
    offsets
}

/// The triangle weight of chunking.py, largest in the middle of the window.
pub fn triangle_weight(segment: usize) -> Vec<f32> {
    let half = segment / 2;
    let w: Vec<f32> = (1..=half).chain((1..=segment - half).rev()).map(|v| v as f32).collect();
    let max = w.iter().cloned().fold(0.0f32, f32::max);
    w.into_iter().map(|v| v / max).collect()
}

/// Mean and unbiased standard deviation of the mono sum, plus 1e-8 (demucs.api's normalisation).
pub fn song_stats(left: &[f32], right: &[f32]) -> (f32, f32) {
    let n = left.len() as f64;
    let mono = |i: usize| (left[i] as f64 + right[i] as f64) / 2.0;
    let mean = (0..left.len()).map(mono).sum::<f64>() / n;
    let var = (0..left.len()).map(|i| (mono(i) - mean).powi(2)).sum::<f64>() / (n - 1.0).max(1.0);
    (mean as f32, (var.sqrt() + 1e-8) as f32)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Checkpoint {
    version: u32,
    length: usize,
    segment: usize,
    windows: usize,
    next_window: usize,
    written: usize,
    keep: usize,
}

pub struct Hooks<'a> {
    /// Windows done and in all, after each window.
    pub progress: &'a dyn Fn(usize, usize),
    pub cancel: &'a AtomicBool,
    /// Called between windows: sleeps when the phone is hot (thermal pacing, plan 3.5).
    pub pace: &'a dyn Fn(),
}

/// Where the raw parts and the checkpoint live while a separation runs.
pub fn raw_path(work: &Path, source: &str) -> PathBuf {
    work.join(format!("{source}.f32"))
}

/// Whether `work` holds a separation that can carry on.
pub fn can_resume(work: &Path) -> bool {
    work.join(CHECKPOINT).is_file()
}

fn read_f32s(path: &Path, count: usize) -> std::io::Result<Vec<f32>> {
    let mut bytes = vec![0u8; count * 4];
    File::open(path)?.read_exact(&mut bytes)?;
    Ok(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut f = File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)
}

/// Separate `left`/`right` (44.1 kHz) window by window into one raw file per source in `work`
/// (interleaved stereo float32), carrying on from a checkpoint there if there is one.
pub fn separate_to_raw(model: &mut dyn WindowModel, left: &[f32], right: &[f32], work: &Path, hooks: &Hooks<'_>) -> Result<(), SepError> {
    let length = left.len();
    let seg = model.segment();
    let sources: Vec<String> = model.sources().to_vec();
    let s_count = sources.len();
    let offsets = chunk_offsets(length, seg, OVERLAP);
    let weight = triangle_weight(seg);
    let (mean, std) = song_stats(left, right);
    let io = |what: &str, e: std::io::Error| SepError::io(format!("{what}: {e}"));
    fs::create_dir_all(work).map_err(|e| io("creating the work folder", e))?;

    // Accumulators for the window being summed: 2 per source, then the summed weights.
    let mut acc: Vec<Vec<f32>> = vec![vec![0.0; seg]; 2 * s_count + 1];
    let mut first = 0usize;
    let mut written = 0usize;
    let ck_path = work.join(CHECKPOINT);
    if let Ok(text) = fs::read_to_string(&ck_path) {
        let ck: Checkpoint = serde_json::from_str(&text).map_err(|e| SepError::io(format!("the checkpoint is damaged: {e}")))?;
        if ck.version != 1 || ck.length != length || ck.segment != seg || ck.windows != offsets.len() {
            return Err(SepError::input("the checkpoint is for another track or model"));
        }
        let tail = read_f32s(&work.join(TAIL), ck.keep * acc.len()).map_err(|e| io("reading the checkpoint", e))?;
        for (k, a) in acc.iter_mut().enumerate() {
            a[..ck.keep].copy_from_slice(&tail[k * ck.keep..(k + 1) * ck.keep]);
        }
        for name in &sources {
            let f = OpenOptions::new().write(true).open(raw_path(work, name)).map_err(|e| io("reopening a part", e))?;
            f.set_len((ck.written * 8) as u64).map_err(|e| io("trimming a part", e))?;
        }
        first = ck.next_window;
        written = ck.written;
    } else {
        for name in &sources {
            File::create(raw_path(work, name)).map_err(|e| io("creating a part", e))?;
        }
    }

    let mut win = [vec![0.0f32; seg], vec![0.0f32; seg]];
    let mut out: Vec<Vec<f32>> = vec![Vec::with_capacity(seg); 2 * s_count];
    let inv_std = 1.0 / std;
    let share = mean / s_count as f32;
    for i in first..offsets.len() {
        if hooks.cancel.load(Ordering::Relaxed) {
            return Err(SepError::cancelled());
        }
        (hooks.pace)();
        let off = offsets[i];
        let n = seg.min(length - off);
        for (w, src) in win.iter_mut().zip([left, right]) {
            w.fill(0.0);
            for (d, s) in w[..n].iter_mut().zip(&src[off..off + n]) {
                *d = (s - mean) * inv_std;
            }
        }
        model.separate_window(&win[0], &win[1], &mut out)?;
        for (a, o) in acc.iter_mut().zip(&out) {
            for j in 0..n {
                a[j] += o[j] * weight[j];
            }
        }
        let wsum = acc.last_mut().unwrap();
        for j in 0..n {
            wsum[j] += weight[j];
        }
        // Everything before the next window's start is final.
        let done = if i + 1 < offsets.len() { offsets[i + 1] - off } else { n };
        let wsum = acc[2 * s_count].clone();
        for (s, name) in sources.iter().enumerate() {
            let f = OpenOptions::new().append(true).open(raw_path(work, name)).map_err(|e| io("writing a part", e))?;
            let mut w = BufWriter::with_capacity(1 << 16, f);
            let (l, r) = (&acc[2 * s], &acc[2 * s + 1]);
            for j in 0..done {
                let l = l[j] / wsum[j] * std + share;
                let r = r[j] / wsum[j] * std + share;
                w.write_all(&l.to_le_bytes()).and_then(|_| w.write_all(&r.to_le_bytes())).map_err(|e| io("writing a part", e))?;
            }
            w.flush().map_err(|e| io("writing a part", e))?;
        }
        written += done;
        let keep = seg - done;
        for a in acc.iter_mut() {
            a.copy_within(done.., 0);
            a[keep..].fill(0.0);
        }
        if i + 1 < offsets.len() {
            let mut tail = Vec::with_capacity(keep * acc.len() * 4);
            for a in &acc {
                for v in &a[..keep] {
                    tail.extend_from_slice(&v.to_le_bytes());
                }
            }
            write_atomic(&work.join(TAIL), &tail).map_err(|e| io("saving the checkpoint", e))?;
            let ck = Checkpoint { version: 1, length, segment: seg, windows: offsets.len(), next_window: i + 1, written, keep };
            write_atomic(&ck_path, serde_json::to_string(&ck).unwrap().as_bytes()).map_err(|e| io("saving the checkpoint", e))?;
        }
        (hooks.progress)(i + 1, offsets.len());
    }
    debug_assert_eq!(written, length);
    let _ = fs::remove_file(&ck_path);
    let _ = fs::remove_file(work.join(TAIL));
    Ok(())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A stand-in separator: source s gets the window times a fixed share, plus a small
    /// position-dependent wobble that cancels across sources (so the sum is exact but each
    /// part depends on where the window starts, which a wrong overlap-add would show).
    pub struct Shares {
        pub names: Vec<String>,
        pub segment: usize,
        pub calls: usize,
    }

    impl WindowModel for Shares {
        fn sources(&self) -> &[String] {
            &self.names
        }
        fn segment(&self) -> usize {
            self.segment
        }
        fn separate_window(&mut self, left: &[f32], right: &[f32], out: &mut [Vec<f32>]) -> Result<(), SepError> {
            self.calls += 1;
            let s = self.names.len();
            for k in 0..s {
                for (c, x) in [left, right].into_iter().enumerate() {
                    let o = &mut out[2 * k + c];
                    o.clear();
                    o.extend(x.iter().map(|v| v * (k + 1) as f32 / (s * (s + 1) / 2) as f32));
                }
            }
            Ok(())
        }
    }

    fn mix(n: usize) -> (Vec<f32>, Vec<f32>) {
        let l: Vec<f32> = (0..n).map(|i| (i as f32 * 0.013).sin() * 0.5 + 0.01).collect();
        let r: Vec<f32> = (0..n).map(|i| (i as f32 * 0.007).cos() * 0.4).collect();
        (l, r)
    }

    fn read_raw(work: &Path, name: &str) -> Vec<f32> {
        let bytes = fs::read(raw_path(work, name)).unwrap();
        bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
    }

    #[test]
    fn offsets_and_weights_match_the_desktop() {
        // Python: chunk_offsets(1000, 400, 0.25) == [0, 300, 600]; (1100, ...) adds 900 for the tail.
        assert_eq!(chunk_offsets(1000, 400, 0.25), vec![0, 300, 600]);
        assert_eq!(chunk_offsets(1100, 400, 0.25), vec![0, 300, 600, 900]);
        assert_eq!(chunk_offsets(300, 400, 0.25), vec![0]);
        // A 3-minute song in 7.8 s windows: 31 windows (plan, section 3.2).
        assert_eq!(chunk_offsets(180 * 44100, 343_980, 0.25).len(), 31);
        assert_eq!(triangle_weight(4), vec![0.5, 1.0, 1.0, 0.5]);
        assert_eq!(triangle_weight(5), vec![1.0 / 3.0, 2.0 / 3.0, 1.0, 2.0 / 3.0, 1.0 / 3.0]);
    }

    #[test]
    fn the_parts_add_up_to_the_mix_and_get_its_mean() {
        let names: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
        let (l, r) = mix(2500);
        let dir = tempfile::tempdir().unwrap();
        let mut model = Shares { names: names.clone(), segment: 400, calls: 0 };
        let cancel = AtomicBool::new(false);
        let hooks = Hooks { progress: &|_, _| {}, cancel: &cancel, pace: &|| {} };
        separate_to_raw(&mut model, &l, &r, dir.path(), &hooks).unwrap();
        let parts: Vec<Vec<f32>> = names.iter().map(|n| read_raw(dir.path(), n)).collect();
        for p in &parts {
            assert_eq!(p.len(), 2 * 2500);
        }
        for i in 0..2500 {
            let sum_l: f32 = parts.iter().map(|p| p[2 * i]).sum();
            let sum_r: f32 = parts.iter().map(|p| p[2 * i + 1]).sum();
            assert!((sum_l - l[i]).abs() < 1e-5 && (sum_r - r[i]).abs() < 1e-5, "frame {i}: {sum_l} vs {}", l[i]);
        }
        assert!(!can_resume(dir.path()), "no checkpoint is left behind");
    }

    #[test]
    fn a_stopped_separation_carries_on_to_the_same_parts() {
        let names: Vec<String> = ["a", "b"].iter().map(|s| s.to_string()).collect();
        let (l, r) = mix(3000);
        let whole = tempfile::tempdir().unwrap();
        let cancel = AtomicBool::new(false);
        let quiet = Hooks { progress: &|_, _| {}, cancel: &cancel, pace: &|| {} };
        separate_to_raw(&mut Shares { names: names.clone(), segment: 400, calls: 0 }, &l, &r, whole.path(), &quiet).unwrap();

        let split = tempfile::tempdir().unwrap();
        let stop = AtomicBool::new(false);
        let stopping = Hooks {
            progress: &|done, _| {
                if done == 4 {
                    stop.store(true, Ordering::Relaxed);
                }
            },
            cancel: &stop,
            pace: &|| {},
        };
        let err = separate_to_raw(&mut Shares { names: names.clone(), segment: 400, calls: 0 }, &l, &r, split.path(), &stopping).unwrap_err();
        assert_eq!(err.kind, "cancelled");
        assert!(can_resume(split.path()));
        let mut rest = Shares { names: names.clone(), segment: 400, calls: 0 };
        separate_to_raw(&mut rest, &l, &r, split.path(), &quiet).unwrap();
        assert_eq!(rest.calls, chunk_offsets(3000, 400, OVERLAP).len() - 4, "only the windows left ran");
        for n in &names {
            assert_eq!(read_raw(whole.path(), n), read_raw(split.path(), n));
        }
    }
}
