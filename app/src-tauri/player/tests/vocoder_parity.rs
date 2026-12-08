//! The Rust shifter against the TypeScript one (app/src/mixer/phaseVocoder.ts).
//!
//! - `matches_the_typescript_samples`: a few dozen output samples of the TypeScript shifter
//!   (tests/vocoder_golden.json) on a generated signal; always runs.
//! - `matches_the_typescript_goldens` (ignored): every sample of full runs saved by a throwaway
//!   Node script (input.f32, out_*.f32 and cases.json in the folder named by
//!   VOCODER_GOLDEN_DIR); reports the largest difference.
//! - `bench_ratio_2` (ignored): time per second of stereo audio at ratio 2. Run it with
//!   `cargo test --release -p toolshed-player --test vocoder_parity -- --ignored --nocapture bench`.

mod common;

use std::f64::consts::PI;
use std::time::Instant;
use toolshed_player::vocoder::PhaseVocoderShifter;

const SR: f64 = 44100.0;

/// The test signal of the golden data: a chord over a bass note, different in each channel,
/// with decaying noise clicks every 0.37 s. The same arithmetic as the Node script that made it.
fn golden_signal(len: usize) -> [Vec<f32>; 2] {
    let w = |f: f64| (2.0 * PI * f) / SR;
    let mut click = vec![0.0f64; len];
    let mut seed: u32 = 4242;
    let mut at = (0.2 * SR).round() as usize;
    while at < len {
        let mut k = 0;
        while k < (0.04 * SR).round() as usize && at + k < len {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            click[at + k] += 0.6 * (seed as f64 / 4294967296.0 - 0.5) * (-(k as f64) / (0.004 * SR)).exp();
            k += 1;
        }
        at += (0.37 * SR).round() as usize;
    }
    let mut l = vec![0.0f32; len];
    let mut r = vec![0.0f32; len];
    for i in 0..len {
        let t = i as f64;
        let bass = 0.2 * (w(55.0) * t).sin();
        l[i] = (0.2 * (w(220.0) * t).sin() + 0.15 * (w(277.18) * t + 1.0).sin() + 0.12 * (w(329.63) * t + 2.0).sin() + bass + click[i])
            as f32;
        r[i] = (0.2 * (w(220.0) * t + 0.5).sin() + 0.1 * (w(440.0) * t).sin() + 0.15 * (w(329.63) * t + 2.0).sin() + bass + 0.7 * click[i])
            as f32;
    }
    [l, r]
}

/// Stereo run in blocks; the ratio changes every `segment` frames along `ratios` (the last one stays).
fn run_schedule(input: &[Vec<f32>], ratios: &[f64], segment: usize, block: usize) -> (Vec<Vec<f32>>, u64) {
    let mut s = PhaseVocoderShifter::new(2, SR);
    let out = common::run_with(&mut s, input, |i| ratios[(ratios.len() - 1).min(i / segment)], block);
    (out, s.splices)
}

#[test]
fn matches_the_typescript_samples() {
    let doc: serde_json::Value = serde_json::from_str(include_str!("vocoder_golden.json")).unwrap();
    let len = (doc["seconds"].as_f64().unwrap() * SR).round() as usize;
    let frames: Vec<usize> = doc["frames"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as usize).collect();
    let input = golden_signal(len);
    let mut worst = 0.0f64;
    for c in doc["cases"].as_array().unwrap() {
        let ratios: Vec<f64> = c["ratios"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        let segment = c["segment"].as_u64().unwrap() as usize;
        let block = c["block"].as_u64().unwrap() as usize;
        let (out, _) = run_schedule(&input, &ratios, segment, block);
        for (ch, key) in ["left", "right"].iter().enumerate() {
            for (k, want) in c[*key].as_array().unwrap().iter().enumerate() {
                let got = out[ch][frames[k]] as f64;
                let diff = (got - want.as_f64().unwrap()).abs();
                worst = worst.max(diff);
                assert!(diff < 1e-5, "{} block {} {} frame {}: {} against {}", c["name"], block, key, frames[k], got, want);
            }
        }
    }
    println!("largest difference from the TypeScript samples: {worst:e}");
}

fn read_f32(path: &std::path::Path) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
}

