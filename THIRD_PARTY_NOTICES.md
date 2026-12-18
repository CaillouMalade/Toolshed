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
| `engine/src/music_encoder_engine/separation/fast_roformer.py` (v0.4) | The project's own code, no copied text: it runs the vendored BS-RoFormer network above (same modules and weights) in half precision, batching its band split and mask estimators. No new dependency | The network it computes is under the MIT licence above |
| `engine/src/music_encoder_engine/playalong/vendor/basic_pitch/` | The note-event post-processing of [spotify/basic-pitch](https://github.com/spotify/basic-pitch) v0.4.0 (from `inference.py`, `note_creation.py`, `constants.py`), so its ONNX model can be run without the `basic-pitch` package, which cannot be installed on Python 3.12. Its `README.md` maps each function to its source and lists the changes | Apache-2.0. Copyright 2022 Spotify AB. The licence and the upstream `NOTICE` are in that folder |
| `engine/src/music_encoder_engine/playalong/vendor/chordnet.py` (chords v2) | The network of ChordNet 2E1D for inference only (encoders, decoder, the test-time smoothing and the 170-class vocabulary), ported from [ptnghia-j/ChordMini](https://github.com/ptnghia-j/ChordMini) at commit `aa6e3a8d` (`src/models/chord_net.py`, `src/models/common/base_transformer.py`, `src/models/common/temporal_smoothing.py`, `src/utils/chords.py`); training code, dropout and loss left out | MIT. Copyright (c) 2026 ChordMini contributors. The licence text follows this table |
| `app/src/design/fonts/ShantellSans-Variable.woff2` | The font of the interface (the default theme): Shantell Sans 1.011, variable (weight, italic, informal, bounce, spacing), from [arrowtype/shantell-sans](https://github.com/arrowtype/shantell-sans) at commit `e06acf5`, file `fonts/Shantell Sans/Web/ShantellSans[BNCE,INFM,SPAC,ital,wght].woff2`. Unmodified, only renamed | SIL Open Font License 1.1. Copyright 2022 The Shantell Sans Project Authors. No Reserved Font Name is declared. The licence text is `OFL.txt` in that folder, whose `README.md` gives the file's SHA-256; the installer puts the same text in the app's folder as `licenses/ShantellSans-OFL.txt` |
| `app/src/design/fonts/Geologica-Variable.woff2` | The text font of the optional Sienna Grit theme: Geologica, variable (weight 100-900, slant, cursive, sharpness), from [google/fonts](https://github.com/google/fonts) at commit `1179807`, file `ofl/geologica/Geologica[CRSV,SHRP,slnt,wght].ttf`, compressed to WOFF2 with fontTools (no glyph or table removed) | SIL Open Font License 1.1. Copyright 2020 The Geologica Project Authors. No Reserved Font Name is declared. The licence text is `Geologica-OFL.txt` in that folder, whose `README.md` gives both files' SHA-256; the installer puts it in the app's folder as `licenses/Geologica-OFL.txt` |
| `app/src/design/fonts/SplineSansMono-Variable.woff2` | The label and figure font of the Sienna Grit theme: Spline Sans Mono, upright, variable (weight 300-700), from [google/fonts](https://github.com/google/fonts) at commit `1179807`, file `ofl/splinesansmono/SplineSansMono[wght].ttf`, compressed to WOFF2 with fontTools (no glyph or table removed) | SIL Open Font License 1.1. Copyright 2022 The Spline Sans Mono Project Authors. No Reserved Font Name is declared. The licence text is `SplineSansMono-OFL.txt` in that folder; the installer puts it in the app's folder as `licenses/SplineSansMono-OFL.txt` |
| `app/src/design/fonts/HostGrotesk-Variable.ttf` | The text font of the optional Analog-Digital theme: Host Grotesk, upright, variable (weight 300-800), from [google/fonts](https://github.com/google/fonts) at commit `97b86ff`, file `ofl/hostgrotesk/HostGrotesk[wght].ttf`. Unmodified, only renamed | SIL Open Font License 1.1. Copyright 2023 The Host Grotesk Project Authors. No Reserved Font Name is declared. The licence text is `HostGrotesk-OFL.txt` in that folder, whose `README.md` gives the file's SHA-256; the installer puts it in the app's folder as `licenses/HostGrotesk-OFL.txt` |
| `app/src/design/fonts/AzeretMono-Variable.ttf` | The label, button and figure font of the Analog-Digital theme: Azeret Mono, upright, variable (weight 100-900), from [google/fonts](https://github.com/google/fonts) at commit `97b86ff`, file `ofl/azeretmono/AzeretMono[wght].ttf`. Unmodified, only renamed | SIL Open Font License 1.1. Copyright 2021 The Azeret Project Authors. No Reserved Font Name is declared. The licence text is `AzeretMono-OFL.txt` in that folder, whose `README.md` gives the file's SHA-256; the installer puts it in the app's folder as `licenses/AzeretMono-OFL.txt` |
| `app/src/design/fonts/BitcountGridSingle-Variable.ttf` | The dot-matrix readout font of the Analog-Digital theme (the tuner's note): Bitcount Grid Single, variable (weight, element shape, element expansion, cursive, slant), from [google/fonts](https://github.com/google/fonts) at commit `97b86ff`, file `ofl/bitcountgridsingle/BitcountGridSingle[CRSV,ELSH,ELXP,slnt,wght].ttf`. Unmodified, only renamed | SIL Open Font License 1.1. Copyright 1980 The Bitcount Project Authors. No Reserved Font Name is declared. The licence text is `BitcountGridSingle-OFL.txt` in that folder, whose `README.md` gives the file's SHA-256; the installer puts it in the app's folder as `licenses/BitcountGridSingle-OFL.txt` |
| `app/src/design/fonts/Doto-Variable.woff2` | The display font of the optional Ultramarine theme (headings and the tuner's note only), also the dot-matrix readouts of the Caldera Glacier theme (the start card's heading, the playback time, the tuner's note): Doto, variable (weight 100-900, roundness), from [google/fonts](https://github.com/google/fonts) at commit `97b86ff`, file `ofl/doto/Doto[ROND,wght].ttf`, compressed to WOFF2 with wawoff2 2.0.1 (Google's woff2 encoder; no glyph or table removed) | SIL Open Font License 1.1. Copyright 2024 The Doto Project Authors. No Reserved Font Name is declared. The licence text is `Doto-OFL.txt` in that folder, whose `README.md` gives the files' SHA-256; the installer puts it in the app's folder as `licenses/Doto-OFL.txt` |
| `app/src/design/fonts/MartianMono-Variable.woff2` | The label font of the Ultramarine theme (buttons, labels, pills, the tuner's figures): Martian Mono, variable (width 75-112.5, weight 100-800), from [google/fonts](https://github.com/google/fonts) at commit `97b86ff`, file `ofl/martianmono/MartianMono[wdth,wght].ttf`, compressed to WOFF2 with wawoff2 2.0.1 (Google's woff2 encoder; no glyph or table removed) | SIL Open Font License 1.1. Copyright 2021 The Martian Mono Project Authors. No Reserved Font Name is declared. The licence text is `MartianMono-OFL.txt` in that folder, whose `README.md` gives the files' SHA-256; the installer puts it in the app's folder as `licenses/MartianMono-OFL.txt` |
| `app/src/design/fonts/AtkinsonHyperlegibleNext-Variable.woff2` | The text font of the Ultramarine theme (everything read, the tab and the chord names included): Atkinson Hyperlegible Next, upright, variable (weight 200-800), from [google/fonts](https://github.com/google/fonts) at commit `97b86ff`, file `ofl/atkinsonhyperlegiblenext/AtkinsonHyperlegibleNext[wght].ttf`, compressed to WOFF2 with wawoff2 2.0.1 (Google's woff2 encoder; no glyph or table removed) | SIL Open Font License 1.1. Copyright 2020-2024 The Atkinson Hyperlegible Next Project Authors. No Reserved Font Name is declared. The licence text is `AtkinsonHyperlegibleNext-OFL.txt` in that folder, whose `README.md` gives the files' SHA-256; the installer puts it in the app's folder as `licenses/AtkinsonHyperlegibleNext-OFL.txt` |
| `app/src/design/fonts/Fraunces-Latin.woff2` | The heading font of the optional Caldera Glacier and Hearth themes, upright: Fraunces 1.000 (build `b76b70a41`), variable (optical size 9-144, weight 100-900, softness, wonky), the Latin subset that the Google Fonts web service serves (222 code points), taken unmodified from the WOFF2 embedded in Arthur's design prototype for these themes; not edited further | SIL Open Font License 1.1. Copyright 2020 The Fraunces Project Authors (github.com/undercasetype/Fraunces). No Reserved Font Name is declared. The licence text is `Fraunces-OFL.txt` in that folder, whose `README.md` gives the files' SHA-256; the installer puts it in the app's folder as `licenses/Fraunces-OFL.txt` |
| `app/src/design/fonts/Fraunces-Italic-Latin.woff2` | The italic of the same: Fraunces Italic 1.000 (build `b76b70a41`), variable (the same four axes), the Google Fonts Latin subset (223 code points), taken unmodified from the same prototype | SIL Open Font License 1.1, as above; the same `Fraunces-OFL.txt` |
| `app/src-tauri/windows/English.nsh` | The English strings of Tauri 2.13's NSIS installer (`crates/tauri-bundler/src/bundle/windows/nsis/languages/English.nsh`), with one string changed: the label of the uninstaller's box (docs/justification/app.md section 38) | MIT or Apache-2.0, as Tauri |
| `app/scripts/licenses-extra/` | Licence texts that some packages do not ship, copied from their upstream repositories or packages (each file's source is recorded in `app/scripts/licenses-reviewed.json`) and added to the generated licence list (section 4) | the licence texts themselves |

ChordMini's licence (MIT), for `playalong/vendor/chordnet.py`:

> Copyright (c) 2026 ChordMini contributors
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software
> and associated documentation files (the "Software"), to deal in the Software without
> restriction, including without limitation the rights to use, copy, modify, merge, publish,
> distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
> Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
> BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The font is part of the app, in the installer too, so the interface never asks Google Fonts or any other server for
it. Nothing else is copied: no audio, no video, no dataset, no model weights, no lyrics.

**Chord shapes (v0.2, v0.3, chords v2).** The guitar chord diagrams of Play along (`app/src/playalong/chordShapes.ts`:
one shape for each major, minor and power chord in standard tuning, and since chords v2 for each 7, maj7
and m7 chord, plus one movable A-string shape for each sus, diminished, augmented and sixth chord a pasted
sheet can hold) were written for this project from common guitar practice: the open chords, the E-shape
and A-shape barre chords every method teaches, and the two- and three-string power-chord shapes rooted on
the low E and A strings. No chord library, chord database, chord sheet or song was copied or consulted,
and a test checks each shape plays only the notes of its chord, its root in the bass. They are the
project's own code, under its MIT licence.

**Paste chords (chords v2).** A chord sheet the user pastes stays in the track's folder on their
computer; nothing is fetched from a chord site (their terms forbid scraping, and no chord API with
suitable terms was found). Its chord names are read by the project's own parser (`playalong/sheet.py`).

**Sections (v0.3).** Verse, chorus and the rest are found by the project's own rules
(`engine/src/music_encoder_engine/playalong/sections.py`), from the lyrics, the vocal part and the chords.
No structure model is used: the ones with published weights (allin1 and its kind) are licensed for
non-commercial use only.

**Drum sheet (v0.3.2).** The kick, snare and hi-hat of the drum sheet are found by the project's own
signal processing (`engine/src/music_encoder_engine/playalong/drums.py`): a factorisation of the drum
part's spectrogram with three spectral shapes written in that file as a few numbers, after the method
published by Dittmar and Gärtner (DAFx 2014; a method, no code taken). No trained model is used and
nothing is downloaded, so no weights' terms apply: the question of non-commercial drum-transcription
weights does not arise. Its tuning used only generated drum sounds (`playalong/testsignals.py`), no
recording or dataset. It uses numpy, scipy and librosa, already listed in section 3.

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

**Play along** (chords, tabs, lyrics; engine.md sections 16 to 18) adds two models, downloaded
the same way on first use, pinned the same way:

| used for | downloaded from | size | licence |
|---|---|---|---|
| the notes of a tab (Basic Pitch, `nmp.onnx`) | GitHub, `spotify/basic-pitch` at commit `9991303`, file `basic_pitch/saved_models/icassp_2022/nmp.onnx`, SHA-256 `2c3c1d14…2059a0ec` | 0.2 MB | Apache-2.0: the file is part of that repository, whose licence is the only statement about it |
| the words of transcribed lyrics (Whisper small, converted for CTranslate2) | Hugging Face `Systran/faster-whisper-small` at revision `536b066` | 486 MB | MIT, as OpenAI's Whisper weights it converts. Whisper's training audio (680,000 hours collected from the web) is not disclosed |

The chords need no model: they come from templates in the engine's own code. Neither does the
drum sheet (v0.3.2, below). Since chords v2 the user can turn on an optional chord model, downloaded
the same way only once they ask for it, with the notice below shown beside the switch:

| used for | downloaded from | size | licence |
|---|---|---|---|
| choosing the chords with the templates (ChordNet 2E1D, `chords --model chordnet`) | GitHub, `ptnghia-j/ChordMini` at commit `aa6e3a8d`, file `checkpoints/2e1d_model_best.pth`, SHA-256 `ecc3de5e…f160229a` | 27.5 MB | Code and weights MIT (the repository's licence). Trained on FMA, DALI and MAESTRO audio with pseudo-labels from a BTC teacher (itself trained on commercial recordings) and on a labelled set the authors do not name, with restricted access. That data is not all licensed for commercial use: personal, non-commercial use, the user's choice, never bundled |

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
| deno (2.9.8: the official Deno runtime as a Python package, the JavaScript runtime yt-dlp uses for YouTube) | MIT (Copyright the Deno authors); the program includes V8 (BSD-3-Clause) and other permissive libraries listed by the Deno project |

Added for play along (2026-12-05):

| package | licence |
|---|---|
| onnxruntime (runs Basic Pitch on the processor) | MIT; installed with it: flatbuffers (Apache-2.0), protobuf (BSD-3-Clause), sympy (BSD) |
| faster-whisper (transcribes the vocal part) | MIT |
| ctranslate2 (its inference library) | MIT for its own code. Its Windows wheel also carries two closed-source runtime libraries: `cudnn64_9.dll` (NVIDIA cuDNN, "Copyright (c) 2014-2023 NVIDIA CORPORATION", under NVIDIA's cuDNN licence, which allows redistributing it with an application, like the CUDA libraries below) and `libiomp5md.dll` (Intel's OpenMP runtime 5.0, "Copyright (C) 1997-2025, Intel Corporation", under Intel's redistribution terms for its runtime libraries). Neither is GPL; neither is open source |
| tokenizers | Apache-2.0 |

**PyAV is not installed (since 2026-12-05, cycle 4).** faster-whisper depends on PyAV (`av`),
whose wheel bundles its own FFmpeg (9.0.2) with `libx264` and `libx265` enabled and their DLLs
shipped; x264 and x265 are GPL-2.0-or-later. faster-whisper only uses PyAV to decode files, and
the engine always hands it samples, so the engine's `pyproject.toml` excludes it
(`[tool.uv] exclude-dependencies = ["av"]`): `uv.lock` has no `av`, so neither `uv sync` nor the
app's first-launch setup installs it. faster-whisper imports `av` at the top of a module, so the
engine puts a stand-in module in its place before importing it (`playalong/lyrics.py`,
`without_pyav`); anything that would really decode through it fails with a clear error.
Checked: `tests/test_playalong.py` (no `av` in the lock; faster-whisper imports and the stand-in
refuses to decode), and a real transcription of generated speech without PyAV, on CUDA and on the
processor (docs/justification/engine.md section 20).

**What the lock installs, audited (2026-12-05, cycle 4).** Every installed distribution's declared
licence (`License-Expression`, `License`, classifiers) was listed from the engine's environment
on Windows (70 distributions, CUDA build): none declares the GPL. Besides the permissive ones,
four declare a weak copyleft licence (`soxr` and `lameenc` LGPL, `tqdm` MPL-2.0 and MIT,
`certifi` MPL-2.0, installed unmodified), and `sphn` (an audio reader Demucs needs) declares no
licence in its metadata but ships the Apache-2.0 text. No file in the environment is named after
a GPL codec (x264, x265, fdk-aac).

Installed with them, and worth knowing about because they are not permissive: `soxr`
(LGPL-2.1-or-later), `lameenc` (LGPL-3.0-or-later) and the `libsndfile` library inside
`soundfile` (LGPL-2.1-or-later), plus `tqdm` (MPL-2.0 and MIT). The engine uses them as
separately installed libraries, unmodified, which those licences allow whatever the project's
own licence is. They would matter if the engine were frozen into a single executable for an
installer: the LGPL then asks that a user can replace those libraries. The app's installer does
not freeze the engine (section 5): the first-launch setup installs these packages unmodified,
as separate files, exactly as `uv sync` does, so they stay replaceable.

The CUDA build of PyTorch (`torch==2.14.1+cu126`, from download.pytorch.org) comes with
NVIDIA's CUDA runtime libraries (`nvidia-*` packages), under NVIDIA's own licence terms
(the CUDA Toolkit End User License Agreement, which allows redistributing these runtime
libraries with an application). The app does not ship them: the user's machine downloads them
from PyTorch's index during the setup, only when the user picks the NVIDIA version.

## 4. Libraries the desktop app is built with

| what | licence |
|---|---|
| Tauri (`tauri`, `tauri-build`, `tauri-plugin-dialog`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`) | MIT or Apache-2.0 |
| React, React DOM | MIT |
| Rust crates used directly: `serde`, `serde_json`, `thiserror`, `libc`, `tempfile`, `sha2` (checks the setup's downloads), `windows-sys` (free disk space on Windows) | MIT or Apache-2.0 |
| `tokio`, `which` | MIT |
| `dunce` | CC0-1.0, MIT-0 or Apache-2.0 |
| Symphonia's FLAC reader (`symphonia`, `symphonia-bundle-flac`, `-common`, `-core`, `-metadata` 0.6.1; storage prototype, branch `proto-storage` only: reads 16-bit FLAC parts in `toolshed-pcm`) | **MPL-2.0**, used unmodified; source on crates.io and github.com/pdeljanov/Symphonia. The same crates and version the Android build uses |
| Test only (not in the app): `flacenc` 0.5 (writes FLAC files in the Rust tests) | Apache-2.0 |
| Build and test tools only (not in the app): Vite, Vitest, `@vitejs/plugin-react` (MIT), TypeScript (Apache-2.0) | |

**The full list ships with the app (since 2026-12-05, cycle 5).** The release build runs
`app/scripts/licenses.mjs`, which writes `licenses/THIRD_PARTY_LICENSES.txt` into the installed
app: every Rust crate compiled into the program (normal dependencies for the build target, from
`Cargo.lock`) and every npm package bundled into the interface (the non-`dev` entries of
`package-lock.json`), each with its version, declared licence, repository and the licence and
notice files it carries. It is generated, not committed, so it always matches the build; the
reasons and the details are in [docs/justification/app.md](docs/justification/app.md) section 39.
The build fails on a package that is not plainly permissive, or carries no licence text, until it
is reviewed in `app/scripts/licenses-reviewed.json`. Reviewed on 2026-12-05:

- Windows: 235 crates and 5 npm packages (`@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `react`,
  `react-dom`, `scheduler`). No GPL, LGPL or unknown licence.
- **MPL-2.0**, used unmodified: `cssparser`, `selectors`, `dtoa-short` (through `tauri-utils`),
  `option-ext` (through `dirs`), and `cssparser-macros` (a procedural macro, compile time only).
  The list gives each one's version and repository, where its source is, as MPL-2.0 asks.
- **Licence text missing from the published package**, added from upstream into
  `app/scripts/licenses-extra/` with where it came from: `selectors` (the canonical MPL-2.0 text),
  `alloc-stdlib` (BSD-3-Clause), `webview2-com`, `webview2-com-macros`, `webview2-com-sys` (MIT).
- **Microsoft's WebView2 loader** (`WebView2LoaderStatic.lib`, WebView2 SDK 1.0.3650.58) is linked
  into the Windows program by `webview2-com-sys`. It is under Microsoft's licence for the SDK, a
  BSD-3-Clause-style text, which the list includes with the SDK's `NOTICE.txt`.
- macOS (generated for `aarch64-apple-darwin`, not yet built on a Mac): 233 crates; besides the
  above, 13 crates of the `objc2` family (MIT, or Zlib OR Apache-2.0 OR MIT) ship no licence file;
  the texts come from the objc2 repository. That repository's `LICENSE.md` notes that these crates
  are derived from Apple's SDK headers and that it is unclear whether Apple's Xcode licence allows
  distributing derived works. Every Tauri app for macOS links them; reported here, not settled.

## 5. What the installer carries, and what the app downloads on first launch

The installer (Windows NSIS `.exe`, macOS `.dmg`) carries the app, the font and its licence,
the licence list of section 4 (`licenses/THIRD_PARTY_LICENSES.txt`), and the engine's own code as a wheel with `engine/pyproject.toml` and `engine/uv.lock`. No
Python, no library, no model. On first launch the app's setup screen downloads the rest, on the
user's machine, from the projects' own servers (`app/src-tauri/src/setup.rs`):

| what | from | licence | shipped in the installer? |
|---|---|---|---|
| **uv** 0.13.9 (`uv.exe`, `uvw.exe`, `uvx.exe`; macOS: `uv`), which installs Python and the libraries | GitHub release of astral-sh/uv, pinned by URL and SHA-256 | MIT or Apache-2.0, Copyright Astral Software Inc. The archive holds only the programs; the licence texts are at github.com/astral-sh/uv | no |
| **CPython 3.12** (python-build-standalone, the build uv installs) | GitHub releases of astral-sh/python-build-standalone, chosen and checked by uv | Python Software Foundation License 2.0 for Python; the libraries built in (OpenSSL: Apache-2.0, libffi: MIT, SQLite: public domain, XZ, zlib, bzip2, mpdecimal, Expat, Tcl/Tk: permissive) keep their own licences, whose texts come in the download. These builds avoid GPL libraries (readline is replaced by libedit) | no |
| **The engine's libraries** (section 3), at the versions in `uv.lock`, checked against its hashes | PyPI; PyTorch from download.pytorch.org | section 3 | no |
| **FFmpeg** 9.1 for Windows: `ffmpeg-n9.1-7-gb19b76de55-win64-lgpl-shared-9.1.zip` from BtbN/FFmpeg-Builds (`autobuild-2026-11-30-12-45`), pinned by URL and SHA-256 | GitHub release of BtbN/FFmpeg-Builds (kept two years) | **LGPL-3.0-or-later**: the "lgpl" variant, configured with `--enable-version3` and without `--enable-gpl` or `--enable-nonfree` (so without x264, x265 or fdk-aac). The external libraries built in are under LGPL-compatible licences; the archive's `LICENSE.txt` and the full configuration (`ffmpeg -buildconf`) stay in the installed folder. Source: ffmpeg.org (tag `n9.1`) and BtbN's build scripts | no |
| **FFmpeg** 9.1 for macOS (Apple Silicon): `ffmpeg` and `ffprobe` built by `app/scripts/build-ffmpeg-macos.sh` from the signed ffmpeg.org release, with no external library and no GPL part | built for the release, put inside the app (`Resources/ffmpeg`) | **LGPL-2.1-or-later**; `LICENSE.txt` and `SOURCE.txt` (where the source is, the configuration) sit next to the programs | yes, macOS only (not yet built: needs a Mac) |

Why these and not others: PyAV's wheels (another way to get FFmpeg into Python) are built with
x264 and x265, which makes them GPL; Homebrew's FFmpeg is GPL too, and is only used on a Mac
if the app's own one is missing (a development build). The decoded audio of the LGPL build was
checked identical, sample for sample, to the GPL build the separation was measured with
(docs/justification/app.md section 30).

- **Microsoft Edge WebView2** displays the app's window on Windows. It is part of Windows 11;
  the installer can fetch Microsoft's bootstrapper on older systems. macOS uses its own WebKit.

The engine (from a source checkout) still works with whatever FFmpeg is on `PATH`, and yt-dlp
with the Deno that the engine now installs as a Python package (section 3).

## 6. Datasets used for measurements

MUSDB18 and GuitarSet were used to measure separation quality (`engine/eval/`), and
GuitarSet's recordings and annotations to measure the play-along tab, chords and key
(`eval_playalong_guitarset.py`). Since chords v2 the chord benchmark (`eval_chords.py`, engine.md
section 24) also uses GuitarSet's chord annotations and Tiny AAM (Ostermann et al. 2023, Zenodo
6771120, CC BY 4.0), scored with mir_eval (MIT, in the engine's `eval` dependency group only,
never installed by the app). They stay
outside the repository; only the scripts and the resulting numbers are here. MUSDB18 is for
non-commercial research and education. GuitarSet is CC BY 4.0. The MUSDB18 7-second sample
(downloaded by the `musdb` package) is also what `eval_stretch.py` slows down and `eval_bleed.py`
scores the bleed setting on.

**A tool used for a measurement, never shipped or linked.** `engine/eval/eval_stretch.py` can
compare the app's pitch corrector with the Rubber Band Library's command-line program
(`rubberband` 4.0.0, the official Windows executables from breakfastquay.com, GPL-2.0-or-later;
a commercial licence is sold separately). It is run as a separate program on files in a scratch
folder, as a yardstick; nothing of it is in the repository, the app or the installer, and the app's
corrector shares no code with it.

**Night paper (dark theme, 2026-12-07).** The night colours and textures (`app/src/design/night.css`)
were made for this project from Arthur's Pastel Hand-Drawn pack, which stays outside the
repository. Nothing was copied and no package was added. The design tests (`app/src/test/colour.ts`)
compute with two published methods, written here from their papers: the OKLab colour space (Björn
Ottosson, "A perceptual color space for image processing", 2020; the reference code is in the public
domain) and the colour-vision-deficiency simulation of Machado, Oliveira and Fernandes, "A
Physiologically-based Model for Simulation of Color Vision Deficiency" (IEEE TVCG 15(6), 2009),
whose published matrices for severity 1.0 are used as numbers. The contrast ratio is WCAG 2.2's
formula.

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
- **lrclib.net** (play along, lyrics): since v0.3, when a track with a known artist and title
  (from its link, or from the file's own tags) is opened in Play along, the engine looks its
  lyrics up by itself; for a track without them, only when the user types them and asks. It
  sends the artist, the title and the length of the track to the site's public API
  (`/api/get`, then `/api/search`), with the plain user agent `music-encoder-engine/<version>`,
  and honours `Retry-After`. Nothing else is sent: no audio, no file name. The site's documentation states no terms for the lyrics it serves; the words
  of a song belong to their authors. They are kept in the track's run folder for the user's own
  practice, never in this repository. Transcribed lyrics are made on the user's machine; no
  audio leaves it.

## 9. The Android app (APK)

The Android app (branch `android`, docs/mobile/ANDROID.md) is sideloaded from the project, not
sold through a store. Listed from the release APK's contents on 2026-12-08. No model weights are
in it: HT Demucs 6's weights download on the first separation, from the same pinned Hugging Face
revision and with the same notice as on the desktop (section 2).

| what | licence |
|---|---|
| The Rust core (crates `toolshed-sep`, `toolshed-player` and the app's own code) and every crate compiled into it | the list in `licenses/THIRD_PARTY_LICENSES.txt`, generated for the Android target and shipped in the APK (section 4). Reviewed for Android on 2026-12-08: the Symphonia crates (reading audio files) are **MPL-2.0**, used unmodified, source on crates.io and github.com/pdeljanov/Symphonia; `crc-catalog`, `dasp_sample`, `jni`, `jni-macros`, `jni-sys-macros`, `ndk`, `ndk-sys` and `ndk-context` (MIT or Apache-2.0) ship no licence text, so their repositories' texts are added from `app/scripts/licenses-extra/` |
| **ONNX Runtime** for Android 1.32.0 (`com.microsoft.onnxruntime:onnxruntime-android`, runs the network) | MIT, Copyright (c) Microsoft Corporation. Its package includes Microsoft's 1DS telemetry client (`META-INF/LICENSE-1DS`, MIT); the app removes the package's telemetry start-up hook from its manifest and turns telemetry off in Rust, so nothing is sent |
| **Chaquopy** 17.2.0 (runs Python inside the app: the Gradle plugin and its runtime) | MIT (as its Maven packages declare) |
| **CPython 3.13** for Android (3.13.16, built by Chaquopy) | Python Software Foundation License 2.0. Built in: OpenSSL 3.5 (Apache-2.0), SQLite (public domain), libffi (MIT), bzip2 (BSD-style), XZ/liblzma (0BSD/public domain); zlib is Android's own |
| **yt-dlp** 2026.11.23, **yt-dlp-ejs** 0.8.0, **certifi** 2026.11.20 (the engine's links code runs on the phone, at the `uv.lock` versions) | as in section 3: Unlicense; Unlicense AND MIT AND ISC; MPL-2.0 (installed unmodified) |
| **QuickJS-NG** 0.18.0 (`libqjs.so`: the JavaScript runtime yt-dlp uses for YouTube on the phone, in place of Deno) | MIT (Copyright Fabrice Bellard, Charlie Gordon, Ben Noordhuis and Saúl Ibarra Corretgé). Compiled from the release's source archive (checked against its SHA-256) by `gen/android/quickjs/build_quickjs.py`, unmodified |
| AndroidX libraries, the Kotlin standard library, Material Components (the Android shell) | Apache-2.0 |
| Tauri for Android (the shell's Kotlin and the WebView bridge) | MIT or Apache-2.0 |

No GPL code is in the APK: Python and yt-dlp run through Chaquopy (MIT) rather than a GPL
packaging of yt-dlp for Android, and YouTube's scripts run in QuickJS-NG (MIT). The phone does
not carry FFmpeg: audio is decoded by Symphonia (MPL-2.0) or by Android's own MediaCodec.
Sections 7 and 8 apply on the phone as on the desktop.
