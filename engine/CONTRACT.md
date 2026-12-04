# Engine contract (schema version 1)

This file is the only coupling between the desktop app (`app/`) and the engine (`engine/`).
The engine thread owns it. **Any change to it must be noted in `PROJECT_LOG.md`** with the
date, what changed and why, and must bump `schema_version` if an existing field changes
meaning or disappears. Adding a new optional field does not bump the version; consumers must
ignore fields they do not know.

## Invocation

```
music-encoder-engine process <input> --out <dir> [--device auto|cuda|cpu] [--model <name>] [--json]
```

- `<input>`: any file ffmpeg can decode that has at least one audio stream (MP4, MOV, MKV,
  WEBM, MP3, WAV, FLAC, ...). Only the first audio stream is used; video is ignored.
- `--out <dir>`: output directory. Created if missing. Existing `stems/*.wav` and
  `result.json` in it are overwritten; nothing else in it is touched.
- `--device`: `auto` (default) uses CUDA when available, else CPU. In `auto` mode a CUDA
  out-of-memory error, while loading the model or while separating, makes the engine retry on
  CPU (a progress event of the current stage says so). `cuda` fails with an error if CUDA is
  not available or runs out of memory; it never silently uses CPU. `cpu` hides the GPU from
  the engine entirely.
- `--model`: separator to use, one of the names in [Models](#models); `models` prints the
  same list for a program to read (see [Listing the separators](#listing-the-separators)).
  Omitted, the engine picks its default for the device: `bs_roformer_sw` when the run will
  use CUDA, `htdemucs_6s` when it will not (see [Models](#models)). A model named here is
  never replaced. An unknown name is a usage error (exit code 2).
- `--json`: machine mode, see below. Without it, human-readable progress lines go to stdout.

Equivalent module form (same arguments): `python -m music_encoder_engine process ...`.

Optional environment variables: `MUSIC_ENCODER_FFMPEG` and `MUSIC_ENCODER_FFPROBE` (paths to
the binaries if they are not on `PATH`, e.g. when the app bundles them), `HF_HOME` (where the
Demucs weights are cached; default `~/.cache/huggingface`), `MUSIC_ENCODER_CACHE` (where the
other models' weights are cached, in a `models` subfolder; default `~/.cache/music-encoder`).

### Models

| `--model` | stems, in output order | first-run download | separation speed | peak GPU memory |
|---|---|---|---|---|
| `bs_roformer_sw` (**default since V2**, with CUDA) | drums, bass, other, vocals, guitar, piano | 699 MB | 4.2x real time | 1.7 GB |
| `htdemucs_6s` (the V1 default; the default without CUDA) | drums, bass, other, vocals, guitar, piano | 55 MB | 27x real time | 0.8 GB |
| `htdemucs_ft` | drums, bass, other, vocals | 336 MB | 6.9x real time | 1.3 GB |
| `scnet_xl_ihf` | drums, bass, other, vocals | 214 MB | 5.5x real time | 2.5 GB |
| `bs_roformer_4stems_ft` | drums, bass, other, vocals | 527 MB | 4.4x real time | 1.8 GB |
| `melband_guitar` | guitar, other | 45 MB | 10x real time | 1.1 GB |
| `melband_vocals_kj` | vocals, other | 913 MB | 5.4x real time | 1.9 GB |
| `hpss-baseline` | drums, bass, other | none | CPU only, 5.7x real time | none |

- Speed and memory were measured on an RTX 4050 Laptop GPU (6 GB) with a 2:57 file; "4.2x real
  time" means 3 minutes of music take about 43 s to separate. Quality measurements and the
  reason for the default are in `docs/justification/engine.md`, section 11.
- **The default changed in V2** from `htdemucs_6s` to `bs_roformer_sw` (better separation,
  about 6.5x slower, 699 MB first-run download). An app that wants the V1 behaviour passes
  `--model htdemucs_6s`; nothing else about that model changed.
- **On the CPU `bs_roformer_sw` is very slow**: 777 s for that 2:57 file (4.4x *slower* than
  real time), where `htdemucs_6s` takes 50 s. So since 2026-12-04 the default depends on the
  device: when `--model` is absent and the run will be on the CPU (`--device cpu`, or
  `--device auto` on a machine without CUDA), the engine uses `htdemucs_6s`, which has the
  same six stems, and a second `start` progress event says so (`No CUDA graphics card for
  this run: using htdemucs_6s, ...`). `--device cuda` without CUDA is still a `device` error.
  The same swap happens when a run that started on the GPU with the default model falls
  back to the CPU after an out-of-memory error. An app has nothing to do: it leaves `--model`
  out and reads the model that ran from `separator.name` in `result.json`. A model named
  with `--model` is never replaced, so `--model bs_roformer_sw` on the CPU is slow by choice.
- The stems differ per model: six, four or two. For the two single-target models, `other` is
  everything except the target (the mix minus the target). As before, read the stem list
  from `result.json`.
- `hpss-baseline` is a weightless signal-processing splitter for developing and testing the
  app (no download; a 10 s clip takes about 4 s, a 3-minute file 31 s); never show it to users.
- **No pretrained model here is cleared for commercial use.** The engine's Python module
  `music_encoder_engine.separation` exposes `MODEL_INFO`, a dict `name -> {label, stems,
  download_mb, for_users, commercial_use, licence, default}` (all JSON-serialisable; `licence`
  is a one-line note to show next to the model; `default` marks the default with CUDA),
  plus `DEFAULT_MODEL`, `CPU_DEFAULT_MODEL`, `default_model(device)` and `REGISTRY`. The
  `models --json` command below passes `label`, `download_mb` and `licence` on to the app.
  Names may be added in later versions; a name is never removed or given a different
  meaning without a note in `PROJECT_LOG.md`.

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
  "default": "bs_roformer_sw",
  "default_cpu": "htdemucs_6s",
  "accelerator": "cuda",
  "models": [
    {"name": "bs_roformer_sw", "default": true, "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"],
     "uses_accelerator": true, "development_only": false, "description": "",
     "label": "BS-RoFormer SW (6 stems, best quality)", "download_mb": 699,
     "licence": "No licence declared, training data unknown, original uploader's account deleted: non-commercial, personal use only."},
    {"name": "htdemucs_6s", "default": false, "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"],
     "uses_accelerator": true, "development_only": false, "description": "",
     "label": "HT Demucs (6 stems, fast)", "download_mb": 55,
     "licence": "No clear licence on the weights: treat as non-commercial, personal use only. Code MIT; author: weights likely CC BY-NC."},
    {"name": "hpss-baseline", "default": false, "sources": ["drums", "bass", "other"],
     "uses_accelerator": false, "development_only": true,
     "description": "Fast signal-processing split for development and tests, not a real separator.",
     "label": "Signal-processing baseline (development only)", "download_mb": 0,
     "licence": "No weights; engine code only."}
  ]
}
```

(Three of the eight entries are shown.)

- `models`: every value `--model` accepts. The default comes first, then the other real
  models, then development-only ones.
- `name`: pass it to `process --model`. `default`: true for exactly one entry, the one
  `process` uses on this machine when `--model` is absent and `--device` is `auto` (also
  given as the top-level `default`). It depends on the machine: `bs_roformer_sw` with CUDA,
  `htdemucs_6s` without.
- Optional top-level fields, added 2026-12-04 with the device-dependent default:
  `accelerator` (`"cuda"`, or `null` when the engine found no CUDA device), `default_cpu`
  (the model `process` uses when `--model` is absent and the run is forced onto the
  processor with `--device cpu`; the app shows it as the default when its extra options say
  so) and `note` (a sentence saying why the default is not `bs_roformer_sw`; present only
  then; safe to display as is). A reader must work without them.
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
| `load_model` | 5 to 10 | separator weights loaded (downloaded on first run, which can take minutes). Since V2 a download sends progress events about once per percent, with messages like `Downloading BS-Rofo-SW-Fixed.ckpt: 120 of 699 MB`; the two Demucs models still stay at 5 while they download |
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
  `null` for `hpss-baseline`). Since V2 some models add `precision` (`"fp16"` or `"fp32"`)
  and `members` (the models an ensemble is made of), and `shifts` is `null` for them.
- `stems` order is the separator's source order. Every entry has every field shown.
- `present`: whether the part was judged audible in the track (see
  `docs/justification/engine.md` for the rule). Use it to collapse or grey out a channel, not
  to hide its file.
- `energy_share`: this stem's energy divided by the summed energy of all stems, 0 to 1. Shares
  sum to 1 (up to rounding), except when every stem is digital silence: then they are all 0.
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
