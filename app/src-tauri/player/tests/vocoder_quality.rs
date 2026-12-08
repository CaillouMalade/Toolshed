//! The phase vocoder's part of app/src/mixer/pitchQuality.test.ts, measured offline on synthetic
//! signals that follow the real path: the original is read at the practice speed with linear
//! interpolation (like the stems' tape-speed playback, `add_resampled`), then the summed signal
//! goes through the shifter at `pitch_ratio(speed, true, semitones)` in 128-frame blocks, and the
//! shifter's delay is removed.
//!
//! The TypeScript test compares against the old granular shifter, which only exists in
//! TypeScript: its numbers are written below (OLD_*, from that test's table), and the Rust
//! shifter's measurements must also match the TypeScript shifter's (TS_NEW, same table).
//!
//! Print the table: cargo test -p toolshed-player --test vocoder_quality -- --nocapture

mod common;

use common::{add_resampled, SR};
use std::f64::consts::PI;
use std::sync::OnceLock;
use toolshed_player::vocoder::{Fft, PhaseVocoderShifter};

const BLOCK: usize = 128;

#[derive(Clone, Copy)]
struct Partial {
    freq: f64,
    amp: f64,
}

/// A sustained tone: `f0` with harmonics 1..n at amplitude a / h.
fn harmonics(f0: f64, n: usize, a: f64) -> Vec<Partial> {
    (0..n).map(|i| Partial { freq: f0 * (i + 1) as f64, amp: a / (i + 1) as f64 }).collect()
}

struct Signal {
    name: &'static str,
    partials: Vec<Partial>,
    main: Vec<f64>,
}

fn signals() -> Vec<Signal> {
    vec![
        Signal { name: "sine A3 (220 Hz)", partials: vec![Partial { freq: 220.0, amp: 0.5 }], main: vec![220.0] },
        Signal { name: "tone A3 (220 Hz, 6 harmonics)", partials: harmonics(220.0, 6, 0.3), main: vec![220.0, 440.0, 660.0] },
        Signal {
            name: "A minor chord (A3 C4 E4, 4 harmonics each)",
            partials: [220.0, 261.63, 329.63].iter().flat_map(|&f| harmonics(f, 4, 0.15)).collect(),
            main: vec![220.0, 261.63, 329.63],
        },
        Signal { name: "bass A1 (55 Hz, 8 harmonics)", partials: harmonics(55.0, 8, 0.3), main: vec![55.0, 110.0, 165.0] },
    ]
}

fn synth(partials: &[Partial], frames: usize, scale: f64) -> Vec<f32> {
    let mut out = vec![0.0f32; frames];
    for (k, p) in partials.iter().enumerate() {
        let w = (2.0 * PI * p.freq * scale) / SR;
        let phase = k as f64 * 1.234; // fixed, different phases per partial
        for (i, v) in out.iter_mut().enumerate() {
            *v = (*v as f64 + p.amp * (w * i as f64 + phase).sin()) as f32;
        }
    }
    out
}

/// practice.ts pitchRatio with the pitch kept.
fn pitch_ratio(speed: f64, semitones: f64) -> f64 {
    (1.0 / speed) * 2f64.powf(semitones / 12.0)
}

/// The practice path: slow by `speed` (tape-like), then the shifter, delay removed. Mono in both channels.
fn practice_path(original: &[f32], speed: f64, semitones: f64) -> Vec<f32> {
    let frames = (original.len() as f64 / speed).ceil() as usize;
    let mut slowed = vec![0.0f32; frames];
    add_resampled(&mut slowed, original, 1.0, speed, 0, frames);
    let ratio = pitch_ratio(speed, semitones);
    let mut shifter = PhaseVocoderShifter::new(2, SR);
    let lat = shifter.latency_frames(ratio);
    let mut out = vec![0.0f32; frames];
    let total = frames + lat;
    let silence = [0.0f32; BLOCK];
    let mut l = [0.0f32; BLOCK];
    let mut r = [0.0f32; BLOCK];
    let mut from = 0;
    while from < total {
        let n = BLOCK.min(total - from);
        let mut in_block = silence;
        if from < frames {
            let end = frames.min(from + n);
            in_block[..end - from].copy_from_slice(&slowed[from..end]);
        }
        shifter.process(&[&in_block[..n], &in_block[..n]], &mut [&mut l[..n], &mut r[..n]], ratio);
        for k in 0..n {
            let at = (from + k) as i64 - lat as i64;
            if at >= 0 && (at as usize) < frames {
                out[at as usize] = l[k];
            }
        }
        from += BLOCK;
    }
    out
}

