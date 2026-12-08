//! The STFT and inverse STFT of HT Demucs, outside the network (docs/mobile/MOBILE-PLAN.md, 3.2).
//!
//! These reproduce `HTDemucs._spec` and `HTDemucs._ispec` of demucs 4 exactly, including their
//! padding, so the exported network sees the spectrogram it saw in PyTorch:
//!
//! - `_spec`: reflect-pad the window by 1536 samples on the left and up to a whole number of hops
//!   plus 1536 on the right, then `torch.stft(n_fft=4096, hop=1024, hann, normalized=True,
//!   center=True, pad_mode="reflect")`, drop the top bin and keep frames 2 .. 2 + le, where
//!   le = ceil(length / 1024).
//! - `_ispec`: add the top bin back (zero) and two zero frames on each side, then
//!   `torch.istft(..., normalized=True, center=True, length=le * 1024 + 3072)` and keep samples
//!   1536 .. 1536 + length. The zero frames still count in istft's window envelope.
//!
//! "normalized" scales the forward transform by 1/sqrt(4096) and the inverse by sqrt(4096).

use std::sync::Arc;

use realfft::num_complex::Complex32;
use realfft::{ComplexToReal, RealFftPlanner, RealToComplex};

pub const NFFT: usize = 4096;
pub const HOP: usize = 1024;
/// Bins kept by `_spec` (the top one, at half the sample rate, is dropped).
pub const BINS: usize = NFFT / 2;
/// demucs' extra reflect padding on each side, in samples.
const PAD: usize = HOP / 2 * 3;

/// Frames `_spec` gives for `length` samples.
pub fn frames_for(length: usize) -> usize {
    length.div_ceil(HOP)
}

/// Index into a signal of length `n` padded by reflection (no repeated edge sample), as
/// `torch.nn.functional.pad(mode="reflect")` does. Valid while the pad is shorter than `n`.
fn reflect(i: isize, n: usize) -> usize {
    let n = n as isize;
    let mut i = i;
    if i < 0 {
        i = -i;
    }
    if i >= n {
        i = 2 * (n - 1) - i;
    }
    i as usize
}

/// Periodic Hann window, as `torch.hann_window(n)`.
fn hann(n: usize) -> Vec<f32> {
    (0..n)
        .map(|i| (0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos()) as f32)
        .collect()
}

/// One forward and one inverse real FFT of size NFFT, with their scratch space.
pub struct Stft {
    forward: Arc<dyn RealToComplex<f32>>,
    inverse: Arc<dyn ComplexToReal<f32>>,
    window: Vec<f32>,
    frame: Vec<f32>,
    spectrum: Vec<Complex32>,
    scratch_fwd: Vec<Complex32>,
    scratch_inv: Vec<Complex32>,
}

impl Default for Stft {
    fn default() -> Self {
        Self::new()
    }
}

impl Stft {
    pub fn new() -> Stft {
        let mut planner = RealFftPlanner::<f32>::new();
        let forward = planner.plan_fft_forward(NFFT);
        let inverse = planner.plan_fft_inverse(NFFT);
        let scratch_fwd = forward.make_scratch_vec();
        let scratch_inv = inverse.make_scratch_vec();
        Stft {
            forward,
            inverse,
            window: hann(NFFT),
            frame: vec![0.0; NFFT],
            spectrum: vec![Complex32::new(0.0, 0.0); NFFT / 2 + 1],
            scratch_fwd,
            scratch_inv,
        }
    }

    /// `_spec` of one channel: `out[f * frames + t]` for f < BINS and t < frames_for(x.len()).
    pub fn spec(&mut self, x: &[f32], out: &mut Vec<Complex32>) {
        let length = x.len();
        let le = frames_for(length);
        let padded1 = le * HOP + 2 * PAD; // after demucs' pad1d
        let scale = 1.0 / (NFFT as f32).sqrt();
        out.clear();
        out.resize(BINS * le, Complex32::new(0.0, 0.0));
        for tau in 0..le {
            let t = tau + 2; // the two first frames are dropped
            for n in 0..NFFT {
                // torch.stft's centre padding (NFFT / 2, reflect) over demucs' pad1d (reflect).
                let k = (t * HOP + n) as isize - (NFFT / 2) as isize;
                let j = reflect(k, padded1) as isize - PAD as isize;
                self.frame[n] = x[reflect(j, length)] * self.window[n];
            }
            self.forward
                .process_with_scratch(&mut self.frame, &mut self.spectrum, &mut self.scratch_fwd)
                .expect("FFT sizes are fixed");
            for f in 0..BINS {
                out[f * le + tau] = self.spectrum[f] * scale;
            }
        }
    }

