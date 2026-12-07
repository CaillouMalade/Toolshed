# Toolshed

[![Release](https://img.shields.io/github/v/release/CaillouMalade/Toolshed)](https://github.com/CaillouMalade/Toolshed/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Toolshed is a desktop practice studio for musicians on Windows and Apple Silicon Macs. Give it a song and it splits the recording into six parts (vocals, drums, bass, guitar, piano, and other), keeps every finished track in a local library, and lets you build backing tracks, slow tough passages down without changing pitch, and play along with chords, synced lyrics, draft tabs, and a Beta drum sheet. Once set up, local files separate completely offline.

The interface uses a warm "Pastel Hand-Drawn" paper style with a matching dark "night paper" theme, so you can keep it open on a desk during a long practice session without staring at a harsh screen.

<!-- REFRESH v0.3.2: replace docs/images/mixer.png with the v0.3.2 hero showing the ? button in the top-right header, time signature pill and "Instruments detected" label in About, Beta metronome without Count-in in Practice, and scribbled-out missing parts in the mixer. -->
![Toolshed main workspace in light mode, showing About this track and Practice on the left, the six-part mixer with presets, chips, and waveforms on the right, and the docked player bar at the bottom](docs/images/mixer.png)
*Separating "Rainy Day" by Naan Moons (Creative Commons Attribution).*

## What you can do with Toolshed

### Learn a song

Everything starts from one field. You can search by artist or song title (Toolshed queries Deezer's public catalog and matches the track to YouTube, showing the best upload and up to four alternatives so you can check before anything downloads), paste a link from YouTube, YouTube Music, SoundCloud, Bandcamp, or Deezer (or press `Ctrl+V` anywhere in the window, or drop a browser `.url` or `.webloc` shortcut), or drop any audio or video file that FFmpeg can decode, including MP3, WAV, FLAC, M4A, AAC, OGG, Opus, AIFF, MP4, MOV, MKV, and WEBM.

Before separation starts, Toolshed estimates how long the run will take, using your own computer's past runs once you have any. When the parts finish, the **About this track** card summarizes what the engine found in quick pills for key, tempo, time signature, length, and model, followed by an **Instruments detected** row ordered loudest first. Parts that are not audible in the track stay visible in the mixer as scribbled-out rows rather than vanishing silently. Every separated song stays in your local library with its separation date, searchable from the start screen or the top bar, so coming back to a song later takes a few seconds instead of another separation run.

<!-- PENDING v0.3.2 SCREENSHOT:
![Toolshed start screen with the search, link, and file field showing a resolved SoundCloud card for Rainy Day and Your library below with separation dates](docs/images/learn-song.png)
*Finding a track and reopening previous runs from Your library ("Rainy Day" by Naan Moons, Creative Commons Attribution).*
-->

### Make a backing track

Once a track is open, the mixer lets you shape a backing track in a single click. Choose one of the presets (**Everything**, **No vocals**, **No guitar**, **No drums**, **No bass**, or **Drums and bass**, shown whenever the song has those parts), or click any part's coloured chip to take it out of the mix and bring it back. Double-click a chip to hear that part alone, and double-click again to bring the whole band back.

Each part has its own volume slider and a wide waveform you can click anywhere to jump, while your volume balance stays intact as you mute or solo parts. When the mix sounds right, open **Export** to save what you hear (including your part balance, playback speed, pitch setting, and transposition) as a 16-bit or 32-bit float WAV file, or copy any chosen parts into a folder as separate 32-bit float WAV files.

<!-- PENDING v0.3.2 SCREENSHOT:
![The Toolshed mixer set up as a backing track, with one part chip toggled off, adjusted volume sliders, and played hatching across the waveforms](docs/images/backing-track.png)
*Building a backing track in the mixer ("Rainy Day" by Naan Moons, Creative Commons Attribution).*
-->

![The Export dialog showing the current backing mix summary with Guitar left out and Other at -3.0 dB at 0.85x speed with pitch kept, WAV format selector, and checkboxes to export individual parts](docs/images/export.png)
*Exporting the backing track you hear or saving separate stem WAVs (the app's generated test track).*

### Practise a hard passage

The player bar stays docked at the bottom of the window as you scroll, keeping playback, skipping, speed, and looping within reach. You can slow a song down to 0.5x or speed it up to 1.5x while **Keep pitch** holds the original key (using a custom phase-vocoder pitch corrector built for slow practice), or uncheck **Keep pitch** so pitch follows speed like tape. **Transpose** shifts the whole track up or down by up to 12 semitones when you want to match another tuning or vocal range, and exported mixes carry that transposition too.

For tricky bars, set a click-free A-B loop with **Set A**, **Set B**, and **Loop** (Toolshed applies a 20 ms equal-power crossfade at the seam so repeats stay clean), and turn on **Metronome (Beta)** to hear a steady tick locked to the track's own detected beats across speed changes and loops. Keyboard shortcuts work everywhere on the page without stealing keys from text fields:

| Key | Action |
|---|---|
| `Space` | Play or pause |
| Left and right arrow keys | Skip back or forward 10 seconds |
| `-` and `+` | Slower or faster playback |
| Up and down arrow keys | Pick a mixer row (when focus is inside the mixer) |
| `M` and `S` | Mute or solo the highlighted part |
| `[` , `]` , and `L` | Set loop start, set loop end, and toggle the loop |
| `O` | Switch between your separated parts and the original mix |

You can view the full list at any time from the `?` button in the top-right corner of the header, and you can switch letter shortcuts off in Settings if you use voice dictation.

<!-- PENDING v0.3.2 SCREENSHOT:
![Practice card with Keep pitch enabled, Transpose adjusted, and Beta Metronome turned on, alongside the docked player bar at 0.75x speed with an active A-B loop band on the waveforms](docs/images/practice.png)
*Slowing down and looping a passage with the Practice card and docked player bar ("Rainy Day" by Naan Moons, Creative Commons Attribution).*
-->

### Play along

Below the mixer, **Play along** opens on **Chords**. Toolshed estimates the song's chords in its key (major, minor, and power chords), shows a guitar diagram for every chord in the song (36 standard-tuning shapes written for this project), highlights the current and next chord, and draws a keyboard-navigable chord strip. When you transpose the track, every chord name and guitar shape updates to match.

Lyrics appear right underneath with chords placed over the matching words. When a track's artist and title are known from its link or file tags, Toolshed looks up synced lyrics on lrclib.net automatically and aligns each word to the separated vocal stem so chord changes sit over the right syllable. If a match is wrong, **Wrong lyrics?** lets you edit the artist and title, or you can transcribe the vocals locally on your computer with Whisper (Toolshed asks before downloading the 486 MB speech model on first use). Whenever timed lyrics reveal a repeating chorus, song sections (**Intro**, **Verse**, **Chorus**, **Bridge**, **Instrumental**, **Outro**) appear above the chords so you can click a section to jump straight to it or loop that whole section in one click.

Next to Chords sit two Beta views for working out parts directly: **Tab (Beta)** generates a draft guitar or bass tablature in standard tuning (with hand movement kept compact, plus a button to copy the tab as plain text), and **Drums (Beta)** sketches a drum sheet alongside it. Every Play along view stays locked to the player clock through speed changes, seeks, and A-B loops.

<!-- REFRESH v0.3.2: replace docs/images/play-along.png from v0.3.2 (showing the Beta drum sheet tab next to Chords and Tab Beta) and compress under 300 KB. -->
![Play along on Chords in light mode: song sections to jump to or loop, guitar chord shapes, Now and Next, the chord strip, and synced lyrics with chords over the words](docs/images/play-along.png)
*Play along on Chords with sections, guitar diagrams, and synced lyrics (the app's generated test track; its words are placeholders).*

<!-- PENDING v0.3.2 SCREENSHOT:
![Play along on Chords in dark night paper mode, showing warm chalk text, glowing muted section washes, chord diagrams, and lyrics](docs/images/play-along-dark.png)
*The same Play along view in dark "night paper" mode (the app's generated test track).*

![Play along on Tab (Beta), showing a draft guitar tablature canvas moving in time with playback](docs/images/play-along-tab.png)
*Draft guitar tablature in Play along (the app's generated test track).*

![Play along on Drums (Beta), showing the draft drum sheet synced to the playhead](docs/images/play-along-drums.png)
*Beta drum sheet next to the tabs in Play along (the app's generated test track).*
-->

### Fix a rough split

No source separator is spotless on every recording. Instead of forcing you to start over, the **Fix** menu in the top bar gives you two direct paths:

- **Sound not great? Separate again with the heavier model** re-runs the whole track with the higher-quality separation model directly from the decoded original mix that Toolshed kept in the run folder, so links are never fetched twice.
- **One part isn't separated well** opens targeted part fixes while the music keeps playing: dial in less bleed on a single part, redo one part with the other model, or pull guitar or piano out of Other, and compare your parts against the original mix at any moment (also on `O`). Every edit keeps the sum of the parts consistent and can be undone cleanly without overwriting the first separation.

<!-- REFRESH v0.3.2: replace docs/images/fix-menu.png from v0.3.2 showing the streamlined two-option Fix menu. -->
![The Fix menu open in the top bar over the mixer](docs/images/fix-menu.png)
*Fixing a rough split from the top bar ("Rainy Day" by Naan Moons, Creative Commons Attribution).*

### Day paper, night paper, and settings

Toolshed's hand-drawn aesthetic comes in both light paper and dark "night paper" (deep ink-blue paper with warm chalk ink, chalk-dust grain, and softer glowing stem washes designed to keep contrast clear and the six parts distinct). In **Settings**, you can set **Appearance** to **Light**, **Dark**, or **System**, pick between the two separation models with their Speed and Quality gauges and estimated times, turn letter keyboard shortcuts on or off, and export an **activity log** if you ever need to troubleshoot a problem.

<!-- PENDING v0.3.2 SCREENSHOT:
| Light paper | Night paper |
|---|---|
| ![Toolshed mixer in light paper mode](docs/images/mixer.png) | ![Toolshed mixer in dark night paper mode](docs/images/mixer-dark.png) |

*Light and dark "night paper" themes side by side ("Rainy Day" by Naan Moons, Creative Commons Attribution).*

![Toolshed Settings dialog showing the Appearance selector (Light, Dark, System), the two-model separation picker with Speed and Quality gauges, and the activity log export](docs/images/settings.png)
*Settings with Appearance, model choice, and activity log export.*
-->

## Download and first launch

Download the latest installer from the [Releases page](https://github.com/CaillouMalade/Toolshed/releases) for Windows (64-bit `.exe`, 2.5 MB for v0.3.1) or macOS (Apple Silicon `.dmg`, 22.1 MB for v0.3.1 because it bundles a self-contained LGPL FFmpeg). Toolshed was called **Music Encoder** before v0.2; your separated tracks and settings carry over automatically because the data folder identifier (`dev.musicencoder.app`) stayed the same.

Both installers are unsigned, so your operating system asks you to confirm once:

- On Windows, run the `.exe` installer. It installs for your user account only with no administrator rights needed, and it silently replaces an older Music Encoder install while keeping your library. If Windows SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**.
- On macOS (Apple Silicon), open the `.dmg` and drag `Toolshed.app` into Applications (if an older `Music Encoder.app` is still there, move it to the Bin; your tracks stay untouched). On first launch, macOS blocks unsigned apps: open **System Settings > Privacy & Security** and choose **Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Toolshed.app"` in Terminal.

The installer itself stays small because it does not bundle Python, PyTorch, or model weights; it carries the desktop app, the bundled Shantell Sans font, third-party licence texts, and a 95 kB engine bundle (`pyproject.toml`, `uv.lock`, and the engine wheel). On first launch, Toolshed walks you through a one-time engine setup that downloads `uv`, Python 3.12, the locked libraries, and (on Windows) an LGPL FFmpeg build, verifying pinned downloads against fixed SHA-256 checksums and lock-file hashes. The setup downloads about 460 MB for the processor version on Windows, 2.9 GB for the NVIDIA version on Windows, or about 0.3 GB on an Apple Silicon Mac (calculated from the lock file). Separation models download straight from their publishers the first time you use each one (55 MB for HT Demucs 6, 699 MB for BS-RoFormer SW). Once setup and models are on disk, local files separate completely offline.

## Requirements

- **Operating system:** Windows 10 or 11 (64-bit Intel or AMD), or macOS 12 or later on Apple Silicon (M1 or newer; Intel Macs are no longer supported by PyTorch).
- **Graphics card (optional):** No dedicated GPU is required. On Windows without an NVIDIA card, Toolshed defaults to HT Demucs 6, which separated a 2:57 track in 50 seconds on CPU (58.4 seconds for the whole engine run on a 3:00 synthetic track, measured on a Ryzen 9 8945HS CPU). With an NVIDIA card and driver 528.33 or newer, Toolshed defaults to BS-RoFormer SW for much cleaner stems: 42.4 seconds of separation on a 2:57 track (47.9 seconds total on a 3:00 synthetic track, measured on an RTX 4050 Laptop GPU), compared with 777 seconds (4.4x slower than real time, about 13 minutes) on CPU.
- **Apple Silicon:** Uses PyTorch's Apple GPU (`mps`) backend with automatic CPU fallback and defaults to HT Demucs 6. BS-RoFormer SW is available in Settings; on one Apple Silicon Mac it separated a 4:45 song in under 5 minutes, although Mac timings have not been formally benchmarked yet.
- **Disk space:** On Windows, the installed engine takes about 1.4 GB for the processor version (1.43 GB measured) or 5.1 GB for the NVIDIA version (5.15 GB measured). Plan extra space for downloaded models (55 MB for HT Demucs 6, 699 MB for BS-RoFormer SW, 0.2 MB for Basic Pitch tabs, and 486 MB if you choose local Whisper lyric transcription) plus your library of separated WAVs (about 0.35 MB per second per stem, roughly 500 MB for six stems of a 4-minute song, plus the kept original mix at the same rate).

## Good to know

- **Links and terms of use:** Toolshed uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) to fetch audio from YouTube, SoundCloud, Bandcamp, and other supported sites, which may go against those sites' terms of use. Use it for personal practice with music you have the right to use. Toolshed never bypasses copy protection: Deezer is queried through its public API for metadata only (matched to YouTube), and links from Spotify, Apple Music, TIDAL, and Amazon Music are refused immediately.
- **Personal, non-commercial model licences:** None of the pretrained separation models are cleared for commercial use. For example, BS-RoFormer SW declares no licence and undisclosed training data, and HT Demucs 6 weights are described by their author as likely CC BY-NC. Model weights are never committed to this repository or packaged in an installer; they download directly from their publishers on first use and are verified by SHA-256 or pinned commit. Full details for every model, library, font, and generated third-party notice are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Privacy and network use:** Local audio files never leave your computer. When a track's artist and title are known (from a link or file tags), Toolshed queries lrclib.net automatically, sending only the artist, title, and track length. Local vocal transcription runs completely offline on your machine once the Whisper model is downloaded. The desktop UI loads no external fonts or images from the network: Shantell Sans is bundled, thumbnails arrive from the engine as `data:` URIs, and a strict Content Security Policy blocks external loads.
- **Uninstalling:** On Windows, remove Toolshed from **Settings > Apps**. Tick "Also delete the engine and downloaded models" to reclaim that disk space; if you have tracks in your library, the uninstaller asks separately (defaulting to No) before deleting them. On macOS, drag `Toolshed.app` to the Bin; your engine and separated library live in `~/Library/Application Support/dev.musicencoder.app/` if you also want to remove them.

## Under the hood

### How Toolshed works end to end

Toolshed is split into two independent programs that meet at a narrow command-line contract: a Tauri 2 desktop app (`app/`, combining a Rust shell and a React/TypeScript interface with a Web Audio mixer) and a Python/PyTorch CLI engine (`engine/`). Heavy machine-learning and audio-processing ecosystems live naturally in Python, whereas low-latency desktop audio playback and responsive UI rendering belong in Rust and the browser engine. Keeping them separate means the engine knows nothing about the UI, the app imports no Python, and each side can be tested and upgraded on its own.

```mermaid
flowchart LR
    I["Input: file, link, or song search"] --> F["Engine fetch & decode (yt-dlp + FFmpeg to 44.1 kHz float32 WAV)"]
    F --> S["Separation model (BS-RoFormer SW or HT Demucs 6, overlap-add)"]
    S --> A["Analysis (key, tempo, beats, loudness, stem activity; on-demand chords, sections, lyrics, tab, drums)"]
    A --> L[("Local app library (stems/*.wav, mix.wav, result.json, playalong/*.json)")]
    L --> P["Rust toolshed-pcm resampler (64-tap Kaiser sinc to device rate)"]
    P --> M["Web Audio mixer & play-along (phase-vocoder speed/pitch, canvas waveforms & tab)"]
```

### The engine and app JSON contract

Every interaction between the desktop shell and the Python engine follows schema version 1 in [engine/CONTRACT.md](engine/CONTRACT.md). The app invokes subcommands (`process`, `models`, `resolve`, `search`, `rework`, `chords`, `tab`, `lyrics`, `version`) with `--json`. On stdout, the engine emits strictly newline-delimited UTF-8 JSON events (`progress` with monotonically increasing overall `percent`, ending in a single `done` event carrying `result_path` or a single `error` event with a machine-readable `error_type` and optional `reason`), while diagnostics go to stderr.

Each completed separation writes a self-contained run folder containing `result.json`, the decoded original `mix.wav`, one 44,100 Hz stereo 32-bit float WAV per stem under `stems/`, and on-demand play-along files (`chords.json`, `tab-guitar.json`, `tab-bass.json`, `lyrics.json`, `sections.json`) under `playalong/`, each written atomically via temporary file and rename. When a user repairs a part with `rework`, the engine writes versioned files (`stems/<name>.e<N>.wav`) without touching the original stems, keeps the sum of all parts equal to the previous sum to float precision, and stores `previous_stems` in `result.json` so undo and reset are instant.

### The two separation models and why

The engine supports several separators behind a model-agnostic `Separator` interface (`bs_roformer_sw`, `htdemucs_6s`, `htdemucs_ft`, `scnet_xl_ihf`, `bs_roformer_4stems_ft`, `melband_guitar`, `melband_vocals_kj`, plus a weightless `hpss-baseline` for development). Settings intentionally narrows the picker to the two six-stem models that keep guitar and piano as separate channels, with clear Speed and Quality trade-offs.

All numbers below were measured on the development laptop (Windows 11, RTX 4050 Laptop 6 GB GPU, Ryzen 9 8945HS CPU; details in [docs/justification/engine.md](docs/justification/engine.md), sections 11.4, 11.5, and 11.7). Standard four-stem quality is median SDR in dB over 50 MUSDB18 test clips (6.8 seconds each, encoded as AAC MP4 and run through the real CLI). Because MUSDB18 has no guitar stem, guitar quality was measured on a remix test of 50 GuitarSet acoustic guitar recordings mixed over MUSDB backing (plus a harder 11-clip subset that keeps each non-guitar song's own `other` stem). Timing and peak VRAM were measured on a 2:57 track with the GPU starting at 55 C or cooler.

| Model | Vocals (dB) | Drums (dB) | Bass (dB) | Other (dB) | Guitar remix (dB) | 2:57 on GPU | 2:57 on CPU | Peak VRAM | Download |
|---|---|---|---|---|---|---|---|---|---|
| BS-RoFormer SW (CUDA default) | 12.13 | 11.28 | 10.17 | 8.00 | 14.83 (11.15 hard) | 42.4 s (4.2x real time) | 777 s (4.4x slower) | 1,656 MB | 699 MB |
| HT Demucs 6 (CPU & Mac default) | 8.78 | 9.07 | 8.37 | 5.01 | 9.90 (5.14 hard) | 6.5 s (27x real time) | 50 s | 848 MB | 55 MB |

BS-RoFormer SW leads HT Demucs 6 by 1.8 to 3.4 dB on MUSDB18 stems and 4.9 dB on the guitar remix test (6.0 dB on the harder subset), fits comfortably inside 6 GB of VRAM, and outperforms every tested ensemble or cascade on quality per minute (a vocal-specialist cascade gained only 0.26 dB on drums at 2.1x the run time and an extra 913 MB download, so it was rejected). Because BS-RoFormer SW takes 777 seconds (about 13 minutes) for a 2:57 song on CPU while HT Demucs 6 finishes in 50 seconds, the engine picks the default by hardware automatically and retries on CPU with HT Demucs 6 if CUDA runs out of memory in `auto` mode.

Two caveats apply to these measurements: they cover 6.8-second clips rather than full songs with no formal listening test, and BS-RoFormer SW's training data is undisclosed (so its MUSDB18 scores could be inflated, although its margin on newly constructed GuitarSet mixes and over the MUSDB-only `scnet_xl_ihf` points to a genuine gap).

### How performance and audio quality were won

Every optimization in Toolshed was measured before and after on the same hardware (Windows 11, RTX 4050 Laptop GPU, Ryzen 9 8945HS CPU) and recorded in [PROJECT_LOG.md](PROJECT_LOG.md) and [docs/justification/README.md](docs/justification/README.md).

- **Faster track analysis in the engine (measured):** In V1, the `describe` stage took 6.95 to 7.02 seconds on a 3:00 synthetic track (longer than `htdemucs_6s` separation on GPU). Moving SciPy's harmonic median filter onto 8 threads (key analysis 1.86 s to 0.83 s), computing stem activity in one cache-sized pass per stem in parallel (1.11 s to 0.09 s), running tempo, key, loudness, and activity concurrently, and warming up librosa on a background thread during separation brought `describe` down to 1.42 to 1.56 seconds (about 4.5x faster, cutting the total `htdemucs_6s` engine run from 17.8 s to 12.5 to 13.7 s) with identical output.
- **Clean playback and Rust resampling (measured):** Early testing on macOS revealed grainy, slightly slow audio because v0.1 forced a 44.1 kHz `AudioContext` on 48 kHz hardware and kept the pitch shifter wired in at 1.00x. In v0.2, `AudioContext` runs at the device's native sample rate, a zero-dependency Rust crate (`toolshed-pcm`, compiled at `opt-level = 3`) decodes stems and resamples them with a 64-tap Kaiser windowed-sinc polyphase filter (12.9 ms for 20 seconds of one channel from 44.1 to 48 kHz), and at 1.00x with no transpose only gain nodes sit between the stems and output. Measured offline mixer SNR rose from 18 dB before the fix to 121.0 dB at 44.1 kHz (sample-exact to float rounding, maximum error 3.4e-7) and 101.0 to 106.9 dB up to 20 kHz at 48 kHz against a 256-tap SciPy reference. Exported unity mixes match the sum of real 3:00 engine stems within 1.43e-7.
- **Slow practice at 0.5x and seamless loops (measured):** Replacing the v0.1 granular pitch shifter with a custom 640-line phase-vocoder pitch shifter with phase locking raised 0.5x SNR on a 6-harmonic tone from -10.2 dB to 50.2 dB while using 55 ms per second of audio in WebView2 (about 5.5% of a core, slowest block 1.3 ms of 2.9 ms). Adding drum-attack splices restored drum-hit rise times across 200 MUSDB clips at 0.5x from 2.00x down to 1.02x the original, and WebView2 playout checks recorded 0 audio underruns at 1x, 0.5x, 0.75x, and 1.5x. Adding a 20 ms equal-power crossfade to A-B loops cut audible seam jumps on a real Creative Commons track from 46 of 91 seams down to 1 of 91.
- **Responsive hand-drawn UI (measured):** Early builds ran live SVG turbulence filters on every repaint and kept the playhead inside React state. Moving the playhead outside React, precomputing pencil wobble geometry once per outline, rasterising paper textures to bitmaps after the first paint, and moving the tab onto a `<canvas>` transformed release-app playback on a 180-second mock track in WebView2:

| Metric (release desktop app, WebView2) | v0.1.1 (measured) | v0.3 (measured) |
|---|---|---|
| Open a 3-minute track (1x CPU) | 5.4 to 5.7 s | 3.2 to 3.9 s |
| Main-thread busy time while playing (1x CPU) | 203 to 210 ms/s | 32 to 43 ms/s |
| DOM mutations while playing | 3,908 /s | 106 /s (52 /s before wider waveforms) |
| Frame rate and longest gap (4x CPU throttle) | 44.8 fps, 297 ms gap | 104 fps, 11 to 12 ms gap |
| Click to painted frame, median (4x CPU throttle) | 100 ms | 68 to 71 ms |
| Play or pause to frame (4x CPU throttle) | 70 ms | 18 to 19 ms |

- **Play-along alignment and night-paper contrast (measured):** Timing synced lyric words from the separated vocal stem cut median word-start error on generated singing from 0.955 s down to 0.009 s clean (0.012 s with 15% bleed). On 360 real acoustic solo takes from GuitarSet (CC BY 4.0, a clean single-instrument ceiling), the draft tab achieved a note F1 of 0.843 on melodies and 0.726 on strummed chords, chord detection reached 0.768 median overall (0.913 on rock and 0.918 on singer-songwriter, falling to 0.493 on jazz voicings), and exact key matched 45% of takes. For the dark "night paper" theme, rendered audits across light and dark screens found 0 texts below WCAG AA (lowest measured 4.64:1 light and 4.79:1 dark in the desktop app), while keeping all six stem washes further apart in OKLab space under simulated protan, deutan, and tritan colour vision (0.052 to 0.076 minimum distance in dark mode compared with 0.009 to 0.043 in light mode).

### How it is tested

Each layer has its own test suite so regressions are caught close to their source. As of v0.3.1 (recorded in [PROJECT_LOG.md](PROJECT_LOG.md)), the repository runs:

- **Engine (`uv run pytest`):** 255 Python tests using synthetic audio only, with network access blocked so link and search tests run against fakes; real model smoke tests run automatically when weights are already cached.
- **Frontend (`npm test`):** 594 TypeScript tests in Vitest (plus 1 skipped evaluation renderer that requires local audio clips), covering mixer gains, export arithmetic, resampler golden samples, phase-vocoder pitch accuracy, chord shapes, keyboard shortcuts, state transitions, WCAG contrast and colour-vision token rules, and Content Security Policy checks.
- **Rust core (`cargo test --workspace`):** 103 Rust tests covering `toolshed-pcm`, JSON contract parsing, first-launch setup pins and size calculations, runner process handling, and matching window background paper colours.
- **Mock engine and desktop CDP scripts:** `app/mock-engine/mock-engine.mjs` implements the same CLI contract using generated tones so UI work never waits for PyTorch. Twelve Chromium DevTools Protocol scripts in `app/scripts/` drive the live app end to end (`e2e-cdp.mjs`, `practice-check.mjs`, `playalong-check.mjs`, `fix-check.mjs`, `library-check.mjs`, `a11y-check.mjs`, `narrow-check.mjs` at 320 px width, `audio-thread-check.mjs`, `contrast-audit.mjs`, `theme-shots.mjs`, `perf-check.mjs`, and `fresh-install-check.mjs` on clean Windows installs).

Some gaps remain unautomated and are tracked openly in [PROJECT_LOG.md](PROJECT_LOG.md): native OS file dialogs and Explorer/Finder drag-and-drop cannot be driven by CDP, no live screen reader (NVDA or VoiceOver) has been walked through every screen, macOS dark-mode title bar and WebKit texture rendering need confirmation on a Mac, and separation quality has not yet had a blind listening test on full songs.

### Building from source

Toolshed is organized into two folders: `engine/` ([engine/README.md](engine/README.md)) and `app/` ([app/README.md](app/README.md)). You need [uv](https://docs.astral.sh/uv/), `ffmpeg` and `ffprobe` on your `PATH`, Node 24, Rust (stable), and Visual Studio 2022 Build Tools ("Desktop development with C++") on Windows or Xcode command-line tools on macOS.

```sh
cd engine
uv sync
uv run pytest

cd ../app
npm install
npm test
npm run typecheck
cd src-tauri && cargo test --workspace && cd ..

npm run tauri dev     # run in development (uses ../engine/.venv automatically)
npm run tauri build   # build the Windows .exe installer or macOS .dmg
```

For fast UI work without Python or a GPU, point `MUSIC_ENCODER_ENGINE` at the mock engine (`node mock-engine/mock-engine.mjs`) or open the browser preview documented in [app/README.md](app/README.md).

For full architecture notes, benchmarks, and verification history, see [docs/justification/README.md](docs/justification/README.md) and [PROJECT_LOG.md](PROJECT_LOG.md). Longer-term plans for sheet music, guitar fingering optimization, and custom source-separation research live in [docs/ROADMAP.md](docs/ROADMAP.md) and [research/README.md](research/README.md).

## Licence

Toolshed's own code in this repository is licensed under the [MIT License](LICENSE). Third-party libraries, the bundled Shantell Sans font, and downloaded model weights keep their own licences, detailed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## How it was built

Arthur directs Toolshed: he sets what the app should do, tests builds on his machines, and decides how it should feel to a musician. The code, automated tests, and documentation in this repository were written by AI coding agents working under his direction and reviewed in separate agent sessions, as recorded in the git history.

Every technical claim is meant to be verifiable rather than taken on trust. [PROJECT_LOG.md](PROJECT_LOG.md) logs what each session built, which checks actually ran, and what stayed unverified, and [docs/justification/README.md](docs/justification/README.md) labels each statement as measured, cited, or unmeasured.
