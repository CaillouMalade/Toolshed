//! What opening a track costs in `read_stem_pcm`, per file format (storage prototype,
//! docs/ideas/STORAGE.md, "Prototype"). Reads every file as the app does when a track opens:
//! the file from disk, then `prepare_scaled` (decode, undo the gain, 600 waveform peaks, convert
//! to the device's rate), three files at a time (usePlayer.ts PARALLEL_READS).
//!
//!     cargo run -p toolshed-pcm --release --example open_time -- <rate|none> <unscale> <file>...
//!
//! Prints one JSON line: the best of three opens, in seconds, and each file's best time alone.

use std::time::Instant;

const PARALLEL_READS: usize = 3;
const BUCKETS: usize = 600;

fn read_one(path: &str, rate: Option<u32>, unscale: f32) -> f64 {
    let t = Instant::now();
    let bytes = std::fs::read(path).expect("read");
    let out = toolshed_pcm::prepare_scaled(&bytes, rate, BUCKETS, unscale).expect("prepare");
    std::hint::black_box(out);
    t.elapsed().as_secs_f64()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    assert!(args.len() >= 3, "usage: open_time <rate|none> <unscale> <file>...");
    let rate = args[0].parse::<u32>().ok();
    let unscale: f32 = args[1].parse().expect("unscale");
    let files = &args[2..];
    let mut per_file = vec![f64::MAX; files.len()];
    let mut open = f64::MAX;
    for _ in 0..3 {
        let t = Instant::now();
        let next = std::sync::atomic::AtomicUsize::new(0);
        let times = std::sync::Mutex::new(vec![0.0; files.len()]);
        std::thread::scope(|s| {
            for _ in 0..PARALLEL_READS.min(files.len()) {
                s.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if i >= files.len() {
                        break;
                    }
                    let took = read_one(&files[i], rate, unscale);
                    times.lock().unwrap()[i] = took;
                });
            }
        });
        open = open.min(t.elapsed().as_secs_f64());
        for (best, took) in per_file.iter_mut().zip(times.into_inner().unwrap()) {
            *best = best.min(took);
        }
    }
    let alone: Vec<f64> = files.iter().map(|f| read_one(f, rate, unscale)).collect();
    println!(
        "{{\"open_s\": {open:.3}, \"files\": {}, \"per_file_in_parallel_s\": {:?}, \"per_file_alone_s\": {:?}}}",
        files.len(),
        per_file.iter().map(|v| (v * 1000.0).round() / 1000.0).collect::<Vec<_>>(),
        alone.iter().map(|v| (v * 1000.0).round() / 1000.0).collect::<Vec<_>>()
    );
}
