//! Separate one file on a computer, the way the phone does (for checks against the desktop
//! engine: app/src-tauri/sep/export/parity.py).
//!
//! cargo run --release -p toolshed-sep --example separate -- <onnxruntime library> <graph folder>
//!     <safetensors file> <input> <run folder> [threads]

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use toolshed_sep::chunks::Hooks;
use toolshed_sep::model::{ModelFiles, OnnxDemucs, WindowModel};
use toolshed_sep::pipeline::{process, ModelReport};
use toolshed_sep::weights::{verify_download, Manifest};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 5 {
        eprintln!("usage: separate <onnxruntime library> <graph folder> <safetensors> <input> <run folder> [threads]");
        std::process::exit(2);
    }
    let runtime = PathBuf::from(&args[0]);
    let graph_dir = PathBuf::from(&args[1]);
    let safetensors = PathBuf::from(&args[2]);
    let input = PathBuf::from(&args[3]);
    let run = PathBuf::from(&args[4]);
    let threads: usize = args.get(5).and_then(|t| t.parse().ok()).unwrap_or(4);
    let manifest = Manifest::parse(&std::fs::read_to_string(graph_dir.join("htdemucs_6s.manifest.json")).unwrap()).unwrap();
    let t = Instant::now();
    verify_download(&safetensors, &manifest).unwrap();
    eprintln!("checked the download in {:.2} s", t.elapsed().as_secs_f64());
    let graph = graph_dir.join("htdemucs_6s.graph.onnx");
    let mut load = || {
        let files = ModelFiles { runtime: &runtime, graph: &graph, manifest: &manifest, safetensors: &safetensors };
        let model: Box<dyn WindowModel> = Box::new(OnnxDemucs::load(&files, threads)?);
        Ok((model, ModelReport { name: "htdemucs_6s".into(), runtime: "onnxruntime".into(), threads, first_download: false }))
    };
    let cancel = AtomicBool::new(false);
    let last = std::cell::Cell::new(Instant::now());
    let progress = |done: usize, all: usize| {
        eprintln!("window {done}/{all}: {:.2} s", last.get().elapsed().as_secs_f64());
        last.set(Instant::now());
    };
    let hooks = Hooks { progress: &progress, cancel: &cancel, pace: &|| {} };
    match process(&input, &input.to_string_lossy(), &run, &mut load, &hooks, None, &|e| {
        if e.stage != "separate" {
            eprintln!("{} {:.0}% {}", e.stage, e.percent, e.message)
        }
    }) {
        Ok(p) => println!("{}", p.display()),
        Err(e) => {
            eprintln!("error ({}): {}", e.kind, e.message);
            std::process::exit(1);
        }
    }
}
