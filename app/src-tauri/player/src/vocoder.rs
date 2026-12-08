//! Phase-vocoder pitch shifter with identity phase locking (Laroche & Dolson 1999)
//! and a low-delay asymmetric window pair.
//!
//! A one-to-one port of the desktop app's `app/src/mixer/phaseVocoder.ts`: same
//! algorithm, constants, defaults and arithmetic (f64 where the TypeScript uses
//! Float64Array or plain numbers, f32 where it uses Float32Array, JavaScript's
//! `Math.round`), so the phone plays what the desktop plays. Its output matches the
//! TypeScript's to rounding (tests/vocoder_parity.rs). Change both together.
//!
//! Why this exists: every stem plays at a speed that changes its pitch too (like
//! a tape). To keep the pitch, the summed mix goes through one pitch shifter on
//! the master bus with ratio = 1 / speed (times the transpose). Because it runs
//! once, after the stems are mixed, it cannot break the sample sync between
//! stems. It replaced a granular shifter, whose 60 ms grains warble when they
//! have to move a whole octave at 0.5x; see docs/justification/app.md section 32.
//!
//! How it works, for a pitch ratio r:
//! 1. Resample: the input is read r samples per step with a windowed-sinc
//!    interpolator (low-passed when r > 1), giving a stream "u" whose pitch is
//!    already right but whose tempo is r times too fast. At 0.5x with pitch kept
//!    (r = 2) u is back at the track's own pitch, so the analysis below sees the
//!    notes as they are in the song, not an octave down.
//! 2. Time-stretch u by r with a phase vocoder: every hop (Hs = M/4 output
//!    samples) the latest N samples of u are windowed and FFT'd. Each spectral
//!    peak's phase advances by its measured frequency times Hs; every bin around
//!    a peak keeps its phase relative to the peak ("identity phase locking"),
//!    which keeps each partial's shape and avoids the "phasiness" of a plain
//!    phase vocoder. One rotation per region is computed on the sum of the
//!    channels and applied to every channel, so the phase between left and
//!    right, and so the stereo image, is kept exactly.
//! 3. Low delay: the analysis window is long (N = 4096 samples, 93 ms at
//!    44.1 kHz, enough to separate the notes of a chord or the harmonics of a
//!    bass note) but asymmetric: a slow Hann rise, then a quarter-cosine fall over
//!    the last M samples. Only those last M samples (1456, 33 ms) of each inverse
//!    FFT are kept, with a synthesis window chosen so analysis x synthesis is a
//!    Hann window of length M. Frequency resolution comes from N, delay from M:
//!    about M/2 x (1 + r) samples, 50 ms at 0.5x (r = 2), 35 ms at +2 semitones.
//!
//! Scheduling is sample by sample: a frame is made when the output reaches the
//! end of the finished overlap-add region (every Hs samples), on the newest u.
//! The result therefore does not depend on the block size. A ratio change
//! between blocks changes the resampler's step; the vocoder follows (no click).
//!
//! Ratio 1 is an exact pass-through (input copied to output, no delay). Going
//! between pass-through and shifting crossfades over 20 ms, because the two
//! paths have different delays.
//!
//! Everything is allocated in the constructor: `process` never allocates, so it
//! can run in the audio callback.

use std::f64::consts::PI;
use std::sync::OnceLock;

/// Analysis window, in seconds: rounded up to a power of two (4096 samples at 44.1 and 48 kHz).
pub const ANALYSIS_SECONDS: f64 = 0.085;
/// Kept (synthesis) part of each frame, in seconds: 1456 samples at 44.1 kHz, 1584 at 48 kHz.
pub const SYNTHESIS_SECONDS: f64 = 0.033;
/// Crossfade between the exact pass-through and the shifted signal.
pub const BYPASS_FADE_SECONDS: f64 = 0.02;
/// Ratios closer to 1 than this are an exact pass-through.
pub const UNITY_TOLERANCE: f64 = 1e-4;
/// The shifter's ratio range.
pub const MIN_RATIO: f64 = 0.25;
pub const MAX_RATIO: f64 = 4.0;

/// JavaScript's `Math.round`: halves go up (towards +infinity), unlike `f64::round`.
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// Ring-buffer index of the absolute (possibly negative) position `i`, like JavaScript's `i & mask`.
#[inline(always)]
fn wrap(i: i64, mask: usize) -> usize {
    (i as usize) & mask
}

/// Smallest power of two at least `seconds * sample_rate` (and at least 64).
pub fn power_of_two_for(sample_rate: f64, seconds: f64) -> usize {
    let mut n: usize = 64;
    while (n as f64) < sample_rate * seconds {
        n <<= 1;
    }
    n
}

/// Kept part of each frame at a sample rate: SYNTHESIS_SECONDS, rounded to a multiple of 8.
pub fn synthesis_size_for(sample_rate: f64) -> usize {
    (8.0 * js_round((sample_rate * SYNTHESIS_SECONDS) / 8.0)).max(64.0) as usize
}

// ---------- FFT ----------

/// In-place iterative radix-2 complex FFT of a fixed power-of-two size.
/// Twiddle factors are stored stage by stage, so each stage reads them in order.
pub struct Fft {
    size: usize,
    /// Pairs (i, j) to exchange for the bit-reversed order.
    swaps: Vec<u32>,
    /// The stage with half-size h starts at index h - 1.
    tw_re: Vec<f64>,
    tw_im: Vec<f64>,
}

