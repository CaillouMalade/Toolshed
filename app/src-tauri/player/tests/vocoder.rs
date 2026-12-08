//! The tests of app/src/mixer/phaseVocoder.test.ts, ported to the Rust shifter. The one part not
//! ported: the comparison with the old granular shifter in the "does not click" test (that
//! shifter only exists in TypeScript); the bound on the new shifter is kept.

mod common;

use common::*;
use std::f64::consts::PI;
use toolshed_player::vocoder::*;

fn shifter(channels: usize) -> PhaseVocoderShifter {
    PhaseVocoderShifter::new(channels, SR)
}

fn plain(channels: usize) -> PhaseVocoderShifter {
    PhaseVocoderShifter::with_options(channels, SR, PhaseVocoderOptions { transients: TransientMode::Off, ..Default::default() })
}

// ---------- FFT ----------

#[test]
fn fft_matches_a_direct_dft_and_inverts_back_scaled_by_n() {
    let n = 64;
    let x: Vec<f64> = (0..n).map(|i| (i as f64 * 0.7).sin() + 0.3 * (i as f64 * 2.1).cos() + (i % 5) as f64 * 0.1).collect();
    let mut re = x.clone();
    let mut im = vec![0.0; n];
    Fft::new(n).transform(&mut re, &mut im, false);
    for k in 0..n {
        let mut dr = 0.0;
        let mut di = 0.0;
        for (j, &v) in x.iter().enumerate() {
            dr += v * ((2.0 * PI * (k * j) as f64) / n as f64).cos();
            di -= v * ((2.0 * PI * (k * j) as f64) / n as f64).sin();
        }
        assert!((re[k] - dr).abs() < 5e-10, "re[{k}]");
        assert!((im[k] - di).abs() < 5e-10, "im[{k}]");
    }
    Fft::new(n).transform(&mut re, &mut im, true);
    for j in 0..n {
        assert!((re[j] / n as f64 - x[j]).abs() < 5e-13);
        assert!((im[j] / n as f64).abs() < 5e-13);
    }
}

// ---------- sinc_read ----------

#[test]
fn sinc_read_returns_the_sample_itself_at_whole_positions() {
    let buf = noise(256, 3);
    for i in 20..40 {
        assert_eq!(sinc_read(&buf, 255, i as f64, 1.0), buf[i] as f64);
    }
}

#[test]
fn sinc_read_keeps_a_constant_exactly_constant_also_when_low_passing() {
    let ones = vec![0.25f32; 256];
    for stretch in [1.0, 2.1, 4.2] {
        assert!((sinc_read(&ones, 255, 100.37, stretch) - 0.25).abs() < 5e-13, "stretch {stretch}");
    }
}

#[test]
fn sinc_read_interpolates_a_sine_between_samples_error_below_minus_65_db_at_2_khz() {
    let s = sine(2000.0, 0.01, 1.0);
    for pos in [100.1, 150.5, 200.93] {
        let want = ((2.0 * PI * 2000.0 * pos) / SR).sin();
        assert!((sinc_read(&s, u32::MAX as usize, pos, 1.0) - want).abs() < 5e-4, "pos {pos}");
    }
}

// ---------- the shifter ----------

#[test]
fn passes_audio_through_bit_for_bit_at_ratio_1_whatever_the_block_size() {
    let l = noise(SR_USIZE, 1);
    let r = noise(SR_USIZE, 2);
    for block in [128, 77, 4096] {
        let out = run(&mut shifter(2), &[l.clone(), r.clone()], 1.0, block);
        assert_eq!(out[0], l, "block {block}");
        assert_eq!(out[1], r, "block {block}");
    }
}

#[test]
fn is_bit_for_bit_again_once_the_fade_back_to_ratio_1_is_over() {
    let x = noise(SR_USIZE * 2, 5);
    let back = SR_USIZE; // shifted for the first second, then ratio 1
    let out = run_with(&mut shifter(1), std::slice::from_ref(&x), |i| if i < back { 1.5 } else { 1.0 }, 128).remove(0);
    let fade_end = back + 128 + (SR * BYPASS_FADE_SECONDS).round() as usize;
    assert_eq!(out[fade_end..], x[fade_end..]);
    assert!((back - 1000..back).any(|i| out[i] != x[i]));
}

