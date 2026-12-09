//! The library keeps 16-bit FLAC parts (plan, section 3.6): lossless at 16 bits, so the parts
//! still add up to the mix, which lossy formats break, at a fraction of float WAV's size.

use std::path::Path;

use flacenc::bitsink::ByteSink;
use flacenc::component::BitRepr;
use flacenc::error::Verify;

use crate::SepError;

/// Float to 16-bit, rounded and clipped (full scale 32768, as decoders read it back).
pub fn to_i16(v: f32) -> i32 {
    (v * 32768.0).round().clamp(-32768.0, 32767.0) as i32
}

/// flacenc records the last, shorter block as the stream's minimum block size; the FLAC
/// format excludes the last block from it. With min < max, Symphonia (the player's reader)
/// takes the stream for a variable-block one and rejects every frame. Every block but the
/// last has the same size here, so the minimum is the maximum.
pub fn fix_min_block_size(bytes: &mut [u8]) {
    // "fLaC", a 4-byte block header, then STREAMINFO: min block size (2 bytes), max (2 bytes).
    if bytes.len() > 12 && &bytes[..4] == b"fLaC" && bytes[4] & 0x7f == 0 {
        let (min, max) = bytes[8..12].split_at_mut(2);
        min.copy_from_slice(max);
    }
}

/// Write interleaved stereo 16-bit samples (as i32) to a FLAC file.
pub fn write_flac(path: &Path, interleaved: &[i32], rate: u32) -> Result<(), SepError> {
    let mut at = 0;
    write_flac_blocks(path, rate, &mut |frames: usize, out: &mut Vec<i32>| {
        let end = (at + 2 * frames).min(interleaved.len());
        out.extend_from_slice(&interleaved[at..end]);
        at = end;
        Ok(())
    })
}

/// The samples of a part, a block at a time: `next(frames, out)` appends at most `frames` whole
/// stereo frames (interleaved, 16-bit as i32), and none once the part has ended. A part read from its raw
/// file this way is never whole in memory.
pub type NextBlock<'a> = dyn FnMut(usize, &mut Vec<i32>) -> Result<(), SepError> + 'a;

struct Blocks<'a, 'b> {
    next: &'a mut NextBlock<'b>,
    rate: usize,
    buf: Vec<i32>,
    failed: Option<SepError>,
}

impl flacenc::source::Source for Blocks<'_, '_> {
    fn channels(&self) -> usize {
        2
    }
    fn bits_per_sample(&self) -> usize {
        16
    }
    fn sample_rate(&self) -> usize {
        self.rate
    }
    fn read_samples<F: flacenc::source::Fill>(&mut self, block_size: usize, dest: &mut F) -> Result<usize, flacenc::error::SourceError> {
        // Every block but the last is whole: ask again until it is, or the part ends.
        self.buf.clear();
        while self.buf.len() < 2 * block_size {
            let before = self.buf.len();
            if let Err(e) = (self.next)(block_size - before / 2, &mut self.buf) {
                // Ends the stream instead of failing it: flacenc's parallel encoder leaves its
                // threads waiting when a read fails; the writer returns this error, not a file.
                self.failed = Some(e);
                return Ok(0);
            }
            debug_assert!(self.buf.len() <= 2 * block_size && self.buf.len() % 2 == 0, "whole frames, at most the ones asked for");
            if self.buf.len() == before {
                break;
            }
        }
        if self.buf.is_empty() {
            return Ok(0);
        }
        dest.fill_interleaved(&self.buf)?;
        Ok(self.buf.len() / 2)
    }
}

/// Threads encoding a part's blocks: the network is gone by then, so the phone's big cores.
const FLAC_THREADS: usize = 4;

/// Write a stereo 16-bit FLAC file from `next`'s blocks, its frames encoded on several threads
/// (the same bytes as on one: each frame is encoded on its own).
pub fn write_flac_blocks(path: &Path, rate: u32, next: &mut NextBlock<'_>) -> Result<(), SepError> {
    let mut config = flacenc::config::Encoder::default();
    config.multithread = true;
    config.workers = std::num::NonZeroUsize::new(FLAC_THREADS);
    let config = config.into_verified().map_err(|e| SepError::internal(format!("FLAC settings: {e:?}")))?;
    let mut source = Blocks { next, rate: rate as usize, buf: Vec::new(), failed: None };
    let encoded = flacenc::encode_with_fixed_block_size(&config, &mut source, config.block_size);
    if let Some(e) = source.failed.take() {
        return Err(e);
    }
    let stream = encoded.map_err(|e| SepError::io(format!("FLAC encoding: {e:?}")))?;
    let mut sink = ByteSink::new();
    stream.write(&mut sink).map_err(|e| SepError::io(format!("FLAC encoding: {e:?}")))?;
    let mut bytes = sink.into_inner();
    fix_min_block_size(&mut bytes);
    let tmp = path.with_extension("flac.tmp");
    std::fs::write(&tmp, &bytes).map_err(|e| SepError::io(format!("writing a part: {e}")))?;
    std::fs::rename(&tmp, path).map_err(|e| SepError::io(format!("writing a part: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_written_part_has_a_fixed_block_size_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.flac");
        let n = 4096 * 3 + 100; // a short last block
        let samples: Vec<i32> = (0..2 * n).map(|i| ((i as f32 * 0.01).sin() * 20000.0) as i32).collect();
        write_flac(&path, &samples, 44_100).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes[8..10], bytes[10..12], "min block size == max block size");
        let back = crate::decode::decode_file(&path).unwrap();
        assert_eq!(back.left.len(), n);
        assert!(back.left.iter().zip(samples.iter().step_by(2)).all(|(a, b)| (a * 32768.0 - *b as f32).abs() < 1.5));
    }

    #[test]
    fn several_threads_write_the_bytes_one_thread_writes() {
        let dir = tempfile::tempdir().unwrap();
        let n = 4096 * 9 + 333;
        let samples: Vec<i32> = (0..2 * n).map(|i| ((i as f32 * 0.003).sin() * 12000.0 + (i % 7) as f32 * 300.0) as i32).collect();
        let many = dir.path().join("many.flac");
        // Odd-sized pieces from the caller: the encoder still gets whole blocks.
        let mut at = 0;
        write_flac_blocks(&many, 44_100, &mut |frames: usize, out: &mut Vec<i32>| {
            let end = (at + 2 * frames.min(1000)).min(samples.len());
            out.extend_from_slice(&samples[at..end]);
            at = end;
            Ok(())
        })
        .unwrap();
        let mut config = flacenc::config::Encoder::default();
        config.multithread = false;
        let config = config.into_verified().unwrap();
        let source = flacenc::source::MemSource::from_samples(&samples, 2, 16, 44_100);
        let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size).unwrap();
        let mut sink = ByteSink::new();
        stream.write(&mut sink).unwrap();
        let mut one = sink.into_inner();
        fix_min_block_size(&mut one);
        let back = crate::decode::decode_file(&many).unwrap();
        assert_eq!(back.left.len(), n);
        assert_eq!(std::fs::read(&many).unwrap(), one);
    }

    #[test]
    fn a_failed_read_is_the_error_returned() {
        let dir = tempfile::tempdir().unwrap();
        let err = write_flac_blocks(&dir.path().join("x.flac"), 44_100, &mut |_: usize, _: &mut Vec<i32>| Err(SepError::io("reading a part: gone"))).unwrap_err();
        assert_eq!(err.message, "reading a part: gone");
        assert!(!dir.path().join("x.flac").exists());
    }
}