impl Fft {
    pub fn new(size: usize) -> Self {
        assert!(size >= 4 && size.is_power_of_two(), "FFT size must be a power of two, at least 4: {size}");
        let bits = size.trailing_zeros();
        let mut swaps = Vec::new();
        for i in 0..size {
            let mut r = 0usize;
            for b in 0..bits {
                r |= ((i >> b) & 1) << (bits - 1 - b);
            }
            if i < r {
                swaps.push(i as u32);
                swaps.push(r as u32);
            }
        }
        let mut tw_re = vec![0.0; size];
        let mut tw_im = vec![0.0; size];
        let mut h = 1;
        while h < size {
            for k in 0..h {
                tw_re[h - 1 + k] = ((PI * k as f64) / h as f64).cos();
                tw_im[h - 1 + k] = -((PI * k as f64) / h as f64).sin();
            }
            h <<= 1;
        }
        Fft { size, swaps, tw_re, tw_im }
    }

    pub fn size(&self) -> usize {
        self.size
    }

    /// Forward (e^-j) or inverse (e^+j, unscaled) transform of (re, im), in place.
    /// Both slices must hold at least `size` values.
    pub fn transform(&self, re: &mut [f64], im: &mut [f64], inverse: bool) {
        let n = self.size;
        let re = &mut re[..n];
        let im = &mut im[..n];
        for pair in self.swaps.chunks_exact(2) {
            let i = pair[0] as usize;
            let j = pair[1] as usize;
            re.swap(i, j);
            im.swap(i, j);
        }
        // First stage (size 2) has no multiplications.
        let mut a = 0;
        while a < n {
            let xr = re[a + 1];
            let xi = im[a + 1];
            re[a + 1] = re[a] - xr;
            im[a + 1] = im[a] - xi;
            re[a] += xr;
            im[a] += xi;
            a += 2;
        }
        let sign = if inverse { -1.0 } else { 1.0 };
        let mut half = 2;
        while half < n {
            let size = half << 1;
            let base = half - 1;
            let tw_re = &self.tw_re[base..base + half];
            let tw_im = &self.tw_im[base..base + half];
            // Groups of `size`: a = start + k in the low half, b = a + half in the high half.
            // (Iterators rather than indices: no bounds checks, and the compiler can vectorise.)
            for (re_g, im_g) in re.chunks_exact_mut(size).zip(im.chunks_exact_mut(size)) {
                let (lo, hi) = re_g.split_at_mut(half);
                let (lo_i, hi_i) = im_g.split_at_mut(half);
                let butterflies = lo.iter_mut().zip(hi.iter_mut()).zip(lo_i.iter_mut().zip(hi_i.iter_mut()));
                for (((ar, br), (ai, bi)), (&wr, &twi)) in butterflies.zip(tw_re.iter().zip(tw_im)) {
                    let wi = sign * twi;
                    let (br0, bi0) = (*br, *bi);
                    let xr = br0 * wr - bi0 * wi;
                    let xi = br0 * wi + bi0 * wr;
                    *br = *ar - xr;
                    *bi = *ai - xi;
                    *ar += xr;
                    *ai += xi;
                }
            }
            half <<= 1;
        }
    }
}

// ---------- windowed-sinc resampling ----------

/// Zero crossings of the sinc on each side (16 taps when not low-passing).
pub const SINC_HALF_TAPS: usize = 8;
const KAISER_BETA: f64 = 7.0;
/// Table points per unit of time.
const KERNEL_STEPS: usize = 512;
/// When reading faster than 1 (r > 1), the low-pass sits this far below the new Nyquist.
const DECIMATION_CUTOFF: f64 = 0.95;

fn bessel_i0(x: f64) -> f64 {
    let mut sum = 1.0;
    let mut term = 1.0;
    for k in 1..40 {
        let t = x / (2 * k) as f64;
        term *= t * t;
        sum += term;
        if term < 1e-14 * sum {
            break;
        }
    }
    sum
}

/// Kaiser-windowed sinc on [0, H], KERNEL_STEPS points per unit (symmetric, so only one side).
fn kernel() -> &'static [f64] {
    static KERNEL: OnceLock<Vec<f64>> = OnceLock::new();
    KERNEL.get_or_init(|| {
        let h = SINC_HALF_TAPS as f64;
        let len = SINC_HALF_TAPS * KERNEL_STEPS + 2;
        let norm = bessel_i0(KAISER_BETA);
        (0..len)
            .map(|i| {
                let t = i as f64 / KERNEL_STEPS as f64;
                let x = t / h;
                let win = if x >= 1.0 { 0.0 } else { bessel_i0(KAISER_BETA * (1.0 - x * x).sqrt()) / norm };
                (if t == 0.0 { 1.0 } else { (PI * t).sin() / (PI * t) }) * win
            })
            .collect()
    })
}

/// Value of the ring buffer `buf` (absolute index wrapped with `mask`) at the
/// fractional position `pos`, band-limited to `1 / stretch` of the Nyquist
/// frequency (`stretch` >= 1; 1 = plain interpolation). Weights are normalised
/// so a constant stays exactly constant. Reads up to `ceil(SINC_HALF_TAPS * stretch)`
/// samples after `pos`.
pub fn sinc_read<T: Copy + Into<f64>>(buf: &[T], mask: usize, pos: f64, stretch: f64) -> f64 {
    sinc_read_with(kernel(), buf, mask, pos, stretch)
}