// ---------- metrics ----------

const SPECTRUM_SIZE: usize = 65536; // 1.49 s, 0.67 Hz per bin
const BIN_HZ: f64 = SR / SPECTRUM_SIZE as f64;

fn analysis_fft() -> &'static Fft {
    static FFT: OnceLock<Fft> = OnceLock::new();
    FFT.get_or_init(|| Fft::new(SPECTRUM_SIZE))
}

/// Power spectrum of `x` (from `start`, SPECTRUM_SIZE samples) with a 4-term Blackman-Harris window (sidelobes -92 dB).
fn power_spectrum(x: &[f32], start: usize) -> Vec<f64> {
    let n = SPECTRUM_SIZE;
    let mut re = vec![0.0; n];
    let mut im = vec![0.0; n];
    for i in 0..n {
        let t = (2.0 * PI * i as f64) / n as f64;
        let w = 0.35875 - 0.48829 * t.cos() + 0.14128 * (2.0 * t).cos() - 0.01168 * (3.0 * t).cos();
        re[i] = x[start + i] as f64 * w;
    }
    analysis_fft().transform(&mut re, &mut im, false);
    (0..n / 2).map(|k| re[k] * re[k] + im[k] * im[k]).collect()
}

/// Frequency of the strongest peak within +/-50 cents of `target` (Gaussian interpolation between bins).
fn peak_frequency(p: &[f64], target: f64) -> f64 {
    let lo = ((target * 2f64.powf(-50.0 / 1200.0)) / BIN_HZ).floor() as usize;
    let hi = ((target * 2f64.powf(50.0 / 1200.0)) / BIN_HZ).ceil() as usize;
    let mut best = lo;
    for k in lo..=hi {
        if p[k] > p[best] {
            best = k;
        }
    }
    let a = (p[best - 1] + 1e-30).ln();
    let b = (p[best] + 1e-30).ln();
    let c = (p[best + 1] + 1e-30).ln();
    let d = a - 2.0 * b + c;
    let offset = if d < 0.0 { (0.5 * (a - c)) / d } else { 0.0 };
    (best as f64 + offset) * BIN_HZ
}

/// Signal-to-(noise + distortion): power within +/-3 Hz of the ideal partials against the rest (20 Hz to 20 kHz).
fn snr_db(p: &[f64], freqs: &[f64]) -> f64 {
    let mut in_band = vec![false; p.len()];
    for &f in freqs {
        let lo = ((f - 3.0) / BIN_HZ).floor().max(0.0) as usize;
        let hi = (((f + 3.0) / BIN_HZ).ceil() as usize).min(p.len() - 1);
        in_band[lo..=hi].fill(true);
    }
    let (mut s, mut n) = (0.0, 0.0);
    let mut k = (20.0 / BIN_HZ).floor() as usize;
    while k < p.len() && (k as f64) < 20000.0 / BIN_HZ {
        if in_band[k] {
            s += p[k];
        } else {
            n += p[k];
        }
        k += 1;
    }
    10.0 * (s / f64::max(n, 1e-30)).log10()
}

