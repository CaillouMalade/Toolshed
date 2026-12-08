//! The desktop's export, for the phone: the mix you hear as one WAV file, and the parts as WAV
//! files. A one-to-one port of `app/src/mixer/exportMix.ts` (`renderMix`),
//! `app/src/mixer/pitchCorrect.ts` (`correctPitchSteps`) and `app/src/mixer/wav.ts`
//! (`encodeWav`): the parts summed with their gains, read at the speed with linear
//! interpolation (a tape), then, when the pitch is kept or transposed, the whole mix through the
//! same phase vocoder as playback, its delay removed. Same arithmetic (f64 where the TypeScript
//! computes in numbers, f32 where it stores in a Float32Array, JavaScript's `Math.round`), so
//! the phone's file is the desktop's, to the rounding of the 16-bit parts it starts from.
//!
//! The desktop renders from the parts it decoded for playback; the phone reads each FLAC part
//! once, adds it in and drops it, so only the mix is held in memory.

use std::io::Write;
use std::path::Path;

use crate::source::PartReader;
use crate::vocoder::PhaseVocoderShifter;

/// Output channels (exportMix.ts OUTPUT_CHANNELS).
pub const OUTPUT_CHANNELS: usize = 2;
/// Frames per block of the pitch correction (exportMix.ts DEFAULT_BLOCK_FRAMES).
const BLOCK_FRAMES: usize = 1 << 18;
/// Frames decoded from a part at a time.
const READ_FRAMES: usize = 1 << 16;
/// The transpose's range (practice.ts MIN_SEMITONES, MAX_SEMITONES).
const MIN_SEMITONES: f64 = -12.0;
const MAX_SEMITONES: f64 = 12.0;

