//! Any audio file the phone gets, decoded to 44.1 kHz stereo float (what the desktop's ffmpeg
//! step gives the engine): Symphonia for the formats it has (MP3, AAC and ALAC in MP4/M4A,
//! FLAC, Ogg Vorbis, WAV, AIFF, Matroska/WebM containers), and the rate converter the desktop
//! app already uses (toolshed-pcm). Opus has no Symphonia decoder; the Android layer decodes
//! what Symphonia can't with the phone's own decoders and hands a WAV over instead.

use std::fs::File;
use std::path::Path;

use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

use crate::SepError;

pub const RATE: u32 = 44_100;

pub struct Decoded {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub original_rate: u32,
    pub original_channels: u32,
    pub codec: String,
    pub container: String,
}

/// Decode `path` to 44.1 kHz stereo. Mono is copied to both sides; more than two channels keep
/// the first two (front left and right).
pub fn decode_file(path: &Path) -> Result<Decoded, SepError> {
    let file = File::open(path).map_err(|e| SepError::input(format!("cannot open the file: {e}")))?;
    let mut hint = Hint::new();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !ext.is_empty() {
        hint.with_extension(&ext);
    }
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut format = symphonia::default::get_probe()
        .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
        .map_err(|e| SepError::decode(format!("this file's format is not one the app can read ({e})")))?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| SepError::decode("the file has no audio"))?;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or_else(|| SepError::decode("the file's audio has no codec the app knows"))?
        .clone();
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .map_err(|e| SepError::decode(format!("no decoder for this file's audio ({e})")))?;
    let codec = format!("{:?}", params.codec);

    let (mut left, mut right) = (Vec::new(), Vec::new());
    let mut rate = 0u32;
    let mut channels = 0usize;
    let mut interleaved: Vec<f32> = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymError::ResetRequired) => break,
            Err(e) => return Err(SepError::decode(format!("the file is damaged ({e})"))),
        };
        if packet.track_id != track_id {
            continue;
        }
        let buf = match decoder.decode(&packet) {
            Ok(b) => b,
            Err(SymError::DecodeError(_)) => continue, // one bad packet: skip it, as ffmpeg does
            Err(e) => return Err(SepError::decode(format!("the audio could not be decoded ({e})"))),
        };
        let spec = buf.spec();
        if rate == 0 {
            rate = spec.rate();
            channels = spec.channels().count().max(1);
        }
        interleaved.resize(buf.samples_interleaved(), 0.0);
        buf.copy_to_slice_interleaved(&mut interleaved);
        let ch = spec.channels().count().max(1);
        for frame in interleaved.chunks_exact(ch) {
            left.push(frame[0]);
            right.push(if ch > 1 { frame[1] } else { frame[0] });
        }
    }
    if left.is_empty() {
        return Err(SepError::decode("the file holds no audio samples"));
    }
    if rate != RATE {
        let r = toolshed_pcm::Resampler::new(rate, RATE);
        left = r.process(&left);
        right = r.process(&right);
    }
    Ok(Decoded {
        left,
        right,
        original_rate: rate,
        original_channels: channels as u32,
        codec,
        container: ext,
    })
}

/// A 16-bit or float WAV, for the tests and the generated check mix.
pub fn write_wav_f32(path: &Path, left: &[f32], right: &[f32]) -> std::io::Result<()> {
    use std::io::Write;
    let frames = left.len();
    let data = (frames * 8) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&3u16.to_le_bytes()); // IEEE float
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&RATE.to_le_bytes());
    out.extend_from_slice(&(RATE * 8).to_le_bytes());
    out.extend_from_slice(&8u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for i in 0..frames {
        out.extend_from_slice(&left[i].to_le_bytes());
        out.extend_from_slice(&right[i].to_le_bytes());
    }
    File::create(path)?.write_all(&out)
}
