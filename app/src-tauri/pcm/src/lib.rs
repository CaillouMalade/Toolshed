//! Stems for playback: read a WAV or a FLAC file, convert it to the audio device's rate, and hand
//! the samples to the webview ready to copy into an AudioBuffer (`read_stem_pcm`).
//!
//! FLAC (prototype, branch proto-storage): runs keep 16-bit FLAC parts stored at one gain per run
//! (`separator.stem_gain` in result.json); `prepare_scaled` undoes it, so the samples and the
//! waveform are at the track's level whatever the file format.
//!
//! Why here and not in the webview: the browser's own conversion (an AudioBufferSourceNode
//! playing a 44.1 kHz buffer on a 48 kHz device) is linear interpolation, which mirrors the top
//! octave back into the audible band, and `decodeAudioData` behaves differently from one web
//! engine to the next. A windowed-sinc filter in TypeScript was clean but took 9 s for a
//! 3-minute track; the same filter here, with the channels in parallel, takes a fraction of a
//! second (docs/justification/app.md, section 50). `app/src/mixer/resample.ts` is the same
//! design and is used by the browser preview; both are tested against the same sines.
//!
//! The answer is one binary block, little-endian:
//!   "TSPC", u32 version (1), u32 channels, u32 frames, u32 sample rate of the samples,
//!   u32 sample rate of the file, u32 peak buckets, u32 reserved,
//!   f32 peaks[buckets] (largest |sample| per bucket over all channels, of the file as read),
//!   f32 samples, one channel after the other.

pub const MAGIC: &[u8; 4] = b"TSPC";
pub const HEADER_BYTES: usize = 32;

/// Highest frequency kept untouched (Hz), when the rates allow it.
const PASSBAND_HZ: f64 = 20000.0;
/// Attenuation of the images and aliases the conversion removes (dB).
const STOPBAND_DB: f64 = 90.0;
const MIN_TAPS: usize = 16;
const MAX_TAPS: usize = 128;

/// Decoded audio: one Vec per channel.
#[derive(Debug, Clone, PartialEq)]
pub struct Pcm {
    pub sample_rate: u32,
    pub channels: Vec<Vec<f32>>,
}

impl Pcm {
    pub fn frames(&self) -> usize {
        self.channels.first().map_or(0, |c| c.len())
    }
}

fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(o..o + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(o..o + 4)?.try_into().ok()?))
}

/// Read a WAV file: 32-bit float, or 16, 24 or 32-bit integer PCM, plain or "extensible".
pub fn parse_wav(bytes: &[u8]) -> Result<Pcm, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a WAV file".into());
    }
    let mut fmt: Option<(u16, u16, u32, u16)> = None; // format, channels, rate, bits
    let mut o = 12;
    while o + 8 <= bytes.len() {
        let id = &bytes[o..o + 4];
        let size = u32_at(bytes, o + 4).unwrap_or(0) as usize;
        let body = o + 8;
        if id == b"fmt " {
            let mut code = u16_at(bytes, body).ok_or("short fmt chunk")?;
            let nch = u16_at(bytes, body + 2).ok_or("short fmt chunk")?;
            let rate = u32_at(bytes, body + 4).ok_or("short fmt chunk")?;
            let bits = u16_at(bytes, body + 14).ok_or("short fmt chunk")?;
            if code == 0xFFFE {
                // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
                code = u16_at(bytes, body + 24).ok_or("short extensible fmt chunk")?;
            }
            fmt = Some((code, nch, rate, bits));
        } else if id == b"data" {
            let (code, nch, rate, bits) = fmt.ok_or("WAV data chunk before its fmt chunk")?;
            if nch == 0 || rate == 0 {
                return Err("WAV file with no channels or no sample rate".into());
            }
            let width = match (code, bits) {
                (3, 32) | (1, 16) | (1, 24) | (1, 32) => usize::from(bits / 8),
                _ => return Err(format!("unsupported WAV encoding (format {code}, {bits} bits)")),
            };
            let nch = usize::from(nch);
            let end = (body + size).min(bytes.len());
            let frames = (end - body) / (width * nch);
            let mut channels = vec![Vec::with_capacity(frames); nch];
            let data = &bytes[body..body + frames * width * nch];
            for frame in data.chunks_exact(width * nch) {
                for (ch, s) in frame.chunks_exact(width).enumerate() {
                    let v = match (code, width) {
                        (3, 4) => f32::from_le_bytes([s[0], s[1], s[2], s[3]]),
                        (1, 2) => f32::from(i16::from_le_bytes([s[0], s[1]])) / 32767.0,
                        (1, 3) => (i32::from_le_bytes([0, s[0], s[1], s[2]]) >> 8) as f32 / 8_388_607.0,
                        _ => i32::from_le_bytes([s[0], s[1], s[2], s[3]]) as f32 / 2_147_483_647.0,
                    };
                    channels[ch].push(v);
                }
            }
            return Ok(Pcm { sample_rate: rate, channels });
        }
        o = body + size + (size % 2);
    }
    Err("WAV file has no data chunk".into())
}

