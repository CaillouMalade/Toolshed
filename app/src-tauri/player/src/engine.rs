//! The mixer: six parts in one audio callback, so they cannot drift apart.
//!
//! Two threads share `Shared`:
//! - the **feeder** decodes the parts ahead of the playhead, a block of all of them at a time,
//!   and handles seeks and the A-B loop at the exact frame (it reads up to B, then from A);
//! - the **renderer**, called by the audio callback, mixes each block with the parts' gains
//!   (smoothed over 2 ms), reads the mix at the playback speed like a tape (windowed-sinc
//!   interpolation, which also converts the parts' 44.1 kHz to the device's rate), and puts it
//!   through the phase vocoder to keep or move the pitch, exactly as the desktop app's master
//!   bus does (app/src/mixer/audioEngine.ts).
//!
//! Every control is an atomic the renderer reads once per callback: nothing in the callback
//! waits on a lock or allocates.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use crate::source::Parts;
use crate::vocoder::{sinc_read, PhaseVocoderShifter};

/// Frames decoded per block (93 ms at 44.1 kHz).
pub const BLOCK: usize = 4096;
/// Blocks decoded ahead of the playhead.
pub const AHEAD: usize = 6;
/// Gain changes are smoothed over this long (as GAIN_SMOOTHING_S in audioEngine.ts).
pub const GAIN_SMOOTHING_S: f64 = 0.002;
/// Play and pause fade over this long, so neither clicks.
pub const FADE_S: f64 = 0.005;
pub const MIN_SPEED: f64 = 0.25;
pub const MAX_SPEED: f64 = 2.0;
const RING: usize = 1 << 15;
const NO_LOOP: u64 = u64::MAX;
/// The metronome's click, as the desktop's (audioEngine.ts `ping`): a short 880 Hz tick with a
/// 2 ms attack and an exponential fall to 0.0005 at 35 ms, stopped 10 ms later.
pub const METRONOME_HZ: f64 = 880.0;
pub const METRONOME_SECONDS: f64 = 0.035;
const METRONOME_ATTACK_S: f64 = 0.002;
const METRONOME_FLOOR: f64 = 0.0005;
const METRONOME_TAIL_S: f64 = 0.01;
/// The click's level at 0 dB on the volume slider, and the slider's ends (audioEngine.ts).
pub const METRONOME_LEVEL: f64 = 0.22;
pub const METRONOME_MIN_DB: f64 = -30.0;
pub const METRONOME_MAX_DB: f64 = 12.0;

/// The click's peak level for the slider's `db`: none at the bottom (the desktop's rule).
pub fn metronome_level(on: bool, db: f64) -> f32 {
    if !on || !db.is_finite() || db <= METRONOME_MIN_DB {
        return 0.0;
    }
    (METRONOME_LEVEL * 10f64.powf(db.min(METRONOME_MAX_DB) / 20.0)) as f32
}

/// The click's envelope times its sine, `t` seconds after it starts (0 once it is over).
pub fn click_sample(t: f64, level: f64) -> f64 {
    let env = if t < 0.0 {
        0.0
    } else if t < METRONOME_ATTACK_S {
        level * t / METRONOME_ATTACK_S
    } else if t < METRONOME_SECONDS {
        level * (METRONOME_FLOOR / level).powf((t - METRONOME_ATTACK_S) / (METRONOME_SECONDS - METRONOME_ATTACK_S))
    } else if t < METRONOME_SECONDS + METRONOME_TAIL_S {
        METRONOME_FLOOR
    } else {
        0.0
    };
    env * (2.0 * std::f64::consts::PI * METRONOME_HZ * t).sin()
}

fn f64_bits(v: f64) -> u64 {
    v.to_bits()
}

