# Toolshed engine

Python package and CLI that turns an audio or video file, or a link to one, into one 16-bit FLAC per
separated part plus a description of the track (duration, tempo, key, loudness, which parts
play where).

```
uv sync
uv run music-encoder-engine process song.mp4 --out out/ --json
uv run music-encoder-engine process "https://www.youtube.com/watch?v=..." --out out/ --json
uv run music-encoder-engine resolve "https://www.deezer.com/track/..."   # what a link would fetch
uv run music-encoder-engine search -- daft punk harder better            # songs on Deezer, by artist or title
uv run music-encoder-engine rework out/ --bleed bass --amount -0.5 --json   # change a finished run's parts
uv run music-encoder-engine chords out/<run>                     # play along: the chords of a finished run
uv run music-encoder-engine tab out/<run> --part guitar          # a draft tab (guitar or bass)
uv run music-encoder-engine lyrics out/<run> --artist A --title T   # lyrics: lrclib.net, else transcribed
uv run music-encoder-engine models          # which separators --model accepts
uv run music-encoder-engine version         # engine and yt-dlp versions
```

- Contract with the desktop app (CLI flags, progress events, `result.json`): [CONTRACT.md](CONTRACT.md).
- Why each choice was made, with measurements: [docs/justification/engine.md](../docs/justification/engine.md).

## Requirements

- [uv](https://docs.astral.sh/uv/) (installs Python 3.12 and the dependencies, including a CUDA
  12.6 build of PyTorch on Windows and Linux).
- `ffmpeg` and `ffprobe` on `PATH`, or set `MUSIC_ENCODER_FFMPEG` / `MUSIC_ENCODER_FFPROBE`.
- Optional NVIDIA GPU (CUDA). Without one the engine runs on the CPU and, unless `--model`
  says otherwise, uses `htdemucs_6s` there (about 3.4x faster than real time on this laptop's
  CPU; the default `bs_roformer_sw` would be 4.4x *slower* than real time, see the
  justification doc).

The first run with a model downloads its weights into a per-user cache; they are never
stored in this repository. The default model with a GPU, `bs_roformer_sw`, is a 699 MB download into
`~/.cache/music-encoder/models` (or `$MUSIC_ENCODER_CACHE/models`), checked against a pinned
SHA-256 before it is loaded. The two Demucs models go to the Hugging Face cache
(`~/.cache/huggingface/hub`, or `$HF_HOME/hub`).

## Installing for the desktop app

The desktop app's release build looks for the engine in its own data folder. To put it there:

```
powershell -ExecutionPolicy Bypass -File scripts\install-for-app.ps1   # Windows
sh scripts/install-for-app.sh                                         # macOS, Linux
```

It installs the locked versions without the test tools, as a copy (the app keeps working if this
checkout moves), into `%LOCALAPPDATA%\dev.musicencoder.app\engine`,
`~/Library/Application Support/dev.musicencoder.app/engine` or
`~/.local/share/dev.musicencoder.app/engine`. Run it again to update; delete the folder to remove
it. Model weights stay in the caches above and are shared with the development install.

## Links