#[inline]
fn sinc_read_with<T: Copy + Into<f64>>(kernel: &[f64], buf: &[T], mask: usize, pos: f64, stretch: f64) -> f64 {
    let i0 = pos.floor();
    let frac = pos - i0;
    if frac == 0.0 && stretch == 1.0 {
        return buf[wrap(i0 as i64, mask)].into();
    }
    let reach = SINC_HALF_TAPS as f64 * stretch;
    let first = (pos - reach).ceil() as i64;
    let last = (pos + reach).floor() as i64;
    let scale = KERNEL_STEPS as f64 / stretch;
    let mut s = 0.0;
    let mut wsum = 0.0;
    for k in first..=last {
        let x = (k as f64 - pos).abs() * scale;
        let xf = x.floor();
        let a = x - xf;
        let xi = xf as usize;
        let w = kernel[xi] + a * (kernel[xi + 1] - kernel[xi]);
        s += buf[wrap(k, mask)].into() * w;
        wsum += w;
    }
    s / wsum
}

// ---------- the shifter ----------

const TWO_PI: f64 = 2.0 * PI;

fn princarg(x: f64) -> f64 {
    x - TWO_PI * js_round(x / TWO_PI)
}

pub fn is_unity_ratio(ratio: f64) -> bool {
    !ratio.is_finite() || (ratio - 1.0).abs() < UNITY_TOLERANCE
}

fn clamp_ratio(ratio: f64) -> f64 {
    MAX_RATIO.min(MIN_RATIO.max(ratio))
}

/// How drum hits and other attacks are treated (docs/justification/app.md section 40).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TransientMode {
    /// Like any other sound. Each of the overlapping frames plays the attack a little further
    /// on, so at 0.5x an attack rises over about 10 ms instead of 1 to 2 (as slowly as on a tape).
    Off,
    /// A detector on the resampled stream finds attacks; around each one, the output is
    /// crossfaded to the stream itself for a moment (already at the right pitch, at the original
    /// speed), so the attack is as sharp as in the track, then back to the vocoder. Only when the
    /// stream is read faster than it plays (ratio above 1: slowing down, or transposing up).
    #[default]
    Splice,
}

/// First-difference energy of a 64-sample block against the mean of the 16 before it (23 ms), to call it an attack (9 dB).
pub const ATTACK_RISE: f64 = 8.0;
/// ...and against the block just before it (6 dB): a hit jumps within 1.5 ms, a swell does not.
pub const ATTACK_JUMP: f64 = 4.0;
/// Blocks quieter than this against the recent loudest are never attacks (-40 dB).
const ATTACK_FLOOR: f64 = 1e-4;
/// ...nor blocks whose difference is below -80 dBFS (RMS per sample): the tail of a swell out of silence.
const ATTACK_SILENCE: f64 = 1e-8;
const ATTACK_BLOCK: usize = 64;
const ATTACK_HISTORY: usize = 16;
/// At least this long between two attacks, in seconds of the stream (the track's own time).
const ATTACK_GAP_SECONDS: f64 = 0.05;
/// The splice starts this long before the attack, fades in over FADE_IN, holds, then fades out.
const SPLICE_PRE_SECONDS: f64 = 0.003;
const SPLICE_FADE_IN_SECONDS: f64 = 0.002;
const SPLICE_HOLD_SECONDS: f64 = 0.02;
const SPLICE_FADE_OUT_SECONDS: f64 = 0.01;
/// Splice only when the stream is read at least this much faster than it plays.
const SPLICE_MIN_RATIO: f64 = 1.05;

#[derive(Clone, Copy, Debug, Default)]
pub struct PhaseVocoderOptions {
    /// How attacks are treated. Default `Splice`.
    pub transients: TransientMode,
    /// Analysis window and FFT size (power of two). Default: power_of_two_for(sample_rate, ANALYSIS_SECONDS).
    pub fft_size: Option<usize>,
    /// Kept part of each frame (a multiple of 8, at most fft_size). Default: synthesis_size_for(sample_rate).
    pub synthesis_size: Option<usize>,
}

/// Analysis window `wa` (length N) and synthesis window `ws` (nonzero on the last M samples):
/// `wa` rises as a Hann half over N - M samples and falls as a cosine quarter over the last M;
/// `ws` is chosen so wa * ws is a Hann window of length M on the last M samples. (Measured
/// against a fall over M/2, and a Hann-half fall, this one gave the cleanest output.)
fn windows(n_size: usize, m_size: usize) -> (Vec<f64>, Vec<f64>) {
    let rise = n_size - m_size;
    let wa: Vec<f64> = (0..n_size)
        .map(|n| {
            if n < rise {
                0.5 - 0.5 * ((PI * n as f64) / rise as f64).cos()
            } else {
                ((PI * (n - rise) as f64) / (2 * m_size) as f64).cos()
            }
        })
        .collect();
    let mut ws = vec![0.0; n_size];
    for n in n_size - m_size..n_size {
        let hann = 0.5 - 0.5 * ((TWO_PI * (n - (n_size - m_size)) as f64) / m_size as f64).cos();
        ws[n] = if wa[n] > 1e-9 { hann / wa[n] } else { 0.0 };
    }
    (wa, ws)
}

pub struct PhaseVocoderShifter {
    fft_size: usize,
    synthesis_size: usize,
    hop: usize,
    sample_rate: f64,
    channels: usize,
    fft: Fft,
    kernel: &'static [f64],
    wa: Vec<f64>,
    ws: Vec<f64>,
    fade_samples: usize,