/// What the export renders (exportMix.ts `MixSettings`), gains in the order of the parts.
#[derive(Debug, Clone)]
pub struct MixSettings {
    pub gains: Vec<f64>,
    pub speed: f64,
    pub keep_pitch: bool,
    pub semitones: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WavFormat {
    Pcm16,
    Float32,
}

impl WavFormat {
    /// The page's names (wav.ts `WavFormat`).
    pub fn parse(s: &str) -> Option<WavFormat> {
        match s {
            "pcm16" => Some(WavFormat::Pcm16),
            "float32" => Some(WavFormat::Float32),
            _ => None,
        }
    }
}

/// Why a render stopped early.
#[derive(Debug)]
pub enum ExportError {
    Cancelled,
    Failed(String),
}

impl From<String> for ExportError {
    fn from(s: String) -> Self {
        ExportError::Failed(s)
    }
}

/// JavaScript's `Math.round`.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// exportMix.ts `isUnitySpeed`.
pub fn is_unity_speed(speed: f64) -> bool {
    !speed.is_finite() || (speed - 1.0).abs() < 1e-6
}

/// practice.ts `clampSemitones`.
fn clamp_semitones(n: f64) -> f64 {
    if !n.is_finite() {
        return 0.0;
    }
    js_round(n).clamp(MIN_SEMITONES, MAX_SEMITONES)
}

/// practice.ts `pitchRatio`.
pub fn pitch_ratio(speed: f64, keep_pitch: bool, semitones: f64) -> f64 {
    let undo_speed = if keep_pitch && speed > 0.0 { 1.0 / speed } else { 1.0 };
    undo_speed * 2f64.powf(clamp_semitones(semitones) / 12.0)
}

/// exportMix.ts `outputFrames`.
pub fn output_frames(frames: usize, speed: f64) -> usize {
    if is_unity_speed(speed) {
        frames
    } else {
        (frames as f64 / speed).ceil() as usize
    }
}

/// exportMix.ts `addResampled`: `gain * source` into `out[from..to)`, the source read at `speed`
/// frames per output frame, linearly interpolated, silence past its end.
pub fn add_resampled(out: &mut [f32], source: &[f32], gain: f64, speed: f64, from: usize, to: usize) {
    if source.is_empty() {
        return;
    }
    let last = source.len() - 1;
    if is_unity_speed(speed) {
        let end = to.min(source.len());
        for i in from..end {
            out[i] = (out[i] as f64 + gain * source[i] as f64) as f32;
        }
        return;
    }
    for i in from..to {
        let pos = i as f64 * speed;
        let i0 = pos.floor();
        if i0 > last as f64 {
            break;
        }
        let i0 = i0 as usize;
        let a = source[i0] as f64;
        let b = if i0 < last { source[i0 + 1] as f64 } else { 0.0 };
        out[i] = (out[i] as f64 + gain * (a + (b - a) * (pos - i0 as f64))) as f32;
    }
}

/// One part, decoded whole, at the track's level (`unscale` undoes `separator.stem_gain`).
pub fn read_part(path: &Path, unscale: f32) -> Result<[Vec<f32>; 2], String> {
    let mut reader = PartReader::open(path)?;
    let mut l = Vec::with_capacity(reader.frames as usize);
    let mut r = Vec::with_capacity(reader.frames as usize);
    let (mut bl, mut br) = (vec![0.0f32; READ_FRAMES], vec![0.0f32; READ_FRAMES]);
    loop {
        let got = reader.read(&mut bl, &mut br)?;
        if got == 0 {
            break;
        }
        l.extend(bl[..got].iter().map(|v| v * unscale));
        r.extend(br[..got].iter().map(|v| v * unscale));
    }
    Ok([l, r])
}

/// One part, decoded block by block into `out` as raw interleaved little-endian float32 stereo
/// at the track's level (the engine's analyses read it in place of the part's file). Returns
/// the frames written.
pub fn write_raw_part(path: &Path, unscale: f32, out: &mut dyn Write) -> Result<u64, String> {
    let mut reader = PartReader::open(path)?;
    let (mut bl, mut br) = (vec![0.0f32; READ_FRAMES], vec![0.0f32; READ_FRAMES]);
    let mut bytes = Vec::with_capacity(READ_FRAMES * 8);
    let mut frames = 0u64;
    loop {
        let got = reader.read(&mut bl, &mut br)?;
        if got == 0 {
            return Ok(frames);
        }
        bytes.clear();
        for i in 0..got {
            bytes.extend_from_slice(&(bl[i] * unscale).to_le_bytes());
            bytes.extend_from_slice(&(br[i] * unscale).to_le_bytes());
        }
        out.write_all(&bytes).map_err(|e| e.to_string())?;
        frames += got as u64;
    }
}

/// exportMix.ts `renderMix` on the parts' files: the two channels of the mix. `progress` gets
/// 0..1; `cancelled` is asked between parts and blocks.
pub fn render_mix(
    parts: &[&Path],
    unscale: f32,
    settings: &MixSettings,
    sample_rate: u32,
    progress: &mut dyn FnMut(f64),
    cancelled: &dyn Fn() -> bool,
) -> Result<[Vec<f32>; 2], ExportError> {
    let speed = if is_unity_speed(settings.speed) { 1.0 } else { settings.speed };
    if !(speed > 0.0) {
        return Err(ExportError::Failed(format!("Invalid speed: {}", settings.speed)));
    }
    // The track's length: the longest part, muted or not (exportMix.ts `trackFrames`).
    let mut track = 0usize;
    for p in parts {
        track = track.max(PartReader::open(p)?.frames as usize);
    }
    let frames = output_frames(track, speed);
    let ratio = pitch_ratio(speed, settings.keep_pitch, settings.semitones);
    let correct_pitch = (ratio - 1.0).abs() > 1e-6;
    let mix_share = if correct_pitch { 0.6 } else { 1.0 };
    let gain_of = |k: usize| settings.gains.get(k).copied().unwrap_or(1.0);
    let active: Vec<usize> = (0..parts.len()).filter(|&k| gain_of(k) > 0.0).collect();
    if active.is_empty() {
        return Err(ExportError::Failed("Every part is muted or at minimum volume: the mix would be silent.".into()));
    }

    let mut out = [vec![0.0f32; frames], vec![0.0f32; frames]];
    progress(0.0);
    // The TypeScript sums block by block, every part in each block; adding one part at a time
    // over the whole track does the same additions in the same order for each sample.
    for (done, &k) in active.iter().enumerate() {
        if cancelled() {
            return Err(ExportError::Cancelled);
        }
        let part = read_part(parts[k], unscale)?;
        for (ch, o) in out.iter_mut().enumerate() {
            add_resampled(o, &part[ch], gain_of(k), speed, 0, frames);
        }
        progress((done + 1) as f64 / active.len() as f64 * mix_share);
    }
    if !correct_pitch {
        progress(1.0);
        return Ok(out);
    }
    if cancelled() {
        return Err(ExportError::Cancelled);
    }
    let corrected = correct_pitch_steps(&out, frames, ratio, sample_rate as f64, BLOCK_FRAMES, &mut |f| {
        progress(mix_share + f * (1.0 - mix_share));
        !cancelled()
    })?;
    progress(1.0);
    Ok(corrected)
}

/// pitchCorrect.ts `correctPitchSteps`: the mix through the shifter a block at a time, fed
/// `latency` frames of extra silence, with as many dropped at the start, so it stays in line
/// with the track. `step` gets the fraction done and answers false to stop.
pub fn correct_pitch_steps(
    input: &[Vec<f32>; 2],
    frames: usize,
    ratio: f64,
    sample_rate: f64,
    block: usize,
    step: &mut dyn FnMut(f64) -> bool,
) -> Result<[Vec<f32>; 2], ExportError> {
    let mut shifter = PhaseVocoderShifter::new(OUTPUT_CHANNELS, sample_rate);
    let latency = shifter.latency_frames(ratio);
    let mut corrected = [vec![0.0f32; frames], vec![0.0f32; frames]];
    let total = frames + latency;
    let mut inputs = [vec![0.0f32; block], vec![0.0f32; block]];
    let mut outputs = [vec![0.0f32; block], vec![0.0f32; block]];
    let mut from = 0;
    while from < total {
        let to = total.min(from + block);
        let n = to - from;
        for (ch, buf) in inputs.iter_mut().enumerate() {
            buf[..n].fill(0.0);
            if from < frames {
                let end = to.min(frames);
                buf[..end - from].copy_from_slice(&input[ch][from..end]);
            }
        }
        {
            let [ol, or] = &mut outputs;
            shifter.process(&[&inputs[0][..n], &inputs[1][..n]], &mut [&mut ol[..n], &mut or[..n]], ratio);
        }
        let skip = latency.saturating_sub(from);
        if skip < n {
            for ch in 0..OUTPUT_CHANNELS {
                let at = from + skip - latency;
                corrected[ch][at..at + n - skip].copy_from_slice(&outputs[ch][skip..n]);
            }
        }
        if !step(to as f64 / total as f64) {
            return Err(ExportError::Cancelled);
        }
        from = to;
    }
    Ok(corrected)
}

/// What `write_wav` wrote.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Written {
    pub bytes: u64,
    /// Largest absolute sample of the input.
    pub peak: f32,
    /// Gain applied before writing (1 unless a 16-bit file had to be turned down).
    pub gain: f64,
}