/// Controls and the playhead, shared between the app, the feeder and the renderer.
pub struct Shared {
    pub playing: AtomicBool,
    pub ended: AtomicBool,
    gains: Vec<AtomicU32>,
    speed: AtomicU64,
    keep_pitch: AtomicBool,
    semitones: AtomicU64,
    /// Bumped by every seek; blocks carry the generation they were read for.
    generation: AtomicU64,
    seek_to: AtomicU64,
    loop_a: AtomicU64,
    loop_b: AtomicU64,
    /// Source frame being heard (after the vocoder's delay), and the device latency in frames.
    position: AtomicU64,
    pub frames: u64,
    pub rate: u32,
    stop: AtomicBool,
    /// Set when the feeder hit an error reading the parts.
    pub fault: std::sync::Mutex<Option<String>>,
    /// The metronome: the click's level (f32 bits, 0 = off) and the beats' frames, which the
    /// renderer copies when their version changes (rarely: once per track).
    metronome_level: AtomicU32,
    beats: std::sync::Mutex<Vec<u64>>,
    beats_version: AtomicU64,
}

impl Shared {
    pub fn new(parts: usize, frames: u64, rate: u32) -> Shared {
        Shared {
            playing: AtomicBool::new(false),
            ended: AtomicBool::new(false),
            gains: (0..parts).map(|_| AtomicU32::new(1.0f32.to_bits())).collect(),
            speed: AtomicU64::new(f64_bits(1.0)),
            keep_pitch: AtomicBool::new(true),
            semitones: AtomicU64::new(f64_bits(0.0)),
            generation: AtomicU64::new(1),
            seek_to: AtomicU64::new(0),
            loop_a: AtomicU64::new(NO_LOOP),
            loop_b: AtomicU64::new(NO_LOOP),
            position: AtomicU64::new(0),
            frames,
            rate,
            stop: AtomicBool::new(false),
            fault: std::sync::Mutex::new(None),
            metronome_level: AtomicU32::new(0),
            beats: std::sync::Mutex::new(Vec::new()),
            beats_version: AtomicU64::new(0),
        }
    }

    /// The track's beats, as frames (sorted here).
    pub fn set_beats(&self, mut frames: Vec<u64>) {
        frames.sort_unstable();
        frames.dedup();
        *self.beats.lock().unwrap_or_else(|e| e.into_inner()) = frames;
        self.beats_version.fetch_add(1, Ordering::AcqRel);
    }

    /// The click's peak level; 0 turns the metronome off.
    pub fn set_metronome_level(&self, level: f32) {
        self.metronome_level.store(level.max(0.0).to_bits(), Ordering::Relaxed);
    }

    pub fn set_gain(&self, part: usize, gain: f32) {
        if let Some(g) = self.gains.get(part) {
            g.store(gain.to_bits(), Ordering::Relaxed);
        }
    }

    pub fn set_speed(&self, speed: f64) {
        self.speed.store(f64_bits(speed.clamp(MIN_SPEED, MAX_SPEED)), Ordering::Relaxed);
    }

    pub fn speed(&self) -> f64 {
        f64::from_bits(self.speed.load(Ordering::Relaxed))
    }

    pub fn set_keep_pitch(&self, keep: bool) {
        self.keep_pitch.store(keep, Ordering::Relaxed);
    }

    pub fn set_semitones(&self, semitones: f64) {
        self.semitones.store(f64_bits(semitones.clamp(-12.0, 12.0)), Ordering::Relaxed);
    }

    /// Jump to `frame`: everything decoded ahead is dropped.
    pub fn seek(&self, frame: u64) {
        let frame = frame.min(self.frames);
        self.seek_to.store(frame, Ordering::Relaxed);
        self.position.store(frame, Ordering::Relaxed);
        self.ended.store(false, Ordering::Relaxed);
        self.generation.fetch_add(1, Ordering::AcqRel);
    }

    /// The A-B loop in frames, or none. The playhead moves into a new loop (to A) when it is
    /// outside it; either way what was decoded ahead is read again for the new loop.
    pub fn set_loop(&self, region: Option<(u64, u64)>) {
        let pos = self.position();
        match region {
            Some((a, b)) if b > a => {
                self.loop_a.store(a.min(self.frames), Ordering::Relaxed);
                self.loop_b.store(b.min(self.frames), Ordering::Relaxed);
                self.seek(if pos < a || pos >= b { a } else { pos });
            }
            _ => {
                self.loop_a.store(NO_LOOP, Ordering::Relaxed);
                self.loop_b.store(NO_LOOP, Ordering::Relaxed);
                self.seek(pos);
            }
        }
    }