/// Read a FLAC file (any bit depth, any number of channels) with Symphonia: samples as f32 at
/// full scale 1 (a 16-bit sample is divided by 32768).
pub fn parse_flac(bytes: &[u8]) -> Result<Pcm, String> {
    use symphonia::core::codecs::audio::AudioDecoderOptions;
    use symphonia::core::errors::Error as SymError;
    use symphonia::core::formats::probe::Hint;
    use symphonia::core::formats::{FormatOptions, TrackType};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;

    let mut hint = Hint::new();
    hint.with_extension("flac");
    let mss = MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes.to_vec())), Default::default());
    let mut format = symphonia::default::get_probe()
        .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
        .map_err(|e| format!("not a FLAC file ({e})"))?;
    let track = format.default_track(TrackType::Audio).ok_or("FLAC file with no audio")?;
    let params = track.codec_params.as_ref().and_then(|p| p.audio()).ok_or("FLAC file with no audio")?.clone();
    let rate = params.sample_rate.ok_or("FLAC file with no sample rate")?;
    let nch = params.channels.as_ref().map_or(0, |c| c.count());
    if nch == 0 || rate == 0 {
        return Err("FLAC file with no channels or no sample rate".into());
    }
    let frames = track.num_frames.unwrap_or(0) as usize;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .map_err(|e| format!("FLAC decoder: {e}"))?;
    let mut channels = vec![Vec::with_capacity(frames); nch];
    let mut interleaved: Vec<f32> = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(format!("reading FLAC: {e}")),
        };
        if packet.track_id != track_id {
            continue;
        }
        let buf = decoder.decode(&packet).map_err(|e| format!("decoding FLAC: {e}"))?;
        let ch = buf.spec().channels().count();
        if ch != nch {
            return Err("FLAC file whose channel count changes".into());
        }
        interleaved.resize(buf.samples_interleaved(), 0.0);
        buf.copy_to_slice_interleaved(&mut interleaved);
        for frame in interleaved.chunks_exact(nch) {
            for (c, v) in frame.iter().enumerate() {
                channels[c].push(*v);
            }
        }
    }
    Ok(Pcm { sample_rate: rate, channels })
}

/// A WAV or a FLAC file, told apart by its first bytes.
pub fn parse_audio(bytes: &[u8]) -> Result<Pcm, String> {
    if bytes.starts_with(b"fLaC") {
        parse_flac(bytes)
    } else {
        parse_wav(bytes)
    }
}

/// Multiply every sample by `factor` (undoes a run's `stem_gain` with `1 / stem_gain`).
pub fn scale(pcm: &mut Pcm, factor: f32) {
    if factor != 1.0 {
        for c in &mut pcm.channels {
            for v in c.iter_mut() {
                *v *= factor;
            }
        }
    }
}

/// A 32-bit float WAV file (WAVE_FORMAT_IEEE_FLOAT), as the engine's float parts are.
pub fn float_wav(pcm: &Pcm) -> Vec<u8> {
    let nch = pcm.channels.len();
    let frames = pcm.frames();
    let data_len = frames * nch * 4;
    let mut out = Vec::with_capacity(44 + data_len);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&3u16.to_le_bytes());
    out.extend_from_slice(&(nch as u16).to_le_bytes());
    out.extend_from_slice(&pcm.sample_rate.to_le_bytes());
    out.extend_from_slice(&(pcm.sample_rate * nch as u32 * 4).to_le_bytes());
    out.extend_from_slice(&((nch * 4) as u16).to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_len as u32).to_le_bytes());
    for i in 0..frames {
        for c in &pcm.channels {
            out.extend_from_slice(&c[i].to_le_bytes());
        }
    }
    out
}