/// Warble: std / mean of the RMS level over 10 ms frames, in percent.
fn warble_percent(x: &[f32], from: usize, to: usize) -> f64 {
    let frame = (SR * 0.01).round() as usize;
    let mut levels = Vec::new();
    let mut at = from;
    while at + frame <= to {
        let e: f64 = x[at..at + frame].iter().map(|&v| v as f64 * v as f64).sum();
        levels.push((e / frame as f64).sqrt());
        at += frame;
    }
    let mean = levels.iter().sum::<f64>() / levels.len() as f64;
    let sd = (levels.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>() / levels.len() as f64).sqrt();
    (100.0 * sd) / mean
}

#[derive(Clone, Copy, Debug)]
struct Measure {
    cents_error: f64,
    warble: f64,
    snr: f64,
}

fn measure(y: &[f32], partials: &[Partial], main: &[f64], scale: f64) -> Measure {
    let start = (0.5 * SR).round() as usize;
    let p = power_spectrum(y, start);
    let mut cents_error = 0.0f64;
    for &f in main {
        let target = f * scale;
        cents_error = cents_error.max((1200.0 * (peak_frequency(&p, target) / target).log2()).abs());
    }
    let freqs: Vec<f64> = partials.iter().map(|q| q.freq * scale).collect();
    Measure { cents_error, warble: warble_percent(y, start, start + SPECTRUM_SIZE), snr: snr_db(&p, &freqs) }
}

struct Condition {
    label: &'static str,
    speed: f64,
    semitones: f64,
}

const CONDITIONS: [Condition; 6] = [
    Condition { label: "0.50x", speed: 0.5, semitones: 0.0 },
    Condition { label: "0.75x", speed: 0.75, semitones: 0.0 },
    Condition { label: "1.25x", speed: 1.25, semitones: 0.0 },
    Condition { label: "1.50x", speed: 1.5, semitones: 0.0 },
    Condition { label: "1.00x +2 st", speed: 1.0, semitones: 2.0 },
    Condition { label: "1.00x -2 st", speed: 1.0, semitones: -2.0 },
];

/// The TypeScript shifter's measurements (cents, warble %, SNR dB), per signal and condition, as
/// pitchQuality.test.ts prints them (2, 2 and 1 decimals).
const TS_NEW: [[(f64, f64, f64); 6]; 4] = [
    [(0.01, 2.43, 66.9), (0.01, 2.45, 66.9), (0.01, 2.44, 65.0), (0.01, 2.44, 65.6), (0.00, 0.44, 70.7), (0.02, 0.72, 66.7)],
    [(0.01, 2.84, 50.2), (0.01, 3.29, 53.0), (0.01, 5.10, 52.8), (0.01, 5.14, 50.7), (0.00, 5.38, 53.1), (0.02, 1.80, 49.2)],
    [(0.01, 14.71, 26.9), (0.01, 15.71, 30.1), (0.01, 14.88, 37.9), (0.02, 15.17, 40.7), (0.01, 14.90, 32.2), (0.02, 16.49, 30.4)],
    [(0.07, 21.24, 27.6), (0.07, 20.64, 29.8), (0.07, 23.47, 39.3), (0.07, 22.02, 40.4), (0.06, 21.92, 35.7), (0.06, 28.84, 32.2)],
];
/// The old granular shifter's SNR (dB), same table: the new one must beat it.
const OLD_SNR: [[f64; 6]; 4] = [
    [-95.0, 32.2, 13.9, 25.5, 28.4, 30.8],
    [-10.2, 22.7, 11.8, 10.8, 26.4, 28.2],
    [2.5, 6.1, 11.3, 7.9, 25.7, 27.8],
    [-15.8, 6.0, 20.0, -2.2, 22.4, 29.6],
];
/// ...and its warble (%) on the steady tones (sine, tone).
const OLD_WARBLE: [[f64; 6]; 2] = [[15.46, 2.50, 12.05, 2.96, 33.65, 32.94], [15.68, 5.10, 14.93, 6.61, 22.96, 22.07]];

struct Row {
    signal: usize,
    condition: usize,
    ideal: Measure,
    next: Measure,
}