    /// `_ispec` of one channel: `z[f * le + t]` (BINS x le) back to `length` samples, added
    /// into `out` (which must hold `length` samples).
    pub fn ispec_add(&mut self, z: &[Complex32], le: usize, length: usize, out: &mut [f32]) {
        assert_eq!(z.len(), BINS * le);
        assert_eq!(out.len(), length);
        let frames = le + 4; // two zero frames on each side
        let total = NFFT + HOP * (frames - 1);
        let mut y = vec![0.0f32; total];
        let mut envelope = vec![0.0f32; total];
        let scale = 1.0 / (NFFT as f32).sqrt(); // sqrt(N) for "normalized", 1/N for the inverse
        for t in 0..frames {
            let base = t * HOP;
            for n in 0..NFFT {
                envelope[base + n] += self.window[n] * self.window[n];
            }
            if t < 2 || t >= le + 2 {
                continue; // a zero frame adds nothing but its window to the envelope
            }
            let tau = t - 2;
            for f in 0..BINS {
                self.spectrum[f] = z[f * le + tau];
            }
            self.spectrum[BINS] = Complex32::new(0.0, 0.0);
            // A real signal's DC bin is real; torch's inverse ignores its imaginary part too.
            self.spectrum[0].im = 0.0;
            self.inverse
                .process_with_scratch(&mut self.spectrum, &mut self.frame, &mut self.scratch_inv)
                .expect("FFT sizes are fixed");
            for n in 0..NFFT {
                y[base + n] += self.frame[n] * scale * self.window[n];
            }
        }
        let start = NFFT / 2 + PAD; // istft's centre trim, then demucs' crop
        for (i, o) in out.iter_mut().enumerate() {
            let k = start + i;
            *o += y[k] / envelope[k];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signal(n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| {
                let t = i as f32 / 44100.0;
                0.5 * (2.0 * std::f32::consts::PI * 440.0 * t).sin() + 0.2 * ((i * 7919) % 1000) as f32 / 1000.0 - 0.1
            })
            .collect()
    }

    #[test]
    fn reflection_matches_torch() {
        // torch.nn.functional.pad([0, 1, 2, 3], (2, 2), mode="reflect") == [2, 1, 0, 1, 2, 3, 2, 1]
        let got: Vec<usize> = (-2..6).map(|i| reflect(i, 4)).collect();
        assert_eq!(got, vec![2, 1, 0, 1, 2, 3, 2, 1]);
    }

    #[test]
    fn spec_then_ispec_gives_the_signal_back() {
        // The windows overlap 4 times and the envelope is divided out: an exact round trip,
        // except within 1536 samples of each end, where demucs drops two frames in `_spec` and
        // puts zeros back in `_ispec` (the network learnt with that).
        for &n in &[343_980usize, 50_000, 4096 * 3 + 5] {
            let x = signal(n);
            let mut stft = Stft::new();
            let mut z = Vec::new();
            stft.spec(&x, &mut z);
            let le = frames_for(n);
            assert_eq!(z.len(), BINS * le);
            let mut back = vec![0.0f32; n];
            stft.ispec_add(&z, le, n, &mut back);
            let err = x[PAD..n - PAD].iter().zip(&back[PAD..n - PAD]).map(|(a, b)| (a - b).abs()).fold(0.0f32, f32::max);
            assert!(err < 2e-4, "length {n}: max error {err}"); // f32 FFTs of 4096 points
        }
    }

    #[test]
    fn a_sine_lands_in_its_bin_with_the_normalised_level() {
        // A sine on bin 40 of a 4096-point frame: |X| = A * sum(hann) / 2 / sqrt(4096) = A * 16.
        let n = 343_980;
        let bin = 40usize;
        let x: Vec<f32> = (0..n).map(|i| (2.0 * std::f64::consts::PI * (bin * i) as f64 / NFFT as f64).cos() as f32).collect();
        let mut stft = Stft::new();
        let mut z = Vec::new();
        stft.spec(&x, &mut z);
        let le = frames_for(n);
        let mid = le / 2;
        let peak = (0..BINS).max_by(|&a, &b| z[a * le + mid].norm().total_cmp(&z[b * le + mid].norm())).unwrap();
        assert_eq!(peak, bin);
        let level = z[bin * le + mid].norm();
        assert!((level - 16.0).abs() < 1e-2, "level {level}");
    }
}