#[test]
fn moves_a_sine_by_the_ratio_to_within_0_02_percent() {
    for (ratio, freq) in [
        (2.0, 220.0), // 0.5x with pitch kept
        (4.0 / 3.0, 330.0), // 0.75x
        (0.8, 440.0), // 1.25x
        (1.0 / 1.5, 660.0), // 1.5x
        (2f64.powf(2.0 / 12.0), 440.0), // +2 semitones
        (4.0, 110.0),
        (0.25, 880.0),
    ] {
        let mut s = shifter(1);
        let out = run(&mut s, &[sine(freq, 2.0, 0.5)], ratio, 128).remove(0);
        let y = &out[SR_USIZE / 2..];
        let err = (zero_crossing_hz(y) / (freq * ratio) - 1.0).abs();
        assert!(err < 0.0002, "ratio {ratio}: frequency error {err}");
        let level = rms(y) / (0.5 / std::f64::consts::SQRT_2);
        assert!(level > 0.98 && level < 1.02, "ratio {ratio}: level {level}");
    }
}

#[test]
fn delays_the_signal_by_latency_frames_within_1_ms() {
    for ratio in [2.0, 2f64.powf(2.0 / 12.0), 0.8, 1.0 / 1.5, 4.0, 0.25] {
        // A 1 kHz tone burst with a Gaussian envelope (sigma 10 ms) centred at 0.5 s: the output's
        // energy centroid should sit `latency_frames` later. The vocoder alone: read at ratio 2 or
        // more, this burst is sharp enough to be spliced as an attack (tested below).
        let centre = SR / 2.0;
        let x: Vec<f32> = (0..SR_USIZE)
            .map(|i| {
                let i = i as f64;
                ((-0.5 * ((i - centre) / (0.01 * SR)).powi(2)).exp() * ((2.0 * PI * 1000.0 * i) / SR).sin()) as f32
            })
            .collect();
        let mut s = plain(1);
        let y = run(&mut s, &[x], ratio, 128).remove(0);
        let mut e = 0.0;
        let mut et = 0.0;
        for (i, &v) in y.iter().enumerate() {
            let v = v as f64;
            e += v * v;
            et += i as f64 * v * v;
        }
        let measured = et / e - centre;
        let stated = s.latency_frames(ratio) as f64;
        assert!((measured - stated).abs() < SR / 1000.0, "ratio {ratio}: measured {measured}, stated {stated}");
    }
}

#[test]
fn states_its_delay_50_ms_or_less_at_half_speed_and_for_2_semitones_at_44_1_and_48_khz() {
    for sr in [44100.0, 48000.0] {
        let s = PhaseVocoderShifter::new(2, sr);
        for ratio in [2.0, 4.0 / 3.0, 2f64.powf(2.0 / 12.0), 2f64.powf(-2.0 / 12.0), 0.8, 1.0 / 1.5] {
            assert!(s.latency_frames(ratio) as f64 / sr * 1000.0 <= 50.0, "{sr} Hz, ratio {ratio}");
            assert_eq!(s.latency_frames(ratio), shifter_latency_frames(sr, ratio));
        }
        assert_eq!(s.latency_frames(1.0), 0);
    }
}

/// 1 ms RMS envelope of `y` around `at`.
fn env(y: &[f32], at: i64) -> f64 {
    let mut e = 0.0;
    for k in -22..22 {
        let v = y[(at + k) as usize] as f64;
        e += v * v;
    }
    (e / 44.0).sqrt()
}

/// From 10 % to 90 % of the largest 1 ms level within 20 ms of where the hit is due: (rise ms, ms of the 90 % point after `due`).
fn rise(y: &[f32], due: i64) -> (f64, f64) {
    let levels: Vec<f64> = (0..160).map(|k| env(y, due - 441 + k * 11)).collect();
    let peak = levels.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let peak_at = levels.iter().position(|&v| v == peak).unwrap();
    let base = levels[..=peak_at].iter().cloned().fold(f64::INFINITY, f64::min);
    let at90 = levels.iter().position(|&v| v >= base + 0.9 * (peak - base)).unwrap();
    let mut at10 = at90;
    while at10 > 0 && levels[at10 - 1] >= base + 0.1 * (peak - base) {
        at10 -= 1;
    }
    (((at90 - at10) * 11) as f64 / 44.1, (at90 as f64 * 11.0 - 441.0) / 44.1)
}

