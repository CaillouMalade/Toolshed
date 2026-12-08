//! The model's weights: checked after the user's download, then laid out for the graph.
//!
//! The app ships `htdemucs_6s.graph.onnx` with every weight left as ONNX "external data" in a
//! file that does not exist, and `htdemucs_6s.manifest.json`, which says where each tensor
//! comes from in the safetensors file the user downloads (the same pinned file as the desktop
//! engine's) and where it goes. The file stores fp16; the graph reads fp32 (export_graph.py).

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::SepError;

#[derive(Debug, Clone, Deserialize)]
pub struct Download {
    pub url: String,
    pub file: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TensorPlace {
    pub name: String,
    pub key: String,
    pub shape: Vec<usize>,
    pub source_offset: u64,
    pub source_length: u64,
    pub offset: usize,
    pub length: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    pub format: u32,
    pub model: String,
    pub sources: Vec<String>,
    pub sample_rate: u32,
    pub segment_samples: usize,
    pub nfft: usize,
    pub hop: usize,
    pub frames: usize,
    pub download: Download,
    pub weights_file: String,
    pub weights_size: usize,
    pub tensors: Vec<TensorPlace>,
}

impl Manifest {
    pub fn parse(text: &str) -> Result<Manifest, SepError> {
        let m: Manifest = serde_json::from_str(text).map_err(|e| SepError::internal(format!("the model's manifest: {e}")))?;
        if m.format != 1 {
            return Err(SepError::internal(format!("the model's manifest is format {}, not 1", m.format)));
        }
        Ok(m)
    }
}

/// SHA-256 of a file, as lowercase hex.
pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// The downloaded file is the pinned one: its size, then its SHA-256.
pub fn verify_download(path: &Path, manifest: &Manifest) -> Result<(), SepError> {
    verify_file(path, &manifest.download)
}

/// `path` is the pinned `download`: its size, then its SHA-256.
pub fn verify_file(path: &Path, download: &Download) -> Result<(), SepError> {
    let size = std::fs::metadata(path).map_err(|e| SepError::model(format!("the model file is not there: {e}")))?.len();
    if size != download.size {
        return Err(SepError::model(format!(
            "the model file is {size} bytes, not the {} expected: the download is incomplete or a different file",
            download.size
        )));
    }
    let sum = sha256_file(path).map_err(|e| SepError::model(format!("reading the model file: {e}")))?;
    if sum != download.sha256 {
        return Err(SepError::model("the model file's checksum is not the pinned one: download it again"));
    }
    Ok(())
}

/// IEEE half to single precision (exact for every value, subnormals included).
pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h >> 15) as u32) << 31;
    let exp = ((h >> 10) & 0x1f) as u32;
    let frac = (h & 0x3ff) as u32;
    let bits = match (exp, frac) {
        (0, 0) => sign,
        (0, _) => {
            // Subnormal: normalise the fraction.
            let mut e = 127 - 15 + 1;
            let mut f = frac;
            while f & 0x400 == 0 {
                f <<= 1;
                e -= 1;
            }
            sign | ((e as u32) << 23) | ((f & 0x3ff) << 13)
        }
        (31, 0) => sign | 0x7f80_0000,
        (31, _) => sign | 0x7fc0_0000 | (frac << 13),
        _ => sign | ((exp + 127 - 15) << 23) | (frac << 13),
    };
    f32::from_bits(bits)
}

/// The weights file the graph expects, built from the downloaded safetensors file.
pub fn build_weights(manifest: &Manifest, safetensors: &Path) -> Result<Vec<u8>, SepError> {
    let mut file = File::open(safetensors).map_err(|e| SepError::model(format!("opening the model file: {e}")))?;
    let mut out = vec![0u8; manifest.weights_size];
    let mut half = Vec::new();
    for t in &manifest.tensors {
        let count: usize = t.shape.iter().product();
        if t.source_length != 2 * count as u64 || t.length != 4 * count || t.offset + t.length > out.len() {
            return Err(SepError::internal(format!("the manifest's entry for {} is inconsistent", t.key)));
        }
        half.resize(t.source_length as usize, 0);
        file.seek(SeekFrom::Start(t.source_offset))
            .and_then(|_| file.read_exact(&mut half))
            .map_err(|e| SepError::model(format!("reading {} from the model file: {e}", t.key)))?;
        let dest = &mut out[t.offset..t.offset + t.length];
        for (i, pair) in half.chunks_exact(2).enumerate() {
            let v = f16_to_f32(u16::from_le_bytes([pair[0], pair[1]]));
            dest[4 * i..4 * i + 4].copy_from_slice(&v.to_le_bytes());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_precision_values_widen_exactly() {
        assert_eq!(f16_to_f32(0x0000), 0.0);
        assert_eq!(f16_to_f32(0x3c00), 1.0);
        assert_eq!(f16_to_f32(0xc000), -2.0);
        assert_eq!(f16_to_f32(0x7bff), 65504.0);
        assert_eq!(f16_to_f32(0x3555), 0.333_251_95);
        assert_eq!(f16_to_f32(0x0001), 5.960_464_5e-8); // smallest subnormal, 2^-24
        assert_eq!(f16_to_f32(0x03ff), 6.097_555e-5); // largest subnormal
        assert_eq!(f16_to_f32(0x7c00), f32::INFINITY);
        assert!(f16_to_f32(0x7e00).is_nan());
        assert_eq!(f16_to_f32(0x8000).to_bits(), (-0.0f32).to_bits());
    }

    #[test]
    fn weights_are_widened_into_their_places() {
        let dir = tempfile::tempdir().unwrap();
        let st = dir.path().join("w.safetensors");
        // Header length (8 bytes), a stand-in header, then two tensors: [1.0, -2.0] and [0.5].
        let mut bytes = vec![0u8; 16];
        for h in [0x3c00u16, 0xc000, 0x3800] {
            bytes.extend_from_slice(&h.to_le_bytes());
        }
        std::fs::write(&st, &bytes).unwrap();
        let manifest = Manifest::parse(&format!(
            r#"{{"format":1,"model":"m","sources":["a"],"sample_rate":44100,"segment_samples":1,"nfft":4096,"hop":1024,"frames":1,
            "download":{{"url":"u","file":"w.safetensors","size":{},"sha256":"x"}},"weights_file":"w","weights_size":72,
            "tensors":[{{"name":"a","key":"a","shape":[2],"source_offset":16,"source_length":4,"offset":0,"length":8}},
                       {{"name":"b","key":"b","shape":[1],"source_offset":20,"source_length":2,"offset":64,"length":4}}]}}"#,
            bytes.len()
        ))
        .unwrap();
        let out = build_weights(&manifest, &st).unwrap();
        let f = |o: usize| f32::from_le_bytes(out[o..o + 4].try_into().unwrap());
        assert_eq!((f(0), f(4), f(64)), (1.0, -2.0, 0.5));
        assert!(verify_download(&st, &manifest).is_err(), "a wrong checksum is refused");
    }
}