/// wav.ts `encodeWav`, written as it goes: the same header and samples, byte for byte.
pub fn write_wav(channels: &[Vec<f32>], sample_rate: u32, format: WavFormat, out: &mut dyn Write) -> Result<Written, String> {
    if channels.is_empty() {
        return Err("Nothing to write: no channels".into());
    }
    let frames = channels[0].len();
    if channels.iter().any(|c| c.len() != frames) {
        return Err("Channels have different lengths".into());
    }
    let n_ch = channels.len();
    let float = format == WavFormat::Float32;
    let bytes_per_sample = if float { 4 } else { 2 };
    let block_align = n_ch * bytes_per_sample;
    let data_bytes = frames as u64 * block_align as u64;
    let fmt_bytes: u32 = if float { 18 } else { 16 };
    let fact_bytes: u32 = if float { 12 } else { 0 };
    let header = 12 + 8 + fmt_bytes as u64 + fact_bytes as u64 + 8;
    let total = header + data_bytes;
    if total - 8 > u32::MAX as u64 {
        return Err("This mix is longer than a WAV file can hold (4 GB)".into());
    }
    let mut peak = 0.0f32;
    for c in channels {
        for &v in c {
            if v.is_nan() || v.is_infinite() {
                return Err("The mix contains invalid samples (NaN or infinity)".into());
            }
            peak = peak.max(v.abs());
        }
    }
    let gain = if !float && peak > 1.0 { 1.0 / peak as f64 } else { 1.0 };

    let io = |e: std::io::Error| e.to_string();
    let mut h: Vec<u8> = Vec::with_capacity(header as usize);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&((total - 8) as u32).to_le_bytes());
    h.extend_from_slice(b"WAVEfmt ");
    h.extend_from_slice(&fmt_bytes.to_le_bytes());
    h.extend_from_slice(&(if float { 3u16 } else { 1u16 }).to_le_bytes());
    h.extend_from_slice(&(n_ch as u16).to_le_bytes());
    h.extend_from_slice(&sample_rate.to_le_bytes());
    h.extend_from_slice(&(sample_rate * block_align as u32).to_le_bytes());
    h.extend_from_slice(&(block_align as u16).to_le_bytes());
    h.extend_from_slice(&((bytes_per_sample * 8) as u16).to_le_bytes());
    if float {
        h.extend_from_slice(&0u16.to_le_bytes());
        h.extend_from_slice(b"fact");
        h.extend_from_slice(&4u32.to_le_bytes());
        h.extend_from_slice(&(frames as u32).to_le_bytes());
    }
    h.extend_from_slice(b"data");
    h.extend_from_slice(&(data_bytes as u32).to_le_bytes());
    out.write_all(&h).map_err(io)?;

    let mut buf: Vec<u8> = Vec::with_capacity(1 << 20);
    for i in 0..frames {
        for c in channels {
            if float {
                buf.extend_from_slice(&c[i].to_le_bytes());
            } else {
                let v = js_round(c[i] as f64 * gain * 32767.0).clamp(-32768.0, 32767.0) as i16;
                buf.extend_from_slice(&v.to_le_bytes());
            }
        }
        if buf.len() >= 1 << 20 {
            out.write_all(&buf).map_err(io)?;
            buf.clear();
        }
    }
    out.write_all(&buf).map_err(io)?;
    out.flush().map_err(io)?;
    Ok(Written { bytes: total, peak, gain })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ratio_and_the_length_are_the_desktops() {
        assert_eq!(pitch_ratio(1.0, true, 0.0), 1.0);
        assert_eq!(pitch_ratio(0.5, true, 0.0), 2.0);
        assert_eq!(pitch_ratio(0.5, false, 0.0), 1.0);
        assert!((pitch_ratio(1.0, true, 12.4) - 2.0).abs() < 1e-12);
        assert!((pitch_ratio(1.0, true, 40.0) - 2.0).abs() < 1e-12, "clamped to an octave");
        assert_eq!(output_frames(1000, 1.0), 1000);
        assert_eq!(output_frames(1000, 0.75), 1334);
    }

    #[test]
    fn resampling_reads_like_a_tape() {
        let src = [0.0f32, 1.0, 2.0, 3.0];
        let mut out = vec![0.0f32; 8];
        add_resampled(&mut out, &src, 0.5, 0.5, 0, 8);
        assert_eq!(out, vec![0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 0.75]);
    }

    #[test]
    fn a_16_bit_file_that_would_clip_is_turned_down() {
        let ch = vec![vec![0.5f32, -2.0, 1.0], vec![0.0f32, 0.25, -0.25]];
        let mut bytes = Vec::new();
        let w = write_wav(&ch, 44100, WavFormat::Pcm16, &mut bytes).unwrap();
        assert_eq!(w.gain, 0.5);
        assert_eq!(w.bytes as usize, bytes.len());
        assert_eq!(&bytes[0..4], b"RIFF");
        let s = |i: usize| i16::from_le_bytes([bytes[44 + 2 * i], bytes[45 + 2 * i]]);
        assert_eq!([s(0), s(1), s(2), s(3)], [8192, 0, -32767, 4096]);
        let mut f = Vec::new();
        let w = write_wav(&ch, 44100, WavFormat::Float32, &mut f).unwrap();
        assert_eq!(w.gain, 1.0);
        assert_eq!(f.len(), 58 + 6 * 4);
        assert_eq!(&f[38..42], b"fact");
        assert_eq!(f32::from_le_bytes([f[58 + 8], f[59 + 8], f[60 + 8], f[61 + 8]]), -2.0);
    }
}