#[test]
#[ignore = "needs the golden data of the Node script (VOCODER_GOLDEN_DIR)"]
fn matches_the_typescript_goldens() {
    let dir = std::path::PathBuf::from(std::env::var("VOCODER_GOLDEN_DIR").expect("VOCODER_GOLDEN_DIR"));
    let meta: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join("cases.json")).unwrap()).unwrap();
    let len = meta["length"].as_u64().unwrap() as usize;
    let all = read_f32(&dir.join("input.f32"));
    let input = vec![all[..len].to_vec(), all[len..].to_vec()];
    let mut worst = 0.0f64;
    for c in meta["cases"].as_array().unwrap() {
        // Exact ratios: from their bits, not from decimal text.
        let ratios: Vec<f64> = c["ratioBits"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| f64::from_bits(u64::from_str_radix(b.as_str().unwrap(), 16).unwrap()))
            .collect();
        let block = c["block"].as_u64().unwrap() as usize;
        let segment = c["seg"].as_u64().unwrap() as usize;
        let want = read_f32(&dir.join(c["file"].as_str().unwrap()));
        let (out, splices) = run_schedule(&input, &ratios, segment, block);
        let mut max = 0.0f64;
        let mut differing = 0usize;
        let mut first_diff = None;
        for ch in 0..2 {
            for i in 0..len {
                let (a, b) = (out[ch][i], want[ch * len + i]);
                if a != b {
                    differing += 1;
                    first_diff.get_or_insert((ch, i));
                }
                max = max.max((a as f64 - b as f64).abs());
            }
        }
        println!(
            "{:>9} block {:>3}: max |diff| {:.3e}, {} of {} samples not bit-identical (first {:?}), splices {} (TS {})",
            c["name"].as_str().unwrap(),
            block,
            max,
            differing,
            2 * len,
            first_diff,
            splices,
            c["splices"]
        );
        assert_eq!(splices, c["splices"].as_u64().unwrap(), "{} block {}: splices", c["name"], block);
        worst = worst.max(max);
    }
    println!("largest difference over all cases: {worst:e}");
    assert!(worst < 1e-5, "largest difference {worst}");
}

#[test]
#[ignore = "benchmark; run in release with --nocapture"]
fn bench_ratio_2() {
    // Like pitchQuality.test.ts msPerSecond: an A minor chord, the right channel -0.5 x the left,
    // 10 s in 128-frame blocks.
    const BLOCK: usize = 128;
    let mut chord = vec![0.0f32; BLOCK * 64];
    let mut k = 0;
    for f0 in [220.0, 261.63, 329.63] {
        for h in 1..=4 {
            let (freq, amp, phase) = (f0 * h as f64, 0.15 / h as f64, k as f64 * 1.234);
            let w = (2.0 * PI * freq) / SR;
            for (i, v) in chord.iter_mut().enumerate() {
                *v = (*v as f64 + amp * (w * i as f64 + phase).sin()) as f32;
            }
            k += 1;
        }
    }
    let right: Vec<f32> = chord.iter().map(|v| -0.5 * v).collect();
    let mut out_l = vec![0.0f32; BLOCK];
    let mut out_r = vec![0.0f32; BLOCK];
    for ratio in [2.0, 1.0 / 0.75, 2f64.powf(2.0 / 12.0), 0.8] {
        let mut s = PhaseVocoderShifter::new(2, SR);
        let seconds = 10.0;
        let blocks = ((seconds * SR) / BLOCK as f64).round() as usize;
        let t0 = Instant::now();
        for b in 0..blocks {
            let k = (b % 64) * BLOCK;
            s.process(&[&chord[k..k + BLOCK], &right[k..k + BLOCK]], &mut [&mut out_l, &mut out_r], ratio);
        }
        let us = t0.elapsed().as_secs_f64() * 1e6 / seconds;
        println!("ratio {ratio:.3}: {us:.0} us per second of stereo audio at 44.1 kHz ({:.2}% of real time)", us / 1e4);
    }
    // Of which the FFTs: one forward and one inverse 4096-point transform per hop (364 frames) for a stereo pair.
    let fft = toolshed_player::vocoder::Fft::new(4096);
    let mut re: Vec<f64> = (0..4096).map(|i| (i as f64 * 0.37).sin()).collect();
    let mut im = vec![0.0; 4096];
    let per_second = (2.0 * SR / 364.0).round() as usize;
    let t0 = Instant::now();
    for k in 0..per_second * 10 {
        fft.transform(&mut re, &mut im, k % 2 == 1);
        re.iter_mut().for_each(|v| *v /= 4096.0);
        im.iter_mut().for_each(|v| *v /= 4096.0);
    }
    println!("FFTs alone: {:.0} us per second of audio", t0.elapsed().as_secs_f64() * 1e6 / 10.0);
}
