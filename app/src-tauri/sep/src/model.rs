//! One window of HT Demucs 6 through ONNX Runtime, with the host's share of the work around it.
//!
//! Per window, as `HTDemucs.forward` does it (demucs 4), with the network cut out by
//! export_graph.py: STFT of both channels, standardise the spectrogram and the waveform
//! (mean and unbiased standard deviation, plus 1e-5), run the network, undo the
//! standardisation on its two outputs, inverse STFT of the spectrogram branch, add the
//! waveform branch.

use std::path::Path;
use std::sync::{Arc, OnceLock};

use ort::ep;
use ort::environment::Environment;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;
use realfft::num_complex::Complex32;

use crate::stft::{frames_for, Stft, BINS};
use crate::weights::{build_weights, Manifest};
use crate::SepError;

/// What the separation loop needs of a separator: one fixed-length stereo window in, every
/// source's stereo estimate out. The tests use a stand-in that needs no model.
pub trait WindowModel {
    fn sources(&self) -> &[String];
    /// Samples per window.
    fn segment(&self) -> usize;
    /// `out[2 * s + c]` receives source s, channel c (each `segment` samples, overwritten).
    fn separate_window(&mut self, left: &[f32], right: &[f32], out: &mut [Vec<f32>]) -> Result<(), SepError>;
}

static ENVIRONMENT: OnceLock<Result<Environment, String>> = OnceLock::new();

/// ONNX Runtime, loaded once per process from `library` (libonnxruntime.so on the phone).
pub(crate) fn environment(library: &Path) -> Result<&'static Environment, SepError> {
    ENVIRONMENT
        .get_or_init(|| {
            ort::init_from(library)
                .map_err(|e| format!("loading ONNX Runtime from {}: {e}", library.display()))?
                .with_name("toolshed")
                // ort turns ONNX Runtime's telemetry on by default; nothing leaves the phone.
                .with_telemetry(false)
                .build()
                .map_err(|e| format!("starting ONNX Runtime: {e}"))
        })
        .as_ref()
        .map_err(|e| SepError::model(e.clone()))
}

/// Mean and unbiased standard deviation, in double precision.
fn mean_std(values: impl Iterator<Item = f32> + Clone) -> (f32, f32) {
    let (mut n, mut sum) = (0usize, 0.0f64);
    for v in values.clone() {
        sum += v as f64;
        n += 1;
    }
    let mean = sum / n as f64;
    let var = values.map(|v| (v as f64 - mean).powi(2)).sum::<f64>() / (n as f64 - 1.0).max(1.0);
    (mean as f32, var.sqrt() as f32)
}

pub struct OnnxDemucs {
    session: Session,
    sources: Vec<String>,
    segment: usize,
    stft: Stft,
    z: [Vec<Complex32>; 2],
    zs: Vec<Complex32>,
}

pub struct ModelFiles<'a> {
    /// libonnxruntime.so / onnxruntime.dll.
    pub runtime: &'a Path,
    pub graph: &'a Path,
    pub manifest: &'a Manifest,
    /// The user's download, already checked (weights::verify_download).
    pub safetensors: &'a Path,
}

impl OnnxDemucs {
    /// Build the session. `threads`: ONNX Runtime's intra-op threads. The memory pool and the
    /// memory pattern are off: they double the peak and keep it after the run (plan 3.2).
    pub fn load(files: &ModelFiles<'_>, threads: usize) -> Result<OnnxDemucs, SepError> {
        let env = environment(files.runtime)?;
        let weights: Arc<[u8]> = build_weights(files.manifest, files.safetensors)?.into();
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
            .with_external_initializer_file_in_memory(&files.manifest.weights_file, weights)
            .map_err(|e| fail("the weights", &e))?
            .commit_from_file(files.graph)
            .map_err(|e| fail("loading the network", &e))?;
        Ok(OnnxDemucs {
            session,
            sources: files.manifest.sources.clone(),
            segment: files.manifest.segment_samples,
            stft: Stft::new(),
            z: [Vec::new(), Vec::new()],
            zs: Vec::new(),
        })
    }
}

impl WindowModel for OnnxDemucs {
    fn sources(&self) -> &[String] {
        &self.sources
    }

    fn segment(&self) -> usize {
        self.segment
    }

    fn separate_window(&mut self, left: &[f32], right: &[f32], out: &mut [Vec<f32>]) -> Result<(), SepError> {
        let seg = self.segment;
        assert!(left.len() == seg && right.len() == seg && out.len() == 2 * self.sources.len());
        let le = frames_for(seg);
        let plane = BINS * le;
        self.stft.spec(left, &mut self.z[0]);
        self.stft.spec(right, &mut self.z[1]);

        // Complex as channels: left re, left im, right re, right im.
        let mut x = vec![0.0f32; 4 * plane];
        for c in 0..2 {
            for (i, v) in self.z[c].iter().enumerate() {
                x[(2 * c) * plane + i] = v.re;
                x[(2 * c + 1) * plane + i] = v.im;
            }
        }
        let (mean, std) = mean_std(x.iter().copied());
        let scale = 1.0 / (1e-5 + std);
        x.iter_mut().for_each(|v| *v = (*v - mean) * scale);
        let (meant, stdt) = mean_std(left.iter().chain(right).copied());
        let scalet = 1.0 / (1e-5 + stdt);
        let xt: Vec<f32> = left.iter().chain(right).map(|v| (v - meant) * scalet).collect();

        let xt = Tensor::from_array(([1usize, 2, seg], xt)).map_err(|e| SepError::separation(format!("input: {e}")))?;
        let x = Tensor::from_array(([1usize, 4, BINS, le], x)).map_err(|e| SepError::separation(format!("input: {e}")))?;
        let outputs = self
            .session
            .run(ort::inputs!["xt" => xt, "x" => x])
            .map_err(|e| SepError::separation(format!("the network failed: {e}")))?;
        let (_, spec) = outputs["x_spec"].try_extract_tensor::<f32>().map_err(|e| SepError::separation(format!("output: {e}")))?;
        let (_, time) = outputs["x_time"].try_extract_tensor::<f32>().map_err(|e| SepError::separation(format!("output: {e}")))?;
        let sources = self.sources.len();
        if spec.len() != sources * 4 * plane || time.len() != sources * 2 * seg {
            return Err(SepError::separation("the network's outputs have unexpected sizes"));
        }
        for s in 0..sources {
            for c in 0..2 {
                let o = &mut out[2 * s + c];
                o.clear();
                o.extend(time[(2 * s + c) * seg..(2 * s + c + 1) * seg].iter().map(|v| v * stdt + meant));
                let re = &spec[((4 * s) + 2 * c) * plane..][..plane];
                let im = &spec[((4 * s) + 2 * c + 1) * plane..][..plane];
                self.zs.clear();
                self.zs.extend(re.iter().zip(im).map(|(r, i)| Complex32::new(r * std + mean, i * std + mean)));
                self.stft.ispec_add(&self.zs, le, seg, o);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_deviation_is_the_unbiased_one() {
        // torch.tensor([1., 2., 3., 4.]).std() == 1.2910
        let (m, s) = mean_std([1.0f32, 2.0, 3.0, 4.0].into_iter());
        assert_eq!(m, 2.5);
        assert!((s - 1.290_994_4).abs() < 1e-6);
    }
}