#[test]
fn splices_a_hit_back_in_sharp_and_on_time_and_leaves_a_steady_tone_alone() {
    for ratio in [2.0, 4.0 / 3.0, 2f64.powf(2.0 / 12.0)] {
        // The practice path: a steady 220 Hz tone with a click-like hit (noise, 3 ms decay) every
        // 0.4 s, slowed like a tape by 1 / ratio, then the shifter at `ratio`.
        let mut original = sine(220.0, 2.0 / ratio, 0.1);
        let hit = noise((0.05 * SR).round() as usize, 7);
        let onsets: Vec<usize> = [0.15, 0.55, 0.95, 1.35].iter().map(|t| ((t / ratio) * SR).round() as usize).collect();
        for &h in &onsets {
            for (i, &v) in hit.iter().enumerate() {
                original[h + i] = (original[h + i] as f64 + 2.0 * v as f64 * (-(i as f64) / (0.003 * SR)).exp()) as f32;
            }
        }
        let mut x = vec![0.0f32; (2.0 * SR).round() as usize];
        let len = x.len();
        add_resampled(&mut x, &original, 1.0, 1.0 / ratio, 0, len);
        let hits: Vec<i64> = onsets.iter().map(|&h| (h as f64 * ratio).round() as i64).collect();
        let mut spliced = shifter(1);
        let mut plain = plain(1);
        let ys = run(&mut spliced, &[x.clone()], ratio, 128).remove(0);
        let yp = run(&mut plain, &[x], ratio, 128).remove(0);
        assert_eq!(spliced.splices, hits.len() as u64, "ratio {ratio}");
        let lat = spliced.latency_frames(ratio) as i64;
        // A hit at sample h of the slowed signal is due at h + lat in the output.
        for &h in &hits[1..] {
            let (s_ms, s_peak) = rise(&ys, h + lat);
            let (p_ms, _) = rise(&yp, h + lat);
            assert!(s_ms < 2.0, "ratio {ratio}: spliced rise at {h}: {s_ms} ms");
            assert!(p_ms > 2.0 * s_ms, "ratio {ratio}: plain rise at {h}: {p_ms} ms against {s_ms}");
            // On time: the hit reaches 90 % within 3 ms of when it is due.
            assert!(s_peak.abs() < 3.0, "ratio {ratio}: spliced timing at {h}: {s_peak} ms");
        }
        // Away from the hits the output is the vocoder's (the tone): the same samples.
        let quiet = (hits[0] - (0.02 * SR).round() as i64 + lat) as usize;
        assert_eq!(ys[quiet - 2000..quiet], yp[quiet - 2000..quiet], "ratio {ratio}");
    }
}

#[test]
fn never_splices_when_reading_at_1_or_slower() {
    let mut x = sine(220.0, 1.0, 0.1);
    let hit = noise((0.05 * SR).round() as usize, 3);
    let at = (0.5 * SR).round() as usize;
    for (i, &v) in hit.iter().enumerate() {
        x[at + i] = (x[at + i] as f64 + 2.0 * v as f64 * (-(i as f64) / (0.003 * SR)).exp()) as f32;
    }
    for ratio in [1.0, 0.8, 1.0 / 1.5, 1.02] {
        let mut s = shifter(1);
        run(&mut s, &[x.clone()], ratio, 128);
        assert_eq!(s.splices, 0, "ratio {ratio}");
    }
}

#[test]
fn gives_the_same_samples_whatever_the_block_size() {
    let x = vec![noise(SR_USIZE, 9)];
    let a = run(&mut shifter(1), &x, 1.7, 128);
    let b = run(&mut shifter(1), &x, 1.7, 1000);
    let c = run(&mut shifter(1), &x, 1.7, 37);
    assert_eq!(b, a);
    assert_eq!(c, a);
}

#[test]
fn does_not_click_when_the_ratio_changes_also_to_and_from_pass_through() {
    // 220 Hz sine; the ratio changes every 0.25 s, as when the speed slider or the transpose moves.
    let ratios = [1.0, 1.5, 2.0, 2f64.powf(2.0 / 12.0), 1.0, 0.8, 1.0 / 1.5, 1.0];
    let x = sine(220.0, ratios.len() as f64 * 0.25, 0.5);
    let ratio_at = |i: usize| ratios[(ratios.len() - 1).min((i as f64 / (SR * 0.25)).floor() as usize)];
    let steady = (2.0 * PI * 440.0 * 0.5) / SR; // largest step of a 0.5-amplitude sine at the highest pitch (440 Hz)
    let next = run_with(&mut shifter(1), &[x], ratio_at, 128).remove(0);
    let step = max_step(&next);
    assert!(step < 1.5 * steady, "largest step {step} against {steady}");
}