fn results() -> &'static Vec<Row> {
    static ROWS: OnceLock<Vec<Row>> = OnceLock::new();
    ROWS.get_or_init(|| {
        let mut rows = Vec::new();
        for (si, s) in signals().iter().enumerate() {
            for (ci, c) in CONDITIONS.iter().enumerate() {
                let scale = 2f64.powf(c.semitones / 12.0);
                // Output length is about 2.5 s whatever the speed.
                let original = synth(&s.partials, (2.5 * SR * c.speed).round() as usize, 1.0);
                let frames = (original.len() as f64 / c.speed).ceil() as usize;
                let ideal = measure(&synth(&s.partials, frames, scale), &s.partials, &s.main, scale);
                let next = measure(&practice_path(&original, c.speed, c.semitones), &s.partials, &s.main, scale);
                println!(
                    "| {} | {} | {:.2} / {:.2} | {:.2} / {:.2} | {:.1} / {:.1} |",
                    s.name, c.label, ideal.cents_error, next.cents_error, ideal.warble, next.warble, ideal.snr, next.snr
                );
                rows.push(Row { signal: si, condition: ci, ideal, next });
            }
        }
        rows
    })
}

// ---------- transients ----------

/// Drum-like bursts: decaying noise (5 ms time constant) every 0.5 s of the original, starting at 0.25 s.
fn bursts(frames: usize) -> (Vec<f32>, Vec<usize>) {
    let mut x = vec![0.0f32; frames];
    let mut onsets = Vec::new();
    let mut seed: u32 = 12345;
    let mut at = (0.25 * SR).round() as usize;
    while (at as f64) < frames as f64 - SR * 0.1 {
        onsets.push(at);
        let mut i = 0;
        while i < (0.08 * SR).round() as usize && at + i < frames {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            x[at + i] = (x[at + i] as f64 + 0.8 * (seed as f64 / 4294967296.0 - 0.5) * 2.0 * (-(i as f64) / (0.005 * SR)).exp()) as f32;
            i += 1;
        }
        at += (0.5 * SR).round() as usize;
    }
    (x, onsets)
}

#[derive(Debug)]
struct TransientMeasure {
    /// Energy from 50 ms to 2 ms before the onset, against the whole burst.
    pre_echo_db: f64,
    /// Energy from 50 ms to 20 ms before the onset, against the whole burst.
    far_pre_echo_db: f64,
    /// Time for the burst's energy to go from 5% to 95%.
    spread_ms: f64,
    /// Where 50% of the energy is reached, after the onset.
    late_ms: f64,
}

fn transient_measure(y: &[f32], onsets: &[usize]) -> TransientMeasure {
    let ms = SR / 1000.0;
    let (mut pre, mut far_pre, mut total) = (0.0, 0.0, 0.0);
    let mut spreads = Vec::new();
    let mut lates = Vec::new();
    for &o in onsets {
        let o = o as f64;
        let from = (o - 50.0 * ms).round() as usize;
        let to = y.len().min((o + 150.0 * ms).round() as usize);
        let mut e = 0.0;
        let mut cum = Vec::new();
        for i in from..to {
            let v = y[i] as f64 * y[i] as f64;
            e += v;
            cum.push(e);
            if (i as f64) < o - 2.0 * ms {
                pre += v;
            }
            if (i as f64) < o - 20.0 * ms {
                far_pre += v;
            }
        }
        total += e;
        let at = |f: f64| cum.iter().position(|&v| v >= f * e).map_or(-1.0, |p| p as f64);
        spreads.push((at(0.95) - at(0.05)) / ms);
        lates.push((at(0.5) + from as f64 - o) / ms);
    }
    let avg = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    let db = |v: f64| f64::max(-120.0, 10.0 * (v / total).log10());
    TransientMeasure { pre_echo_db: db(pre), far_pre_echo_db: db(far_pre), spread_ms: avg(&spreads), late_ms: avg(&lates) }
}

