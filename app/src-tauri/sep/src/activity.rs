//! Each part's level over time and whether it is in the track: the desktop engine's rule
//! (engine/src/music_encoder_engine/describe.py, `stem_activity`), ported as is.

pub const HOP_S: f64 = 0.05;
const FRAME_HOPS: usize = 2; // FRAME_S 0.10 / HOP_S
const ACTIVE_ABS_DBFS: f64 = -55.0;
const ACTIVE_REL_DB: f64 = 20.0;
const MERGE_GAP_S: f64 = 1.0;
const MIN_RANGE_S: f64 = 0.5;
const PRESENT_MIN_S: f64 = 2.0;
const SILENCE_DBFS: f64 = -120.0;

fn db(power: f64) -> f64 {
    (10.0 * power.max(1e-30).log10()).max(SILENCE_DBFS)
}

/// Sum of squares of both channels per 50 ms hop (the last hop may be shorter).
#[derive(Debug, Clone, Default)]
pub struct HopEnergy {
    pub sums: Vec<f64>,
    hop: usize,
    filled: usize,
}

impl HopEnergy {
    pub fn new(rate: u32) -> HopEnergy {
        HopEnergy { sums: Vec::new(), hop: (HOP_S * rate as f64).round() as usize, filled: 0 }
    }

    /// Feed the next stereo frames, in order.
    pub fn push(&mut self, left: &[f32], right: &[f32]) {
        for (l, r) in left.iter().zip(right) {
            if self.filled == 0 {
                self.sums.push(0.0);
            }
            *self.sums.last_mut().unwrap() += (*l as f64).powi(2) + (*r as f64).powi(2);
            self.filled = (self.filled + 1) % self.hop;
        }
    }

    pub fn total(&self) -> f64 {
        self.sums.iter().sum()
    }

    /// Mean-square power per 0.1 s window, one value per hop, channels averaged.
    fn frame_db(&self) -> Vec<f64> {
        let per_hop: Vec<f64> = self.sums.iter().map(|s| s / (2.0 * self.hop as f64)).collect();
        (0..per_hop.len())
            .map(|i| {
                let lo = i + 1 - FRAME_HOPS.min(i + 1);
                db(per_hop[lo..=i].iter().sum::<f64>() / FRAME_HOPS as f64)
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Activity {
    pub present: bool,
    pub energy_share: f64,
    pub rms_dbfs: f64,
    pub active_seconds: f64,
    pub active_ranges: Vec<[f64; 2]>,
}

fn round(v: f64, digits: i32) -> f64 {
    let p = 10f64.powi(digits);
    (v * p).round() / p
}

fn active_ranges(active: &[bool], duration: f64) -> Vec<[f64; 2]> {
    let mut ranges: Vec<[f64; 2]> = Vec::new();
    let mut i = 0;
    while i < active.len() {
        if !active[i] {
            i += 1;
            continue;
        }
        let start = i;
        while i < active.len() && active[i] {
            i += 1;
        }
        let (s, e) = (start as f64 * HOP_S, (i as f64 * HOP_S).min(duration));
        match ranges.last_mut() {
            Some(last) if s - last[1] < MERGE_GAP_S => last[1] = e,
            _ => ranges.push([s, e]),
        }
    }
    ranges.into_iter().filter(|r| r[1] - r[0] >= MIN_RANGE_S).map(|r| [round(r[0], 2), round(r[1], 2)]).collect()
}

/// `mix` and `parts` measured over the same frames; `samples` per part (both channels).
pub fn stem_activity(mix: &HopEnergy, parts: &[HopEnergy], samples: usize, duration: f64) -> Vec<Activity> {
    let mix_db = mix.frame_db();
    let total: f64 = parts.iter().map(HopEnergy::total).sum();
    parts
        .iter()
        .map(|p| {
            let stem_db = p.frame_db();
            let active: Vec<bool> = stem_db
                .iter()
                .zip(&mix_db)
                .map(|(s, m)| *s > ACTIVE_ABS_DBFS && *s > m - ACTIVE_REL_DB)
                .collect();
            let ranges = active_ranges(&active, duration);
            let active_s = round(ranges.iter().map(|r| r[1] - r[0]).sum(), 2);
            let energy = p.total();
            Activity {
                present: active_s >= PRESENT_MIN_S.min(0.25 * duration),
                energy_share: if total > 0.0 { round(energy / total, 4) } else { 0.0 },
                rms_dbfs: round(db(energy / samples.max(1) as f64), 1),
                active_seconds: active_s,
                active_ranges: ranges,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_playing_in_the_middle_is_found_there() {
        let rate = 44_100;
        let n = rate as usize * 10;
        let tone = |i: usize| (i as f32 * 0.05).sin() * 0.3;
        let mut mix = HopEnergy::new(rate);
        let (mut a, mut b) = (HopEnergy::new(rate), HopEnergy::new(rate));
        let pa: Vec<f32> = (0..n).map(tone).collect();
        let pb: Vec<f32> = (0..n).map(|i| if (3 * rate as usize..6 * rate as usize).contains(&i) { tone(i) } else { 0.0 }).collect();
        let m: Vec<f32> = pa.iter().zip(&pb).map(|(x, y)| x + y).collect();
        mix.push(&m, &m);
        a.push(&pa, &pa);
        b.push(&pb, &pb);
        let act = stem_activity(&mix, &[a, b], 2 * n, 10.0);
        assert!(act[0].present && act[1].present);
        assert_eq!(act[0].active_ranges, vec![[0.0, 10.0]]);
        assert_eq!(act[1].active_ranges.len(), 1);
        let r = act[1].active_ranges[0];
        assert!((r[0] - 3.0).abs() <= 0.05 && (r[1] - 6.1).abs() <= 0.06, "{r:?}");
        assert!((act[0].energy_share + act[1].energy_share - 1.0).abs() < 1e-3);
    }

    #[test]
    fn a_silent_part_is_absent() {
        let rate = 44_100;
        let n = rate as usize * 4;
        let m: Vec<f32> = (0..n).map(|i| (i as f32 * 0.01).sin() * 0.3).collect();
        let zero = vec![0.0f32; n];
        let (mut mix, mut a, mut b) = (HopEnergy::new(rate), HopEnergy::new(rate), HopEnergy::new(rate));
        mix.push(&m, &m);
        a.push(&m, &m);
        b.push(&zero, &zero);
        let act = stem_activity(&mix, &[a, b], 2 * n, 4.0);
        assert!(!act[1].present);
        assert_eq!(act[1].rms_dbfs, -120.0);
        assert_eq!(act[1].energy_share, 0.0);
    }
}
