//! The optional chord model, ChordNet 2E1D from ChordMini (MIT), through ONNX Runtime: the
//! network the desktop engine runs in PyTorch (engine/.../playalong/chordmodel.py) when the user
//! turns "Use the chord model" on.
//!
//! As for HT Demucs (`weights`), the app ships the network without its weights
//! (`chordnet.graph.onnx`, made by export/export_chordnet.py) and a manifest saying where each
//! weight is in the checkpoint the user downloads: the same pinned file as the desktop's. The
//! checkpoint is a PyTorch zip whose entries are stored uncompressed, so its float32 tensors
//! are copied out as they are; the input's mean and standard deviation are two pickled
//! doubles in it.
//!
//! What runs here is the middle of `chordmodel.frame_probabilities`: its windows of 108 frames,
//! overlapping by half, each through the network and the smoothing, summed per frame
//! (`sum_windows`). The input before it and the probabilities after it are worked out by the
//! engine's own Python on the phone.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use ort::ep;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use serde::Deserialize;

use crate::model::environment;
use crate::weights::{Download, TensorPlace};
use crate::SepError;

/// Where a number is in the checkpoint: `f32le` or `f64le` for a one-element tensor's storage,
/// `f64be` for a pickled Python float (BINFLOAT).
#[derive(Debug, Clone, Deserialize)]
pub struct Scalar {
    pub offset: u64,
    pub encoding: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChordNetManifest {
    pub format: u32,
    pub model: String,
    pub download: Download,
    pub weights_file: String,
    pub weights_size: usize,
    pub seq_len: usize,
    pub n_bins: usize,
    pub classes: usize,
    pub mean: Scalar,
    pub std: Scalar,
    pub tensors: Vec<TensorPlace>,
}

impl ChordNetManifest {
    pub fn parse(text: &str) -> Result<ChordNetManifest, SepError> {
        let m: ChordNetManifest = serde_json::from_str(text).map_err(|e| SepError::internal(format!("the chord model's manifest: {e}")))?;
        if m.format != 1 {
            return Err(SepError::internal(format!("the chord model's manifest is format {}, not 1", m.format)));
        }
        Ok(m)
    }
}

fn read_at(file: &mut File, offset: u64, buf: &mut [u8], what: &str) -> Result<(), SepError> {
    file.seek(SeekFrom::Start(offset))
        .and_then(|_| file.read_exact(buf))
        .map_err(|e| SepError::model(format!("reading {what} from the chord model: {e}")))
}

fn scalar(file: &mut File, s: &Scalar, what: &str) -> Result<f64, SepError> {
    let mut b = [0u8; 8];
    match s.encoding.as_str() {
        "f64be" => {
            read_at(file, s.offset, &mut b, what)?;
            Ok(f64::from_be_bytes(b))
        }
        "f64le" => {
            read_at(file, s.offset, &mut b, what)?;
            Ok(f64::from_le_bytes(b))
        }
        "f32le" => {
            read_at(file, s.offset, &mut b[..4], what)?;
            Ok(f32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64)
        }
        other => Err(SepError::internal(format!("the chord model's manifest stores {what} as {other}"))),
    }
}

/// The weights file the graph expects, and the input's mean and standard deviation, from the
/// downloaded checkpoint (already checked: weights::verify_file).
pub fn read_checkpoint(m: &ChordNetManifest, checkpoint: &Path) -> Result<(Vec<u8>, f64, f64), SepError> {
    let mut file = File::open(checkpoint).map_err(|e| SepError::model(format!("opening the chord model: {e}")))?;
    let mut out = vec![0u8; m.weights_size];
    for t in &m.tensors {
        let count: usize = t.shape.iter().product();
        if t.source_length != 4 * count as u64 || t.length != 4 * count || t.offset + t.length > out.len() {
            return Err(SepError::internal(format!("the chord model's manifest entry for {} is inconsistent", t.key)));
        }
        read_at(&mut file, t.source_offset, &mut out[t.offset..t.offset + t.length], &t.key)?;
    }
    let mean = scalar(&mut file, &m.mean, "the mean")?;
    let std = scalar(&mut file, &m.std, "the standard deviation")?;
    if !(mean.is_finite() && std.is_finite() && std > 0.0) {
        return Err(SepError::model("the chord model's normalisation is not usable: download it again"));
    }
    Ok((out, mean, std))
}

/// One window at a time through ChordNet and the smoothing.
pub struct ChordNet {
    session: Session,
    pub seq_len: usize,
    pub n_bins: usize,
    pub classes: usize,
    /// The input's mean and standard deviation, from the checkpoint.
    pub mean: f64,
    pub std: f64,
}

impl ChordNet {
    pub fn load(runtime: &Path, graph: &Path, m: &ChordNetManifest, checkpoint: &Path, threads: usize) -> Result<ChordNet, SepError> {
        let env = environment(runtime)?;
        let (weights, mean, std) = read_checkpoint(m, checkpoint)?;
        let weights: Arc<[u8]> = weights.into();
        let fail = |what: &str, e: &dyn std::fmt::Display| SepError::model(format!("{what}: {e}"));
        let session = Session::builder(env)
            .map_err(|e| fail("ONNX Runtime session", &e))?
            .with_execution_providers([ep::CPU::default().with_arena_allocator(false).build()])
            .map_err(|e| fail("processor provider", &e))?
            .with_memory_pattern(false)
            .map_err(|e| fail("memory pattern", &e))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| fail("optimisation level", &e))?
            .with_intra_threads(threads.max(1))
            .map_err(|e| fail("threads", &e))?
            .with_external_initializer_file_in_memory(&m.weights_file, weights)
            .map_err(|e| fail("the weights", &e))?
            .commit_from_file(graph)
            .map_err(|e| fail("loading the chord model", &e))?;
        Ok(ChordNet { session, seq_len: m.seq_len, n_bins: m.n_bins, classes: m.classes, mean, std })
    }

