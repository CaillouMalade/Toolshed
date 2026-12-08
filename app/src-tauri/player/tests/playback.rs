//! The engine rendered offline (no audio device) on generated FLAC parts.

use std::path::{Path, PathBuf};

use flacenc::bitsink::ByteSink;
use flacenc::component::BitRepr;
use flacenc::error::Verify;
use toolshed_player::engine::Renderer;
use toolshed_player::Player;

const RATE: u32 = 44_100;

fn write_part(path: &Path, left: &[f32], right: &[f32]) {
    let ints: Vec<i32> = left
        .iter()
        .zip(right)
        .flat_map(|(l, r)| [(l * 32768.0).round() as i32, (r * 32768.0).round() as i32])
        .collect();
    let config = flacenc::config::Encoder::default().into_verified().unwrap();
    let src = flacenc::source::MemSource::from_samples(&ints, 2, 16, RATE as usize);
    let stream = flacenc::encode_with_fixed_block_size(&config, src, config.block_size).unwrap();
    let mut sink = ByteSink::new();
    stream.write(&mut sink).unwrap();
    let mut bytes = sink.into_inner();
    // As toolshed-sep's flac.rs does: the minimum block size excludes the last block.
    let (min, max) = bytes[8..12].split_at_mut(2);
    min.copy_from_slice(max);
    std::fs::write(path, bytes).unwrap();
}

/// What a part sounds like once stored in 16 bits.
fn q(v: f32) -> f32 {
    (v * 32768.0).round() / 32768.0
}

struct Track {
    _dir: tempfile::TempDir,
    paths: Vec<PathBuf>,
    /// Each part's left and right, as stored.
    parts: Vec<(Vec<f32>, Vec<f32>)>,
}

fn track(seconds: f64, freqs: &[f64]) -> Track {
    let dir = tempfile::tempdir().unwrap();
    let n = (seconds * RATE as f64) as usize;
    let mut paths = Vec::new();
    let mut parts = Vec::new();
    for (k, f) in freqs.iter().enumerate() {
        let l: Vec<f32> = (0..n).map(|i| q((0.25 * (2.0 * std::f64::consts::PI * f * i as f64 / RATE as f64).sin()) as f32)).collect();
        // The right side differs (a little noise-like ramp), so left and right can't be swapped unnoticed.
        let r: Vec<f32> = (0..n).map(|i| q(l[i] * 0.5 + 0.01 * ((i * (k + 3)) % 97) as f32 / 97.0)).collect();
        let path = dir.path().join(format!("p{k}.flac"));
        write_part(&path, &l, &r);
        paths.push(path);
        parts.push((l, r));
    }
    Track { _dir: dir, paths, parts }
}

fn render(r: &mut Renderer, frames: usize, block: usize) -> (Vec<f32>, Vec<f32>) {
    let (mut l, mut rr) = (vec![0.0; frames], vec![0.0; frames]);
    let mut at = 0;
    while at < frames {
        let n = block.min(frames - at);
        r.prime(n);
        r.render_planar(&mut l[at..at + n], &mut rr[at..at + n]);
        at += n;
    }
    (l, rr)
}

fn sum_at(t: &Track, gains: &[f32], frame: usize) -> (f32, f32) {
    t.parts.iter().zip(gains).fold((0.0, 0.0), |(a, b), ((l, r), g)| (a + l[frame] * g, b + r[frame] * g))
}

/// Positive-going zero crossings per second.
fn frequency(x: &[f32], rate: f64) -> f64 {
    let crossings = x.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
    crossings as f64 * rate / x.len() as f64
}

/// After the 5 ms fade-in, frames are compared from here.
const SETTLED: usize = 400;