    // Input, kept just long enough for the resampler.
    in_bufs: Vec<Vec<f32>>,
    in_mask: usize,
    /// Absolute index of the next input sample.
    count: i64,
    // The resampled stream u (always produced, so the vocoder has history when it starts).
    u_bufs: Vec<Vec<f64>>,
    u_mask: usize,
    /// Absolute index of the next u sample.
    u_count: i64,
    /// Input position of the next u sample.
    u_pos: f64,
    // Overlap-add output.
    y_bufs: Vec<Vec<f64>>,
    y_mask: usize,
    /// Where the next frame's kept part starts; everything before is finished.
    synth_start: i64,
    read_pos: i64,

    // Spectra (bins 0..N/2).
    frame_re: Vec<f64>,
    frame_im: Vec<f64>,
    spec_re: Vec<Vec<f64>>,
    spec_im: Vec<Vec<f64>>,
    mid_re: Vec<f64>,
    mid_im: Vec<f64>,
    mag: Vec<f64>,
    prev_mid_re: Vec<f64>,
    prev_mid_im: Vec<f64>,
    prev_out_re: Vec<f64>,
    prev_out_im: Vec<f64>,
    rot_re: Vec<f64>,
    rot_im: Vec<f64>,
    peaks: Vec<usize>,
    has_prev: bool,
    prev_end: i64,

    // Attacks (see TransientMode): the detector on u, and the splices waiting or playing.
    transients: TransientMode,
    /// |first difference| of the sum of the channels, this block.
    block_diffs: Vec<f64>,
    /// Energy of the blocks before.
    history: Vec<f64>,
    history_count: usize,
    block_energy: f64,
    block_fill: usize,
    /// Slowly decaying loudest block.
    loudest: f64,
    prev_sum: f64,
    /// u index of the last attack (None: minus infinity).
    last_attack: Option<i64>,
    /// The last frame's synth_start and newest u index: maps u to output.
    frame_s: i64,
    frame_end: i64,
    /// Output index where the current splice starts (fade in).
    splice_start: i64,
    /// u index played at splice_start.
    splice_u: i64,
    /// 0 = no splice.
    splice_length: i64,
    // One splice can wait behind the current one.
    next_start: i64,
    next_u: i64,
    next_length: i64,
    splice_fade_in: f64,
    splice_fade_out: f64,
    /// Attacks spliced so far, for the tests.
    pub splices: u64,

    started: bool,
    running: bool,
    /// Samples before the crossfade to the shifted signal may begin.
    warmup: usize,
    /// 0 = pass-through, 1 = shifted.
    wet: f64,
}

impl PhaseVocoderShifter {
    /// A shifter with the default options (splice attacks, default windows for the rate).
    pub fn new(channels: usize, sample_rate: f64) -> Self {
        Self::with_options(channels, sample_rate, PhaseVocoderOptions::default())
    }

    pub fn with_options(channels: usize, sample_rate: f64, options: PhaseVocoderOptions) -> Self {
        let n = options.fft_size.unwrap_or_else(|| power_of_two_for(sample_rate, ANALYSIS_SECONDS));
        let m = n.min(options.synthesis_size.unwrap_or_else(|| synthesis_size_for(sample_rate)));
        assert!(m % 8 == 0, "synthesisSize must be a multiple of 8: {m}");
        let channels = channels.max(1);
        let fft = Fft::new(n);
        let fade_samples = js_round(sample_rate * BYPASS_FADE_SECONDS).max(1.0) as usize;

        let (wa, ws) = windows(n, m);
        // wa * ws = Hann(M), which overlap-adds to 2 at hop M/4; the inverse FFT adds a factor N.
        let ws: Vec<f64> = ws.iter().map(|v| v / (2 * n) as f64).collect();

        let ring_for = |len: usize| len.next_power_of_two().max(1);
        let in_size = ring_for(4 * SINC_HALF_TAPS * MAX_RATIO as usize + 256);
        let u_size = ring_for(2 * n);
        let y_size = ring_for(2 * m + 64);
        let bins = n / 2 + 1;

        PhaseVocoderShifter {
            fft_size: n,
            synthesis_size: m,
            hop: m / 4,
            sample_rate,
            channels,
            fft,
            kernel: kernel(),
            wa,
            ws,
            fade_samples,
            in_bufs: vec![vec![0.0; in_size]; channels],
            in_mask: in_size - 1,
            count: 0,
            u_bufs: vec![vec![0.0; u_size]; channels],
            u_mask: u_size - 1,
            u_count: 0,
            u_pos: 0.0,
            y_bufs: vec![vec![0.0; y_size]; channels],
            y_mask: y_size - 1,
            synth_start: 0,
            read_pos: 0,
            frame_re: vec![0.0; n],
            frame_im: vec![0.0; n],
            spec_re: vec![vec![0.0; bins]; channels],
            spec_im: vec![vec![0.0; bins]; channels],
            mid_re: vec![0.0; bins],
            mid_im: vec![0.0; bins],
            mag: vec![0.0; bins],
            prev_mid_re: vec![0.0; bins],
            prev_mid_im: vec![0.0; bins],
            prev_out_re: vec![0.0; bins],
            prev_out_im: vec![0.0; bins],
            rot_re: vec![0.0; bins],
            rot_im: vec![0.0; bins],
            peaks: vec![0; bins],
            has_prev: false,
            prev_end: 0,
            transients: options.transients,
            block_diffs: vec![0.0; ATTACK_BLOCK],
            history: vec![0.0; ATTACK_HISTORY],
            history_count: 0,
            block_energy: 0.0,
            block_fill: 0,
            loudest: 0.0,
            prev_sum: 0.0,
            last_attack: None,
            frame_s: 0,
            frame_end: -1,
            splice_start: 0,
            splice_u: 0,
            splice_length: 0,
            next_start: 0,
            next_u: 0,
            next_length: 0,
            splice_fade_in: js_round(SPLICE_FADE_IN_SECONDS * sample_rate),
            splice_fade_out: js_round(SPLICE_FADE_OUT_SECONDS * sample_rate),
            splices: 0,
            started: false,
            running: false,
            warmup: 0,
            wet: 0.0,
        }
    }