#[test]
fn keeps_the_stereo_image() {
    // A left-only input stays left-only.
    let l = noise(SR_USIZE, 11);
    let silent = vec![0.0f32; SR_USIZE];
    let ab = run(&mut shifter(2), &[l.clone(), silent], 1.3, 128);
    assert!(rms(&ab[0]) > 0.1);
    assert!(rms(&ab[1]) < 1e-12); // rounding only: the two channels share one complex FFT
    // Identical channels stay identical.
    let cd = run(&mut shifter(2), &[l.clone(), l], 0.7, 128);
    assert_eq!(cd[1], cd[0]);
}

#[test]
fn fills_missing_input_with_silence_and_extra_output_channels_with_zeros() {
    let mut s = shifter(2);
    let input = vec![0.5f32; 128];
    let mut o0 = vec![0.0f32; 128];
    let mut o1 = vec![0.0f32; 128];
    let mut o2 = vec![1.0f32; 128];
    {
        let mut outs: Vec<&mut [f32]> = vec![&mut o0, &mut o1, &mut o2];
        s.process(&[&input], &mut outs, 1.0);
    }
    assert_eq!(o0[0], 0.5);
    assert!(o1.iter().all(|&v| v == 0.0));
    assert!(o2.iter().all(|&v| v == 0.0));
}

#[test]
fn starts_over_from_silence_after_reset() {
    let x = vec![noise(SR_USIZE / 2, 13)];
    let mut s = shifter(1);
    let first = run(&mut s, &x, 1.25, 128);
    s.reset();
    assert_eq!(run(&mut s, &x, 1.25, 128), first);
}

#[test]
fn reset_makes_a_used_shifter_behave_exactly_like_a_new_one() {
    fn run_tone(shifter: &mut PhaseVocoderShifter, seconds: f64, freq: f64, ratio: f64) -> Vec<f32> {
        let block = 128;
        let total = ((seconds * 44100.0 / block as f64).round() as usize) * block;
        let mut out = vec![0.0f32; total];
        let mut o = 0;
        while o < total {
            let input: Vec<f32> = (0..block).map(|i| (0.4 * ((2.0 * PI * freq * (o + i) as f64) / 44100.0).sin()) as f32).collect();
            let mut l = vec![0.0f32; block];
            let mut r = vec![0.0f32; block];
            shifter.process(&[&input, &input], &mut [&mut l, &mut r], ratio);
            out[o..o + block].copy_from_slice(&l);
            o += block;
        }
        out
    }
    let mut used = PhaseVocoderShifter::new(2, 44100.0);
    run_tone(&mut used, 0.5, 330.0, 1.25);
    used.reset();
    let mut fresh = PhaseVocoderShifter::new(2, 44100.0);
    let a = run_tone(&mut used, 0.4, 523.0, 0.8);
    let b = run_tone(&mut fresh, 0.4, 523.0, 0.8);
    assert_eq!(a, b);
}

#[test]
fn defaults_and_helpers_match_the_typescript() {
    assert_eq!(power_of_two_for(44100.0, ANALYSIS_SECONDS), 4096);
    assert_eq!(power_of_two_for(48000.0, ANALYSIS_SECONDS), 4096);
    assert_eq!(synthesis_size_for(44100.0), 1456);
    assert_eq!(synthesis_size_for(48000.0), 1584);
    let s = shifter(2);
    assert_eq!((s.fft_size(), s.synthesis_size(), s.hop(), s.channel_count()), (4096, 1456, 364, 2));
    assert_eq!(s.transients(), TransientMode::Splice);
    assert_eq!(PhaseVocoderShifter::new(0, SR).channel_count(), 1);
    assert!(is_unity_ratio(1.0) && is_unity_ratio(1.00009) && is_unity_ratio(f64::NAN) && is_unity_ratio(f64::INFINITY));
    assert!(!is_unity_ratio(1.0002) && !is_unity_ratio(0.5));
    // Values the TypeScript gives (shifterLatencyFrames(44100, r)).
    assert_eq!(shifter_latency_frames(44100.0, 1.0), 0);
    assert_eq!(shifter_latency_frames(44100.0, 2.0), 2202);
}
