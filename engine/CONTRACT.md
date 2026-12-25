# Engine contract (schema version 1)

This file is the only coupling between the desktop app (`app/`) and the engine (`engine/`).
The engine thread owns it. **Any change to it must be noted in `PROJECT_LOG.md`** with the
date, what changed and why, and must bump `schema_version` if an existing field changes
meaning or disappears. Adding a new optional field does not bump the version; consumers must
ignore fields they do not know.

## Invocation

```
music-encoder-engine process <input> --out <dir> [--device auto|cuda|mps|cpu] [--model <name>] [--json]
```

- `<input>`: any file ffmpeg can decode that has at least one audio stream (MP4, MOV, MKV,
  WEBM, MP3, WAV, FLAC, ...). Only the first audio stream is used; video is ignored.
  **Or a link** (since 2026-12-05): a YouTube, YouTube Music, SoundCloud or Bandcamp page, or
  any page yt-dlp can read, or a Deezer track. The audio is fetched first (stage `fetch`); see
  [Links](#links).
- `--out <dir>`: output directory. Created if missing. Existing `stems/*.flac` (or legacy WAV) and
  `result.json` in it are overwritten, and (engine 0.4.0 on) `playalong/chords.json`,
  `sections.json` and `beats.json`; nothing else in it is touched.
- `--device`: `auto` (default) uses CUDA when available, else the Apple GPU (`mps`, on a Mac
  with Apple Silicon), else CPU. In `auto` mode a CUDA out-of-memory error, or any error of
  the Apple GPU (an operation it lacks, its memory running out), while loading the model or
  while separating, makes the engine retry on CPU (a progress event of the current stage says
  so). `cuda` and `mps` (added 2026-12-05) fail with an error if that device is not available
  or fails; they never silently use CPU. `cpu` hides the GPU from the engine entirely. On
  macOS the engine sets `PYTORCH_ENABLE_MPS_FALLBACK=1` unless `--device cpu`, so a single
  operation the Apple GPU lacks runs on the processor instead of failing the run.
- `--model`: separator to use, one of the names in [Models](#models); `models` prints the
  same list for a program to read (see [Listing the separators](#listing-the-separators)).
  Omitted, the engine picks its default for the device: `bs_roformer_sw` when the run will
  use CUDA, `htdemucs_6s` when it will not, the Apple GPU included (see [Models](#models)). A model named here is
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
  `accelerator` (`"cuda"`, `"mps"` since 2026-12-05 for the Apple GPU, or `null` when the
  engine found neither), `default_cpu`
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
- `downloaded` (since 2026-12-05, cycle 4): `true` when the model's weights are already on
  this machine, `false` when a run would download them first, `null` when the engine cannot
  tell. Checked without the network or hashing (the file's size in the cache, or the Hugging
  Face cache at the pinned commit). Absent from older engines: a reader treats it as unknown.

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
| `fetch` | 0 to 4 | **links only** (added 2026-12-05): the page is read (a Deezer track is matched on YouTube first) and its best audio stream downloaded into a temporary folder. Messages like `Downloading audio: 2.1 of 3.9 MB` |
| `decode` | 0 to 5 | ffmpeg decodes the input to 44.1 kHz stereo float WAV. After a `fetch` it moves from 4 to 5, since the percent never decreases |
| `load_model` | 5 to 10 | separator weights loaded (downloaded on first run, which can take minutes). Since V2 a download sends progress events about once per percent, with messages like `Downloading BS-Rofo-SW-Fixed.ckpt: 120 of 699 MB`; the two Demucs models still stay at 5 while they download |
| `separate` | 10 to 85 | separation, updated after every chunk |
| `write` | 85 to 90 | parts written, then the original mix |
| `describe` | 90 to 99 | tempo, key, loudness and per-stem activity computed |
| `done` | 100 | final event |

Since 2026-12-05 the progress event that ends the `decode` stage also carries `duration_s`, the
track's length in seconds (optional: older engines leave it out), so that an app can say how
long the rest will take as soon as it is known.

The last line of a successful run is exactly one `done` event, with one extra field:

```json
{"event": "done", "stage": "done", "percent": 100, "message": "Finished in 41.2 s", "result_path": "C:\\Users\\me\\out\\result.json"}
```

`result_path` is absolute. On failure the last line is one `error` event (exit code 1), with
`stage` set to the stage that failed and an extra `error_type` string (a short machine-usable
category: `input`, `decode`, `device`, `model`, `separation`, `io`, `internal`, and since
2026-12-05 for links `network` and `source`):

```json
{"event": "error", "stage": "decode", "percent": 0, "message": "ffmpeg found no audio stream in input", "error_type": "decode"}
```

A link that cannot be fetched also carries `reason`, a finer cause (list in [Links](#links)):

```json
{"event": "error", "stage": "fetch", "percent": 0, "message": "This video is age-restricted: YouTube only plays it to signed-in adults, and the engine does not sign in.", "error_type": "source", "reason": "age_restricted"}
```

If the process dies without either line (killed, crash), treat it as an error.

## Output directory

New desktop runs use FLAC. This example shows the older float WAV layout for compatibility.
Read the actual filenames from `result.json`. The same rule applies to the examples below.

```
<out>/
  result.json
  mix.wav          (since 2026-12-05: the decoded original)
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
- `mix.wav` (since 2026-12-05, branch `loop-3`): the decoded input, in the same format and
  length as the stems (another 0.35 MB per second). It is what the app plays to compare a part
  with the original, and what `rework` and a second separation start from, so a link is never
  fetched twice. Named by `mix.path` in `result.json`; runs made before that date have neither.
- After a [`rework`](#rework), changed parts live in new files `stems/<name>.e<N>.wav` and
  `result.json` points at them; the first separation's `stems/<name>.wav` stay as they were.
- **16-bit FLAC (default since 0.5.0-beta.1).** New
  runs keep every file above as 16-bit FLAC instead: `mix.flac`, `stems/<name>.flac`,
  `stems/<name>.e<N>.flac`, as the Android build does. One gain for the whole run,
  `separator.stem_gain` (0 < gain <= 1), scales every part and the original so the loudest
  sample fits under full scale (0.999); a reader divides it back out to get the track's level.
  `separator.format` is `"flac"` and `audio.sample_format` `"int16"` in such a run. `mix.gain`,
  when present, is the original's own gain (an original shared with the run it was separated
  again from, see below); otherwise the original shares `stem_gain`. Runs without
  `separator.format` are float WAV as above and keep working; a rework writes the run's own
  format. `MUSIC_ENCODER_STEM_FORMAT=wav` makes new runs float WAV again. `schema_version`
  stays 1. Toolshed 0.4.1 can list these runs but cannot play them.
- **A shared original.** When the input of `process` is the original another run
  kept (its `mix.path`, next to its `result.json`: "Try the other model"), the engine undoes
  that run's gain when it decodes it, and a FLAC original is hard-linked into the new run
  instead of written again: `mix` is then `{"path": "mix.flac", "gain": g, "shared_with":
  "<the other run's folder>"}`. Each folder stays complete: deleting either run leaves the
  other's file in place (a copy is made where the file system cannot link).
- `playalong/chords.json` (engine 0.4.0 on): once `result.json` is written, `process` runs
  [`chords`](#play-along) on the run, still inside the `describe` stage ("Finding the chords"),
  so the chords are there when the track opens. It writes the same files as the `chords`
  command (with `sections.json` and `beats.json`). A failure there is logged and never fails
  the run: the file is then simply missing, as for older runs. The final atomic manifest includes this step in
  `timings.total_s`. The chord file has separate analysis timings.

## `result.json`

For a tagged local input, optional `input.tags` contains only available `artist` and `title` strings.
Rework, undo and reset each mint a new `stem_revision`. Derived chords, aligned sheets, tabs,
drums, lyrics and sections must match it. Unedited older runs have no revision. For a legacy
run with edits but no revision, only newly generated documents marked `legacy-edited` qualify.
Manual chord edits, raw sheet text and practice state are independent of this cache.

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
  "mix": {"path": "mix.wav"},
  "separator": {
    "name": "htdemucs_6s",
    "device": "cuda",
    "segment_s": 7.8,
    "overlap": 0.25,
    "batch_size": 1,
    "shifts": 0,
    "sources": ["drums", "bass", "other", "vocals", "guitar", "piano"],
    "first_download": false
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
    "beats": [0.51, 1.01, 1.51, "..."],
    "meter": {"beats_per_bar": 4, "label": "4/4", "confidence": 0.82, "first_downbeat_s": 0.51},
    "key": {
      "tonic": "A",
      "mode": "minor",
      "label": "A minor",
      "correlation": 0.81,
      "confidence": 0.07,
      "runner_up": {"label": "C major", "correlation": 0.74}
    },
    "key_source": "pitched_parts",
    "loudness_lufs": -11.8,
    "peak_dbfs": -0.3,
    "summary": "3:03 long, about 120 BPM, probably A minor. Loudness -11.8 LUFS. Parts detected: drums (41% of the energy, most of the track), bass (...). Not detected: piano."
  },
  "timings": {"decode_s": 1.2, "load_model_s": 2.1, "separate_s": 30.4, "write_s": 1.5, "describe_s": 6.0, "total_s": 41.2},
  "resources": {"peak_vram_mb": 1830.0}
}
```

Field notes:

- `input.path`: for a link, the link as given (with `https://` added if it was missing).
  Links also add `input.link` (optional, since 2026-12-05): `url` (as given), `page_url` (the
  page whose audio was fetched: for a Deezer link, the YouTube match), `site`, `title`,
  `artist`, `duration_s`, `format` and `audio_codec` (yt-dlp's names for what was fetched),
  `fetcher` (`{"name": "yt-dlp", "version": ...}`), `fetch_s`, and for a Deezer link
  `matched_from` (`{"site": "deezer", "deezer": {...track details...}, "confidence": ...}`).
  `container`, `audio_codec` and the `original_*` fields describe the fetched file.
  `timings.fetch_s` is added too.
- `separator`: `name`, `device` (`cuda`, `mps` or `cpu`, the device actually used, so `cpu`
  after an out-of-memory or Apple GPU fallback) and `sources` are always present. The other keys are
  model-specific settings for display/debugging and may be `null` or absent (they are
  `null` for `hpss-baseline`). Since V2 some models add `precision` (`"fp16"` or `"fp32"`)
  and `members` (the models an ensemble is made of), and `shifts` is `null` for them.
  Since cycle 4, `first_download` (boolean): the run downloaded the model's weights before
  loading them, so `timings.load_model_s` is mostly that download (the app's estimates leave
  such runs out).
- `mix` (optional, since 2026-12-05): where the decoded original is. Absent in older runs.
- `stems` order is the separator's source order. Every entry has every field shown. After a
  `rework` a part may have been added at the end (a split that found a guitar in a 4-stem run),
  and `path` may be `stems/<name>.e<N>.wav`; `separator` still describes the first separation.
- `edits` (optional, since 2026-12-05): the changes `rework` made, oldest first; absent or empty
  when the parts are as first separated. See [rework](#rework).
- `present`: whether the part was judged audible in the track (see
  `docs/justification/engine.md` for the rule). Use it to collapse or grey out a channel, not
  to hide its file.
- `energy_share`: this stem's energy divided by the summed energy of all stems, 0 to 1. Shares
  sum to 1 (up to rounding), except when every stem is digital silence: then they are all 0.
- `rms_dbfs`: whole-stem RMS level in dB relative to full scale. `-120.0` for digital silence.
- `active_ranges`: sorted, non-overlapping `[start, end]` pairs in seconds. Empty list when
  the stem is never active. `active_seconds` is their total length.
- `tempo_bpm` and `beat_count`: `tempo_bpm` is `null` when fewer than 4 beats are found
  (for example silence or free-time audio). `beats` (since engine 0.3.0): the beat times in
  seconds, ascending, `beat_count` of them; the app's metronome follows them. Older results have
  no `beats`.
- `meter` (since engine 0.3.2): the time signature read from those beats, `4/4` or `3/4`, or
  `null` when it is not clear (even accents, free time, too few bars, another meter). A bar's
  first beat is found as the beat most marked by the kick and bass and by chord changes;
  `confidence` (0 to 1) is how far that grouping wins over the other; `first_downbeat_s` is a
  beat that starts a bar (the bar lines are every `beats_per_bar` beats from it). Results before
  0.3.2 have no `meter` key at all: absent means "not analysed", `null` means "unclear".
- `key`: `null` when the track has no measurable pitched content. `correlation` is in -1 to 1
  (how well the best key template fits), `confidence` is in 0 to 1 (how far ahead of the
  runner-up the best key is; small values mean ambiguous). `tonic` uses sharps
  (`C C# D D# E F F# G G# A A# B`), `mode` is `major` or `minor`. `key_source` (since engine
  0.3.0) says what it was read from: `pitched_parts` (every stem but the drums and the vocals,
  summed) or `mix` (the whole track, when there are no such stems or they are too flat to
  tell); `null` with a `null` key.
- `loudness_lufs`: integrated loudness (ITU-R BS.1770-4), `null` if the track is shorter than
  0.4 s or silent. `peak_dbfs`: sample peak of the decoded mix.
- `summary`: one short plain-English paragraph generated from the numbers above (no LLM).
  Display it as is.
- `timings` values are wall-clock seconds. `resources.peak_vram_mb` is `null` on CPU.

## `rework`

Added 2026-12-05 (branch `loop-3`; additive: `process` is unchanged apart from `mix.wav`,
schema stays 1).

```
music-encoder-engine rework <run folder> (--redo PART --model M | --split PART --model M |
                                          --bleed PART --amount S | --undo | --reset)
                                         [--device auto|cuda|cpu] [--json]
```

Changes the parts of a finished run in place, without separating the whole track again. The
run folder is the `--out` of an earlier `process`. Actions:

| action | what it does | what runs |
|---|---|---|
| `--redo PART --model M` | PART becomes M's estimate of it, separated from the original | model M on the mix |
| `--split PART --model M` | M separates PART alone. A specialist (a model with two outputs, one instrument and `other`): what it finds moves out of PART into the part of the same name, added at the end when the run has none (`--split other --model melband_guitar` finds the guitar left in the rest). A whole-track model (more outputs): only the parts the run lacks move out of PART, each added at the end; the run's other parts are left as they are (`--split other --model bs_roformer_sw` on a 4-part run adds `guitar` and `piano`) | model M on PART |
| `--bleed PART --amount S` | S from -1 to 1. Below 0, less bleed: in each cell of the spectrogram, PART gives the sound it does not clearly own to the other parts, up to `-S` of it. Above 0, more complete: PART takes, up to `S`, the other parts' sound in the cells it clearly owns. A new amount for the part whose bleed was set last replaces that setting; 0 removes it | arithmetic, a few seconds |
| `--undo` | back one change | nothing |
| `--reset` | back to the parts as first separated | nothing |

Rules every action keeps (reasons in `docs/justification/engine.md`, section 15):

- **Parts preserve their sum** (within the storage precision): whatever one part
  gains, the others lose, cell by cell, in proportion to their energy in that cell.
- **Nothing is overwritten.** Changed parts are written to `stems/<name>.e<N>.wav` (`N` = the
  edit's id; `.flac` at the run's `stem_gain` in a FLAC run); `result.json` is replaced in one step (written to `result.json.tmp`, then
  renamed), so a rework that is stopped leaves the run as it was. Edit files nothing points to
  (from a stopped rework, an undo or a replaced bleed setting) are deleted at the next rework.
- The original is the file at `mix.path` when the run has one; otherwise the sum of the parts stands in.
- `--device` as for `process`, with the same out-of-memory fallback and download progress.

Progress: the same `--json` stream as `process` (stages `start`, `decode` while the parts are
read, `load_model` and `separate` when a model runs, `write`, `describe`, then `done` with
`result_path`, the run's `result.json`). Errors: `input` (not a finished run, no such part, the
model has no such part, nothing to undo), `model`, `device`, `separation`, `io`, as for
`process`. Exit codes as for `process`; a missing `--model` or an `--amount` outside -1..1 is a
usage error (exit 2).

What it adds to `result.json`: `stems` updated (paths, and every part's activity measured
again, because energy shares are relative), `description.summary` rewritten from them, and
`edits`, one entry per change:

```json
{"id": 2, "action": "split", "part": "other", "model": "melband_guitar", "amount": null,
 "label": "Guitar found in the rest with melband_guitar", "changed": ["other", "guitar"],
 "files": ["stems/other.e2.wav", "stems/guitar.e2.wav"], "seconds": 21.4, "first_download": false,
 "previous_stems": [{"name": "drums", "path": "stems/drums.wav", "...": "the stems entries before this change"}]}
```

`label` is safe to display; `previous_stems` is what `--undo` restores.

**Undo history in FLAC runs.** After each change the
engine keeps the files of the first separation (for `--reset`), of the parts before the last
change (for one `--undo`) and of the parts now. Every edit in between loses its
`previous_stems` (`null`) and gets `"undoable": false`; the files only it pointed to are
deleted. `--undo` on such an edit is an `input` error ("go back to the first separation
instead"), and a new bleed amount for its part is added on top instead of replacing it. The app
hides "Undo the last change" when the last edit has `"undoable": false`. `first_download` (since
cycle 4; absent before) is `true` when the change downloaded its model's weights first, so
`seconds` includes the download. `model` is `null` and
`amount` a number for `bleed`.

## Links

Added 2026-12-05 (additive: schema stays 1; files work exactly as before).

**What is supported.** Anything [yt-dlp](https://github.com/yt-dlp/yt-dlp) can read: YouTube,
YouTube Music, SoundCloud, Bandcamp and many more. Deezer is handled differently: its full
streams are DRM-protected and its public API only offers 30-second previews, so the engine
**never downloads from Deezer**. It reads the track's artist, title, duration and ISRC from
`api.deezer.com` (no key), searches YouTube (`ytsearch5:`) for the same recording and fetches
the best match (ranking rules: `docs/justification/engine.md`, section 14). Deezer
`deezer.page.link`, `dzr.page.link` and `link.deezer.com` short links are followed first.
Spotify, Apple Music, TIDAL and Amazon Music links are refused at once (`drm_site`).

**`process <link>`.** As for a file, with a `fetch` stage first. The audio goes into a
temporary folder (the best audio-only stream, for YouTube usually Opus in WebM) and is
**deleted as soon as it has been decoded**, on success or failure. Only the stems, written to
`--out` as for any run, remain. A link longer than 30 minutes is refused before anything is
downloaded (`too_long`). An album or playlist link is refused (`collection`): resolve it
and process one of its tracks.

### `resolve`

```
music-encoder-engine resolve <link> [--json] [--no-thumbnails]
```

What a link would fetch, without downloading the audio. With `--json`, stdout carries
**exactly one line**, a JSON object; exit code 0 when `ok` is true, 1 when false. It does not
import PyTorch: about 2 s for a Deezer track (API, one search, thumbnails), 4 s for a YouTube
link (measured once each on the development laptop, home connection).

A track:

```json
{
  "schema_version": 1, "ok": true, "kind": "track",
  "input_url": "https://www.deezer.com/track/3135556",
  "source": {"site": "deezer", "name": "Deezer"},
  "title": "Harder, Better, Faster, Stronger", "artist": "Daft Punk", "duration_s": 226.0,
  "thumbnail_url": "https://cdn-images.dzcdn.net/.../250x250-000000-80-0-0.jpg",
  "thumbnail_data": "data:image/jpeg;base64,...",
  "page_url": "https://www.youtube.com/watch?v=yydNF8tuVmU",
  "deezer": {"id": 3135556, "title": "...", "title_short": "...", "title_version": "", "artist": "Daft Punk",
             "contributors": ["Daft Punk"], "album": "Discovery", "duration_s": 226.0, "isrc": "GBDUW0000059",
             "link": "https://www.deezer.com/track/3135556", "cover_url": "..."},
  "match": {
    "site": "youtube", "query": "Daft Punk - Harder, Better, Faster, Stronger",
    "best": {"url": "https://www.youtube.com/watch?v=yydNF8tuVmU",
             "title": "Daft Punk - Harder, Better, Faster, Stronger (Official Audio)", "channel": "Daft Punk",
             "duration_s": 225.0, "thumbnail_url": "https://i.ytimg.com/vi/yydNF8tuVmU/mqdefault.jpg",
             "thumbnail_data": "data:image/jpeg;base64,...", "score": 99.6, "confidence": "high",
             "duration_diff_s": 1.0, "reasons": ["same title", "same artist", "same length", "official audio", "the artist's channel"],
             "warnings": []},
    "alternatives": [{"...": "same fields, best first, at most 4"}]
  },
  "fetcher": {"name": "yt-dlp", "version": "2026.11.23"}
}
```

- `page_url` is what to pass to `process`: for a Deezer track the best match (an app that lets
  the user choose an alternative passes that alternative's `url` instead). For any other link
  it is the page itself, and `match` and `deezer` are absent (an `uploader` string may be
  present).
- `source.site`: `deezer`, `youtube`, `youtube_music`, `soundcloud`, `bandcamp` or `other`
  (then `source.name` is yt-dlp's name for the site). `source.name` is safe to display.
- `thumbnail_data` (optional, also on each match and on a collection): the thumbnail as a
  `data:image/...;base64` URI, so that an app can show it without loading anything from the
  network itself. Absent when the image could not be fetched, or with `--no-thumbnails`.
- `confidence`: `high` (same title, every word of the artist's name, length within 3 s, no
  other-version marker), `medium` (most of the title, length within 10 s, no marker) or `low`. Show `low`
  as "check this".
- `reasons` and `warnings`: short phrases in plain English, safe to display.

An album or playlist (`kind: "choose_track"`): pick a track and resolve its `url`.

```json
{"schema_version": 1, "ok": true, "kind": "choose_track", "input_url": "https://www.deezer.com/album/302127",
 "source": {"site": "deezer", "name": "Deezer"},
 "collection": {"type": "album", "title": "Discovery", "artist": "Daft Punk", "page_url": "...",
                "thumbnail_url": "...", "thumbnail_data": "...", "total": 14,
                "tracks": [{"index": 0, "title": "One More Time", "artist": "Daft Punk", "duration_s": 320.0,
                            "url": "https://www.deezer.com/track/3135553"}]},
 "fetcher": {"name": "yt-dlp", "version": "2026.11.23"}}
```

A failure:

```json
{"schema_version": 1, "ok": false, "error_type": "source", "reason": "private",
 "message": "This video is private: only its owner can watch it, so it cannot be fetched.",
 "fetcher": {"name": "yt-dlp", "version": "2026.11.23"}}
```

`reason` values (also on `process` error events), with `error_type` `network` for the
first and `source` for all the others; `message` is always safe to display as is:

| reason | meaning |
|---|---|
| `network` | no connection, name lookup failed, timeout |
| `private` | private video |
| `unavailable` | removed, or unavailable for another reason |
| `age_restricted` | the site only plays it to signed-in adults |
| `geo_blocked` | not available in this country |
| `login_required` | members only, paid, or the site asked to sign in or to prove it is not a bot |
| `drm` | this item is DRM-protected |
| `drm_site` | the whole site is DRM-protected (Spotify, Apple Music, TIDAL, Amazon Music) |
| `unsupported` | not a link, or no extractor for this site |
| `live` | a live stream or a premiere that has not finished |
| `too_long` | longer than 30 minutes |
| `not_found` | nothing at this link (Deezer "no data", HTTP 404) |
| `no_match` | a Deezer track with no close enough YouTube video |
| `collection` | `process` was given an album or playlist |
| `rate_limited` | the site refuses requests for now (HTTP 429, Deezer quota) |
| `site_changed` | yt-dlp could not read the page: usually fixed by updating yt-dlp |

Consumers must accept reasons they do not know (treat them as `site_changed`, or show the
message alone).

### `search`

Added 2026-12-05 (branch `loop-2`; additive, schema stays 1).

```
music-encoder-engine search [--json] [--limit N] [--no-thumbnails] -- <words...>
```

Songs matching an artist, a title or both, from Deezer's public search (no key, nothing
downloaded, YouTube not contacted). Put `--` before the words so that a word starting with
`-` is not read as an option. The words are joined with single spaces and cut to 200
characters; `--limit` is clamped to 1 to 25 (default 10). Songs Deezer marks as not
readable in this country are left out. With `--json`, stdout carries **exactly one line**, a
JSON object; exit code 0 when `ok` is true, 1 when false (the failure object and `reason`
values are those of `resolve`; an empty search is `unsupported`). No PyTorch is imported;
about 2 s from the command line, mostly Python start-up.

```json
{"schema_version": 1, "ok": true, "kind": "search", "query": "daft punk harder better",
 "source": {"site": "deezer", "name": "Deezer"}, "total": 39,
 "results": [{"index": 0, "title": "Harder, Better, Faster, Stronger", "artist": "Daft Punk",
              "album": "Discovery", "duration_s": 226.0, "url": "https://www.deezer.com/track/3135556",
              "thumbnail_url": "https://cdn-images.dzcdn.net/...", "thumbnail_data": "data:image/jpeg;base64,..."}]}
```

- `total`: how many songs Deezer found in all (at least `len(results)`); `results` holds
  the first `limit`, best first as Deezer ranks them.
- `album`, `duration_s` and `thumbnail_url` may be `null`; `artist` may be empty.
  `thumbnail_data` is left out when the cover could not be fetched, and always with
  `--no-thumbnails`.
- To use a result, `resolve` (or `process`) its `url`: it is an ordinary Deezer track link,
  matched to YouTube as above.

### `version`

```
music-encoder-engine version [--json]
```

One JSON line, exit 0, nothing heavy imported (about 0.6 s):

```json
{"schema_version": 1, "engine": {"name": "music-encoder-engine", "version": "0.1.0"}, "python": "3.12.14",
 "yt_dlp": {"version": "2026.11.23", "ejs_version": "0.8.0", "js_runtimes": ["node"],
            "update": "cd engine && uv lock --upgrade-package yt-dlp --upgrade-package yt-dlp-ejs && uv sync"}}
```

`js_runtimes` lists the JavaScript runtimes found on `PATH` (Deno, Node, Bun): yt-dlp needs
one to read YouTube pages. An empty list means YouTube links will fail (`site_changed`).
Sites change often, and yt-dlp follows them with frequent releases: `update` is the command
that brings the engine's copy up to date (see `engine/README.md`).

## Play along

Added 2026-12-05 (branch `play-along`; additive: `process`, `result.json` and the other
commands are unchanged, schema stays 1).

```
music-encoder-engine chords <run-dir> [--model none|chordnet] [--sheet <file>] [--json]
music-encoder-engine tab <run-dir> --part guitar|bass [--source auto|guitar|other|mix] [--json]
music-encoder-engine drums <run-dir> [--json]
music-encoder-engine lyrics <run-dir> [--artist <name>] [--title <title>] [--source auto|lrclib|transcribe] [--device auto|cuda|cpu] [--json]
```

`<run-dir>` is a folder `process` has finished (its `result.json` and every stem it lists must
be there). Each command writes **one file** in `<run-dir>/playalong/` and nothing else:
`chords.json`, `tab-guitar.json` / `tab-bass.json`, `drums.json` (engine 0.3.2 on),
`lyrics.json`; since engine 0.3.0,
`chords` and `lyrics` also write `sections.json` again (below). Since engine 0.4.0, `chords`,
`tab` and `drums` also keep `beats.json`: the beat times of the stems, with the name, size and
modification time of each stem they came from, so the next of these commands reuses them while
the stems are unchanged. It is a cache, not a result: an app never needs to read it, and a
missing, outdated or unreadable one is simply worked out again. Running a command again
replaces its file (written to a temporary name first, then renamed, so a reader never sees half
a file). Deleting the run folder deletes them with it. An app reopening a track reads these
files directly; there is nothing to run again.

**Progress.** With `--json`, stdout is the same newline-delimited event stream as `process`
(`progress`, then exactly one `done` with `result_path`, or one `error` with `error_type`),
with these stages:

| stage | percent | what happens |
|---|---|---|
| `start` | 0 | arguments accepted, run folder read |
| `fetch` | 0 to 10 | `lyrics` only: the lrclib.net lookup |
| `load_model` | 10 to 25 | `tab`, `lyrics` and `chords --model chordnet`: the model loaded (downloaded on first use) |
| `analyse` | 25 to 95 | the work itself |
| `write` | 95 to 99 | the result file written |
| `done` | 100 | final event |

Exit codes as for `process`: 0 success, 1 failure (with an `error` event), 2 usage. Error
types: `input` (not a finished run; no such part in this track: no vocals for `lyrics`, no
`bass` stem for `--part bass`, no `drums` stem for `drums`), `model` (download or load failed), `device`, `io`, `network`
and `source` (`lyrics --source lrclib` only; `auto` falls back to transcription), `internal`.

**Timing** (development laptop, RTX 4050, a 3:11 song separated by `bs_roformer_sw`):
`chords` 12.7 s, `tab --part guitar` 11.8 s, `tab --part bass` 8.3 s (CPU only, the model is
230 KB), `lyrics` by transcription 26.5 s on CUDA including the first download of the speech
model (486 MB). All three run on the CPU without CUDA; Whisper uses int8 there.

### `chords.json`

```json
{"schema_version": 1, "kind": "chords", "engine": {"name": "music-encoder-engine", "version": "0.1.0"},
 "method": "chroma-templates-hmm", "vocabulary": "major-minor-power",
 "stems": ["bass", "guitar", "piano", "other"], "bass_stem": "bass",
 "key": {"tonic": "F#", "mode": "major", "label": "F# major"}, "key_source": "track", "spelling": "sharps",
 "beats": [0.51, 1.02], "tempo_bpm": 118.1, "duration_s": 190.76,
 "chords": [{"start": 0.0, "end": 0.51, "root": null, "quality": null, "label": "N"},
            {"start": 0.51, "end": 4.6, "root": 6, "quality": "maj", "label": "F#"}],
 "timings": {"analyse_s": 11.27}}
```

- `chords`: sorted, contiguous segments covering the track. `root` is a pitch class (0 = C,
  ... 11 = B), `quality` `maj`, `min` or (since engine 0.3.0, `vocabulary`
  `major-minor-power`) `5`, a power chord (root and fifth, no third; `label` like `"E5"`);
  both `null` and `label` `"N"` where the harmonic parts are near silent. `label` is spelled with sharps or flats as `spelling` says (flats in flat
  keys: F, Bb, Eb, Ab, Db major; D, G, C, F, Bb, Eb minor). An app that transposes recomputes
  the name from `root` and `quality`.
- `key`: the key the chords favour, or `null`. `key_source` (since engine 0.3.0): `track` (the
  run's `description.key`: read from the pitched parts since engine 0.3.0; from an older run,
  only when the chord line has no key of its own), `chords` (the key of the chord line itself,
  for a run whose key came from the whole mix or was not found), or `null`. `stems`: the stems that
  were listened to (every stem but drums and vocals). `beats`: beat times in seconds.

**Chords v2** (branch `chords-v2`, after engine 0.4.0; additive, schema stays 1). What changed
for a reader of `chords.json`, and the two new files:

- `method` is `"chroma-templates-hmm/2"` (with `"+chordnet"` when the chord model was used),
  `vocabulary` `"major-minor-seventh"`. `quality` can now be `7`, `maj7` or `min7` (labels
  `"G7"`, `"Cmaj7"`, `"Am7"`), and no longer `5`: power chords are named as the triad on their
  root (the test for a missing third took played triads for power chords on real recordings,
  engine.md section 24). A chord may carry `bass` (pitch class) when its bass note is not the
  root; its `label` then ends `/E`. An older app shows these through `label` untransposed and
  drops the seventh (`"G"`) or the bass when it transposes; it never fails on them.
  Every quality a reader may meet in `chords.json` or `chord-sheet.json`: `maj`, `min`, `5`
  (older files), `7`, `maj7`, `min7`, `sus2`, `sus4`, `dim`, `aug`, `maj6`, `min6`, `dim7`,
  `hdim7` (`m7b5`), `minmaj7` (`m(maj7)`); the last nine come from a pasted sheet only.
- New fields: `tuning_cents` (number: how far the band is from A440; the chroma is taken on that
  tuning) and `model` (`null`, or `{"name": "chordnet-2e1d", "licence": "...", "weight": 0.3}`).
- `--model chordnet`: also listen with ChordNet (ChordMini, MIT code and weights; 27.5 MB,
  downloaded on first use into the model cache, pinned by URL and SHA-256, never bundled). Part
  of the data it was trained on is not licensed for commercial use: an app offers it as the
  user's choice, with that notice (THIRD_PARTY_NOTICES.md). Its download or load failing is a
  `model` error. `--model none` (the default) is the hand-made recogniser alone.
- `--sheet <file>`: a chord sheet (plain text, at most 200,000 characters and 2,000 chords) is
  lined up with the song instead, and the result written to `playalong/chord-sheet.json`;
  `chords.json` and `sections.json` are left alone. Chord names are read from lines that are
  only chords (section names like `[Chorus]`, `x2` and `%` repeats, `Capo 3`, inline ChordPro
  `[C]` are understood; lyrics lines are skipped). A sheet with no chord names is an `input`
  error.

```json
{"schema_version": 1, "kind": "chord_sheet", "engine": {...}, "method": "sheet-hmm/1",
 "capo": 0, "shift": 0, "fit": 0.84, "sheet_chords": 24, "placed": 22,
 "key": {"tonic": "A", "mode": "minor", "label": "A minor"}, "spelling": "sharps",
 "beats": [0.5, 1.0], "duration_s": 24.0,
 "chords": [{"start": 0.0, "end": 2.0, "root": 9, "quality": "min7", "label": "Am7", "sheet_index": 0}],
 "timings": {"analyse_s": 2.5}}
```

`chords` has the shape of `chords.json`'s, with the sheet's own spelling in `label` (moved by
`shift` semitones when the sheet is in another key than the recording, or written for a capo)
and `sheet_index`, the chord's place in the sheet. `fit` (0 to 1) is how well the sheet's
chords match the audio where they were placed: below about 0.5 the sheet is probably not this
song's. `placed` of `sheet_chords` were used at least once.

Two files the **app** keeps in `playalong/`, which the engine never writes or reads (so running
`chords` again keeps them): `chord-sheet.txt`, the sheet the user pasted (the `--sheet` input),
and `chord-edits.json`, the chords fixed by hand:

```json
{"schema_version": 1, "kind": "chord_edits", "use": "sheet",
 "edits": [{"start": 0.0, "end": 2.0, "root": 9, "quality": "sus2", "label": "Asus2"}]}
```

`use` is the line the user plays from (`audio`: `chords.json`, `sheet`: `chord-sheet.json`);
each edit replaces that line between `start` and `end`, later edits over earlier ones (`root`
and `quality` `null` with `label` `"N"`: no chord there).

**Chords v3** (branch `chords-v3`, after engine 0.4.1; additive, schema stays 1). Nothing a
reader does changes. V3 is on by default since 0.5.0-beta.1. Use `chords --no-v3` or
`MUSIC_ENCODER_CHORDS_V3=0` for v2. V3 adds two fields to `chords.json`.

- `method` is `"chroma-templates-hmm/3"` (with `"+chordnet"` when the chord model was used).
- `harmony_without_bass` (boolean): the chord was heard from the harmonic stems without the
  bass, the bass adding only to the root, third and fifth (engine.md section 25). `false` when
  the run has no bass stem or the bass is the only harmonic stem: then the chord is heard as in
  v2.
- `bass_trust` (number 0.2 to 1; `null` when `harmony_without_bass` is false): how much the bass counted. 1 for
  a bass that holds its notes (on the roots), 0.2 for one that moves on nearly every beat (a
  walking line).
- Before the first tracked beat and after the last (a quiet intro or ending), `chords` now
  changes on beats carried on at the song's tempo; in v2 each of those stretches was one chord.
  `beats` is unchanged (the run's own).

### `tab-<part>.json`

```json
{"schema_version": 1, "kind": "tab", "part": "guitar", "stem": "guitar", "draft": true,
 "instrument": {"name": "guitar", "tuning": [40, 45, 50, 55, 59, 64], "string_names": ["E", "A", "D", "G", "B", "e"],
                "frets": 22, "tuning_name": "standard"},
 "transcriber": {"name": "basic-pitch", "version": "v0.4.0", "licence": "Apache-2.0"},
 "notes": [{"start": 1.23, "end": 1.6, "midi": 52, "string": 1, "fret": 7, "velocity": 0.61}],
 "beats": [0.51, 1.02], "tempo_bpm": 118.1, "duration_s": 190.76,
 "stats": {"notes": 1537, "dropped": 5, "hand_travel_frets": 1130.0, "highest_fret": 21, "raw_notes": 1547},
 "timings": {"load_model_s": 0.34, "analyse_s": 8.85}}
```

- `stem` records the selected source. Bass accepts only Auto. Guitar Auto prefers a detected
  guitar with at least 0.1% of the energy. It tries present Other with at least 1% when Guitar
  is weak, or the sum of the parts (`mix`) if Piano holds over half and Other is unusable.
  A four-stem run uses Other. When a dedicated Guitar exists, Auto checks the fallback for
  attacks and suppresses near-silent absent Guitar. Explicit choices bypass those checks.
  Rebuilding writes the same tab file atomically. An unreadable draft is backed up first.
- `notes`: sorted by `start`. `string` 0 is the lowest string; `tuning[string] + fret == midi`
  always. `velocity` is the transcriber's amplitude, 0 to 1. Standard tuning only.
- `draft` is always true: the notes are a transcription (it misses and adds notes) and the
  fingering one playable choice. Show it as a draft to correct.
- `stats.dropped`: notes left out because they were outside the instrument's range or could
  not be played at the same time.

### `drums.json` (engine 0.3.2 on)

```json
{"schema_version": 1, "kind": "drums", "stem": "drums", "draft": true, "method": "nmf-templates",
 "drums": ["kick", "snare", "hihat"],
 "hits": [{"t": 0.512, "drum": "kick", "velocity": 0.93, "step": 4},
          {"t": 0.515, "drum": "hihat", "velocity": 0.71, "step": 4}],
 "grid": [0.0, 0.51, 1.02], "subdivision": 4, "beats_per_bar": 4, "downbeat": 1, "bars_from": "description",
 "tempo_bpm": 118.1, "duration_s": 190.76, "stats": {"kick": 412, "snare": 380, "hihat": 1490},
 "timings": {"load_s": 0.01, "analyse_s": 9.4}}
```

- No model and nothing downloaded: a factorisation of the drum stem's spectrogram with one
  generic spectrum per drum (signal processing; `method`). `drums` lists the drums the file can
  name, in that order; toms and cymbals other than the hi-hat are not told apart (a crash or a
  ride mostly reads as hi-hat), nor open and closed hi-hat.
- `hits`: sorted by `t`, the time of the hit in seconds. `velocity` is the hit's strength
  against that drum's strong hits in this track, 0 to 1 (a ghost note is about 0.3).
- `grid`: beat times in seconds, extended by the median beat length at both ends so the whole
  track is covered (the first may be at or below 0). `step` is the hit's nearest sixteenth on
  that grid: beat `step // subdivision` from `grid[0]`, sixteenth `step % subdivision` of it.
  `null` for every hit when fewer than two beats were found. Two hits of one drum on one step
  are one hit (the louder). Triplets and swing are snapped to sixteenths.
- Bars: `beats_per_bar` beats each, a bar starting at every grid index `i` with
  `i % beats_per_bar == downbeat`. `bars_from`: `description` (the run's `description.meter`),
  `mix` (measured on this run when the description has no meter) or `assumed` (4/4 from the
  first beat, when neither found one).
- `draft` is always true. Accuracy on generated grooves and its limits: docs/justification/engine.md.

### `lyrics.json`

```json
{"schema_version": 1, "kind": "lyrics", "artist": "Josh Woodward", "title": "Too Many Valleys", "duration_s": 190.76,
 "source": "transcribed", "instrumental": false, "note": null,
 "lrclib": null,
 "transcriber": {"name": "faster-whisper", "model": "small", "device": "cuda", "language": "en", "language_probability": 0.996},
 "lines": [{"start": 23.38, "end": 26.16, "text": "...", "words": [{"start": 23.38, "end": 23.6, "text": "..."}]}],
 "word_times": null,
 "timings": {"total_s": 26.45}}
```

- `source`: `lrclib` (synced lyrics from lrclib.net, used as published; LRC times lines only,
  so since engine 0.3.0 each word's time is estimated and `word_times` says from what: `vocals`
  (from the vocal stem: where the line is sung, its vocal onsets and the words' syllables) or
  `syllables` (no vocal stem, or one that cannot be read); before 0.3.0 `words` was `null`. Since
  2026-12-25, times the LRC gives to words (`<mm:ss.xx>`) are kept as published, and
  `word_times` is `null` when it timed them all),
  `lrclib_timed` (lrclib.net had the text without times: each word was given the time
  Whisper heard it at; `aligned_share` is the share of words matched), or `transcribed`
  (Whisper's own words, from the vocal stem).
- `lrclib`: `{id, artist, title, album, duration_s, synced}` of the entry used, or `null`.
  `instrumental: true` (with no lines) when lrclib.net says the song has no lyrics.
- `note`: a sentence to show as is when something did not go as asked (lrclib.net could not be
  reached; its lyrics did not match the singing), else `null`.
- Artist and title: from `--artist` / `--title`, else from what `process` recorded for a link
  (`input.link`, or the Deezer track it was matched from). Without both, nothing is looked up.
- Network: only lrclib.net (`/api/get`, then `/api/search`), with the user agent
  `music-encoder-engine/<version>`, and the first download of the speech model from Hugging
  Face (`Systran/faster-whisper-small` at a pinned revision, into `HF_HOME`). The Basic Pitch
  weights (230 KB) are fetched once from GitHub into `MUSIC_ENCODER_CACHE`, pinned by SHA-256.


### `sections.json` (engine 0.3.0 on)

Written at the end of `chords` and of `lyrics` (no command of its own), from the files then in
`playalong/` and the vocal stem. A failure here never fails the command; the file is then left
as it was, and removed when the run has fewer than 8 beats.

```json
{"schema_version": 1, "kind": "sections", "engine": {...}, "method": "lyrics-vocals-harmony",
 "inputs": {"chords": true, "lyrics": "lrclib"},
 "basis": "lyrics", "confident": true,
 "sections": [{"start": 0.0, "end": 7.535, "label": "Intro"}, {"start": 7.535, "end": 37.523, "label": "Verse"}]}
```

- `sections`: in order, covering the track, each start on a bar line. `label`: `Intro`,
  `Verse`, `Chorus`, `Bridge`, `Instrumental` or `Outro`. Two of the same in a row are one
  section (a double chorus).
- Found from the timed lyrics (synced or transcribed): the lines sung again elsewhere make the
  chorus; long unsung stretches of the vocal stem make the intro, instrumentals and outro; the
  chords tell a bridge from a verse. `inputs.lyrics` is the lyrics' `source`, or `null`.
- `confident: false`, `basis: null` and no sections when there are no timed lyrics, or no
  chorus that comes back: an app shows nothing then. There is no guess from the sound alone.