    pub fn fft_size(&self) -> usize {
        self.fft_size
    }

    pub fn synthesis_size(&self) -> usize {
        self.synthesis_size
    }

    pub fn hop(&self) -> usize {
        self.hop
    }

    pub fn sample_rate(&self) -> f64 {
        self.sample_rate
    }

    pub fn channel_count(&self) -> usize {
        self.channels
    }

    pub fn transients(&self) -> TransientMode {
        self.transients
    }

    /// Delay, in output samples, of the shifted signal at a constant `ratio`
    /// (0 at pass-through). The export drops this many samples at the start.
    pub fn latency_frames(&self, ratio: f64) -> usize {
        latency_for(self.synthesis_size, ratio)
    }

    /// Process one block of `outputs[0].len()` frames. `inputs[ch]` may be missing or
    /// short (silence). Output channels past the shifter's are zeroed. `ratio` is the
    /// pitch factor: 2 = one octave up, 0.5 = one octave down, 1 = pass-through.
    /// Never allocates.
    pub fn process(&mut self, inputs: &[&[f32]], outputs: &mut [&mut [f32]], ratio: f64) {
        let n = outputs.first().map_or(0, |o| o.len());
        let channels = outputs.len().min(self.channels);
        let unity = is_unity_ratio(ratio);
        let q = if unity { 1.0 } else { clamp_ratio(ratio) };
        let stretch = if q > 1.0 { q / DECIMATION_CUTOFF } else { 1.0 };
        let ahead = look_ahead(q) as f64;
        let target = if unity { 0.0 } else { 1.0 };
        let step = 1.0 / self.fade_samples as f64;
        let splicing = self.transients == TransientMode::Splice && !unity && q >= SPLICE_MIN_RATIO;
        if !splicing {
            self.splice_length = 0;
            self.next_length = 0;
        }

        if !self.started {
            // A fresh shifter starts as if it had been running on silence: no fade, no warm-up.
            self.started = true;
            self.wet = target;
            self.running = target == 1.0;
        }

        for i in 0..n {
            let at = wrap(self.count, self.in_mask);
            for ch in 0..self.channels {
                self.in_bufs[ch][at] = inputs.get(ch).and_then(|x| x.get(i)).copied().unwrap_or(0.0);
            }
            let newest = self.count as f64;
            self.count += 1;

            // 1. Resample into u, as far as the interpolator's look-ahead allows.
            while self.u_pos + ahead <= newest {
                let u = wrap(self.u_count, self.u_mask);
                let mut sum = 0.0;
                for ch in 0..self.channels {
                    let v = sinc_read_with(self.kernel, &self.in_bufs[ch], self.in_mask, self.u_pos, stretch);
                    self.u_bufs[ch][u] = v;
                    sum += v;
                }
                if splicing {
                    self.detect(sum, q);
                }
                self.u_count += 1;
                self.u_pos += q;
            }

            if target == 1.0 && !self.running {
                self.start();
            }
            if !self.running {
                for ch in 0..channels {
                    if let Some(o) = outputs[ch].get_mut(i) {
                        *o = self.in_bufs[ch][at];
                    }
                }
                continue;
            }

            // 2. A new frame each time the output reaches the end of the finished region.
            if self.read_pos >= self.synth_start {
                self.frame(q);
            }
            let y = wrap(self.read_pos, self.y_mask);
            let splice = if self.splice_length > 0 { self.splice_gain(self.read_pos) } else { 0.0 };
            if splice > 0.0 {
                // Equal power: the stream and the vocoder's output are not in phase.
                let gu = ((PI / 2.0) * splice).sin();
                let gy = ((PI / 2.0) * splice).cos();
                let k = wrap(self.splice_u + (self.read_pos - self.splice_start), self.u_mask);
                for ch in 0..self.channels {
                    self.y_bufs[ch][y] = gy * self.y_bufs[ch][y] + gu * self.u_bufs[ch][k];
                }
            }
            self.read_pos += 1;

            if self.warmup > 0 {
                self.warmup -= 1;
            } else if self.wet != target {
                self.wet = if target == 1.0 { (self.wet + step).min(1.0) } else { (self.wet - step).max(0.0) };
            }
            if self.wet >= 1.0 {
                for ch in 0..channels {
                    if let Some(o) = outputs[ch].get_mut(i) {
                        *o = self.y_bufs[ch][y] as f32;
                    }
                }
            } else {
                // Equal-power crossfade: the two paths are delayed differently, so they are mostly uncorrelated.
                let gw = ((PI / 2.0) * self.wet).sin();
                let gd = ((PI / 2.0) * self.wet).cos();
                for ch in 0..channels {
                    if let Some(o) = outputs[ch].get_mut(i) {
                        *o = (gd * self.in_bufs[ch][at] as f64 + gw * self.y_bufs[ch][y]) as f32;
                    }
                }
                if self.wet <= 0.0 && target == 0.0 {
                    self.running = false;
                }
            }
        }
        for out in outputs.iter_mut().skip(channels) {
            out.fill(0.0);
        }
    }

