//! Toolshed's native audio engine for phones (docs/mobile/MOBILE-PLAN.md, section 7).
//!
//! The parts of a track play from their FLAC files in one audio callback, in sync, with a gain
//! per part (mute and solo are gains, as in the desktop mixer), speed with the pitch kept or
//! not, transpose, and an A-B loop. Playback lives here, not in the web view, so it carries on
//! with the screen locked and through a fold or unfold.
//!
//! - `source`: the FLAC parts, read in step from any frame;
//! - `engine`: the feeder thread and the renderer (mixing, tape speed, the vocoder);
//! - `vocoder`: the phase vocoder, ported from app/src/mixer/phaseVocoder.ts;
//! - `export`: the desktop's export (the mix as one WAV file, the parts as WAV files);
//! - `Player` (here): the controls the app calls, and the device output.

pub mod engine;
pub mod export;
pub mod source;
pub mod vocoder;

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread::JoinHandle;

use engine::{Renderer, Shared};

/// What the app shows: whether it plays, where, and how long the track is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Status {
    pub playing: bool,
    pub ended: bool,
    pub position_s: f64,
    pub duration_s: f64,
}

pub struct Player {
    shared: Arc<Shared>,
    feeder: Option<JoinHandle<()>>,
    output: Option<output::Output>,
    /// The parts were scaled down to fit 16 bits (result.json `separator.stem_gain`): undone here.
    unscale: f32,
    gains: Vec<f32>,
}

impl Player {
    /// Open the parts and play them on the device. `stem_gain` from result.json (1 if absent).
    #[cfg(feature = "device")]
    pub fn open(paths: &[PathBuf], stem_gain: f32) -> Result<Player, String> {
        let parts = source::Parts::open(paths)?;
        let count = parts.readers.len();
        let rate_hint = parts.rate;
        let (mut player, rx) = Player::without_device(parts, stem_gain);
        let shared = Arc::clone(&player.shared);
        player.output = Some(output::Output::start(move |out_rate, max_block| Renderer::new(shared, rx, out_rate, max_block), rate_hint)?);
        player.set_gains(&vec![1.0; count]);
        Ok(player)
    }

    /// The engine without a device: `renderer` pulls the audio (tests, offline checks).
    pub fn offline(paths: &[PathBuf], stem_gain: f32, out_rate: u32, max_block: usize) -> Result<(Player, Renderer), String> {
        let parts = source::Parts::open(paths)?;
        let count = parts.readers.len();
        let (mut player, rx) = Player::without_device(parts, stem_gain);
        let renderer = Renderer::new(Arc::clone(&player.shared), rx, out_rate, max_block);
        player.set_gains(&vec![1.0; count]);
        Ok((player, renderer))
    }

    fn without_device(parts: source::Parts, stem_gain: f32) -> (Player, std::sync::mpsc::Receiver<engine::Msg>) {
        let count = parts.readers.len();
        let shared = Arc::new(engine::Shared::new(count, parts.frames, parts.rate));
        let (rx, feeder) = engine::start_feeder(parts, Arc::clone(&shared));
        let player = Player {
            shared,
            feeder: Some(feeder),
            output: None,
            unscale: if stem_gain > 0.0 { 1.0 / stem_gain } else { 1.0 },
            gains: vec![1.0; count],
        };
        (player, rx)
    }

    pub fn parts(&self) -> usize {
        self.gains.len()
    }

    pub fn play(&self) {
        if self.shared.ended.load(Ordering::Relaxed) || self.shared.position() >= self.shared.frames {
            self.shared.seek(self.shared.loop_region().map_or(0, |(a, _)| a));
        }
        self.shared.playing.store(true, Ordering::Relaxed);
    }

    pub fn pause(&self) {
        self.shared.playing.store(false, Ordering::Relaxed);
    }

    pub fn seek(&self, seconds: f64) {
        self.shared.seek(self.frame_at(seconds));
    }

    /// One gain per part, in the result's order (the desktop's `effectiveGains`: mute and solo
    /// already applied).
    pub fn set_gains(&mut self, gains: &[f32]) {
        for (k, g) in gains.iter().enumerate().take(self.gains.len()) {
            self.gains[k] = *g;
            self.shared.set_gain(k, g.max(0.0) * self.unscale);
        }
    }

    pub fn set_speed(&self, speed: f64) {
        self.shared.set_speed(speed);
    }

    pub fn set_keep_pitch(&self, keep: bool) {
        self.shared.set_keep_pitch(keep);
    }

    pub fn set_semitones(&self, semitones: f64) {
        self.shared.set_semitones(semitones);
    }