fn transient_at(speed: f64) -> TransientMeasure {
    let (x, onsets) = bursts((2.0 * SR).round() as usize);
    let slowed: Vec<usize> = onsets.iter().map(|&o| (o as f64 / speed).round() as usize).collect();
    transient_measure(&practice_path(&x, speed, 0.0), &slowed)
}

// ---------- the assertions ----------

#[test]
fn measures_like_the_typescript_shifter() {
    for r in results() {
        let (cents, warble, snr) = TS_NEW[r.signal][r.condition];
        let what = format!("{} {}", signals()[r.signal].name, CONDITIONS[r.condition].label);
        assert!((r.next.cents_error - cents).abs() <= 0.01, "{what}: cents {} against {cents}", r.next.cents_error);
        assert!((r.next.warble - warble).abs() <= 0.01, "{what}: warble {} against {warble}", r.next.warble);
        assert!((r.next.snr - snr).abs() <= 0.1, "{what}: SNR {} against {snr}", r.next.snr);
    }
}

#[test]
fn at_half_speed_is_clearly_better_than_the_old_shifter_on_warble_and_snr() {
    let rows = results();
    let half = |s: usize| rows.iter().find(|r| r.signal == s && r.condition == 0).unwrap();
    // Warble only means something on a steady, single-pitch signal: a chord beats by itself.
    for s in 0..2 {
        let r = half(s);
        assert!(r.next.warble < OLD_WARBLE[s][0] / 4.0, "signal {s}: warble {}", r.next.warble);
        assert!((r.next.warble - r.ideal.warble).abs() < 1.5, "signal {s}: warble {} against ideal {}", r.next.warble, r.ideal.warble);
    }
    for s in 0..4 {
        assert!(half(s).next.snr > OLD_SNR[s][0] + 20.0, "signal {s}: SNR {}", half(s).next.snr);
    }
}

#[test]
fn keeps_the_main_partials_within_1_cent_of_the_ideal_pitch_in_every_condition() {
    for r in results() {
        assert!(r.next.cents_error < 1.0, "{} {}: {} cents", signals()[r.signal].name, CONDITIONS[r.condition].label, r.next.cents_error);
    }
}

#[test]
fn beats_the_old_shifter_in_every_condition() {
    for r in results() {
        let what = format!("{} {}", signals()[r.signal].name, CONDITIONS[r.condition].label);
        assert!(r.next.snr > OLD_SNR[r.signal][r.condition] + 2.0, "{what}: SNR {}", r.next.snr);
        if r.signal < 2 {
            assert!(r.next.warble < OLD_WARBLE[r.signal][r.condition], "{what}: warble {}", r.next.warble);
        }
    }
}

#[test]
fn smears_drum_like_bursts_less_than_the_old_shifter_within_a_stated_bound() {
    // speed, the old shifter's (pre-echo dB, spread ms), the TypeScript shifter's (pre, far pre, spread, late).
    for (speed, (old_pre, old_spread), ts) in [(0.5, (-5.5, 31.2), (-9.1, -44.5, 14.7, 1.5)), (0.75, (-5.0, 22.9), (-13.9, -56.7, 10.0, 1.6))] {
        let next = transient_at(speed);
        println!("{speed}x: {next:?}");
        assert!(next.spread_ms < old_spread, "{speed}x");
        assert!(next.pre_echo_db < old_pre, "{speed}x");
        // Bound: nothing audible arrives more than 20 ms early, and 90% of the energy is within 30 ms.
        assert!(next.far_pre_echo_db < -40.0, "{speed}x");
        assert!(next.spread_ms < 30.0, "{speed}x");
        // And as the TypeScript shifter measures (1 decimal).
        for (got, want) in [(next.pre_echo_db, ts.0), (next.far_pre_echo_db, ts.1), (next.spread_ms, ts.2), (next.late_ms, ts.3)] {
            assert!((got - want).abs() <= 0.1, "{speed}x: {got} against {want}");
        }
    }
}