    /// Back to the initial state (silence in the history, nothing started).
    pub fn reset(&mut self) {
        for b in &mut self.in_bufs {
            b.fill(0.0);
        }
        for b in &mut self.u_bufs {
            b.fill(0.0);
        }
        for b in &mut self.y_bufs {
            b.fill(0.0);
        }
        self.count = 0;
        self.u_count = 0;
        self.u_pos = 0.0;
        self.synth_start = 0;
        self.read_pos = 0;
        self.has_prev = false;
        self.clear_attacks();
        self.started = false;
        self.running = false;
        self.warmup = 0;
        self.wet = 0.0;
    }

    /// Switch the vocoder on while the pass-through plays. The overlap-add needs
    /// M - Hs samples to reach full level, so the crossfade waits for that.
    fn start(&mut self) {
        for b in &mut self.y_bufs {
            b.fill(0.0);
        }
        self.has_prev = false;
        self.clear_attacks();
        self.synth_start = self.read_pos;
        self.warmup = self.synthesis_size - self.hop;
        self.running = true;
    }

    /// Analyse the newest N samples of u and overlap-add the kept part of one frame.
    fn frame(&mut self, q: f64) {
        let n = self.fft_size;
        let m_size = self.synthesis_size;
        let half = n / 2;
        let c_count = self.channels;
        let end = self.u_count - 1;
        let first = end - n as i64 + 1;
        let u_mask = self.u_mask;

        // 1. Analysis, two real channels per complex FFT.
        let mut c0 = 0;
        while c0 < c_count {
            let c1 = if c0 + 1 < c_count { Some(c0 + 1) } else { None };
            let re = &mut self.frame_re;
            let im = &mut self.frame_im;
            let wa = &self.wa;
            let a = &self.u_bufs[c0];
            match c1 {
                Some(c1) => {
                    let b = &self.u_bufs[c1];
                    for i in 0..n {
                        let k = wrap(first + i as i64, u_mask);
                        re[i] = a[k] * wa[i];
                        im[i] = b[k] * wa[i];
                    }
                }
                None => {
                    for i in 0..n {
                        let k = wrap(first + i as i64, u_mask);
                        re[i] = a[k] * wa[i];
                        im[i] = 0.0;
                    }
                }
            }
            self.fft.transform(re, im, false);
            for m in 0..=half {
                let mm = (n - m) & (n - 1);
                // Z = A + jB with A, B real: A(m) = (Z(m) + conj Z(N-m)) / 2, B(m) = (Z(m) - conj Z(N-m)) / 2j.
                self.spec_re[c0][m] = 0.5 * (re[m] + re[mm]);
                self.spec_im[c0][m] = 0.5 * (im[m] - im[mm]);
                if let Some(c1) = c1 {
                    self.spec_re[c1][m] = 0.5 * (im[m] + im[mm]);
                    self.spec_im[c1][m] = 0.5 * (re[mm] - re[m]);
                }
            }
            c0 += 2;
        }

        // 2. Sum of the channels: peaks and phase advance are measured on it.
        for m in 0..=half {
            let mut sr = 0.0;
            let mut si = 0.0;
            for c in 0..c_count {
                sr += self.spec_re[c][m];
                si += self.spec_im[c][m];
            }
            self.mid_re[m] = sr;
            self.mid_im[m] = si;
            self.mag[m] = sr * sr + si * si;
        }
        let mid_re = &self.mid_re;
        let mid_im = &self.mid_im;
        let mag = &self.mag;

        // Reading the input slower than 1 (q < 1) leaves interpolation images above q x Nyquist: zero them.
        let cut = if q < 1.0 { (0.98 * half as f64 * q).floor() as usize } else { half + 1 };

        // 3. Peaks: bins louder than their two neighbours on each side.
        let mut peak_count = 0;
        let top = half.min(cut - 1);
        for m in 1..=top {
            let v = mag[m];
            if v <= 0.0 {
                continue;
            }
            if v > mag[m - 1]
                && (m < 2 || v > mag[m - 2])
                && (m + 1 > half || v >= mag[m + 1])
                && (m + 2 > half || v >= mag[m + 2])
            {
                self.peaks[peak_count] = m;
                peak_count += 1;
            }
        }

        // 4. One phase rotation per peak; every bin in the peak's region gets it.
        let hop_in = if self.has_prev { end - self.prev_end } else { 0 };
        let rot_re = &mut self.rot_re;
        let rot_im = &mut self.rot_im;
        let mut region_start = 0;
        for k in 0..peak_count {
            let pk = self.peaks[k];
            let mut zr = 1.0;
            let mut zi = 0.0;
            let prev_in = self.prev_mid_re[pk] * self.prev_mid_re[pk] + self.prev_mid_im[pk] * self.prev_mid_im[pk];
            let prev_out = self.prev_out_re[pk] * self.prev_out_re[pk] + self.prev_out_im[pk] * self.prev_out_im[pk];
            if hop_in > 0 && mag[pk] > 1e-24 && prev_in > 1e-24 && prev_out > 1e-24 {
                let hop_in = hop_in as f64;
                let phi = mid_im[pk].atan2(mid_re[pk]);
                let prev_phi = self.prev_mid_im[pk].atan2(self.prev_mid_re[pk]);
                let omega = (TWO_PI * pk as f64) / n as f64;
                let freq = omega + princarg(phi - prev_phi - omega * hop_in) / hop_in;
                let theta = self.prev_out_im[pk].atan2(self.prev_out_re[pk]) + self.hop as f64 * freq;
                zr = (theta - phi).cos();
                zi = (theta - phi).sin();
            }
            // The region ends at the quietest bin before the next peak (or at the top).
            let mut region_end = half;
            if k + 1 < peak_count {
                let next = self.peaks[k + 1];
                region_end = pk;
                for m in pk + 1..next {
                    if mag[m] < mag[region_end] {
                        region_end = m;
                    }
                }
                if region_end == pk {
                    region_end = next - 1;
                }
            }
            for m in region_start..=region_end {
                rot_re[m] = zr;
                rot_im[m] = zi;
            }
            region_start = region_end + 1;
        }
        for m in region_start..=half {
            rot_re[m] = 1.0;
            rot_im[m] = 0.0;
        }
        rot_re[0] = 1.0; // DC and Nyquist stay real
        rot_im[0] = 0.0;
        rot_re[half] = 1.0;
        rot_im[half] = 0.0;
        for m in cut..=half {
            rot_re[m] = 0.0;
            rot_im[m] = 0.0;
        }

        // Remember this frame's sum, before and after rotation, for the next frame's phase advance.
        for m in 0..=half {
            self.prev_mid_re[m] = mid_re[m];
            self.prev_mid_im[m] = mid_im[m];
            self.prev_out_re[m] = mid_re[m] * rot_re[m] - mid_im[m] * rot_im[m];
            self.prev_out_im[m] = mid_re[m] * rot_im[m] + mid_im[m] * rot_re[m];
        }
        self.prev_end = end;
        self.has_prev = true;

        // 5. Synthesis, two channels per inverse FFT; only the last M samples are kept.
        let s = self.synth_start;
        let y_mask = self.y_mask;
        let hop = self.hop;
        let keep = n - m_size;
        let rot_re = &self.rot_re;
        let rot_im = &self.rot_im;
        let mut c0 = 0;
        while c0 < c_count {
            let c1 = if c0 + 1 < c_count { Some(c0 + 1) } else { None };
            let re = &mut self.frame_re;
            let im = &mut self.frame_im;
            let ar = &self.spec_re[c0];
            let ai = &self.spec_im[c0];
            for m in 0..=half {
                let zr = rot_re[m];
                let zi = rot_im[m];
                let yar = ar[m] * zr - ai[m] * zi;
                let yai = ar[m] * zi + ai[m] * zr;
                let mut ybr = 0.0;
                let mut ybi = 0.0;
                if let Some(c1) = c1 {
                    let br = &self.spec_re[c1];
                    let bi = &self.spec_im[c1];
                    ybr = br[m] * zr - bi[m] * zi;
                    ybi = br[m] * zi + bi[m] * zr;
                }
                // W = Ya + j Yb; W(N-m) = conj(Ya) + j conj(Yb).
                re[m] = yar - ybi;
                im[m] = yai + ybr;
                if m > 0 && m < half {
                    re[n - m] = yar + ybi;
                    im[n - m] = ybr - yai;
                }
            }
            self.fft.transform(re, im, true);
            let ws = &self.ws;
            // The last hop of the kept part lands where no frame has written yet: clear it first.
            let ya = &mut self.y_bufs[c0];
            for i in m_size - hop..m_size {
                ya[wrap(s + i as i64, y_mask)] = 0.0;
            }
            for i in 0..m_size {
                ya[wrap(s + i as i64, y_mask)] += ws[keep + i] * re[keep + i];
            }
            if let Some(c1) = c1 {
                let yb = &mut self.y_bufs[c1];
                for i in m_size - hop..m_size {
                    yb[wrap(s + i as i64, y_mask)] = 0.0;
                }
                for i in 0..m_size {
                    yb[wrap(s + i as i64, y_mask)] += ws[keep + i] * im[keep + i];
                }
            }
            c0 += 2;
        }
        self.frame_s = s;
        self.frame_end = end;
        self.synth_start = s + hop as i64;
    }

