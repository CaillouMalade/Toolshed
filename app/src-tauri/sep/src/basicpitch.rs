//! Spotify's Basic Pitch (Apache-2.0) through ONNX Runtime: the note transcription network the
//! desktop engine runs with onnxruntime for Python (engine/.../playalong/transcribe.py) for the
//! guitar and bass tabs.
//!
//! The model is the desktop's own file (`nmp.onnx`, 230 KB, weights inside), downloaded on first
//! use from the same pinned URL and checked against the same SHA-256. Only the network runs
//! here: the engine's Python on the phone cuts the part into its windows before, and decodes
//! the notes after, as on the desktop (toolshed_android `_tab_input` and `_playalong`).

use std::path::Path;

use ort::ep;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;

use crate::model::environment;
use crate::SepError;

/// The model's input and its three outputs, in the order the engine asks for them
/// (vendor/basic_pitch/notes.py ONNX_INPUT, ONNX_OUTPUTS).
pub const INPUT: &str = "serving_default_input_2:0";
pub const OUTPUTS: [&str; 3] = ["StatefulPartitionedCall:1", "StatefulPartitionedCall:2", "StatefulPartitionedCall:0"];
/// Windows per run, as on the desktop (transcribe.py BATCH); each window is computed on its own.
pub const BATCH: usize = 8;

pub struct BasicPitch {
    session: Session,
}

impl BasicPitch {
    pub fn load(runtime: &Path, model: &Path, threads: usize) -> Result<BasicPitch, SepError> {
        let env = environment(runtime)?;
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
            .commit_from_file(model)
            .map_err(|e| fail("loading the note transcription model", &e))?;
        Ok(BasicPitch { session })
    }

    /// `n` windows of `samples` samples in; the three outputs (note, onset, contour), each
    /// `n` x frames x bins, flattened.
    pub fn run(&mut self, windows: &[f32], n: usize, samples: usize) -> Result<[Vec<f32>; 3], SepError> {
        let x = Tensor::from_array(([n, samples, 1usize], windows.to_vec())).map_err(|e| SepError::separation(format!("input: {e}")))?;
        let outputs = self
            .session
            .run(ort::inputs![INPUT => x])
            .map_err(|e| SepError::separation(format!("the note transcription model failed: {e}")))?;
        let mut out: [Vec<f32>; 3] = Default::default();
        for (slot, name) in out.iter_mut().zip(OUTPUTS) {
            let (_, values) = outputs[name].try_extract_tensor::<f32>().map_err(|e| SepError::separation(format!("output {name}: {e}")))?;
            *slot = values.to_vec();
        }
        Ok(out)
    }
}

/// All the windows (`samples` each, one after the other in `x`), `BATCH` at a time through
/// `run`; each output's values appended to its sink in order. `progress` gets 0..1 and stops the
/// work when it returns false.
pub fn run_windows(
    x: &[f32],
    samples: usize,
    run: &mut dyn FnMut(&[f32], usize) -> Result<[Vec<f32>; 3], SepError>,
    sink: &mut dyn FnMut(usize, &[f32]) -> Result<(), SepError>,
    progress: &mut dyn FnMut(f64) -> bool,
) -> Result<usize, SepError> {
    if samples == 0 || x.len() % samples != 0 {
        return Err(SepError::internal("the windows do not divide evenly"));
    }
    let total = x.len() / samples;
    let mut done = 0;
    while done < total {
        if !progress(done as f64 / total as f64) {
            return Err(SepError::cancelled());
        }
        let n = BATCH.min(total - done);
        let outs = run(&x[done * samples..(done + n) * samples], n)?;
        for (k, values) in outs.iter().enumerate() {
            sink(k, values)?;
        }
        done += n;
    }
    progress(1.0);
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_go_through_in_batches_and_in_order() {
        // 19 windows of 2 samples: batches of 8, 8 and 3; each output echoes its window's first sample.
        let x: Vec<f32> = (0..38).map(|v| v as f32).collect();
        let mut sizes = Vec::new();
        let mut seen: [Vec<f32>; 3] = Default::default();
        let total = run_windows(
            &x,
            2,
            &mut |w, n| {
                sizes.push(n);
                let firsts: Vec<f32> = w.chunks(2).map(|c| c[0]).collect();
                Ok([firsts.clone(), firsts.iter().map(|v| v + 0.5).collect(), firsts])
            },
            &mut |k, v| {
                seen[k].extend_from_slice(v);
                Ok(())
            },
            &mut |_| true,
        )
        .unwrap();
        assert_eq!(total, 19);
        assert_eq!(sizes, vec![8, 8, 3]);
        assert_eq!(seen[0], (0..19).map(|k| (2 * k) as f32).collect::<Vec<_>>());
        assert_eq!(seen[1][18], 36.5);
        let stop = run_windows(&x, 2, &mut |_, _| unreachable!(), &mut |_, _| Ok(()), &mut |_| false);
        assert!(matches!(stop, Err(e) if e.kind == "cancelled"));
        assert!(run_windows(&x[..3], 2, &mut |_, _| unreachable!(), &mut |_, _| Ok(()), &mut |_| true).is_err());
    }
}
