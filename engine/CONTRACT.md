# Engine contract (schema version 1)

This file is the only coupling between the desktop app (`app/`) and the engine (`engine/`).
The engine thread owns it. **Any change to it must be noted in `PROJECT_LOG.md`** with the
date, what changed and why, and must bump `schema_version` if an existing field changes
meaning or disappears. Adding a new optional field does not bump the version; consumers must
ignore fields they do not know.

## Invocation

```
music-encoder-engine process <input> --out <dir> [--device auto|cuda|cpu] [--model htdemucs_6s] [--json]
```

- `<input>`: any file ffmpeg can decode that has at least one audio stream (MP4, MOV, MKV,
  WEBM, MP3, WAV, FLAC, ...). Only the first audio stream is used; video is ignored.
- `--out <dir>`: output directory. Created if missing. Existing `stems/*.wav` and
  `result.json` in it are overwritten; nothing else in it is touched.
- `--device`: `auto` (default) uses CUDA when available, else CPU. In `auto` mode a CUDA
  out-of-memory error makes the engine retry on CPU (a `separate` progress event says so).
  `cuda` fails with an error if CUDA is not available; it never silently uses CPU.
- `--model`: separator to use. `htdemucs_6s` (the default) is the real one.
  `hpss-baseline` is a weightless signal-processing splitter (drums / bass / other, CPU,
  seconds, no download) for developing and testing the app; never show it to users.
  The accepted names are whatever `models` lists (see [Listing the separators](#listing-the-separators)).
- `--json`: machine mode, see below. Without it, human-readable progress lines go to stdout.

Equivalent module form (same arguments): `python -m music_encoder_engine process ...`.

Optional environment variables: `MUSIC_ENCODER_FFMPEG` and `MUSIC_ENCODER_FFPROBE` (paths to
the binaries if they are not on `PATH`, e.g. when the app bundles them), `HF_HOME` (where model
weights are cached; default `~/.cache/huggingface`).

### Listing the separators

```
music-encoder-engine models [--json]
```

Added 2026-12-04 (additive: `process` and `result.json` are unchanged, schema stays 1). It
lets the app offer a model choice without hard-coding names: a separator registered in the
engine appears here with no change on the app side.

With `--json`, stdout carries **exactly one line**: a JSON object. Without it, one readable
line per model. Exit code 0. Nothing is loaded or downloaded; it takes about 3 s because
Python has to import PyTorch (measured 2.7 to 2.8 s on the development laptop).

```json
{
  "schema_version": 1,
  "engine": {"name": "music-encoder-engine", "version": "0.1.0"},
  "default": "htdemucs_6s",
  "models": [
    {"name": "htdemucs_6s", "default": true, "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"],
     "uses_accelerator": true, "development_only": false, "description": ""},
    {"name": "hpss-baseline", "default": false, "sources": ["drums", "bass", "other"],
     "uses_accelerator": false, "development_only": true,
     "description": "Fast signal-processing split for development and tests, not a real separator."}
  ]
}
```

- `models`: every value `--model` accepts. The default comes first, then the other real
  models, then development-only ones.
- `name`: pass it to `process --model`. `default`: true for exactly one entry, the one
  `process` uses when `--model` is absent (also given as the top-level `default`).
- `sources`: the stems the model outputs, in order, or `null` if the engine could not
  inspect the model (then a `problem` string says why, and choosing it will likely fail).
- `uses_accelerator`: false for CPU-only separators (`--device` is then ignored). May be `null`.
- `development_only`: true for helpers that must not be offered to users.
- `description`: one short sentence, possibly empty. Safe to display as is.
- Optional, present only when the engine knows them: `label` (string, a display name),
  `download_mb` (number, approximate size of the weights fetched on first use, 0 for none)
  and `licence` (string, a short note on what the weights may be used for). A reader must
  work without them.

An engine older than this command exits with code 2 (`models` is not a known command); the
app must treat that as "no model list" and keep working with the default model.

### Exit codes

| code | meaning |
|---|---|
| 0 | success: `result.json` written |
| 1 | processing failed (bad input, decode error, model download failed, CUDA unavailable with `--device cuda`, ...) |
| 2 | invalid command-line usage |

## `--json` progress stream (stdout)

With `--json`, **stdout carries only newline-delimited JSON** (UTF-8, one object per line,
flushed after every line). Logs, warnings and library noise go to stderr; the app may show or
discard stderr but must not parse it.

Every line has these fields:

| field | type | meaning |
|---|---|---|
| `event` | `"progress"` \| `"done"` \| `"error"` | kind of event |
| `stage` | string | one of the stages below |
| `percent` | number, 0 to 100 | overall progress of the whole run (not of the stage). Never decreases within a run |
| `message` | string | short human-readable text, safe to display as is |

Stages, in order, with the `percent` range each covers:

| stage | percent | what happens |
|---|---|---|
| `start` | 0 | arguments accepted |
| `decode` | 0 to 5 | ffmpeg decodes the input to 44.1 kHz stereo float WAV |
| `load_model` | 5 to 10 | separator weights loaded (downloaded on first run, which can take minutes and may stay at 5 for a while) |
| `separate` | 10 to 85 | separation, updated after every chunk |
| `write` | 85 to 90 | stem WAV files written |
| `describe` | 90 to 99 | tempo, key, loudness and per-stem activity computed |
| `done` | 100 | final event |

The last line of a successful run is exactly one `done` event, with one extra field:

```json
{"event": "done", "stage": "done", "percent": 100, "message": "Finished in 41.2 s", "result_path": "C:\\Users\\me\\out\\result.json"}
```

`result_path` is absolute. On failure the last line is one `error` event (exit code 1), with
`stage` set to the stage that failed and an extra `error_type` string (a short machine-usable
category: `input`, `decode`, `device`, `model`, `separation`, `io`, `internal`):

```json
{"event": "error", "stage": "decode", "percent": 0, "message": "ffmpeg found no audio stream in input", "error_type": "decode"}
```

If the process dies without either line (killed, crash), treat it as an error.

## Output directory

```
<out>/
  result.json
  stems/
    vocals.wav
    drums.wav
    bass.wav
    guitar.wav
    piano.wav
    other.wav
```

- One WAV per separator source, always written, even when the part is judged absent (it will
  then be near-silent). The list of stems comes from `result.json`, never from a hard-coded
  name list: a future separator may output different names or a different count.
- WAV format: **44 100 Hz, 2 channels, 32-bit IEEE float** (`WAVE_FORMAT_IEEE_FLOAT`),
  same length in samples as the decoded input. Values can exceed ±1.0; the player should not
  assume they are clipped. Summing all stems at gain 1 approximately reconstructs the mix.
- Size: about 0.35 MB per second per stem (a 4-minute song gives about 500 MB for 6 stems).

## `result.json`

UTF-8 JSON object. All times are in seconds from the start of the track. All paths inside it
are **relative to `<out>`** with forward slashes.

```json
{
  "schema_version": 1,
  "engine": {"name": "music-encoder-engine", "version": "0.1.0"},
  "input": {
    "path": "C:\\Users\\me\\Videos\\song.mp4",
    "container": "mov,mp4,m4a,3gp,3g2,mj2",
    "audio_codec": "aac",
    "original_sample_rate": 48000,
    "original_channels": 2
  },
  "audio": {"sample_rate": 44100, "channels": 2, "sample_format": "float32", "duration_s": 183.42, "num_samples": 8088822},
  "separator": {
    "name": "htdemucs_6s",
    "device": "cuda",
    "segment_s": 7.8,
    "overlap": 0.25,
    "batch_size": 1,
    "shifts": 0,
    "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"]
  },
  "stems": [
    {
      "name": "drums",
      "path": "stems/drums.wav",
      "present": true,
      "energy_share": 0.412,
      "rms_dbfs": -18.3,
      "active_seconds": 170.5,
      "active_ranges": [[0.0, 95.2], [101.0, 183.42]]
    }
  ],
  "description": {
    "duration_s": 183.42,
    "sample_rate": 44100,
    "tempo_bpm": 120.1,
    "beat_count": 365,
    "key": {
      "tonic": "A",
      "mode": "minor",
      "label": "A minor",
      "correlation": 0.81,
      "confidence": 0.07,
      "runner_up": {"label": "C major", "correlation": 0.74}
    },
    "loudness_lufs": -11.8,
    "peak_dbfs": -0.3,
    "summary": "3:03 long, about 120 BPM, probably A minor. Loudness -11.8 LUFS. Parts detected: drums (41% of the energy, most of the track), bass (...). Not detected: piano."
  },
  "timings": {"decode_s": 1.2, "load_model_s": 2.1, "separate_s": 30.4, "write_s": 1.5, "describe_s": 6.0, "total_s": 41.2},
  "resources": {"peak_vram_mb": 1830.0}
}
```

Field notes:

- `separator`: `name`, `device` (`cuda` or `cpu`, the device actually used, so `cpu` after an
  out-of-memory fallback) and `sources` are always present. The other keys are
  model-specific settings for display/debugging and may be `null` or absent (they are
  `null` for `hpss-baseline`).
- `stems` order is the separator's source order. Every entry has every field shown.
- `present`: whether the part was judged audible in the track (see
  `docs/justification/engine.md` for the rule). Use it to collapse or grey out a channel, not
  to hide its file.
- `energy_share`: this stem's energy divided by the summed energy of all stems, 0 to 1. Shares
  sum to 1 (up to rounding).
- `rms_dbfs`: whole-stem RMS level in dB relative to full scale. `-120.0` for digital silence.
- `active_ranges`: sorted, non-overlapping `[start, end]` pairs in seconds. Empty list when
  the stem is never active. `active_seconds` is their total length.
- `tempo_bpm` and `beat_count`: `tempo_bpm` is `null` when fewer than 4 beats are found
  (for example silence or free-time audio).
- `key`: `null` when the track has no measurable pitched content. `correlation` is in -1 to 1
  (how well the best key template fits), `confidence` is in 0 to 1 (how far ahead of the
  runner-up the best key is; small values mean ambiguous). `tonic` uses sharps
  (`C C# D D# E F F# G G# A A# B`), `mode` is `major` or `minor`.
- `loudness_lufs`: integrated loudness (ITU-R BS.1770-4), `null` if the track is shorter than
  0.4 s or silent. `peak_dbfs`: sample peak of the decoded mix.
- `summary`: one short plain-English paragraph generated from the numbers above (no LLM).
  Display it as is.
- `timings` values are wall-clock seconds. `resources.peak_vram_mb` is `null` on CPU.
