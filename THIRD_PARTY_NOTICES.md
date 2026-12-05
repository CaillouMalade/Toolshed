# Third-party code, libraries and model weights

What this project uses that it did not write, and on what terms. Written 2026-12-04 from the
licence fields of the installed packages and from the model pages; it is a careful reading,
not legal advice.

**The project's own code is under the MIT licence** (see `LICENSE`), chosen by Arthur on 2026-12-05.
It covers this repository's own code only; everything below keeps its own licence.

## 1. Code copied into this repository

| where | what | licence |
|---|---|---|
| `engine/src/music_encoder_engine/separation/vendor/msst/` (five files) | Network definitions of BS-RoFormer, Mel-Band RoFormer and SCNet, from [ZFTurbo/Music-Source-Separation-Training](https://github.com/ZFTurbo/Music-Source-Separation-Training) at commit `a939b38`, itself derived from [lucidrains/BS-RoFormer](https://github.com/lucidrains/BS-RoFormer) and [starrytong/SCNet](https://github.com/starrytong/SCNet) | MIT. Copyright (c) 2024 Roman Solovyev (ZFTurbo), (c) 2023 Phil Wang, (c) 2024 starrytong. The notices are in that folder's `LICENSE`; its `README.md` lists every change |
| `engine/src/music_encoder_engine/playalong/vendor/basic_pitch/` | The note-event post-processing of [spotify/basic-pitch](https://github.com/spotify/basic-pitch) v0.4.0 (from `inference.py`, `note_creation.py`, `constants.py`), so its ONNX model can be run without the `basic-pitch` package, which cannot be installed on Python 3.12. Its `README.md` maps each function to its source and lists the changes | Apache-2.0. Copyright 2022 Spotify AB. The licence and the upstream `NOTICE` are in that folder |
| `app/src/design/fonts/ShantellSans-Variable.woff2` | The font of the interface: Shantell Sans 1.011, variable (weight, italic, informal, bounce, spacing), from [arrowtype/shantell-sans](https://github.com/arrowtype/shantell-sans) at commit `e06acf5`, file `fonts/Shantell Sans/Web/ShantellSans[BNCE,INFM,SPAC,ital,wght].woff2`. Unmodified, only renamed | SIL Open Font License 1.1. Copyright 2022 The Shantell Sans Project Authors. No Reserved Font Name is declared. The licence text is `OFL.txt` in that folder, whose `README.md` gives the file's SHA-256; the installer puts the same text in the app's folder as `licenses/ShantellSans-OFL.txt` |

The font is part of the app, in the installer too, so the interface never asks Google Fonts or any other server for
it. Nothing else is copied: no audio, no video, no dataset, no model weights, no lyrics.

## 2. Model weights: downloaded by the user's machine, never shipped

The engine downloads a model's weights the first time that model is used, from the page of
whoever published them, into the user's own cache folder. They are not in this repository and
must not be put in an installer. **None of them is cleared for commercial use**, so this is a
personal, non-commercial project for as long as it uses them.

| model (`--model`) | downloaded from | size | what its page says, and how it is read here |
|---|---|---|---|
| `bs_roformer_sw` (default with a CUDA graphics card) | Hugging Face `enerjazzer/BS-ROFO-SW-Fixed`, a re-upload: the first uploader's account no longer exists | 699 MB | **No licence at all** ("license: unknown"), training data not disclosed. Nothing has been granted; shared openly and widely used, which is custom and not permission. Personal, non-commercial use at most |
| `htdemucs_6s` (default without CUDA) | Hugging Face `adefossez/HTDemucs-6s` | 55 MB | Code MIT. Weights: "The license of the weights is not clear"; the author considers CC BY-NC likely. Non-commercial |
| `htdemucs_ft` | Hugging Face `adefossez/HTDemucs-ft` | 336 MB | Same statement as above. Non-commercial |
| `scnet_xl_ihf` | GitHub release `v1.0.15` of ZFTurbo/Music-Source-Separation-Training | 214 MB | Code MIT. Trained on MUSDB18-HQ, a dataset for non-commercial research. Non-commercial |
| `bs_roformer_4stems_ft` | Hugging Face `SYH99999/bs_roformer_4stems_ft` | 527 MB | Tagged Apache-2.0 by its uploader; base model and training data not disclosed. Treated as non-commercial |
| `melband_guitar` | Hugging Face `becruily/mel-band-roformer-guitar` | 45 MB | No licence declared, training data not disclosed. Non-commercial |
| `melband_vocals_kj` | Hugging Face `KimberleyJSN/melbandroformer` | 913 MB | Tagged MIT by its author; training data not disclosed. Treated as non-commercial |
| `hpss-baseline` | nothing (signal processing in the engine's own code) | 0 | no weights |

Each download is pinned to one exact file: the band-split models by URL and SHA-256
(`separation/msst_separator.py`), the Demucs models by Hugging Face commit
(`separation/demucs_separator.py`). The same one-line note per model is shown in the app's
model list before anything is downloaded. Sources and the reasoning are in
[docs/justification/engine.md](docs/justification/engine.md), sections 11.2 and 11.8.

**Play along** (chords, tabs, lyrics; engine.md sections 15 to 17) adds two models, downloaded
the same way on first use, pinned the same way:

| used for | downloaded from | size | licence |
|---|---|---|---|
| the notes of a tab (Basic Pitch, `nmp.onnx`) | GitHub, `spotify/basic-pitch` at commit `9991303`, file `basic_pitch/saved_models/icassp_2022/nmp.onnx`, SHA-256 `2c3c1d14…2059a0ec` | 0.2 MB | Apache-2.0: the file is part of that repository, whose licence is the only statement about it |
| the words of transcribed lyrics (Whisper small, converted for CTranslate2) | Hugging Face `Systran/faster-whisper-small` at revision `536b066` | 486 MB | MIT, as OpenAI's Whisper weights it converts. Whisper's training audio (680,000 hours collected from the web) is not disclosed |

The chords need no model: they come from templates in the engine's own code.

If the project ever needs to be commercial, or to ship weights, it needs weights whose terms
are known: that is what the team's own separator is meant to provide.

## 3. Libraries the engine installs (Python, through `uv sync`)

Direct dependencies, with the licence each package declares in its metadata:

| package | licence |
|---|---|
| demucs | MIT (Copyright (c) Meta Platforms, Inc. and affiliates) |
| torch | BSD-3-Clause for PyTorch itself; the package declares Apache-2.0, Apache-2.0 with LLVM exception, BSD-2-Clause, BSD-3-Clause, BSL-1.0 and MIT for what it bundles |
| numpy | BSD-3-Clause; the package also declares 0BSD, MIT, Zlib and CC0-1.0 for what it bundles |
| scipy | BSD-3-Clause |
| librosa | ISC |
| soundfile | BSD-3-Clause |
| pyloudnorm, einops, rotary-embedding-torch, beartype, pyyaml | MIT |
| huggingface-hub | Apache-2.0 |
| packaging | Apache-2.0 or BSD-2-Clause |
| yt-dlp (fetches the audio of a link; 2026.11.23 at the time of writing) | Unlicense (public domain) |
| yt-dlp-ejs (the scripts yt-dlp runs to read YouTube pages) | Unlicense AND MIT AND ISC: its own code is public domain; it bundles `meriyah` (ISC) and `astring` (MIT) |

Added for play along (2026-12-05):

| package | licence |
|---|---|
| onnxruntime (runs Basic Pitch on the processor) | MIT; installed with it: flatbuffers (Apache-2.0), protobuf (BSD-3-Clause), sympy (BSD) |
| faster-whisper (transcribes the vocal part) | MIT |
| ctranslate2 (its inference library) | MIT |
| tokenizers | Apache-2.0 |
| av (PyAV, which faster-whisper uses to read audio) | BSD-3-Clause for PyAV; see below for the FFmpeg inside it |

The PyAV wheel bundles its own FFmpeg (9.0.2) as DLLs. Those libraries report "LGPL version 3
or later" and were built without `--enable-gpl`, but the build enables `libx264` and `libx265`
and the wheel ships those two DLLs; x264 and x265 are GPL-2.0-or-later projects. The engine
only decodes audio through PyAV and never encodes video, but the files are installed all the
same. Whether that changes anything for an installer has not been worked out: it is an open
item for packaging, alongside the LGPL libraries below.

Installed with them, and worth knowing about because they are not permissive: `soxr`
(LGPL-2.1-or-later), `lameenc` (LGPL-3.0-or-later) and the `libsndfile` library inside
`soundfile` (LGPL-2.1-or-later), plus `tqdm` (MPL-2.0 and MIT). The engine uses them as
separately installed libraries, unmodified, which those licences allow whatever the project's
own licence is. They would matter if the engine were frozen into a single executable for an
installer: the LGPL then asks that a user can replace those libraries, which has to be checked
when packaging is done. No installer exists yet.

The CUDA build of PyTorch comes with NVIDIA's CUDA runtime libraries, under NVIDIA's own
licence terms.

## 4. Libraries the desktop app is built with

| what | licence |
|---|---|
| Tauri (`tauri`, `tauri-build`, `tauri-plugin-dialog`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`) | MIT or Apache-2.0 |
| React, React DOM | MIT |
| Rust crates used directly: `serde`, `serde_json`, `thiserror`, `libc`, `tempfile` | MIT or Apache-2.0 |
| `tokio`, `which` | MIT |
| `dunce` | CC0-1.0, MIT-0 or Apache-2.0 |
| Build and test tools only (not in the app): Vite, Vitest, `@vitejs/plugin-react` (MIT), TypeScript (Apache-2.0) | |

The Rust dependency tree (418 packages at the time of writing) is almost entirely MIT or
Apache-2.0; five packages are MPL-2.0. A release build should generate the full list with a
tool such as `cargo about` and include it in the installer. That has not been done: there is
no release build yet.

## 5. Programs the user installs themselves

- **FFmpeg** (`ffmpeg`, `ffprobe`) decodes the input file. It is not included; the engine
  runs whichever one is on the user's `PATH`. FFmpeg is LGPL or GPL depending on how it was
  built.
- **Microsoft Edge WebView2** displays the app's window on Windows. It is part of Windows 11.

To read YouTube pages yt-dlp runs those scripts in a JavaScript runtime the user already has
(Deno, Node or Bun); none is installed by the engine.

## 6. Datasets used for measurements

MUSDB18 and GuitarSet were used to measure separation quality (`engine/eval/`). They stay
outside the repository; only the scripts and the resulting numbers are here. MUSDB18 is for
non-commercial research and education. GuitarSet is CC BY 4.0.

## 7. The audio you process

The app works on files you give it. You are responsible for having the right to use them:
separating a recording does not give you rights over the recording or the parts taken out of
it.

## 8. Sites the engine reads when given a link

Only when the user gives a link (engine.md section 14):

- **YouTube, YouTube Music, SoundCloud, Bandcamp** (and other sites yt-dlp reads): the engine
  downloads the audio of the one track asked for, decodes it and deletes it. Downloading from
  these sites may go against their terms of use. The app and the READMEs say so; the project is
  for personal use, with music the user has the right to use.
- **Deezer**: only its public API (`api.deezer.com`), for a track's title, artist, length,
  album, ISRC and cover. No Deezer audio is downloaded: full tracks are copy-protected (DRM),
  and the project does not get around copy protection. The same track is looked for on YouTube
  instead. Spotify, Apple Music and Tidal links are refused.
- Thumbnails and covers are fetched by the engine to show on the card, and not kept.
- **lrclib.net** (play along, lyrics): only when the user asks for lyrics, the engine sends the
  artist, the title and the length of the track to its public API (`/api/get`, then
  `/api/search`), with the plain user agent `music-encoder-engine/<version>`, and honours
  `Retry-After`. The site's documentation states no terms for the lyrics it serves; the words
  of a song belong to their authors. They are kept in the track's run folder for the user's own
  practice, never in this repository. Transcribed lyrics are made on the user's machine; no
  audio leaves it.
