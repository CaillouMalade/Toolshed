//! The library keeps 16-bit FLAC parts (plan, section 3.6): lossless at 16 bits, so the parts
//! still add up to the mix, which lossy formats break, at a fraction of float WAV's size.

use std::path::Path;

use flacenc::bitsink::ByteSink;
use flacenc::component::BitRepr;
use flacenc::error::Verify;

use crate::SepError;

/// Float to 16-bit, rounded and clipped.
pub fn to_i16(v: f32) -> i32 {
    (v * 32767.0).round().clamp(-32768.0, 32767.0) as i32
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
    let tmp = path.with_extension("flac.tmp");
    std::fs::write(&tmp, sink.as_slice()).map_err(|e| SepError::io(format!("writing a part: {e}")))?;
    std::fs::rename(&tmp, path).map_err(|e| SepError::io(format!("writing a part: {e}")))
}
