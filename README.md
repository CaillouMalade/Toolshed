# Toolshed

Turn a song into separate instrument tracks, readable scores and guitar tabs designed to be comfortable to play.

Toolshed is the project's new name; the app's window and its folders still use the working name,
Music Encoder.

**Where it stands (December 2026).** The first two steps work on Windows: the app separates a
video or audio file into parts and plays them in a mixer. A Windows installer now sets the app up
with nothing else to install: on first launch it downloads its engine itself (see
[Install it](#install-it)). That was checked on one Windows laptop from a fresh install. The macOS
version (Apple Silicon) is prepared but **has not been built or run on a Mac yet**. The app also
shows the chords, a draft guitar or bass tab and the lyrics in step with the player (play along);
written scores are not started, and the separation and transcription use other people's
pretrained models (see [Licences](#licences-and-what-you-may-use-this-for)).

## What works today

1. Drop in an MP4, MP3, WAV... The engine splits it into drums, bass, vocals, guitar, piano and
   "other", and describes the track: length, tempo, key (with a confidence), loudness, which
   parts play when.
2. Listen in a mixer: one row per part with its waveform, volume, mute and solo, and one speed
   control for everything, with or without keeping the pitch.
3. Build a backing track: select parts (click, Ctrl-click, Shift-click or the keyboard), then
   "Only these" or "All except these", or one click on a preset (no vocals, no guitar, no drums,
   no bass, drums and bass). Volumes stay where you left them.
4. Practise: transpose in semitones, loop a section between A and B (the loop point is
   crossfaded so it does not click), and a one-bar count-in at the track's tempo.
5. Export the mix you hear as one WAV (speed and transpose included), or chosen parts as separate
   files.
6. Choose the separation model in Settings. The list comes from the engine.
7. Paste a link instead of choosing a file: YouTube, YouTube Music, SoundCloud or Bandcamp, or a
   Deezer track. The app shows what it found (title, artist, length, picture) before anything is
   downloaded. Deezer's own audio is copy-protected and is never downloaded: the app finds the
   same recording on YouTube, shows which upload it picked and why, and lets you pick another.
   The downloaded audio is deleted once it is decoded; only the separated parts are kept.
   Downloading from YouTube and other sites may go against their terms of use: this is for
   personal use, with music you have the right to use.
8. Or type an artist and a song's name in the same field: the app lists the songs Deezer knows,
   and the one you pick is matched on YouTube as above.
9. Every separated track is kept in a library on your computer, with its size. A file or a link
   you separated before opens from there at once instead of being separated again. Nothing is
   deleted unless you delete it.
10. When a part did not come out right: switch to the original with O to hear what is missing,
    then press Fix on its row to take out what bled in (or put back what is missing), redo it
    with another model, or let the guitar model look inside "Other". Each change takes seconds
    to a minute, the rest of the parts stay as they are, and it can be undone. The app says how
    long a separation or a change will take before it starts.
11. Play along: under the mixer, the track's chords (a line that moves with the music, in the
    track's key, renamed when you transpose), a draft tab for the guitar or the bass (standard
    tuning, frets chosen to keep the hand still), and the lyrics with the chords above the
    words, the line being sung kept in view. All three follow the player, its speed, the loop
    and where you jump to, and are saved with the track. The tab says it is a draft to correct.
    Lyrics come from lrclib.net when you give the artist and title, otherwise a speech model
    transcribes the vocal part on your computer.

Two programs do this. The **engine** ([engine/](engine/README.md), Python and PyTorch) does the
audio work from the command line. The **desktop app** ([app/](app/README.md), Tauri: Rust and
React) runs the engine and shows the result. They only meet at a small written contract
([engine/CONTRACT.md](engine/CONTRACT.md)), so either can be tested or replaced alone.

## Measured so far

On the development laptop (Windows 11, RTX 4050 Laptop GPU with 6 GB, Ryzen 9 8945HS):

| what | result |
|---|---|
| Separation quality of the default model `bs_roformer_sw`, median SDR over 50 MUSDB18 test excerpts (higher is better) | vocals 12.13 dB, drums 11.28, bass 10.17, other 8.00. The first version's model, `htdemucs_6s`, scores 8.78, 9.07, 8.37 and 5.01 on the same excerpts |
| Time for a 3-minute file with the default model on the GPU | about 50 s in all, 40 s of it separation |
| Play along on generated songs with known answers | chords right 97 to 98 % of the time; tab notes F1 0.94 to 1.0 on clean parts, 0.58 (guitar) and 0.84 (bass) when 15 % of the other parts leaks in |
| Play along on a real 3-minute song, through the app | chords 8 s, guitar tab 9 s, transcribed lyrics 15 s (graphics card) |
| Same file without a graphics card | about 60 s: the engine then uses `htdemucs_6s`, because `bs_roformer_sw` takes about 13 minutes on this processor |

Not measured: how good the tempo, key and "which parts are present" are on real music, and
guitar and piano separation on real multitrack songs. Every number, how it was obtained and
what it cannot show is in [docs/justification/](docs/justification/README.md).

## Install it

Releases will be on the project's GitHub releases page: one installer for Windows (64-bit) and
one disk image for Macs with Apple Silicon (M1 or later). There is no release yet; until then,
build the installer yourself (below). Neither is signed, so the system warns you once:

- **Windows:** run `Music Encoder_<version>_x64-setup.exe`. If SmartScreen says "Windows
  protected your PC", choose **More info**, then **Run anyway**. It installs for your user only,
  without administrator rights.
- **macOS:** open the `.dmg` and drag the app to Applications. The first time, macOS refuses to
  open it because it is not signed: open **System Settings > Privacy & Security** and choose
  **Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Music Encoder.app"` in
  Terminal.

The installer itself is small (about 2.3 MB on Windows) because it carries no Python, no PyTorch
and no model. On first launch the app shows a setup screen, picks the version that fits your
computer and downloads it once, showing what it is doing:

| version | when | download | on disk |
|---|---|---|---|
| NVIDIA graphics card | Windows with an NVIDIA card and a recent driver | 2.9 GB | 5.1 GB (measured) |
| Processor only | Windows without one (also works with one) | 0.5 GB | 1.4 GB (measured) |
| Apple Silicon | macOS (processor and Apple GPU) | about 0.3 GB | not measured on a Mac |

Each file is checked against a checksum fixed in that version of the app. The engine goes into
your user folder (`%LOCALAPPDATA%\dev.musicencoder.app` on Windows,
`~/Library/Application Support/dev.musicencoder.app` on a Mac). After that, files are separated
offline; links and search need the internet. Each separation model is downloaded the first time
it is used (699 MB for the default one with an NVIDIA card, 55 MB without), into `.cache` in
your home folder: `.cache/music-encoder` for the NVIDIA one, `.cache/huggingface` for the one
without.

To uninstall on Windows, use Settings > Apps. Tick "Also delete the engine and downloaded
models" to get their space back (1.4 to 8.5 GB: the engine in `%LOCALAPPDATA%`, the models the
app downloaded into `.cache`, and the settings). If you have separated tracks (your library, in
`%APPDATA%\dev.musicencoder.app\runs`), the uninstaller also asks whether to delete them, box
or no box; the answer it suggests is No. A silent uninstall (`uninstall.exe /S`) keeps everything;
`/S /DELETEAPPDATA` deletes the engine and the models but still keeps your tracks
([docs/justification/app.md](docs/justification/app.md) section 38). Other programs' models in
`.cache/huggingface` are left alone.

## Running it from source (Windows)

You need [uv](https://docs.astral.sh/uv/), `ffmpeg` on your `PATH`, Node 24, Rust and the Visual
Studio C++ build tools. A CUDA graphics card is optional.

```
cd engine
uv sync
uv run music-encoder-engine process song.mp4 --out out/ --json    # the engine alone
uv run music-encoder-engine resolve https://www.deezer.com/track/3135556 --json   # what a link would fetch

cd ../app
npm install
npm run tauri dev                                                  # the desktop app
```

To build the installer:

```
cd app
npm run tauri build      # installer in app/src-tauri/target/release/bundle/nsis/
```

The build packs the engine's code with its `uv.lock` (`engine/scripts/bundle_for_app.py`); the
installed app downloads the rest on first launch. On a Mac the same command builds the `.dmg`
and, first, the app's own LGPL FFmpeg (`app/scripts/build-ffmpeg-macos.sh`). Pushing a version
tag builds both in GitHub Actions (`.github/workflows/release.yml`) into a draft release.
`engine/scripts/install-for-app.ps1` (or `.sh`) still installs the engine from a checkout into the
same folder, for a release build you made yourself without the setup.

The first run with a model downloads its weights (699 MB for the default one) into your user
cache. Details, options and tests: [engine/README.md](engine/README.md) and
[app/README.md](app/README.md). The state of the work, session by session, with the exact
commands that were run: [PROJECT_LOG.md](PROJECT_LOG.md).

## What comes next

Transcribe the notes and rhythm of each part and present them with shared tempo, time
signature and bar lines: standard scores, guitar and bass tablature, drum notation. Then guitar
fingering (below). Supported instruments and transcription quality will depend on the models
selected.

Arthur and collaborators intend to develop their own separator in research notebooks.
Recovering individual parts reliably, including two parts played on the same instrument, is the
research goal and not an existing capability: today's separation is as good as the pretrained
models it downloads, no better.

## Research

The [research folder](research/README.md) starts with a [source-separation guide](research/source-separation.md): timbre, harmonics, transients, repetition, learned sound representations and tracking part identity over time. It includes primary papers, their limits, dataset pointers and proposed notebook experiments. Research and app code stay separate.

## Guitar fingering (planned)

Take a selected melody, including one originally played by another instrument, and find playable string/fret positions in standard tuning. Some melodies may need octave shifts to fit the guitar's range.

Treat the possible positions as a graph. Compare a greedy baseline using weighted Manhattan movement costs with dynamic programming across the whole phrase, accounting for timing, stretches and string changes. Visualise the alternative routes on the fretboard.

A first piece of this exists: the draft tab of Play along places each note by dynamic
programming over the whole piece, with the hand modelled as a four-fret window
([engine.md section 16.2](docs/justification/engine.md)). Melodies from other instruments, octave
shifts, the greedy comparison and the fretboard view are still to do.

Then investigate whether learned fingering preferences improve on search alone. A CNN is one candidate to evaluate, with comfort assessed through movement costs and actual playing. Piano fingering, choosing fingers and potentially hands, is a later extension.

## Licences and what you may use this for

The full list is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The short version:

- **This project's own code is MIT-licensed** (see [LICENSE](LICENSE)). That covers the code
  in this repository only, not the model weights, libraries or audio described below.
- **Model weights are never in this repository and never shipped.** The engine downloads them
  to your machine at first use from the pages of the people who published them.
- **None of those weights is cleared for commercial use.** The default model, `bs_roformer_sw`,
  has no licence at all: it is downloaded from a re-upload (`enerjazzer/BS-ROFO-SW-Fixed` on
  Hugging Face), its training data is not disclosed and its first uploader's account no longer
  exists. The Demucs weights are "likely" CC BY-NC by their author's own word. Treat this as a
  personal, non-commercial project. The app shows each model's status in its model list.
- **Copied code:** five network-definition files from ZFTurbo's Music-Source-Separation-Training
  (MIT), with their notices, in `engine/src/music_encoder_engine/separation/vendor/msst/`.
- **Font:** the interface's font, Shantell Sans (SIL Open Font License 1.1), is in
  `app/src/design/fonts/` with its licence text. The app loads nothing from the network.
- **Libraries:** all direct dependencies are under permissive licences (MIT, BSD, ISC,
  Apache-2.0). A few libraries installed with them are LGPL; the setup installs them unmodified,
  as separate files, so they stay replaceable.
- **What the setup downloads:** uv (MIT or Apache-2.0), Python (PSF licence), the libraries in
  `engine/uv.lock`, and on Windows an LGPL build of FFmpeg (no GPL parts). The Mac app carries
  its own LGPL FFmpeg. The NVIDIA version includes NVIDIA's CUDA runtime libraries under
  NVIDIA's licence, downloaded from PyTorch's servers.
- **Your audio.** You must have the right to use the files you process. Separating a recording
  gives you no rights over the recording or over the parts taken out of it.
- **Links.** Audio from a link is downloaded with [yt-dlp](https://github.com/yt-dlp/yt-dlp)
  (Unlicense). Downloading from YouTube and other sites may go against their terms of use; this
  is for personal use, with music you have the right to use. Copy protection is never worked
  around: Deezer is only asked for a track's details, and Spotify, Apple Music and Tidal links
  are refused.

No audio, video, tabs, datasets, model weights or secrets may be committed here. The tests use
generated sounds only.

## How this was built

Arthur directs the project and decides what it should do and how it should feel to a musician.
The code, the tests and the documentation in this repository were written by AI coding agents
working under his direction, then reviewed in separate agent sessions; the commit history
shows it.

The agents' claims are meant to be checkable: [PROJECT_LOG.md](PROJECT_LOG.md) records what each
session did, what was actually run and what was left unverified, and
[docs/justification/](docs/justification/README.md) labels every statement as measured, cited or
unmeasured.
