import type { EngineResult } from "../contract";

/** The example from engine/CONTRACT.md (schema v1), trimmed to three stems. */
export function sampleResult(): EngineResult {
  return {
    schema_version: 1,
    engine: { name: "music-encoder-engine", version: "0.1.0" },
    input: { path: "C:\\Users\\me\\Videos\\song.mp4", container: "mov,mp4", audio_codec: "aac" },
    audio: { sample_rate: 44100, channels: 2, sample_format: "float32", duration_s: 183.42, num_samples: 8088822 },
    separator: { name: "htdemucs_6s", device: "cuda", sources: ["drums", "bass", "piano"] },
    stems: [
      { name: "drums", path: "C:\\runs\\1\\stems\\drums.wav", present: true, energy_share: 0.412, rms_dbfs: -18.3, active_seconds: 170.5, active_ranges: [[0, 95.2], [101, 183.42]] },
      { name: "bass", path: "C:\\runs\\1\\stems\\bass.wav", present: true, energy_share: 0.55, rms_dbfs: -16, active_seconds: 180, active_ranges: [[3, 183]] },
      { name: "piano", path: "C:\\runs\\1\\stems\\piano.wav", present: false, energy_share: 0.038, rms_dbfs: -70, active_seconds: 0, active_ranges: [] },
    ],
    description: {
      duration_s: 183.42,
      sample_rate: 44100,
      tempo_bpm: 120.1,
      beat_count: 365,
      key: { tonic: "A", mode: "minor", label: "A minor", correlation: 0.81, confidence: 0.07, runner_up: { label: "C major", correlation: 0.74 } },
      loudness_lufs: -11.8,
      peak_dbfs: -0.3,
      summary: "3:03 long, about 120 BPM, probably A minor.",
    },
  };
}