/// A rate converter: L/M is to/from in lowest terms; `table` holds L rows of `taps`
/// coefficients (the windowed-sinc filter at each of the L fractional positions).
#[derive(Debug, Clone)]
pub struct Resampler {
    pub from: u32,
    pub to: u32,
    pub l: usize,
    pub m: usize,
    pub taps: usize,
    pub table: Vec<f32>,
}

fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

/// Modified Bessel function of the first kind, order 0 (for the Kaiser window).
fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    let q = x * x / 4.0;
    for k in 1..64 {
        let k = f64::from(k);
        term *= q / (k * k);
        sum += term;
        if term < sum * 1e-12 {
            break;
        }
    }
    sum
}

impl Resampler {
    /// Flat up to 20 kHz (or 45 % of the lower rate); 90 dB down from the lower rate minus that,
    /// which removes every image of the old rate and every alias of the new one.
    pub fn new(from: u32, to: u32) -> Resampler {
        let g = gcd(u64::from(from), u64::from(to));
        let l = (u64::from(to) / g) as usize;
        let m = (u64::from(from) / g) as usize;
        let lower = f64::from(from.min(to));
        let passband = PASSBAND_HZ.min(0.4535 * lower);
        let stopband = lower - passband;
        let transition = ((stopband - passband) / f64::from(from)).max(1e-6);
        let mut taps = ((STOPBAND_DB - 7.95) / (14.36 * transition)).ceil() as usize + 1;
        taps += taps % 2;
        let taps = taps.clamp(MIN_TAPS, MAX_TAPS);
        let beta = 0.1102 * (STOPBAND_DB - 8.7);
        let half = taps as f64 / 2.0;
        let fc = lower / 2.0 / f64::from(from);
        let i0beta = bessel_i0(beta);
        let mut table = vec![0f32; l * taps];
        let mut row = vec![0f64; taps];
        for phase in 0..l {
            let frac = phase as f64 / l as f64;
            let mut sum = 0.0;
            for (k, c) in row.iter_mut().enumerate() {
                let tau = frac + half - 1.0 - k as f64;
                let x = 2.0 * fc * tau;
                let sinc = if x == 0.0 { 1.0 } else { (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x) };
                let r = tau / half;
                let w = if r.abs() >= 1.0 { 0.0 } else { bessel_i0(beta * (1.0 - r * r).sqrt()) / i0beta };
                *c = 2.0 * fc * sinc * w;
                sum += *c;
            }
            for (k, c) in row.iter().enumerate() {
                table[phase * taps + k] = (c / sum) as f32;
            }
        }
        Resampler { from, to, l, m, taps, table }
    }

    pub fn output_len(&self, frames: usize) -> usize {
        ((frames as f64) * f64::from(self.to) / f64::from(self.from)).round() as usize
    }

    /// Convert one channel (silence assumed before the first and after the last sample).
    pub fn process(&self, input: &[f32]) -> Vec<f32> {
        let (taps, l, m) = (self.taps, self.l, self.m);
        let half = taps / 2;
        let out_len = self.output_len(input.len());
        let mut x = vec![0f32; input.len() + taps + 2];
        x[half..half + input.len()].copy_from_slice(input);
        let mut out = Vec::with_capacity(out_len);
        let (mut base, mut phase) = (0usize, 0usize);
        for _ in 0..out_len {
            let row = &self.table[phase * taps..(phase + 1) * taps];
            let window = &x[base + 1..base + 1 + taps];
            out.push(dot(window, row));
            phase += m;
            if phase >= l {
                base += phase / l;
                phase %= l;
            }
        }
        out
    }
}

/// Dot product with eight running sums, which the compiler turns into vector instructions.
#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut acc = [0f32; 8];
    let (ca, cb) = (a.chunks_exact(8), b.chunks_exact(8));
    let (ra, rb) = (ca.remainder(), cb.remainder());
    for (x, y) in ca.zip(cb) {
        for i in 0..8 {
            acc[i] += x[i] * y[i];
        }
    }
    let mut sum = ((acc[0] + acc[4]) + (acc[1] + acc[5])) + ((acc[2] + acc[6]) + (acc[3] + acc[7]));
    for (x, y) in ra.iter().zip(rb) {
        sum += x * y;
    }
    sum
}