    fn clear_attacks(&mut self) {
        self.history_count = 0;
        self.block_energy = 0.0;
        self.block_fill = 0;
        self.loudest = 0.0;
        self.prev_sum = 0.0;
        self.last_attack = None;
        self.frame_end = -1;
        self.splice_length = 0;
        self.next_length = 0;
    }

    /// The attack detector, fed every u sample (the sum of the channels) while splicing. The energy
    /// of the first difference (which favours the clicks and noise of an attack over sustained low
    /// notes) in 64-sample blocks: a block ATTACK_RISE times louder than the mean of the 16 before
    /// it and ATTACK_JUMP times louder than the one just before, and not far below the recent
    /// loudest, holds an attack; it is placed at the first sample of the block whose difference
    /// reaches a quarter of the block's largest.
    fn detect(&mut self, sum: f64, q: f64) {
        let d = (sum - self.prev_sum).abs();
        self.prev_sum = sum;
        self.block_diffs[self.block_fill] = d;
        self.block_fill += 1;
        self.block_energy += d * d;
        if self.block_fill < ATTACK_BLOCK {
            return;
        }
        let e = self.block_energy;
        let prev = if self.history_count > 0 { self.history[0] } else { f64::INFINITY };
        let block_start = self.u_count - ATTACK_BLOCK as i64 + 1;
        self.block_energy = 0.0;
        self.block_fill = 0;
        self.loudest = e.max(self.loudest * 0.995);
        let mut mean = 0.0;
        for &v in &self.history[..self.history_count] {
            mean += v;
        }
        mean = if self.history_count > 0 { mean / self.history_count as f64 } else { f64::INFINITY };
        // Shift the history and add this block.
        if self.history_count < ATTACK_HISTORY {
            self.history_count += 1;
        }
        for k in (1..self.history_count).rev() {
            self.history[k] = self.history[k - 1];
        }
        self.history[0] = e;
        if self.history_count < ATTACK_HISTORY
            || e <= ATTACK_RISE * mean
            || e <= ATTACK_JUMP * prev
            || e < ATTACK_FLOOR * self.loudest
            || e < ATTACK_SILENCE * ATTACK_BLOCK as f64
        {
            return;
        }
        let mut peak = 0.0f64;
        for &v in &self.block_diffs {
            peak = peak.max(v);
        }
        let mut at = 0;
        while self.block_diffs[at] < 0.25 * peak {
            at += 1;
        }
        let attack = block_start + at as i64;
        if let Some(last) = self.last_attack {
            if ((attack - last) as f64) < ATTACK_GAP_SECONDS * self.sample_rate {
                return;
            }
        }
        self.last_attack = Some(attack);
        self.schedule(attack, q);
    }