#[test]
fn the_parts_play_in_sync_and_add_up_exactly() {
    let t = track(2.0, &[110.0, 220.5, 333.3]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.play();
    let (l, rr) = render(&mut r, 80_000, 480);
    for i in SETTLED..80_000 {
        let (a, b) = sum_at(&t, &[1.0, 1.0, 1.0], i);
        assert!((l[i] - a).abs() < 1e-6 && (rr[i] - b).abs() < 1e-6, "frame {i}: {} vs {a}", l[i]);
    }
}

#[test]
fn a_muted_part_goes_and_a_soloed_one_stays() {
    let t = track(1.0, &[110.0, 220.5, 333.3]);
    let (mut player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.set_gains(&[0.0, 1.0, 0.0]); // the desktop's effectiveGains for "solo part 2"
    player.play();
    let (l, _) = render(&mut r, 20_000, 256);
    for i in 2_000..20_000 {
        assert!((l[i] - t.parts[1].0[i]).abs() < 1e-5, "frame {i}");
    }
    player.set_gains(&[0.5, 0.0, 1.0]);
    let (l2, _) = render(&mut r, 10_000, 256);
    for i in 2_000..10_000 {
        let (a, _) = sum_at(&t, &[0.5, 0.0, 1.0], 20_000 + i);
        assert!((l2[i] - a).abs() < 1e-5, "frame {i} after the change");
    }
}

#[test]
fn a_seek_plays_from_the_exact_frame() {
    let t = track(2.0, &[110.0, 220.5]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.seek(1.0);
    player.play();
    let (l, _) = render(&mut r, 20_000, 512);
    for i in SETTLED..20_000 {
        let (a, _) = sum_at(&t, &[1.0, 1.0], RATE as usize + i);
        assert!((l[i] - a).abs() < 1e-6, "frame {i}");
    }
    let pos = player.status().position_s;
    assert!((pos - (1.0 + 20_000.0 / RATE as f64)).abs() < 0.001, "position {pos}");
}

#[test]
fn the_loop_goes_back_to_a_at_the_exact_frame() {
    let t = track(2.0, &[110.0, 220.5]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.set_loop(Some((0.5, 1.0)));
    assert!((player.status().position_s - 0.5).abs() < 1e-9, "a new loop moves the playhead to A");
    player.play();
    let len = RATE as usize / 2;
    let a = RATE as usize / 2;
    let (l, _) = render(&mut r, 3 * len + 1000, 333);
    for i in SETTLED..3 * len + 1000 {
        let (want, _) = sum_at(&t, &[1.0, 1.0], a + i % len);
        assert!((l[i] - want).abs() < 1e-6, "frame {i}");
    }
    let pos = player.status().position_s;
    assert!((0.5..1.0).contains(&pos), "position {pos} stays in the loop");
    player.set_loop(None);
    let (l2, _) = render(&mut r, 30_000, 512);
    // Loop off: it plays on past B.
    assert!(l2.iter().any(|v| v.abs() > 0.1));
    assert!(player.status().position_s > 1.0);
}

#[test]
fn half_speed_keeps_the_pitch_when_asked() {
    let t = track(4.0, &[440.0]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.set_speed(0.5);
    player.play();
    let (l, _) = render(&mut r, 2 * RATE as usize, 512);
    let f = frequency(&l[RATE as usize / 2..], RATE as f64);
    assert!((f - 440.0).abs() < 4.0, "pitch kept: {f} Hz");
    let pos = player.status().position_s;
    assert!((0.85..1.0).contains(&pos), "two seconds at half speed: {pos} s of the track");

    player.set_keep_pitch(false);
    let (l2, _) = render(&mut r, RATE as usize, 512);
    let f2 = frequency(&l2[RATE as usize / 4..], RATE as f64);
    assert!((f2 - 220.0).abs() < 3.0, "like a tape: {f2} Hz");
}

#[test]
fn transpose_moves_the_pitch_at_full_speed() {
    let t = track(3.0, &[440.0]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.set_semitones(2.0);
    player.play();
    let (l, _) = render(&mut r, RATE as usize * 2, 512);
    let f = frequency(&l[RATE as usize / 2..], RATE as f64);
    let want = 440.0 * 2f64.powf(2.0 / 12.0);
    assert!((f - want).abs() < 4.0, "{f} Hz, want {want}");
}

#[test]
fn a_48_khz_device_hears_the_same_pitch() {
    let t = track(2.0, &[440.0]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, 48_000, 512).unwrap();
    player.play();
    let (l, _) = render(&mut r, 48_000, 480);
    let f = frequency(&l[4_800..], 48_000.0);
    assert!((f - 440.0).abs() < 3.0, "{f} Hz");
    let pos = player.status().position_s;
    assert!((pos - 1.0).abs() < 0.01, "one second played: {pos}");
}

#[test]
fn the_end_of_the_track_stops_and_play_starts_again() {
    let t = track(0.5, &[220.0]);
    let (player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.play();
    render(&mut r, RATE as usize, 512);
    let s = player.status();
    assert!(!s.playing && s.ended, "{s:?}");
    assert!((s.position_s - 0.5).abs() < 1e-6);
    player.play();
    let (l, _) = render(&mut r, 5_000, 512);
    assert!(l[SETTLED..].iter().any(|v| v.abs() > 0.1), "plays again from the start");
    assert!(player.status().position_s < 0.2);
}

#[test]
fn the_stem_gain_is_undone() {
    let t = track(1.0, &[110.0]);
    let (player, mut r) = Player::offline(&t.paths, 0.5, RATE, 512).unwrap();
    player.play();
    let (l, _) = render(&mut r, 10_000, 512);
    for i in 2_000..10_000 {
        assert!((l[i] - 2.0 * t.parts[0].0[i]).abs() < 1e-5);
    }
}

#[test]
fn the_peaks_follow_the_loudest_sample_of_each_slice() {
    let t = track(2.0, &[220.0]);
    let peaks = toolshed_player::source::peaks(&t.paths[0], 10).unwrap();
    assert_eq!(peaks.len(), 10);
    let (l, r) = &t.parts[0];
    let n = l.len();
    for (b, p) in peaks.iter().enumerate() {
        let (from, to) = (b * n / 10, (b + 1) * n / 10);
        let want = (from..to).map(|i| l[i].abs().max(r[i].abs())).fold(0.0f32, f32::max);
        assert!((p - want).abs() < 1e-6, "slice {b}: {p} vs {want}");
    }
}

/// Where each click starts: a non-zero frame after at least 20 ms of silence (from 2000 frames
/// on, once the parts' gains have gone to 0 from the 1 they open at).
fn click_starts(x: &[f32]) -> Vec<usize> {
    let mut starts = Vec::new();
    let mut quiet = usize::MAX;
    for (i, v) in x.iter().enumerate() {
        if v.abs() > 1e-6 {
            if quiet > 882 && i >= 2000 {
                starts.push(i);
            }
            quiet = 0;
        } else {
            quiet = quiet.saturating_add(1);
        }
    }
    starts
}

#[test]
fn the_metronome_clicks_on_each_beat_as_the_desktop_does() {
    let t = track(2.0, &[110.0]);
    let (mut player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.set_gains(&[0.0]); // only the clicks are heard
    player.set_metronome(&[0.25, 0.75, 1.25], true, 0.0);
    player.play();
    let (l, rr) = render(&mut r, RATE as usize * 3 / 2, 480);
    let starts = click_starts(&l);
    assert_eq!(starts.len(), 3, "{starts:?}");
    for (s, beat) in starts.iter().zip([0.25, 0.75, 1.25]) {
        let at = beat * RATE as f64;
        assert!((*s as f64 - at).abs() <= 2.0, "click at {s}, beat at {at}");
        // 880 Hz, peaking near 0.22 (0 dB) and over within 45 ms.
        let click = &l[*s..*s + 1985];
        let peak = click.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!((0.17..=0.221).contains(&peak), "peak {peak}");
        let after: Vec<(usize, f32)> = l[*s + 1990..*s + 2200].iter().copied().enumerate().filter(|(_, v)| v.abs() > 1e-9).take(5).collect();
        assert!(after.is_empty(), "{after:?}");
        assert!((frequency(&click[..1500], RATE as f64) - 880.0).abs() < 40.0);
        assert!(l[*s..*s + 1985].iter().zip(&rr[*s..*s + 1985]).all(|(a, b)| (a - b).abs() < 1e-9), "the same click on both sides");
    }
    // The slider's bottom turns it off; +6 dB doubles it.
    player.set_metronome(&[1.75], true, -30.0);
    let (l2, _) = render(&mut r, RATE as usize / 2, 480);
    assert!(l2.iter().all(|v| v.abs() < 1e-9));
    assert!((engine_level(6.0) / engine_level(0.0) - 1.995).abs() < 0.01);
}

fn engine_level(db: f64) -> f32 {
    toolshed_player::engine::metronome_level(true, db)
}

#[test]
fn the_metronome_follows_the_loop_and_the_speed() {
    let t = track(2.0, &[110.0]);
    let (mut player, mut r) = Player::offline(&t.paths, 1.0, RATE, 512).unwrap();
    player.set_gains(&[0.0]);
    player.set_metronome(&[0.25, 0.5, 1.5], true, 0.0);
    player.set_loop(Some((0.2, 0.7)));
    player.play();
    // Three passes of the loop: two beats in each, none from outside it.
    let (l, _) = render(&mut r, (RATE as f64 * 1.45) as usize, 256);
    assert_eq!(click_starts(&l).len(), 6);
    // At half speed the beats come twice as far apart.
    player.set_loop(None);
    player.seek(0.0);
    player.set_speed(0.5);
    let (l, _) = render(&mut r, RATE as usize * 3 / 2, 256);
    let starts = click_starts(&l);
    assert_eq!(starts.len(), 2, "{starts:?}");
    let gap = (starts[1] - starts[0]) as f64 / RATE as f64;
    assert!((gap - 0.5).abs() < 0.02, "gap {gap}");
}

#[test]
fn the_export_at_the_tracks_speed_is_the_sum_of_the_parts_as_mixed() {
    use toolshed_player::export::{render_mix, MixSettings};
    let t = track(1.0, &[110.0, 220.5, 333.3]);
    let paths: Vec<&Path> = t.paths.iter().map(|p| p.as_path()).collect();
    let settings = MixSettings { gains: vec![0.5, 0.0, 1.25], speed: 1.0, keep_pitch: true, semitones: 0.0 };
    let mut last = 0.0;
    let [l, r] = render_mix(&paths, 1.0, &settings, RATE, &mut |f| last = f, &|| false).unwrap();
    assert_eq!(last, 1.0);
    assert_eq!(l.len(), t.parts[0].0.len());
    for i in 0..l.len() {
        let want = |c: usize| {
            let p = |k: usize| if c == 0 { t.parts[k].0[i] } else { t.parts[k].1[i] };
            ((0.0f32 as f64 + 0.5 * p(0) as f64) as f32 as f64 + 1.25 * p(2) as f64) as f32
        };
        assert_eq!((l[i], r[i]), (want(0), want(1)), "frame {i}");
    }
}

#[test]
fn a_slowed_export_keeps_the_pitch_through_the_desktops_shifter() {
    use toolshed_player::export::{add_resampled, correct_pitch_steps, render_mix, ExportError, MixSettings};
    let t = track(1.0, &[220.0]);
    let paths: Vec<&Path> = t.paths.iter().map(|p| p.as_path()).collect();
    let settings = MixSettings { gains: vec![1.0], speed: 0.8, keep_pitch: true, semitones: 0.0 };
    let [l, _] = render_mix(&paths, 1.0, &settings, RATE, &mut |_| {}, &|| false).unwrap();
    assert_eq!(l.len(), (t.parts[0].0.len() as f64 / 0.8).ceil() as usize);
    // The tape at 0.8x, then the shifter at 1/0.8, in blocks: as the steps do it by hand.
    let n = l.len();
    let mut tape = [vec![0.0f32; n], vec![0.0f32; n]];
    add_resampled(&mut tape[0], &t.parts[0].0, 1.0, 0.8, 0, n);
    add_resampled(&mut tape[1], &t.parts[0].1, 1.0, 0.8, 0, n);
    let [want, _] = correct_pitch_steps(&tape, n, 1.0 / 0.8, RATE as f64, 4096, &mut |_| true).unwrap();
    assert_eq!(l, want, "the block size does not change the result");
    // The pitch is the track's: 220 Hz, not 176.
    let f = frequency(&l[8000..40000], RATE as f64);
    assert!((f - 220.0).abs() < 3.0, "{f} Hz");
    // Cancelled between parts.
    let stop = render_mix(&paths, 1.0, &settings, RATE, &mut |_| {}, &|| true);
    assert!(matches!(stop, Err(ExportError::Cancelled)));
}

#[test]
fn a_part_decodes_to_raw_float_at_the_tracks_level() {
    use toolshed_player::export::write_raw_part;
    let t = track(0.5, &[110.0]);
    let mut out = Vec::new();
    let frames = write_raw_part(&t.paths[0], 2.0, &mut out).unwrap();
    let (l, r) = &t.parts[0];
    assert_eq!(frames as usize, l.len());
    assert_eq!(out.len(), l.len() * 8);
    let v: Vec<f32> = out.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    for i in 0..l.len() {
        assert_eq!((v[2 * i], v[2 * i + 1]), (2.0 * l[i], 2.0 * r[i]), "frame {i}");
    }
}

/// For the side-by-side check with the desktop's TypeScript export (a throwaway script outside
/// the repository renders the same decoded parts with exportMix.ts and wav.ts): writes the
/// parts, this crate's mix and its 16-bit WAV into the folder named by EXPORT_PARITY_DIR.
#[test]
#[ignore]
fn export_for_the_typescript() {
    use toolshed_player::export::{read_part, render_mix, write_wav, MixSettings, WavFormat};
    let dir = PathBuf::from(std::env::var("EXPORT_PARITY_DIR").expect("EXPORT_PARITY_DIR"));
    let t = track(3.0, &[110.0, 220.5, 333.3]);
    let raw = |name: &str, v: &[f32]| std::fs::write(dir.join(name), v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>()).unwrap();
    for (k, p) in t.paths.iter().enumerate() {
        let [l, r] = read_part(p, 1.0).unwrap();
        raw(&format!("part{k}_l.f32"), &l);
        raw(&format!("part{k}_r.f32"), &r);
    }
    let paths: Vec<&Path> = t.paths.iter().map(|p| p.as_path()).collect();
    for (name, speed, keep, st) in [("a", 0.75, true, 2.0), ("b", 1.0, true, -3.0), ("c", 1.3, false, 0.0), ("d", 1.0, true, 0.0)] {
        let settings = MixSettings { gains: vec![0.7, 0.3, 1.1], speed, keep_pitch: keep, semitones: st };
        let mix = render_mix(&paths, 1.0, &settings, RATE, &mut |_| {}, &|| false).unwrap();
        raw(&format!("{name}_l.f32"), &mix[0]);
        raw(&format!("{name}_r.f32"), &mix[1]);
        let mut f = std::fs::File::create(dir.join(format!("{name}.wav"))).unwrap();
        write_wav(&mix, RATE, WavFormat::Pcm16, &mut f).unwrap();
    }
}
