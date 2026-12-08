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
    let config = flacenc::config::Encoder::default()
        .into_verified()
        .map_err(|e| SepError::internal(format!("FLAC settings: {e:?}")))?;
    let source = flacenc::source::MemSource::from_samples(interleaved, 2, 16, rate as usize);
    let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
        .map_err(|e| SepError::io(format!("FLAC encoding: {e:?}")))?;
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
}