/// The largest |sample| per bucket, over all channels (the mixer's waveforms).
pub fn peaks(channels: &[Vec<f32>], buckets: usize) -> Vec<f32> {
    let frames = channels.iter().map(Vec::len).min().unwrap_or(0);
    let mut out = vec![0f32; buckets];
    if frames == 0 || buckets == 0 {
        return out;
    }
    for (b, slot) in out.iter_mut().enumerate() {
        let start = b * frames / buckets;
        let end = ((b + 1) * frames / buckets).max(start + 1).min(frames);
        let mut peak = 0f32;
        for c in channels {
            for v in &c[start..end] {
                peak = peak.max(v.abs());
            }
        }
        *slot = peak;
    }
    out
}

/// Convert every channel to `to` Hz, the channels in parallel. Unchanged when the rates match.
pub fn to_rate(pcm: Pcm, to: u32) -> Pcm {
    if to == 0 || to == pcm.sample_rate {
        return pcm;
    }
    let r = Resampler::new(pcm.sample_rate, to);
    let channels = std::thread::scope(|s| {
        let handles: Vec<_> = pcm.channels.iter().map(|c| s.spawn(|| r.process(c))).collect();
        handles.into_iter().map(|h| h.join().expect("resampler thread")).collect()
    });
    Pcm { sample_rate: to, channels }
}