    pub fn loop_region(&self) -> Option<(u64, u64)> {
        let (a, b) = (self.loop_a.load(Ordering::Relaxed), self.loop_b.load(Ordering::Relaxed));
        (a != NO_LOOP && b != NO_LOOP).then_some((a, b))
    }

    pub fn position(&self) -> u64 {
        self.position.load(Ordering::Relaxed)
    }
}

/// What the feeder sends: a block of every part, or the end of the track.
pub enum Msg {
    Block { generation: u64, start: u64, frames: usize, data: Vec<Vec<f32>> },
    End { generation: u64 },
}

/// Start the feeder thread over `parts`.
pub fn start_feeder(mut parts: Parts, shared: Arc<Shared>) -> (Receiver<Msg>, JoinHandle<()>) {
    let (tx, rx): (SyncSender<Msg>, Receiver<Msg>) = sync_channel(AHEAD);
    let handle = std::thread::Builder::new()
        .name("toolshed-feeder".into())
        .spawn(move || feeder(&mut parts, &shared, &tx))
        .expect("the feeder thread starts");
    (rx, handle)
}

fn feeder(parts: &mut Parts, shared: &Shared, tx: &SyncSender<Msg>) {
    let mut generation = 0u64;
    let mut cursor = 0u64;
    let mut ended_sent = false;
    let fail = |e: String| {
        *shared.fault.lock().unwrap() = Some(e);
    };
    while !shared.stop.load(Ordering::Relaxed) {
        let g = shared.generation.load(Ordering::Acquire);
        if g != generation {
            generation = g;
            cursor = shared.seek_to.load(Ordering::Relaxed);
            ended_sent = false;
            if let Err(e) = parts.seek(cursor) {
                fail(e);
            }
        }
        let region = shared.loop_region();
        if let Some((a, b)) = region {
            if cursor >= b {
                cursor = a;
                if let Err(e) = parts.seek(a) {
                    fail(e);
                }
            }
        }
        if cursor >= parts.frames {
            if !ended_sent {
                match tx.try_send(Msg::End { generation }) {
                    Ok(()) => ended_sent = true,
                    Err(TrySendError::Disconnected(_)) => return,
                    Err(TrySendError::Full(_)) => {}
                }
            }
            std::thread::sleep(Duration::from_millis(5));
            continue;
        }
        let mut want = BLOCK.min((parts.frames - cursor) as usize);
        if let Some((_, b)) = region {
            want = want.min((b - cursor) as usize);
        }
        let mut data = vec![Vec::new(); 2 * parts.readers.len()];
        let got = match parts.read(&mut data, want) {
            Ok(n) => n.max(want.min(1)), // a part file shorter than the longest: silence
            Err(e) => {
                fail(e);
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        let mut msg = Msg::Block { generation, start: cursor, frames: got.min(want), data };
        cursor += got.min(want) as u64;
        // Wait for room, but stop waiting as soon as a seek makes this block stale.
        loop {
            match tx.try_send(msg) {
                Ok(()) => break,
                Err(TrySendError::Disconnected(_)) => return,
                Err(TrySendError::Full(m)) => {
                    if shared.stop.load(Ordering::Relaxed) || shared.generation.load(Ordering::Acquire) != generation {
                        break;
                    }
                    msg = m;
                    std::thread::sleep(Duration::from_millis(3));
                }
            }
        }
    }
}

pub fn stop_feeder(shared: &Shared) {
    shared.stop.store(true, Ordering::Relaxed);
}

/// The audio callback's side. Owns everything it touches; reads the controls from `Shared`.
pub struct Renderer {
    shared: Arc<Shared>,
    rx: Receiver<Msg>,
    out_rate: u32,
    generation: u64,
    gains: Vec<f32>,
    gain_step: f32,
    ring_l: Vec<f32>,
    ring_r: Vec<f32>,
    ring_frame: Vec<u64>,
    /// Frames written into the rings so far (absolute), and the tape's read position.
    written: u64,
    read: f64,
    /// The track ended for this generation, at `written` frames.
    end_at: Option<u64>,
    vocoder: PhaseVocoderShifter,
    tape_l: Vec<f32>,
    tape_r: Vec<f32>,
    out_l: Vec<f32>,
    out_r: Vec<f32>,
    level: f32,
    fade_step: f32,
    pending: Option<(u64, usize, Vec<Vec<f32>>, usize)>,
    /// The tape's read position for each output frame of the block (NaN where it stood still).
    tape_at: Vec<f64>,
    beats: Vec<u64>,
    beats_version: u64,
    /// The source frame heard at the last output frame, for the metronome's crossings.
    last_heard: Option<u64>,
    /// Output frames since the current click started, if one sounds.
    click_t: Option<u64>,
}

impl Renderer {
    pub fn new(shared: Arc<Shared>, rx: Receiver<Msg>, out_rate: u32, max_block: usize) -> Renderer {
        let parts = shared.gains.len();
        let gains = shared.gains.iter().map(|g| f32::from_bits(g.load(Ordering::Relaxed))).collect();
        Renderer {
            rx,
            out_rate,
            generation: 0,
            gains,
            gain_step: (1.0 - (-1.0 / (GAIN_SMOOTHING_S * shared.rate as f64)).exp()) as f32,
            ring_l: vec![0.0; RING],
            ring_r: vec![0.0; RING],
            ring_frame: vec![0; RING],
            written: 0,
            read: 0.0,
            end_at: None,
            vocoder: PhaseVocoderShifter::new(2, out_rate as f64),
            tape_l: vec![0.0; max_block],
            tape_r: vec![0.0; max_block],
            out_l: vec![0.0; max_block],
            out_r: vec![0.0; max_block],
            level: 0.0,
            fade_step: (1.0 / (FADE_S * out_rate as f64)) as f32,
            pending: None,
            tape_at: vec![f64::NAN; max_block],
            beats: Vec::new(),
            beats_version: 0,
            last_heard: None,
            click_t: None,
            shared: {
                debug_assert_eq!(parts, shared.gains.len());
                shared
            },
        }
    }

    /// The vocoder's delay at the current settings, in output frames.
    pub fn delay_frames(&self) -> usize {
        self.vocoder.latency_frames(self.ratio())
    }

    fn ratio(&self) -> f64 {
        let s = &self.shared;
        let transpose = 2f64.powf(f64::from_bits(s.semitones.load(Ordering::Relaxed)) / 12.0);
        if s.keep_pitch.load(Ordering::Relaxed) { transpose / s.speed() } else { transpose }
    }

    fn reset_for(&mut self, generation: u64) {
        self.generation = generation;
        self.pending = None;
        self.end_at = None;
        let start = self.shared.seek_to.load(Ordering::Relaxed);
        self.written = 0;
        self.read = 0.0;
        self.ring_l.fill(0.0);
        self.ring_r.fill(0.0);
        self.ring_frame.fill(start);
        self.vocoder.reset();
        self.last_heard = None;
    }

    /// Mix decoded blocks into the rings until `need` frames are written (or nothing is ready).
    fn fill(&mut self, need: u64) {
        while self.written < need && self.end_at.is_none() {
            let (start, frames, data, mut at) = match self.pending.take() {
                Some(p) => p,
                None => match self.rx.try_recv() {
                    Ok(Msg::Block { generation, start, frames, data }) if generation == self.generation => (start, frames, data, 0),
                    Ok(Msg::End { generation }) if generation == self.generation => {
                        self.end_at = Some(self.written);
                        // Silence after the last frame, for the interpolator's last reads.
                        for k in 0..64u64 {
                            let i = ((self.written + k) as usize) & (RING - 1);
                            self.ring_l[i] = 0.0;
                            self.ring_r[i] = 0.0;
                        }
                        break;
                    }
                    Ok(_) => continue, // read for a position left since
                    Err(_) => break,   // underrun: the feeder is behind
                },
            };
            let parts = self.gains.len();
            while at < frames && self.written < need + BLOCK as u64 {
                let i = (self.written as usize) & (RING - 1);
                let (mut l, mut r) = (0.0f32, 0.0f32);
                for k in 0..parts {
                    let target = f32::from_bits(self.shared.gains[k].load(Ordering::Relaxed));
                    let g = &mut self.gains[k];
                    *g += (target - *g) * self.gain_step;
                    l += data[2 * k][at] * *g;
                    r += data[2 * k + 1][at] * *g;
                }
                self.ring_l[i] = l;
                self.ring_r[i] = r;
                self.ring_frame[i] = start + at as u64;
                self.written += 1;
                at += 1;
            }
            if at < frames {
                self.pending = Some((start, frames, data, at));
            }
        }
    }

    /// Wait (up to two seconds) until the next `frames` of output are decoded: the tests and
    /// offline renders use it so a slow feeder never shows up as silence.
    pub fn prime(&mut self, frames: usize) {
        let g = self.shared.generation.load(Ordering::Acquire);
        if g != self.generation {
            self.reset_for(g);
        }
        let step = self.shared.speed() * self.shared.rate as f64 / self.out_rate as f64;
        let need = (self.read + frames as f64 * step).ceil() as u64 + crate::vocoder::SINC_HALF_TAPS as u64 + 1;
        for _ in 0..2000 {
            self.fill(need);
            if self.written >= need || self.end_at.is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    /// Fill `out` (interleaved, `channels` per frame) with what is playing.
    pub fn render(&mut self, out: &mut [f32], channels: usize) {
        let frames = out.len() / channels;
        let mut done = 0;
        while done < frames {
            let n = (frames - done).min(self.tape_l.len());
            self.render_block(n);
            for i in 0..n {
                let o = &mut out[(done + i) * channels..(done + i + 1) * channels];
                o[0] = self.out_l[i];
                if channels > 1 {
                    o[1] = self.out_r[i];
                    o[2..].fill(0.0);
                }
            }
            done += n;
        }
    }

    /// Planar output, for the tests and offline checks.
    pub fn render_planar(&mut self, left: &mut [f32], right: &mut [f32]) {
        let mut done = 0;
        while done < left.len() {
            let n = (left.len() - done).min(self.tape_l.len());
            self.render_block(n);
            left[done..done + n].copy_from_slice(&self.out_l[..n]);
            right[done..done + n].copy_from_slice(&self.out_r[..n]);
            done += n;
        }
    }

    fn render_block(&mut self, n: usize) {
        let s = Arc::clone(&self.shared);
        let g = s.generation.load(Ordering::Acquire);
        if g != self.generation {
            self.reset_for(g);
        }
        let playing = s.playing.load(Ordering::Relaxed);
        if !playing && self.level <= 0.0 {
            self.out_l[..n].fill(0.0);
            self.out_r[..n].fill(0.0);
            return;
        }
        let step = s.speed() * s.rate as f64 / self.out_rate as f64;
        let exact = step == 1.0 && self.read.fract() == 0.0;
        let taps = crate::vocoder::SINC_HALF_TAPS as u64 + 1;
        let need = (self.read + n as f64 * step).ceil() as u64 + taps;
        self.fill(need);
        let stretch = step.max(1.0);
        for i in 0..n {
            let target = if playing { 1.0 } else { 0.0 };
            if self.level < target {
                self.level = (self.level + self.fade_step).min(1.0);
            } else if self.level > target {
                self.level = (self.level - self.fade_step).max(0.0);
            }
            let whole = self.read.floor() as u64;
            // An underrun (the feeder is behind) holds the tape where it is; the end of the
            // track lets it run out (the ring past the end was zeroed).
            let ready = match self.end_at {
                Some(end) => whole < end,
                None => whole + if exact { 1 } else { taps } <= self.written,
            };
            let (l, r) = if !ready {
                (0.0, 0.0)
            } else if exact {
                let k = (self.read as usize) & (RING - 1);
                (self.ring_l[k], self.ring_r[k])
            } else {
                // Before the ring starts, sinc_read sees zeros (the rings were cleared on a seek).
                (sinc_read(&self.ring_l, RING - 1, self.read, stretch) as f32, sinc_read(&self.ring_r, RING - 1, self.read, stretch) as f32)
            };
            self.tape_l[i] = l * self.level;
            self.tape_r[i] = r * self.level;
            self.tape_at[i] = if ready && playing { self.read } else { f64::NAN };
            if ready {
                self.read += step;
            }
            if self.level <= 0.0 && !playing {
                self.tape_l[i + 1..n].fill(0.0);
                self.tape_r[i + 1..n].fill(0.0);
                self.tape_at[i + 1..n].fill(f64::NAN);
                break;
            }
        }
        let ratio = self.ratio();
        {
            let (ol, or) = (&mut self.out_l[..n], &mut self.out_r[..n]);
            self.vocoder.process(&[&self.tape_l[..n], &self.tape_r[..n]], &mut [ol, or], ratio);
        }
        // The heard frame: the tape's position, less the vocoder's delay at the tape's speed.
        let delay = self.vocoder.latency_frames(ratio) as f64 * step;
        self.metronome(n, delay);
        let heard = (self.read - delay).max(0.0);
        let frame = if self.written == 0 { s.seek_to.load(Ordering::Relaxed) } else { self.ring_frame[(heard as usize) & (RING - 1)] };
        if s.generation.load(Ordering::Acquire) == self.generation {
            s.position.store(frame, Ordering::Relaxed);
        }
        if let Some(end) = self.end_at {
            if self.read as u64 >= end && heard as u64 >= end.saturating_sub(1) {
                s.playing.store(false, Ordering::Relaxed);
                s.ended.store(true, Ordering::Relaxed);
                s.position.store(s.frames, Ordering::Relaxed);
                self.level = 0.0;
            }
        }
    }

    /// Clicks on the beats the heard sound crosses in this block, added after the vocoder (a
    /// click is never pitch-shifted, as on the desktop), so they follow the speed and the loop.
    fn metronome(&mut self, n: usize, delay: f64) {
        let v = self.shared.beats_version.load(Ordering::Acquire);
        if v != self.beats_version {
            if let Ok(b) = self.shared.beats.try_lock() {
                self.beats.clone_from(&b);
                self.beats_version = v;
            }
        }
        let level = f32::from_bits(self.shared.metronome_level.load(Ordering::Relaxed)) as f64;
        let rate = self.out_rate as f64;
        for i in 0..n {
            let at = self.tape_at[i];
            if level > 0.0 && !self.beats.is_empty() && at.is_finite() {
                let heard = at - delay;
                if heard >= 0.0 && (heard as u64) < self.written {
                    let frame = self.ring_frame[(heard as usize) & (RING - 1)];
                    if let Some(prev) = self.last_heard {
                        // Forward: a beat in (prev, frame]. Back (the loop went round to A): a
                        // beat at the frame just reached.
                        let (lo, hi) = if frame > prev { (prev + 1, frame) } else if frame < prev { (frame, frame) } else { (1, 0) };
                        if lo <= hi {
                            let k = self.beats.partition_point(|&b| b < lo);
                            if k < self.beats.len() && self.beats[k] <= hi {
                                self.click_t = Some(0);
                            }
                        }
                    }
                    self.last_heard = Some(frame);
                }
            }
            if let Some(t) = self.click_t {
                let secs = t as f64 / rate;
                if secs >= METRONOME_SECONDS + METRONOME_TAIL_S || level <= 0.0 {
                    self.click_t = None;
                } else {
                    let v = click_sample(secs, level) as f32;
                    self.out_l[i] += v;
                    self.out_r[i] += v;
                    self.click_t = Some(t + 1);
                }
            }
        }
    }
}
