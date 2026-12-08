//! A run folder written by the phone's separation (toolshed-sep) is one the desktop's contract
//! and library read: the same result.json, the same parts, listed and opened alike.

use std::sync::atomic::AtomicBool;

use music_encoder_lib::{config, contract, library};
use toolshed_sep::chunks::Hooks;
use toolshed_sep::decode::write_wav_f32;
use toolshed_sep::model::WindowModel;
use toolshed_sep::pipeline::{process, ModelReport};
use toolshed_sep::SepError;

/// A stand-in separator with HT Demucs 6's sources: each gets a fixed share of the window.
struct Shares {
    names: Vec<String>,
}

impl WindowModel for Shares {
    fn sources(&self) -> &[String] {
        &self.names
    }
    fn segment(&self) -> usize {
        44_100 * 2
    }
    fn separate_window(&mut self, left: &[f32], right: &[f32], out: &mut [Vec<f32>]) -> Result<(), SepError> {
        let s = self.names.len() as f32;
        for k in 0..self.names.len() {
            for (c, x) in [left, right].into_iter().enumerate() {
                out[2 * k + c].clear();
                out[2 * k + c].extend(x.iter().map(|v| v / s));
            }
        }
        Ok(())
    }
}

#[test]
fn the_desktop_reads_a_phone_run() {
    let root = tempfile::tempdir().unwrap();
    // Named as the phone names it (mobile/mod.rs, `mobile_start_run`).
    let run = config::new_run_dir_named(root.path(), "generated", std::time::SystemTime::now());
    std::fs::create_dir_all(&run).unwrap();
    let n = 44_100 * 5;
    let l: Vec<f32> = (0..n).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
    let r: Vec<f32> = (0..n).map(|i| (i as f32 * 0.02).sin() * 0.4).collect();
    let input = run.join("input.wav");
    write_wav_f32(&input, &l, &r).unwrap();
    library::write_track_info(&run, &library::TrackInfo { input: "generated".into(), title: Some("generated".into()), ..Default::default() }).unwrap();

    let names: Vec<String> = ["drums", "bass", "other", "vocals", "guitar", "piano"].iter().map(|s| s.to_string()).collect();
    let mut load = || {
        let model: Box<dyn WindowModel> = Box::new(Shares { names: names.clone() });
        Ok((model, ModelReport { name: "htdemucs_6s".into(), runtime: "test".into(), threads: 1, first_download: false }))
    };
    let cancel = AtomicBool::new(false);
    let hooks = Hooks { progress: &|_, _| {}, cancel: &cancel, pace: &|| {} };
    // The phone's Python answers as the engine's describe() does (its fields, its types).
    let describe = |_: &std::path::Path, names: &[String]| {
        let stems: Vec<serde_json::Value> = names
            .iter()
            .map(|p| serde_json::json!({"name": p, "present": true, "energy_share": 0.17, "rms_dbfs": -21.3,
                                        "active_seconds": 5.0, "active_ranges": [[0.0, 5.0]]}))
            .collect();
        Some(serde_json::json!({
            "description": {"duration_s": 5.0, "sample_rate": 44100, "tempo_bpm": 120.2, "beat_count": 9,
                            "beats": [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5],
                            "meter": {"beats_per_bar": 4, "label": "4/4", "confidence": 0.8, "first_downbeat_s": 0.5},
                            "key": {"tonic": "B", "mode": "minor", "label": "B minor", "correlation": 0.64, "confidence": 0.05,
                                    "runner_up": {"label": "F# minor", "correlation": 0.59}},
                            "key_source": "pitched_parts", "loudness_lufs": -10.5, "peak_dbfs": -6.0, "summary": "s"},
            "stems": stems}))
    };
    process(&input, "generated", &run, &mut load, &hooks, Some(&describe), &|_| {}).unwrap();
    std::fs::remove_file(&input).unwrap();

    let text = std::fs::read_to_string(run.join("result.json")).unwrap();
    let result = contract::load_result(&text, &run).unwrap();
    assert_eq!(result.stems.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), names);
    assert!(result.stems.iter().all(|s| std::path::Path::new(&s.path).is_file()));
    assert_eq!(result.description.tempo_bpm, Some(120.2));
    assert!(run.join("mix.flac").is_file());

    let lib = library::scan(root.path(), None);
    assert_eq!(lib.entries.len(), 1, "listed as a finished track");
    assert!(lib.unfinished.is_empty());
    let entry = &lib.entries[0];
    assert_eq!(entry.title, "generated");
    assert_eq!(entry.model, "htdemucs_6s");
    assert_eq!(entry.parts.len(), 6);
    assert!((entry.duration_s - 5.0).abs() < 0.01);
    let (_, opened) = library::open(root.path(), &entry.id).unwrap();
    assert_eq!(opened.stems.len(), 6);
}