/// The binary answer described at the top of this file.
pub fn encode(pcm: &Pcm, source_rate: u32, peaks: &[f32]) -> Vec<u8> {
    let frames = pcm.frames();
    let mut out = Vec::with_capacity(HEADER_BYTES + 4 * (peaks.len() + frames * pcm.channels.len()));
    out.extend_from_slice(MAGIC);
    for v in [1u32, pcm.channels.len() as u32, frames as u32, pcm.sample_rate, source_rate, peaks.len() as u32, 0] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for v in peaks {
        out.extend_from_slice(&v.to_le_bytes());
    }
    for c in &pcm.channels {
        for v in &c[..frames] {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    out
}

/// Read, measure and convert one stem file: the whole of `read_stem_pcm` but the file access.
pub fn prepare(bytes: &[u8], target_rate: Option<u32>, buckets: usize) -> Result<Vec<u8>, String> {
    prepare_scaled(bytes, target_rate, buckets, 1.0)
}

/// `prepare`, with every sample multiplied by `unscale` first (1 / the run's `stem_gain`), so the
/// samples and the waveform are at the track's level.
pub fn prepare_scaled(bytes: &[u8], target_rate: Option<u32>, buckets: usize, unscale: f32) -> Result<Vec<u8>, String> {
    let mut pcm = parse_audio(bytes)?;
    scale(&mut pcm, unscale);
    let source_rate = pcm.sample_rate;
    let peaks = peaks(&pcm.channels, buckets);
    let pcm = match target_rate {
        Some(rate) if (8000..=384_000).contains(&rate) => to_rate(pcm, rate),
        _ => pcm,
    };
    Ok(encode(&pcm, source_rate, &peaks))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f64, rate: u32, frames: usize) -> Vec<f32> {
        (0..frames).map(|i| (0.5 * (2.0 * std::f64::consts::PI * freq * i as f64 / f64::from(rate) + 0.3).sin()) as f32).collect()
    }

    fn snr(got: &[f32], want: &[f32], edge: usize) -> f64 {
        let n = got.len().min(want.len());
        let (mut s, mut e) = (0f64, 0f64);
        for i in edge..n - edge {
            s += f64::from(want[i]).powi(2);
            e += (f64::from(got[i]) - f64::from(want[i])).powi(2);
        }
        10.0 * (s / e.max(1e-30)).log10()
    }

    fn wav_float(channels: &[Vec<f32>], rate: u32) -> Vec<u8> {
        let frames = channels[0].len();
        let nch = channels.len() as u16;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&(36 + frames as u32 * 4 * u32::from(nch)).to_le_bytes());
        b.extend_from_slice(b"WAVEfmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&3u16.to_le_bytes());
        b.extend_from_slice(&nch.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&(rate * 4 * u32::from(nch)).to_le_bytes());
        b.extend_from_slice(&(4 * nch).to_le_bytes());
        b.extend_from_slice(&32u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&(frames as u32 * 4 * u32::from(nch)).to_le_bytes());
        for i in 0..frames {
            for c in channels {
                b.extend_from_slice(&c[i].to_le_bytes());
            }
        }
        b
    }

    #[test]
    fn reads_float_and_integer_wavs_exactly() {
        let left: Vec<f32> = (0..100).map(|i| (i as f32 / 100.0) - 0.5).collect();
        let right: Vec<f32> = left.iter().map(|v| -v).collect();
        let pcm = parse_wav(&wav_float(&[left.clone(), right.clone()], 44100)).unwrap();
        assert_eq!(pcm.sample_rate, 44100);
        assert_eq!(pcm.channels, vec![left, right]);

        // 16-bit PCM, mono: 32767 is 1.0.
        let mut b = wav_float(&[vec![0.0; 2]], 48000);
        b[20..22].copy_from_slice(&1u16.to_le_bytes());
        b[34..36].copy_from_slice(&16u16.to_le_bytes());
        let data = b.len() - 8;
        b.truncate(data);
        for v in [32767i16, -16384, 0, 1] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        let pcm = parse_wav(&b).unwrap();
        assert_eq!(pcm.channels[0][0], 1.0);
        assert!((pcm.channels[0][1] + 0.5).abs() < 1e-4);
    }

    /// A 16-bit FLAC file of interleaved stereo samples, as the Android build writes them
    /// (`sep/src/flac.rs`; libsndfile's FLAC, which the engine uses, reads the same way).
    fn flac_16(left: &[i32], right: &[i32], rate: u32) -> Vec<u8> {
        use flacenc::bitsink::ByteSink;
        use flacenc::component::BitRepr;
        use flacenc::error::Verify;
        let interleaved: Vec<i32> = left.iter().zip(right).flat_map(|(l, r)| [*l, *r]).collect();
        let config = flacenc::config::Encoder::default().into_verified().unwrap();
        let source = flacenc::source::MemSource::from_samples(&interleaved, 2, 16, rate as usize);
        let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size).unwrap();
        let mut sink = ByteSink::new();
        stream.write(&mut sink).unwrap();
        let mut bytes = sink.into_inner();
        let (min, max) = bytes[8..12].split_at_mut(2); // min block size = max (see flac.rs)
        min.copy_from_slice(max);
        bytes
    }

    #[test]
    fn reads_16_bit_flac_exactly_and_undoes_the_runs_gain() {
        let n = 4096 * 3 + 77; // a short last block
        let left: Vec<i32> = (0..n).map(|i| ((i as f32 * 0.013).sin() * 30000.0) as i32).collect();
        let right: Vec<i32> = left.iter().map(|v| -v / 2).collect();
        let bytes = flac_16(&left, &right, 44_100);
        let pcm = parse_audio(&bytes).unwrap();
        assert_eq!((pcm.sample_rate, pcm.channels.len(), pcm.frames()), (44_100, 2, n));
        assert!(pcm.channels[0].iter().zip(&left).all(|(a, b)| *a == *b as f32 / 32768.0));
        assert!(pcm.channels[1].iter().zip(&right).all(|(a, b)| *a == *b as f32 / 32768.0));
        // prepare_scaled: header, then peaks and samples at the track's level.
        let gain = 0.8f32;
        let out = prepare_scaled(&bytes, None, 4, 1.0 / gain).unwrap();
        let f = |o: usize| f32::from_le_bytes(out[o..o + 4].try_into().unwrap());
        let peak = left.iter().map(|v| v.abs()).max().unwrap() as f32 / 32768.0 / gain;
        assert!((0..4).map(|k| f(HEADER_BYTES + 4 * k)).fold(0.0, f32::max) - peak < 1e-6);
        let first = HEADER_BYTES + 16;
        assert!((f(first + 4 * 100) - left[100] as f32 / 32768.0 / gain).abs() < 1e-7);
    }

    #[test]
    fn a_float_wav_written_here_reads_back_exactly() {
        let pcm = Pcm { sample_rate: 44_100, channels: vec![vec![0.25, -1.5, 0.0], vec![1.0, 0.5, -0.125]] };
        assert_eq!(parse_audio(&float_wav(&pcm)).unwrap(), pcm);
    }

    #[test]
    fn refuses_what_is_not_a_wav() {
        assert!(parse_wav(b"not a wav file at all").is_err());
        assert!(parse_wav(b"RIFF\0\0\0\0WAVE").is_err());
        assert!(parse_audio(b"fLaC and then nothing a decoder can read").is_err());
    }

    #[test]
    fn sines_come_out_clean_at_every_common_rate() {
        for (from, to) in [(44100, 48000), (48000, 44100), (44100, 96000), (44100, 88200)] {
            let r = Resampler::new(from, to);
            for freq in [440.0, 5000.0, 12000.0, 18000.0] {
                let x = sine(freq, from, from as usize / 4);
                let got = r.process(&x);
                let want = sine(freq, to, got.len());
                let db = snr(&got, &want, r.taps * 2);
                assert!(db > 85.0, "{from} -> {to}, {freq} Hz: {db:.1} dB");
            }
        }
    }

    #[test]
    fn same_rate_is_untouched_and_lengths_scale() {
        let pcm = Pcm { sample_rate: 44100, channels: vec![vec![0.25; 441]] };
        assert_eq!(to_rate(pcm.clone(), 44100), pcm);
        let up = to_rate(pcm, 48000);
        assert_eq!(up.sample_rate, 48000);
        assert_eq!(up.frames(), 480);
    }

    #[test]
    fn matches_the_typescript_filter() {
        // Same design as app/src/mixer/resample.ts: same size and same first coefficients.
        let r = Resampler::new(44100, 48000);
        assert_eq!((r.l, r.m, r.taps), (160, 147, 64));
        let sum: f32 = r.table[..r.taps].iter().sum();
        assert!((sum - 1.0).abs() < 1e-5);
    }

    /// The input of app/src/mixer/resampleGolden.test.ts, computed the same way.
    fn golden_input(rate: u32, frames: usize) -> Vec<f32> {
        let tau = 2.0 * std::f64::consts::PI;
        (0..frames)
            .map(|n| {
                let t = n as f64 / f64::from(rate);
                let saw = ((n as u64 * 7919) % 1000) as f64 / 500.0 - 1.0;
                (0.5 * (tau * 1000.5 * t).sin() + 0.3 * (tau * 17777.0 * t).sin() + 0.1 * saw) as f32
            })
            .collect()
    }

    #[test]
    fn matches_the_golden_samples() {
        // Written by the TypeScript resampler: both give the same samples (to float rounding).
        let golden: serde_json::Value = serde_json::from_str(include_str!("../../../src/mixer/resample.golden.json")).unwrap();
        for case in golden.as_array().unwrap() {
            let num = |k: &str| case[k].as_u64().unwrap();
            let (from, to, frames) = (num("from") as u32, num("to") as u32, num("frames") as usize);
            let out = Resampler::new(from, to).process(&golden_input(from, frames));
            assert_eq!(out.len() as u64, num("length"), "{from} -> {to}");
            let indices = case["indices"].as_array().unwrap();
            let values = case["values"].as_array().unwrap();
            for (i, v) in indices.iter().zip(values) {
                let (i, v) = (i.as_u64().unwrap() as usize, v.as_f64().unwrap());
                assert!((f64::from(out[i]) - v).abs() < 2e-6, "{from} -> {to} sample {i}: {} vs {v}", out[i]);
            }
        }
    }

    #[test]
    fn encodes_header_peaks_and_planar_samples() {
        let wav = wav_float(&[vec![0.5, -1.0, 0.25, 0.0], vec![0.0, 0.0, 0.0, 0.75]], 44100);
        let out = prepare(&wav, None, 2).unwrap();
        assert_eq!(&out[0..4], MAGIC);
        let word = |i: usize| u32::from_le_bytes(out[4 + 4 * i..8 + 4 * i].try_into().unwrap());
        assert_eq!([word(0), word(1), word(2), word(3), word(4), word(5)], [1, 2, 4, 44100, 44100, 2]);
        let f = |o: usize| f32::from_le_bytes(out[o..o + 4].try_into().unwrap());
        assert_eq!([f(32), f(36)], [1.0, 0.75]);
        assert_eq!([f(40), f(44), f(48), f(52)], [0.5, -1.0, 0.25, 0.0]);
        assert_eq!(f(56 + 12), 0.75);
        assert_eq!(out.len(), HEADER_BYTES + 4 * (2 + 8));
    }

    #[test]
    fn three_minutes_convert_quickly() {
        // Not a strict benchmark (debug builds are slow): prints the time for the log.
        let x = sine(1000.0, 44100, 44100 * 20);
        let r = Resampler::new(44100, 48000);
        let t0 = std::time::Instant::now();
        let y = r.process(&x);
        eprintln!("20 s of one channel, 44.1 -> 48 kHz: {:?} ({} taps)", t0.elapsed(), r.taps);
        assert_eq!(y.len(), 48000 * 20);
    }
}