    /// `seq_len` frames of `n_bins` in, their smoothed logits (`seq_len` x `classes`) out.
    pub fn window(&mut self, x: &[f32]) -> Result<Vec<f32>, SepError> {
        let x = Tensor::from_array(([1usize, self.seq_len, self.n_bins], x.to_vec())).map_err(|e| SepError::separation(format!("input: {e}")))?;
        let outputs = self.session.run(ort::inputs!["x" => x]).map_err(|e| SepError::separation(format!("the chord model failed: {e}")))?;
        let (_, logits) = outputs["logits"].try_extract_tensor::<f32>().map_err(|e| SepError::separation(format!("output: {e}")))?;
        if logits.len() != self.seq_len * self.classes {
            return Err(SepError::separation("the chord model's output has an unexpected size"));
        }
        Ok(logits.to_vec())
    }
}

/// `chordmodel.frame_probabilities` between its input and its probabilities: `x` is `n` frames of
/// `n_bins`; windows of `seq_len` frames start every `seq_len / 2` (the last ones padded with
/// zeros); each window's logits are added, in float32 and in order, to the frames it covers.
/// Returns (the sums, `n` x `classes`; how many windows covered each frame). `run` is one
/// window through the network; `progress` gets 0..1 and stops the work when it returns false.
pub fn sum_windows(
    x: &[f32],
    n_bins: usize,
    seq_len: usize,
    classes: usize,
    run: &mut dyn FnMut(&[f32]) -> Result<Vec<f32>, SepError>,
    progress: &mut dyn FnMut(f64) -> bool,
) -> Result<(Vec<f32>, Vec<f32>), SepError> {
    let n = x.len() / n_bins;
    let mut acc = vec![0.0f32; n * classes];
    let mut count = vec![0.0f32; n];
    let starts: Vec<usize> = (0..n).step_by((seq_len / 2).max(1)).collect();
    let mut window = vec![0.0f32; seq_len * n_bins];
    for (k, &s) in starts.iter().enumerate() {
        if !progress(k as f64 / starts.len() as f64) {
            return Err(SepError::cancelled());
        }
        let have = seq_len.min(n - s);
        window.fill(0.0);
        window[..have * n_bins].copy_from_slice(&x[s * n_bins..(s + have) * n_bins]);
        let logits = run(&window)?;
        for f in 0..have {
            let (dst, src) = (&mut acc[(s + f) * classes..(s + f + 1) * classes], &logits[f * classes..(f + 1) * classes]);
            dst.iter_mut().zip(src).for_each(|(a, v)| *a += v);
            count[s + f] += 1.0;
        }
    }
    progress(1.0);
    Ok((acc, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_overlap_by_half_and_are_summed_per_frame() {
        // 5 frames of 1 bin, windows of 4 frames starting every 2: frames 0-3, 2-4 (+ padding), 4 (+ padding).
        let x = [1.0f32, 2.0, 3.0, 4.0, 5.0];
        let mut seen = Vec::new();
        let mut run = |w: &[f32]| {
            seen.push(w.to_vec());
            // Two classes: the frame's value and 1.
            Ok(w.iter().flat_map(|v| [*v, 1.0]).collect())
        };
        let (acc, count) = sum_windows(&x, 1, 4, 2, &mut run, &mut |_| true).unwrap();
        assert_eq!(seen, vec![vec![1.0, 2.0, 3.0, 4.0], vec![3.0, 4.0, 5.0, 0.0], vec![5.0, 0.0, 0.0, 0.0]]);
        assert_eq!(count, vec![1.0, 1.0, 2.0, 2.0, 2.0]);
        assert_eq!(acc, vec![1.0, 1.0, 2.0, 1.0, 6.0, 2.0, 8.0, 2.0, 10.0, 2.0]);
        let stop = sum_windows(&x, 1, 4, 2, &mut |w| Ok(w.to_vec()), &mut |_| false);
        assert!(matches!(stop, Err(e) if e.kind == "cancelled"));
    }

    #[test]
    fn the_checkpoint_is_read_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ck.pth");
        // Padding, a pickled float ("G" + big-endian double), a tensor of two floats.
        let mut bytes = vec![0u8; 10];
        bytes.push(b'G');
        bytes.extend_from_slice(&0.25f64.to_be_bytes());
        bytes.push(b'G');
        bytes.extend_from_slice(&2.5f64.to_be_bytes());
        let std_at = bytes.len();
        bytes.extend_from_slice(&0.75f32.to_le_bytes());
        let at = bytes.len();
        for v in [1.5f32, -3.0] {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        std::fs::write(&path, &bytes).unwrap();
        let m = ChordNetManifest::parse(&format!(
            r#"{{"format":1,"model":"m","download":{{"url":"u","file":"ck.pth","size":{},"sha256":"x"}},"weights_file":"w",
            "weights_size":64,"seq_len":108,"n_bins":144,"classes":170,"mean":{{"offset":11,"encoding":"f64be"}},
            "std":{{"offset":{std_at},"encoding":"f32le"}},
            "tensors":[{{"name":"a","key":"a","shape":[2],"source_offset":{at},"source_length":8,"offset":0,"length":8}}]}}"#,
            bytes.len()
        ))
        .unwrap();
        let (w, mean, std) = read_checkpoint(&m, &path).unwrap();
        assert_eq!((mean, std), (0.25, 0.75));
        assert_eq!(f32::from_le_bytes(w[0..4].try_into().unwrap()), 1.5);
        assert_eq!(f32::from_le_bytes(w[4..8].try_into().unwrap()), -3.0);
    }
}
