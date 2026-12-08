//! Helpers shared by the vocoder tests: the same generated signals and block runner as
//! app/src/mixer/phaseVocoder.test.ts, so the two test suites feed the shifter the same input.
#![allow(dead_code)]

use std::f64::consts::PI;
use toolshed_player::vocoder::PhaseVocoderShifter;

pub const SR: f64 = 44100.0;
pub const SR_USIZE: usize = 44100;

pub fn sine(freq: f64, seconds: f64, amp: f64) -> Vec<f32> {
    let len = (SR * seconds).round() as usize;
    (0..len).map(|i| (amp * ((2.0 * PI * freq * i as f64) / SR).sin()) as f32).collect()
}

/// The tests' linear congruential noise in [-0.5, 0.5).
pub fn noise(length: usize, seed: u32) -> Vec<f32> {
    let mut s = seed;
    (0..length)
        .map(|_| {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (s as f64 / 4294967296.0 - 0.5) as f32
        })
        .collect()
}

/// Run channels through the shifter in blocks, like an AudioWorklet; `ratio_at(start)` gives each block's ratio.
pub fn run_with(s: &mut PhaseVocoderShifter, input: &[Vec<f32>], ratio_at: impl Fn(usize) -> f64, block: usize) -> Vec<Vec<f32>> {
    let length = input[0].len();
    let mut out: Vec<Vec<f32>> = input.iter().map(|_| vec![0.0; length]).collect();
    let mut i = 0;
    while i < length {
        let end = (i + block).min(length);
        let ins: Vec<&[f32]> = input.iter().map(|c| &c[i..end.min(c.len())]).collect();
        let mut outs: Vec<&mut [f32]> = out.iter_mut().map(|c| &mut c[i..end]).collect();
        s.process(&ins, &mut outs, ratio_at(i));
        i += block;
    }
    out
}

pub fn run(s: &mut PhaseVocoderShifter, input: &[Vec<f32>], ratio: f64, block: usize) -> Vec<Vec<f32>> {
    run_with(s, input, |_| ratio, block)
}

/// Frequency from the first and last upward zero crossings, each interpolated between samples.
pub fn zero_crossing_hz(x: &[f32]) -> f64 {
    let mut n = 0;
    let mut first = -1.0;
    let mut last = -1.0;
    for i in 1..x.len() {
        if x[i - 1] < 0.0 && x[i] >= 0.0 {
            let t = (i - 1) as f64 + x[i - 1] as f64 / (x[i - 1] as f64 - x[i] as f64);
            if first < 0.0 {
                first = t;
            }
            last = t;
            n += 1;
        }
    }
    ((n - 1) as f64 * SR) / (last - first)
}

pub fn rms(x: &[f32]) -> f64 {
    let s: f64 = x.iter().map(|&v| v as f64 * v as f64).sum();
    (s / x.len() as f64).sqrt()
}

pub fn max_step(x: &[f32]) -> f64 {
    x.windows(2).map(|w| (w[1] as f64 - w[0] as f64).abs()).fold(0.0, f64::max)
}

/// exportMix.ts `addResampled`: `source` read at `speed` with linear interpolation, times `gain`,
/// added to `out[from..to]` (the tape-like path of the practice speed).
pub fn add_resampled(out: &mut [f32], source: &[f32], gain: f64, speed: f64, from: usize, to: usize) {
    let last = source.len() as i64 - 1;
    if !speed.is_finite() || (speed - 1.0).abs() < 1e-6 {
        let end = to.min(source.len());
        for i in from..end {
            out[i] = (out[i] as f64 + gain * source[i] as f64) as f32;
        }
        return;
    }
    for i in from..to {
        let pos = i as f64 * speed;
        let i0 = pos.floor() as i64;
        if i0 > last {
            break;
        }
        let a = source[i0 as usize] as f64;
        let b = if i0 < last { source[i0 as usize + 1] as f64 } else { 0.0 };
        out[i] = (out[i] as f64 + gain * (a + (b - a) * (pos - i0 as f64))) as f32;
    }
}
