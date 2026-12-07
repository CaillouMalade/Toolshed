# Toolshed

[![Release](https://img.shields.io/github/v/release/CaillouMalade/Toolshed)](https://github.com/CaillouMalade/Toolshed/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Split any song into separate instruments, build custom backing tracks, slow down tough passages, and play along with chords, draft tabs, and synced lyrics on your desktop.

![Toolshed with About this track and Practice cards on the left, and the mixer's backing-track presets, part chips and waveforms](docs/images/mixer.png)
*Separating "Rainy Day" by Naan Moons (Creative Commons Attribution).*

## Download

Grab the latest installer from the [Releases page](https://github.com/CaillouMalade/Toolshed/releases) for Windows (64-bit `.exe`) or macOS (Apple Silicon `.dmg`). Toolshed was called **Music Encoder** before 0.2; your separated tracks and settings carry over.

Both builds are unsigned, so your operating system asks you to confirm once:

- **Windows:** run the `.exe` installer (it installs for your user only, with no administrator rights needed, and it replaces a Music Encoder install). If SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**.
- **macOS (Apple Silicon):** open the `.dmg` and drag `Toolshed.app` to Applications (an older `Music Encoder.app` there can go to the Bin; your tracks stay). On first launch, macOS blocks unsigned apps: open **System Settings > Privacy & Security** and choose **Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Toolshed.app"` in Terminal.

The installer itself is small because it does not bundle Python, PyTorch, or any models. On first launch, Toolshed walks you through a one-time engine download (about 0.4 GB for the processor version on Windows, 2.9 GB for the NVIDIA version, or 0.3 GB on a Mac) and verifies each download against a fixed checksum. Separation models download the first time you use each one (55 MB for the fast model, 699 MB for the NVIDIA default). Once set up, local files separate completely offline.

## Features

- **One field to get a track in.** Search by artist or song title, paste a link (YouTube, YouTube Music, SoundCloud, Bandcamp, or a Deezer link matched to YouTube with candidate choices), or drop any audio or video file.
- **Six parts and an instant local library.** Splits a track into vocals, drums, bass, guitar, piano, and other, alongside the estimated key, tempo, and length, with a time estimate before separation starts. Two six-part models to choose from: `BS-RoFormer SW` (slower but better) and `HT Demucs 6` (quick backing tracks). Every separated song stays in your local library so reopening it takes a moment instead of another run.
- **Backing tracks in a click.** Use the presets (**Everything**, **No vocals**, **No guitar**, **No drums**, **No bass**, **Drums and bass**), or click a part's chip to take it out of the mix or bring it back; double-click a chip to hear that part alone. Each part has its own volume and a big waveform you can click to jump.
- **Built for practice.** Change speed from 0.5x to 1.5x while keeping the original pitch (or let pitch follow speed like tape), transpose up or down 12 semitones, set a click-free A-B loop, turn on a four-beat count-in, and add a metronome that clicks on the track's own beats.
- **Fix a rough split without starting over.** One **Fix** menu in the top bar: compare your parts with the original mix (or press `O`), dial in less bleed on a single part, redo one part with the other model, pull guitar or piano out of Other, and undo any change while the music keeps playing.
- **Play along.** Chords in the track's key with a guitar shape for each (power chords included), renamed when you transpose, and synced lyrics with the chords over the words, looked up on `lrclib.net` by themselves when the artist and title are known (or transcribed locally). When the lyrics show a chorus that comes back, the song's sections (Verse, Chorus, Bridge, Instrumental...) appear above the chords: click one to play from there, or loop it. A draft guitar or bass tab is there too, marked Beta. Everything follows playback speed, seeks, and A-B loops.
- **Light and dark.** The hand-drawn paper look comes in a dark "night paper" version too, and it follows your system's light or dark setting.
- **Export.** Save the backing track you hear (including your volumes, speed, pitch setting, and transposition) as a 16-bit or 32-bit float WAV, or export chosen parts as separate WAV files.

![The Fix menu open in the top bar: less bleed in a part, redo a part with the other model, pull guitar or piano out of Other, compare with the original, separate the whole track with the other model](docs/images/fix-menu.png)
*The Fix menu, for a rough split ("Rainy Day" by Naan Moons, Creative Commons Attribution).*

![Play along on Chords: the song's sections to play from or loop, chord shapes, Now and Next, the chord line, and lyrics with chords over the words](docs/images/play-along.png)
*Play along with sections, chord shapes and lyrics (the app's test track; its words are placeholders).*

## Requirements

- **Operating system:** Windows 10 or 11 (64-bit Intel or AMD), or macOS 12 or later on Apple Silicon (M1 or newer; Intel Macs are not supported by PyTorch).
- **Graphics card (optional):** No GPU is required. On a Windows machine without an NVIDIA card, Toolshed defaults to `HT Demucs 6` (about one minute for a 3-minute song on a modern laptop CPU). With an NVIDIA card and driver 528.33 or newer, Toolshed defaults to `BS-RoFormer SW` for higher separation quality (about 50 seconds for a 3-minute song on an RTX 4050 Laptop GPU, compared to roughly 13 minutes on CPU).
- **Apple Silicon:** Uses PyTorch's Apple GPU (`mps`) backend with automatic CPU fallback and defaults to `HT Demucs 6`. `BS-RoFormer SW` is available in Settings: on one Apple Silicon Mac it split a 4:45 song in under 5 minutes, but Mac timings haven't been benchmarked yet.
- **Disk space:** About 1.4 GB on Windows for the processor engine or 5.1 GB for the NVIDIA engine, plus space for downloaded models (55 MB to 699 MB each, and 486 MB if you transcribe lyrics locally) and your library of separated WAVs.

## Good to know

- **Links and terms of use.** Toolshed uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) to fetch audio from YouTube, SoundCloud, Bandcamp, and other sites, which may go against those sites' terms of use. Use it for personal practice with music you have the right to use. Toolshed never bypasses copy protection: Deezer is queried for track metadata only, and Spotify, Apple Music, TIDAL, and Amazon Music links are refused.
- **Personal, non-commercial model licences.** None of the pretrained separation models are cleared for commercial use (for example, `BS-RoFormer SW` has no declared licence and undisclosed training data, and Demucs weights are likely CC BY-NC). Model weights are never stored in this repository or bundled in the installer; they download straight from their publishers on first use. Full details for every model, library, and bundled licence are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Your audio.** Local files never leave your computer. When a track's artist and title are known (from its link or the file's tags), Toolshed looks its lyrics up on `lrclib.net` by itself, sending only the artist, title, and track length; local vocal transcription runs entirely on your machine.
- **Uninstalling on Windows.** Remove the app from **Settings > Apps**. Tick "Also delete the engine and downloaded models" to reclaim that disk space; if you have tracks in your library, the uninstaller asks separately (defaulting to No) before deleting them.

## Building from source

Toolshed has two parts that communicate over a small JSON CLI contract ([engine/CONTRACT.md](engine/CONTRACT.md)):

- **Engine** ([engine/README.md](engine/README.md)): Python and PyTorch CLI for decoding, separation, fixing parts, and play-along analysis.
- **Desktop app** ([app/README.md](app/README.md)): Tauri 2 (Rust + React/TypeScript) interface and Web Audio mixer.

You need [uv](https://docs.astral.sh/uv/), `ffmpeg` on your `PATH`, Node 24, Rust, and the Visual Studio C++ build tools on Windows (or Xcode command-line tools on macOS):

```sh
cd engine
uv sync

cd ../app
npm install
npm run tauri dev     # run in development
npm run tauri build   # build the Windows installer or macOS .dmg
```

For benchmarks, architecture decisions, and verification details, see [docs/justification/README.md](docs/justification/README.md) and [PROJECT_LOG.md](PROJECT_LOG.md). Longer-term research and guitar-fingering plans live in [docs/ROADMAP.md](docs/ROADMAP.md) and [research/README.md](research/README.md).

## Licence

Toolshed's own code in this repository is licensed under the [MIT License](LICENSE). Third-party libraries, bundled fonts, and downloaded model weights keep their own licences; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## How it was built

Arthur directs the project and decides what it should do and how it should feel to a musician. The code, tests, and documentation in this repository were written by AI coding agents working under his direction, then reviewed in separate agent sessions, as shown in the commit history.

Every claim made by those agents is meant to be checkable: [PROJECT_LOG.md](PROJECT_LOG.md) records what each session did, what was actually run, and what was left unverified, and [docs/justification/](docs/justification/README.md) labels every statement as measured, cited, or unmeasured.