    /// Plan a splice around the attack at u index `attack`. The last frame maps u to output: its
    /// kept part's middle, u index end - M/2, plays at synth_start + M/2, and u runs q times slower
    /// in the output. The splice reads u at speed 1, so it may last only as long as u stays ahead.
    fn schedule(&mut self, attack: i64, q: f64) {
        if !self.running || self.frame_end < 0 {
            return;
        }
        let sr = self.sample_rate;
        let m = self.synthesis_size as f64;
        let pre = js_round(SPLICE_PRE_SECONDS * sr);
        let at = js_round(self.frame_s as f64 + m / 2.0 + q * (attack as f64 - (self.frame_end as f64 - m / 2.0)));
        let start = at - pre;
        // Too late (the output is already there) or the stream would not be ready: no splice.
        if start <= self.read_pos as f64 + 1.0 {
            return;
        }
        // u index `u_count - 1` is ready now (output read_pos); by output o it is about
        // (o - read_pos) / q further on. Reading u[splice_u + i] at output start + i needs that sample.
        let ahead = (self.u_count - 1) as f64 - (attack as f64 - pre) + (start - self.read_pos as f64) / q;
        let room = (0.9 * (ahead / (1.0 - 1.0 / q))).floor();
        let wanted = js_round((SPLICE_FADE_IN_SECONDS + SPLICE_HOLD_SECONDS + SPLICE_FADE_OUT_SECONDS) * sr) + pre;
        let length = wanted.min(room);
        if length < pre + js_round((SPLICE_FADE_IN_SECONDS + SPLICE_FADE_OUT_SECONDS) * sr) {
            return;
        }
        let (start, splice_u, length) = (start as i64, attack - pre as i64, length as i64);
        if self.splice_length > 0 && start < self.splice_start + self.splice_length {
            // The current splice is still playing there: this attack waits for it, or is cut by it.
            if self.next_length > 0 {
                return;
            }
            self.next_start = start;
            self.next_u = splice_u;
            self.next_length = length;
        } else {
            self.splice_start = start;
            self.splice_u = splice_u;
            self.splice_length = length;
        }
        self.splices += 1;
    }

    /// How much of the output at index `o` comes from the stream (0 to 1).
    fn splice_gain(&mut self, o: i64) -> f64 {
        let mut i = o - self.splice_start;
        if i >= self.splice_length && self.next_length > 0 && o >= self.next_start {
            self.splice_start = self.next_start;
            self.splice_u = self.next_u;
            self.splice_length = self.next_length;
            self.next_length = 0;
            i = o - self.splice_start;
        }
        if i < 0 {
            return 0.0;
        }
        if i >= self.splice_length {
            if self.next_length == 0 {
                self.splice_length = 0;
            }
            return 0.0;
        }
        let fade_in = self.splice_fade_in;
        let fade_out = self.splice_fade_out;
        if (i as f64) < fade_in {
            return (i as f64 + 0.5) / fade_in;
        }
        let left = (self.splice_length - i) as f64;
        if left < fade_out {
            (left - 0.5) / fade_out
        } else {
            1.0
        }
    }
}

/// Delay, in output samples, of a shifter with the default windows at `sample_rate` and a constant
/// `ratio` (0 at pass-through): what the playhead subtracts so it shows what is being heard.
pub fn shifter_latency_frames(sample_rate: f64, ratio: f64) -> usize {
    latency_for(synthesis_size_for(sample_rate), ratio)
}

fn latency_for(m: usize, ratio: f64) -> usize {
    if is_unity_ratio(ratio) {
        return 0;
    }
    let q = clamp_ratio(ratio);
    let m = m as f64;
    // The resampler waits for its look-ahead; the kept part's centre is M/2 u-samples
    // (M/2 * q input samples) before the newest u sample; it is played M/2 samples later.
    js_round(look_ahead(q) as f64 + q / 2.0 + (m / 2.0) * q + m / 2.0) as usize
}

/// Input samples the resampler must wait for after a u sample's position, at step `q`.
fn look_ahead(q: f64) -> usize {
    (SINC_HALF_TAPS as f64 * (if q > 1.0 { q / DECIMATION_CUTOFF } else { 1.0 })).ceil() as usize
}