    /// The metronome: the track's beat times in seconds, whether it clicks and the volume
    /// slider's dB (the desktop's `setBeats`, `setMetronome`, `setMetronomeVolume`).
    pub fn set_metronome(&self, beats: &[f64], on: bool, db: f64) {
        let frames = beats.iter().filter(|b| b.is_finite() && **b >= 0.0).map(|&b| self.frame_at(b)).collect();
        self.shared.set_beats(frames);
        self.shared.set_metronome_level(engine::metronome_level(on, db));
    }

    /// The A-B loop in seconds, or none.
    pub fn set_loop(&self, region: Option<(f64, f64)>) {
        self.shared.set_loop(region.map(|(a, b)| (self.frame_at(a), self.frame_at(b))));
    }

    fn frame_at(&self, seconds: f64) -> u64 {
        (seconds.max(0.0) * self.shared.rate as f64).round() as u64
    }

    pub fn status(&self) -> Status {
        let rate = self.shared.rate as f64;
        Status {
            playing: self.shared.playing.load(Ordering::Relaxed),
            ended: self.shared.ended.load(Ordering::Relaxed),
            position_s: self.shared.position() as f64 / rate,
            duration_s: self.shared.frames as f64 / rate,
        }
    }

    /// A problem reading the parts, if there was one (the file was deleted while playing...).
    pub fn fault(&self) -> Option<String> {
        self.shared.fault.lock().unwrap().clone()
    }

    /// Whether the device stream failed (a headset unplugged...) and needs `restart_output`.
    pub fn output_failed(&self) -> bool {
        self.output.as_ref().is_some_and(|o| o.failed())
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        self.shared.playing.store(false, Ordering::Relaxed);
        self.output.take(); // stops the stream first
        engine::stop_feeder(&self.shared);
        if let Some(f) = self.feeder.take() {
            let _ = f.join();
        }
    }
}

#[cfg(feature = "device")]
mod output {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::thread::JoinHandle;

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    use crate::engine::Renderer;

    /// The device stream, owned by a thread of its own (a stream is not `Send` everywhere).
    pub struct Output {
        stop: mpsc::Sender<()>,
        thread: Option<JoinHandle<()>>,
        failed: Arc<AtomicBool>,
    }

    impl Output {
        pub fn start<F>(make: F, _rate_hint: u32) -> Result<Output, String>
        where
            F: FnOnce(u32, usize) -> Renderer + Send + 'static,
        {
            let (stop, stopped) = mpsc::channel::<()>();
            let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
            let failed = Arc::new(AtomicBool::new(false));
            let flag = Arc::clone(&failed);
            let thread = std::thread::Builder::new()
                .name("toolshed-output".into())
                .spawn(move || {
                    let stream = (|| -> Result<cpal::Stream, String> {
                        let host = cpal::default_host();
                        let device = host.default_output_device().ok_or("no audio output device")?;
                        let supported = device.default_output_config().map_err(|e| format!("audio output: {e}"))?;
                        let channels = supported.channels().max(1) as usize;
                        let rate = supported.sample_rate();
                        let config = cpal::StreamConfig { channels: supported.channels(), sample_rate: rate, buffer_size: cpal::BufferSize::Default };
                        let mut renderer = make(rate, 4096);
                        let on_error = move |e: cpal::Error| {
                            eprintln!("audio output: {e}");
                            flag.store(true, Ordering::Relaxed);
                        };
                        let stream = device
                            .build_output_stream::<f32, _, _>(config, move |data: &mut [f32], _| renderer.render(data, channels), on_error, None)
                            .map_err(|e| format!("audio output: {e}"))?;
                        stream.play().map_err(|e| format!("audio output: {e}"))?;
                        Ok(stream)
                    })();
                    match stream {
                        Ok(stream) => {
                            let _ = ready_tx.send(Ok(()));
                            let _ = stopped.recv(); // until the player goes
                            drop(stream);
                        }
                        Err(e) => {
                            let _ = ready_tx.send(Err(e));
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
            ready_rx.recv().map_err(|e| e.to_string())??;
            Ok(Output { stop, thread: Some(thread), failed })
        }

        pub fn failed(&self) -> bool {
            self.failed.load(Ordering::Relaxed)
        }
    }

    impl Drop for Output {
        fn drop(&mut self) {
            let _ = self.stop.send(());
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }
}

#[cfg(not(feature = "device"))]
mod output {
    pub struct Output;
    impl Output {
        pub fn failed(&self) -> bool {
            false
        }
    }
}