`process` and `resolve` accept a link wherever a file path goes: YouTube, YouTube Music,
SoundCloud, Bandcamp and the other sites [yt-dlp](https://github.com/yt-dlp/yt-dlp) reads, and
Deezer tracks. The best audio stream is downloaded into a temporary folder and deleted once it
has been decoded; only the stems stay. Deezer streams are DRM-protected, so a Deezer link is
never downloaded: the engine reads the track's details from Deezer's public API and fetches the
closest YouTube upload of the same recording (`resolve` shows which one, and the alternatives).
Details: [CONTRACT.md](CONTRACT.md#links); the matching rules and why:
[docs/justification/engine.md](../docs/justification/engine.md), section 14.

`search -- <words>` lists the songs Deezer's public search finds for an artist, a title or both
(10 by default, `--limit` up to 25), with their Deezer links and covers, without downloading
anything or contacting YouTube. To use one, `resolve` or `process` its link:
[CONTRACT.md](CONTRACT.md#search), engine.md section 14.9.

## Changing the parts afterwards

`process` keeps the decoded original as `mix.flac` (legacy `mix.wav`) next to the parts. `rework <run folder>`
then changes the parts without separating everything again: `--bleed PART --amount S` (-1 less
bleed to 1 more complete), `--redo PART --model M` (M's estimate of the part from the
original), `--split PART --model M` (a specialist such as `melband_guitar` takes its
instrument out of the part), `--undo`, `--reset`. FLAC tracks support one undo and reset. The mix is preserved
within storage precision. The first separation stays available. See [CONTRACT.md](CONTRACT.md#rework),
engine.md section 15.

**Downloading from YouTube and other sites may go against their terms of use.** This is for
personal use, with music you have the right to use.

YouTube pages need a JavaScript runtime: yt-dlp uses [Deno](https://deno.com) if it is
installed, and the engine also lets it use Node or Bun. `version` lists the ones it found.

**Keeping yt-dlp up to date.** Sites change often and yt-dlp follows them with frequent
releases; when links that used to work fail with "yt-dlp could not read this page", update it:

```
uv lock --upgrade-package yt-dlp --upgrade-package yt-dlp-ejs
uv sync
uv run music-encoder-engine version         # shows the new version
```

The lock file pins the version that was tested; commit the updated `uv.lock` once links work
again.

## Models

`--model <name>` picks the separator. The table in [CONTRACT.md](CONTRACT.md#models) lists
them with download size, speed and memory; the measurements behind the default are in
section 11 of the justification doc. **None of the pretrained weights is cleared for
commercial use** (same section, and [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for
where each file comes from): this is a personal, non-commercial project.

```
uv run music-encoder-engine process song.mp4 --out out/ --model htdemucs_6s   # the fast V1 model
```

## Layout

```
src/music_encoder_engine/
  cli.py            argument parsing, JSON event stream on stdout, exit codes
  pipeline.py       decode -> separate -> write stems -> describe -> result.json
  decode.py         ffprobe/ffmpeg to 44.1 kHz stereo float WAV
  separation/
    base.py         Separator interface (NumPy in, NumPy out, model-agnostic)
    chunking.py     overlap-add segmented inference, any model
    demucs_separator.py   pretrained Demucs: htdemucs_6s, htdemucs_ft
    msst_separator.py     BS-RoFormer, Mel-Band RoFormer and SCNet checkpoints
    combo.py              ensemble and cascade of several separators
    weights.py            runtime download to the user cache, pinned URL + SHA-256
    vendor/msst/          network definitions from ZFTurbo's MSST (MIT)
    hpss_baseline.py      weightless DSP separator for development and tests
  describe.py       tempo, key, loudness, per-stem activity, summary sentence
  links/            links instead of files: Deezer API, YouTube matching, yt-dlp fetch
    urls.py         is it a link, which site
    deezer.py       Deezer's public API (details only, never audio)
    ranking.py      rank YouTube results against a Deezer track
    ytdlp.py        yt-dlp calls and the mapping of its errors
    resolve.py      `resolve`: what a link would fetch; `search`: songs by artist or title
    fetch.py        the `fetch` stage of `process <link>`
  playalong/        chords, tabs and lyrics of a finished run (`chords`, `tab`, `lyrics`)
    chords.py       chroma templates + HMM, spelled for the run's key
    transcribe.py   Basic Pitch's ONNX model through onnxruntime (weights pinned, downloaded)
    tab.py          notes of the guitar or bass stem, overtone filter, then fretting
    fretting.py     string and fret per note: Viterbi with a four-fret hand window
    lyrics.py, lrc.py   lrclib.net lookup, LRC parsing, faster-whisper on the vocal part
    testsignals.py  generated songs with known chords and notes (tests and eval)
    vendor/basic_pitch/  Basic Pitch's note post-processing (Apache-2.0)
  contract.py       checks events and result.json against CONTRACT.md
  synth.py          synthetic test signals (no real recordings anywhere)
tests/              pytest, synthetic audio only
scripts/e2e.py      generate a synthetic MP4 and run the full CLI on it
scripts/bench_describe.py   time the describe stage part by part on a generated track
eval/eval_playalong.py   chord and note accuracy on generated songs (results in eval/results/)
eval/               quality, speed and memory measurements on MUSDB18 and GuitarSet
                    (scripts only; the datasets stay outside the repository)
```

## Adding a separator

Subclass `separation.base.Separator` (`sources`, `sample_rate`, `load(device)`,
`separate(mix, progress)`), optionally reuse `separation.chunking.overlap_add`, and register a
factory plus a `MODEL_INFO` entry in `separation/__init__.py`. Nothing else changes: the app
reads stem names from `result.json`, and its model list from `music-encoder-engine models
--json`, which is built from that registry and takes each model's readable name, download
size and licence note from `MODEL_INFO`. Optional class attributes `description` (one
sentence shown in the list) and `development_only = True` (hides a test helper from users)
are read if present. A checkpoint trained with ZFTurbo's MSST code only needs a new
`MsstSpec` in `msst_separator.py` (architecture arguments, pinned URL, SHA-256).

## Measuring a separator

```
uv sync --group eval
uv run python eval/eval_musdb.py <musdb_dir> <work_dir> .venv/Scripts/music-encoder-engine.exe --model <name>
uv run python eval/long_timing.py <musdb_dir> <work_dir> .venv/Scripts/music-encoder-engine.exe cuda --model <name>
```

`eval_musdb.py` scores the 50 MUSDB18 test clips through the real CLI path (SDR per part);
`long_timing.py` gives time and peak GPU memory on a 3-minute file;
`eval_guitar_remix.py` scores the guitar stem on GuitarSet recordings mixed over MUSDB
backing. Each script's docstring says what it measures and what it cannot.

## Tests

```
uv run pytest
```

The tests never open a network connection (`tests/conftest.py` refuses any): the links
tests replace yt-dlp and HTTP with fakes answering from invented metadata
(`tests/link_fakes.py`). The tests marked `slow` run real inference (`tests/test_separation_smoke.py` for
`htdemucs_6s`, `tests/test_msst_models.py` for the band-split checkpoints) and are skipped for
every model whose weights are not in the cache yet; the test suite never downloads.
`--model hpss-baseline` runs the whole pipeline with no download, useful when working on the
app. It is not fast on long files: about 4 s for a 10 s clip, 30 to 35 s for a 3-minute one.
