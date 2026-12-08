//! The parts on disk: one FLAC file per part, read in step from any frame.
//!
//! Playback streams the parts instead of decoding them into memory (plan, section 3.6): six
//! decoded parts of a 3-minute song are 380 MB in float; streamed, a few hundred kilobytes.

use std::fs::File;
use std::path::{Path, PathBuf};

use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Timestamp;

/// One part's file, decoded on demand into a small buffer.
pub struct PartReader {
    path: PathBuf,
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track_id: u32,
    pub rate: u32,
    pub frames: u64,
    /// Decoded frames not handed out yet, and the frame number of the first one.
    left: Vec<f32>,
    right: Vec<f32>,
    taken: usize,
    /// Frames still to drop after a seek (the seek lands on a frame boundary before the target).
    skip: u64,
    interleaved: Vec<f32>,
    ended: bool,
}

fn err(path: &Path, what: impl std::fmt::Display) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    format!("{name}: {what}")
}

impl PartReader {
    pub fn open(path: &Path) -> Result<PartReader, String> {
        let file = File::open(path).map_err(|e| err(path, e))?;
        let mut hint = Hint::new();
        hint.with_extension("flac");
        let mss = MediaSourceStream::new(Box::new(file), Default::default());
        let format = symphonia::default::get_probe()
            .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
            .map_err(|e| err(path, e))?;
        let track = format.default_track(TrackType::Audio).ok_or_else(|| err(path, "no audio"))?;
        let params = track.codec_params.as_ref().and_then(|p| p.audio()).ok_or_else(|| err(path, "no audio"))?.clone();
        let rate = params.sample_rate.ok_or_else(|| err(path, "no sample rate"))?;
        let frames = track.num_frames.ok_or_else(|| err(path, "unknown length"))?;
        let track_id = track.id;
        let decoder = symphonia::default::get_codecs()
            .make_audio_decoder(&params, &AudioDecoderOptions::default())
            .map_err(|e| err(path, e))?;
        Ok(PartReader {
            path: path.to_path_buf(),
            format,
            decoder,
            track_id,
            rate,
            frames,
            left: Vec::new(),
            right: Vec::new(),
            taken: 0,
            skip: 0,
            interleaved: Vec::new(),
            ended: false,
        })
    }

    /// Go to `frame` (sample-accurate).
    pub fn seek(&mut self, frame: u64) -> Result<(), String> {
        self.left.clear();
        self.right.clear();
        self.taken = 0;
        self.ended = frame >= self.frames;
        self.skip = 0;
        if self.ended {
            return Ok(());
        }
        let to = SeekTo::Timestamp { ts: Timestamp::new(frame as i64), track_id: self.track_id };
        let seeked = self.format.seek(SeekMode::Accurate, to).map_err(|e| err(&self.path, e))?;
        self.decoder.reset();
        self.skip = (seeked.required_ts.get() - seeked.actual_ts.get()).max(0) as u64;
        Ok(())
    }

    /// Decode the next packet into the buffer; false at the end of the file.
    fn refill(&mut self) -> Result<bool, String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(Some(p)) => p,
                Ok(None) => return Ok(false),
                Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(false),
                Err(e) => return Err(err(&self.path, e)),
            };
            if packet.track_id != self.track_id {
                continue;
            }
            let buf = match self.decoder.decode(&packet) {
                Ok(b) => b,
                Err(SymError::DecodeError(_)) => continue,
                Err(e) => return Err(err(&self.path, e)),
            };
            let ch = buf.spec().channels().count().max(1);
            self.interleaved.resize(buf.samples_interleaved(), 0.0);
            buf.copy_to_slice_interleaved(&mut self.interleaved);
            self.left.clear();
            self.right.clear();
            self.taken = 0;
            for f in self.interleaved.chunks_exact(ch) {
                self.left.push(f[0]);
                self.right.push(if ch > 1 { f[1] } else { f[0] });
            }
            if self.skip > 0 {
                let drop = (self.skip as usize).min(self.left.len());
                self.taken = drop;
                self.skip -= drop as u64;
                if self.taken == self.left.len() {
                    continue;
                }
            }
            return Ok(true);
        }
    }

    /// Up to `l.len()` frames into `l` and `r`; fewer only at the end of the file.
    pub fn read(&mut self, l: &mut [f32], r: &mut [f32]) -> Result<usize, String> {
        let want = l.len();
        let mut got = 0;
        while got < want && !self.ended {
            if self.taken == self.left.len() && !self.refill()? {
                self.ended = true;
                break;
            }
            let n = (self.left.len() - self.taken).min(want - got);
            l[got..got + n].copy_from_slice(&self.left[self.taken..self.taken + n]);
            r[got..got + n].copy_from_slice(&self.right[self.taken..self.taken + n]);
            self.taken += n;
            got += n;
        }
        Ok(got)
    }
}

/// Every part of a track, read in step.
pub struct Parts {
    pub readers: Vec<PartReader>,
    pub frames: u64,
    pub rate: u32,
}

impl Parts {
    pub fn open(paths: &[PathBuf]) -> Result<Parts, String> {
        let readers: Vec<PartReader> = paths.iter().map(|p| PartReader::open(p)).collect::<Result<_, _>>()?;
        let first = readers.first().ok_or("no parts")?;
        let rate = first.rate;
        if readers.iter().any(|r| r.rate != rate) {
            return Err("the parts have different sample rates".into());
        }
        let frames = readers.iter().map(|r| r.frames).max().unwrap_or(0);
        Ok(Parts { readers, frames, rate })
    }

    pub fn seek(&mut self, frame: u64) -> Result<(), String> {
        self.readers.iter_mut().try_for_each(|r| r.seek(frame))
    }

    /// `out[2 * part + channel]`, each `frames` long; a part that ends early is padded with
    /// silence. Returns the frames read from the longest part.
    pub fn read(&mut self, out: &mut [Vec<f32>], frames: usize) -> Result<usize, String> {
        let mut most = 0;
        for (k, reader) in self.readers.iter_mut().enumerate() {
            let (a, b) = out.split_at_mut(2 * k + 1);
            let (l, r) = (&mut a[2 * k], &mut b[0]);
            l.resize(frames, 0.0);
            r.resize(frames, 0.0);
            let got = reader.read(&mut l[..frames], &mut r[..frames])?;
            l[got..].fill(0.0);
            r[got..].fill(0.0);
            most = most.max(got);
        }
        Ok(most)
    }
}

/// The loudest sample (either channel) in each of `buckets` equal slices of a part: the
/// mixer's waveform, measured while the part is decoded once.
pub fn peaks(path: &Path, buckets: usize) -> Result<Vec<f32>, String> {
    let mut reader = PartReader::open(path)?;
    let buckets = buckets.max(1);
    let frames = reader.frames.max(1);
    let mut out = vec![0.0f32; buckets];
    let (mut l, mut r) = (vec![0.0f32; 8192], vec![0.0f32; 8192]);
    let mut at: u64 = 0;
    loop {
        let got = reader.read(&mut l, &mut r)?;
        if got == 0 {
            break;
        }
        for i in 0..got {
            let b = (((at + i as u64) * buckets as u64) / frames).min(buckets as u64 - 1) as usize;
            let v = l[i].abs().max(r[i].abs());
            if v > out[b] {
                out[b] = v;
            }
        }
        at += got as u64;
    }
    Ok(out)
}
